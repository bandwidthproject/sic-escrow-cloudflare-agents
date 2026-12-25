import { hashPayload } from "sic-escrow-mcp";
import { z } from "zod";
import { AuditLog } from "./audit.js";
import {
  assertChainAllowed,
  formatBaseUnits,
  parseUsdcToBaseUnits,
  policyMaxTaskBaseUnits,
  redactSecrets,
  type SicPolicy,
} from "./policy.js";

export type MaybePromise<T> = T | Promise<T>;

export interface ConfirmWriteRequest {
  tool: string;
  summary: string;
}

export type ConfirmWrite = (
  req: ConfirmWriteRequest,
) => Promise<boolean> | boolean;

export interface TaskViewLike {
  id: bigint;
  poster: string;
  worker: string;
  amount: bigint;
  deadline: bigint;
  postedAt: bigint;
  submittedAt: bigint;
  feeBpsSnapshot: number;
  status: number;
  statusName: string;
  specHash: string;
  resultHash: string;
  disputeReasonHash: string;
}

export interface EscrowConfigLike {
  chainId: number;
  usdc: string;
  escrow: string;
  feeRecipient: string;
  arbiter: string;
  feeBps: number;
  maxFeeBps: number;
  reviewWindow: bigint;
  newTasksPaused: boolean;
  nextTaskId: bigint;
  totalEscrowed: bigint;
  version: string;
  maxTaskAmount: bigint;
  maxTotalEscrowed: bigint;
  mainnetEnabled: boolean;
}

export interface SicReaderLike {
  chainId: number;
  escrow: string;
  usdc: string;
  readConfig(): MaybePromise<EscrowConfigLike>;
  readTask(taskId: bigint): MaybePromise<TaskViewLike>;
  listTasks(): MaybePromise<TaskViewLike[]>;
  quoteFee(amount: bigint): MaybePromise<{ fee: bigint; workerNet: bigint }>;
  previewRelease(taskId: bigint): MaybePromise<{
    workerNet: bigint;
    fee: bigint;
    posterRefund: bigint;
  }>;
  previewResolve(
    taskId: bigint,
    workerShareBps: number,
  ): MaybePromise<{
    workerNet: bigint;
    fee: bigint;
    posterRefund: bigint;
    workerGross: bigint;
  }>;
  balanceOf?(addr: `0x${string}`): MaybePromise<bigint>;
  allowanceOf?(addr: `0x${string}`): MaybePromise<bigint>;
  decimals?(): MaybePromise<number>;
  symbol?(): MaybePromise<string>;
  format?(amount: bigint): string;
}

export interface SicClientLike extends SicReaderLike {
  account?: unknown;
  postTask(
    amount: bigint,
    deadline: bigint,
    spec: string,
  ): MaybePromise<{ hash: string; taskId?: bigint | null }>;
  postAndAssign(
    amount: bigint,
    deadline: bigint,
    spec: string,
    worker: `0x${string}`,
  ): MaybePromise<{ hash: string; taskId?: bigint | null }>;
  claimTask(taskId: bigint): MaybePromise<{ hash: string }>;
  assignWorker(
    taskId: bigint,
    worker: `0x${string}`,
  ): MaybePromise<{ hash: string }>;
  submitResult(
    taskId: bigint,
    result: string,
  ): MaybePromise<{ hash: string }>;
  acceptTask(taskId: bigint): MaybePromise<{ hash: string }>;
  disputeTask(
    taskId: bigint,
    reason: string,
  ): MaybePromise<{ hash: string }>;
  resolveDispute(
    taskId: bigint,
    workerShareBps: number,
  ): MaybePromise<{ hash: string }>;
  refundTask(taskId: bigint): MaybePromise<{ hash: string }>;
  cancelTask(taskId: bigint): MaybePromise<{ hash: string }>;
  finalizeTask(taskId: bigint): MaybePromise<{ hash: string }>;
}

export interface SicTool {
  name: string;
  description: string;
  readOnly: boolean;
  inputSchema: z.ZodObject<any>;
  execute(input?: unknown): Promise<unknown>;
}

export interface CreateSicToolsOptions {
  reader: SicReaderLike;
  client?: SicClientLike;
  policy: SicPolicy;
  confirmWrite?: ConfirmWrite;
  audit?: AuditLog;
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const UINT_RE = /^\d+$/;

export function jsonSafe(value: unknown): unknown {
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => jsonSafe(item));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = jsonSafe(v);
    }
    return out;
  }
  return value;
}

export function parseTaskId(raw: string): bigint {
  const trimmed = raw.trim();
  if (!UINT_RE.test(trimmed)) {
    throw new Error(`Invalid taskId "${redactSecrets(trimmed)}": expected non-negative integer string.`);
  }
  return BigInt(trimmed);
}

export function parseEvmAddress(raw: string, fieldName = "address"): `0x${string}` {
  const trimmed = raw.trim();
  if (!ADDRESS_RE.test(trimmed)) {
    throw new Error(
      `Invalid ${fieldName} "${redactSecrets(trimmed)}": expected 0x-prefixed 40-hex EVM address.`,
    );
  }
  return trimmed as `0x${string}`;
}

export function createSicTools(opts: CreateSicToolsOptions): SicTool[] {
  const { reader, client, policy, confirmWrite, audit } = opts;

  async function runRead<TInput>(params: {
    tool: string;
    schema: z.ZodObject<any>;
    rawInput: unknown;
    detail: (parsed: TInput) => string;
    action: (parsed: TInput) => MaybePromise<unknown>;
  }): Promise<unknown> {
    try {
      const parsed = params.schema.parse(params.rawInput ?? {}) as TInput;
      const summary = redactSecrets(params.detail(parsed));
      const rawResult = await params.action(parsed);
      const safeResult = jsonSafe(rawResult);
      audit?.append({ tool: params.tool, outcome: "ok", detail: summary });
      return safeResult;
    } catch (err) {
      const safeMessage = redactSecrets(
        err instanceof Error ? err.message : String(err),
      );
      audit?.append({ tool: params.tool, outcome: "error", detail: safeMessage });
      throw new Error(safeMessage);
    }
  }

  async function runWrite<TInput>(params: {
    tool: string;
    schema: z.ZodObject<any>;
    rawInput: unknown;
    summarize: (parsed: TInput) => string;
    preConfirmCheck?: (parsed: TInput) => void;
    action: (activeClient: SicClientLike, parsed: TInput) => MaybePromise<unknown>;
  }): Promise<unknown> {
    try {
      const parsed = params.schema.parse(params.rawInput ?? {}) as TInput;
      const summary = redactSecrets(params.summarize(parsed));

      // (a) Dry-run default when writes are disabled
      if (!policy.allowWrites) {
        audit?.append({
          tool: params.tool,
          outcome: "dry-run",
          detail: summary,
        });
        return {
          dryRun: true,
          tool: params.tool,
          summary,
          hint: "Writes are disabled by policy (SIC_ALLOW_WRITES=false). Enable SIC_ALLOW_WRITES=true and configure a signer client to send transactions.",
        };
      }

      // (b) Require signer client when writes are allowed
      if (!client) {
        throw new Error(
          `Write tool "${params.tool}" cannot run: policy.allowWrites is true, but no signer client is configured.`,
        );
      }

      // (c) Enforce chain allowlist & mainnet flag
      assertChainAllowed(reader.chainId, policy);

      // (d) Pre-confirmation checks (e.g. per-task spend cap)
      if (params.preConfirmCheck) {
        params.preConfirmCheck(parsed);
      }

      // (e) Fail-closed write confirmation gate
      if (policy.requireConfirmation) {
        if (!confirmWrite) {
          throw new Error(
            `Write tool "${params.tool}" requires confirmation, but no confirmWrite callback was supplied.`,
          );
        }
        const approved = await confirmWrite({ tool: params.tool, summary });
        if (!approved) {
          audit?.append({
            tool: params.tool,
            outcome: "blocked",
            detail: summary,
          });
          return {
            blocked: true,
            tool: params.tool,
            summary,
          };
        }
      }

      // (f) Execute on-chain write via client
      const rawResult = await params.action(client, parsed);
      const safeResult = jsonSafe(rawResult);
      audit?.append({ tool: params.tool, outcome: "ok", detail: summary });
      return safeResult;
    } catch (err) {
      const safeMessage = redactSecrets(
        err instanceof Error ? err.message : String(err),
      );
      audit?.append({ tool: params.tool, outcome: "error", detail: safeMessage });
      throw new Error(safeMessage);
    }
  }

  const configSchema = z.object({});
  const quoteSchema = z.object({
    amountUsdc: z.string().min(1).describe("USDC amount as decimal string, e.g. '25' or '1.5'"),
  });
  const listTasksSchema = z.object({
    limit: z.number().int().positive().optional().describe("Maximum number of tasks to return"),
  });
  const taskIdSchema = z.object({
    taskId: z.string().min(1).describe("On-chain task ID as integer string"),
  });
  const previewResolveSchema = z.object({
    taskId: z.string().min(1).describe("On-chain task ID as integer string"),
    workerShareBps: z.number().int().min(0).max(10000).describe("Worker share in basis points (0..10000)"),
  });
  const verifyResultSchema = z.object({
    taskId: z.string().min(1).describe("On-chain task ID as integer string"),
    result: z.string().describe("Candidate plaintext result or 0x+64hex hash to verify against on-chain resultHash"),
  });

  const postTaskSchema = z.object({
    amountUsdc: z.string().min(1).describe("Escrow amount in USDC decimal format, e.g. '25'"),
    inSeconds: z.number().int().positive().describe("Seconds from now until task deadline"),
    spec: z.string().min(1).describe("Task specification text (or bytes32 hex) committed on-chain via keccak256"),
    worker: z.string().min(1).optional().describe("Optional worker EVM address to immediately assign"),
  });
  const assignWorkerSchema = z.object({
    taskId: z.string().min(1).describe("On-chain task ID as integer string"),
    worker: z.string().min(1).describe("Worker EVM address (0x + 40 hex)"),
  });
  const submitSchema = z.object({
    taskId: z.string().min(1).describe("On-chain task ID as integer string"),
    result: z.string().min(1).describe("Deliverable text or bytes32 hex committed on-chain"),
  });
  const disputeSchema = z.object({
    taskId: z.string().min(1).describe("On-chain task ID as integer string"),
    reason: z.string().min(1).describe("Dispute reason text or bytes32 hex committed on-chain"),
  });
  const resolveSchema = z.object({
    taskId: z.string().min(1).describe("On-chain task ID as integer string"),
    workerShareBps: z.number().int().min(0).max(10000).describe("Worker payout share in basis points (0..10000)"),
  });

  const tools: SicTool[] = [
    {
      name: "sic_config",
      description: "Read SIC escrow contract configuration, protocol fee, caps, and pause state.",
      readOnly: true,
      inputSchema: configSchema,
      execute: (input) =>
        runRead({
          tool: "sic_config",
          schema: configSchema,
          rawInput: input,
          detail: () => "Read escrow config",
          action: async () => reader.readConfig(),
        }),
    },
    {
      name: "sic_quote",
      description: "Quote protocol fee and net worker payout for a given USDC task amount.",
      readOnly: true,
      inputSchema: quoteSchema,
      execute: (input) =>
        runRead<{ amountUsdc: string }>({
          tool: "sic_quote",
          schema: quoteSchema,
          rawInput: input,
          detail: (p) => `Quote fee for ${p.amountUsdc} USDC`,
          action: async (p) => {
            const amount = parseUsdcToBaseUnits(p.amountUsdc);
            if (amount <= 0n) {
              throw new Error("USDC amount must be greater than zero.");
            }
            const quote = await reader.quoteFee(amount);
            return {
              amountUsdc: formatBaseUnits(amount),
              amountBaseUnits: amount.toString(),
              feeUsdc: formatBaseUnits(quote.fee),
              feeBaseUnits: quote.fee.toString(),
              workerNetUsdc: formatBaseUnits(quote.workerNet),
              workerNetBaseUnits: quote.workerNet.toString(),
            };
          },
        }),
    },
    {
      name: "sic_list_tasks",
      description: "List tasks recorded on the SIC escrow contract.",
      readOnly: true,
      inputSchema: listTasksSchema,
      execute: (input) =>
        runRead<{ limit?: number }>({
          tool: "sic_list_tasks",
          schema: listTasksSchema,
          rawInput: input,
          detail: (p) => `List tasks (limit=${p.limit ?? "all"})`,
          action: async (p) => {
            const all = await reader.listTasks();
            const sliced = p.limit !== undefined ? all.slice(0, p.limit) : all;
            return {
              total: all.length,
              tasks: sliced.map((t) => ({
                ...(jsonSafe(t) as Record<string, unknown>),
                amountUsdc: formatBaseUnits(t.amount),
              })),
            };
          },
        }),
    },
    {
      name: "sic_read_task",
      description: "Read full on-chain details and status of a single SIC escrow task.",
      readOnly: true,
      inputSchema: taskIdSchema,
      execute: (input) =>
        runRead<{ taskId: string }>({
          tool: "sic_read_task",
          schema: taskIdSchema,
          rawInput: input,
          detail: (p) => `Read task #${p.taskId}`,
          action: async (p) => {
            const id = parseTaskId(p.taskId);
            const task = await reader.readTask(id);
            return {
              ...(jsonSafe(task) as Record<string, unknown>),
              amountUsdc: formatBaseUnits(task.amount),
            };
          },
        }),
    },
    {
      name: "sic_preview_release",
      description: "Preview worker net payout and protocol fee if a task is accepted or finalized.",
      readOnly: true,
      inputSchema: taskIdSchema,
      execute: (input) =>
        runRead<{ taskId: string }>({
          tool: "sic_preview_release",
          schema: taskIdSchema,
          rawInput: input,
          detail: (p) => `Preview release for task #${p.taskId}`,
          action: async (p) => {
            const id = parseTaskId(p.taskId);
            const res = await reader.previewRelease(id);
            return {
              taskId: id.toString(),
              workerNetUsdc: formatBaseUnits(res.workerNet),
              workerNetBaseUnits: res.workerNet.toString(),
              feeUsdc: formatBaseUnits(res.fee),
              feeBaseUnits: res.fee.toString(),
              posterRefundUsdc: formatBaseUnits(res.posterRefund),
              posterRefundBaseUnits: res.posterRefund.toString(),
            };
          },
        }),
    },
    {
      name: "sic_preview_resolve",
      description: "Preview worker payout, protocol fee, and poster refund for a dispute split.",
      readOnly: true,
      inputSchema: previewResolveSchema,
      execute: (input) =>
        runRead<{ taskId: string; workerShareBps: number }>({
          tool: "sic_preview_resolve",
          schema: previewResolveSchema,
          rawInput: input,
          detail: (p) =>
            `Preview dispute resolution for task #${p.taskId} at ${p.workerShareBps} bps`,
          action: async (p) => {
            const id = parseTaskId(p.taskId);
            const res = await reader.previewResolve(id, p.workerShareBps);
            return {
              taskId: id.toString(),
              workerShareBps: p.workerShareBps,
              workerGrossUsdc: formatBaseUnits(res.workerGross),
              workerGrossBaseUnits: res.workerGross.toString(),
              workerNetUsdc: formatBaseUnits(res.workerNet),
              workerNetBaseUnits: res.workerNet.toString(),
              feeUsdc: formatBaseUnits(res.fee),
              feeBaseUnits: res.fee.toString(),
              posterRefundUsdc: formatBaseUnits(res.posterRefund),
              posterRefundBaseUnits: res.posterRefund.toString(),
            };
          },
        }),
    },
    {
      name: "sic_verify_result",
      description: "Verify whether an off-chain deliverable matches the on-chain submitted resultHash.",
      readOnly: true,
      inputSchema: verifyResultSchema,
      execute: (input) =>
        runRead<{ taskId: string; result: string }>({
          tool: "sic_verify_result",
          schema: verifyResultSchema,
          rawInput: input,
          detail: (p) => `Verify result hash for task #${p.taskId}`,
          action: async (p) => {
            const id = parseTaskId(p.taskId);
            const task = await reader.readTask(id);
            const expectedHash = hashPayload(p.result);
            const matches =
              expectedHash.toLowerCase() === task.resultHash.toLowerCase();
            return {
              taskId: id.toString(),
              matches,
              expectedHash,
              onChainResultHash: task.resultHash,
              statusName: task.statusName,
            };
          },
        }),
    },
    {
      name: "sic_post_task",
      description: "Escrow USDC and post a new task (optionally pre-assigning a specific worker).",
      readOnly: false,
      inputSchema: postTaskSchema,
      execute: (input) =>
        runWrite<{
          amountUsdc: string;
          inSeconds: number;
          spec: string;
          worker?: string;
        }>({
          tool: "sic_post_task",
          schema: postTaskSchema,
          rawInput: input,
          summarize: (p) => {
            const amount = parseUsdcToBaseUnits(p.amountUsdc);
            if (amount <= 0n) {
              throw new Error("Task USDC amount must be greater than zero.");
            }
            const workerAddr = p.worker
              ? parseEvmAddress(p.worker, "worker")
              : undefined;
            return `Post task for ${formatBaseUnits(amount)} USDC (deadline +${p.inSeconds}s${workerAddr ? `, worker=${workerAddr}` : ""})`;
          },
          preConfirmCheck: (p) => {
            const amount = parseUsdcToBaseUnits(p.amountUsdc);
            const cap = policyMaxTaskBaseUnits(policy);
            if (amount > cap) {
              throw new Error(
                `Task amount ${formatBaseUnits(amount)} USDC exceeds policy maxTaskUsdc cap (${policy.maxTaskUsdc} USDC).`,
              );
            }
          },
          action: async (activeClient, p) => {
            const amount = parseUsdcToBaseUnits(p.amountUsdc);
            const deadline = BigInt(Math.floor(Date.now() / 1000) + p.inSeconds);
            const workerAddr = p.worker
              ? parseEvmAddress(p.worker, "worker")
              : undefined;
            const res = workerAddr
              ? await activeClient.postAndAssign(
                  amount,
                  deadline,
                  p.spec,
                  workerAddr,
                )
              : await activeClient.postTask(amount, deadline, p.spec);
            return {
              hash: res.hash,
              taskId:
                res.taskId !== undefined && res.taskId !== null
                  ? res.taskId.toString()
                  : null,
              amountUsdc: formatBaseUnits(amount),
              amountBaseUnits: amount.toString(),
              deadline: deadline.toString(),
              worker: workerAddr ?? null,
            };
          },
        }),
    },
    {
      name: "sic_assign_worker",
      description: "Assign a worker address to an Open task (poster only).",
      readOnly: false,
      inputSchema: assignWorkerSchema,
      execute: (input) =>
        runWrite<{ taskId: string; worker: string }>({
          tool: "sic_assign_worker",
          schema: assignWorkerSchema,
          rawInput: input,
          summarize: (p) => {
            const id = parseTaskId(p.taskId);
            const worker = parseEvmAddress(p.worker, "worker");
            return `Assign worker ${worker} to task #${id.toString()}`;
          },
          action: async (activeClient, p) => {
            const id = parseTaskId(p.taskId);
            const worker = parseEvmAddress(p.worker, "worker");
            const res = await activeClient.assignWorker(id, worker);
            return {
              taskId: id.toString(),
              worker,
              hash: res.hash,
            };
          },
        }),
    },
    {
      name: "sic_claim",
      description: "Claim an Open task as the executing worker.",
      readOnly: false,
      inputSchema: taskIdSchema,
      execute: (input) =>
        runWrite<{ taskId: string }>({
          tool: "sic_claim",
          schema: taskIdSchema,
          rawInput: input,
          summarize: (p) => `Claim task #${parseTaskId(p.taskId).toString()}`,
          action: async (activeClient, p) => {
            const id = parseTaskId(p.taskId);
            const res = await activeClient.claimTask(id);
            return {
              taskId: id.toString(),
              hash: res.hash,
            };
          },
        }),
    },
    {
      name: "sic_submit",
      description: "Submit a result hash for an Assigned task (assigned worker only).",
      readOnly: false,
      inputSchema: submitSchema,
      execute: (input) =>
        runWrite<{ taskId: string; result: string }>({
          tool: "sic_submit",
          schema: submitSchema,
          rawInput: input,
          summarize: (p) =>
            `Submit result (${hashPayload(p.result)}) for task #${parseTaskId(p.taskId).toString()}`,
          action: async (activeClient, p) => {
            const id = parseTaskId(p.taskId);
            const res = await activeClient.submitResult(id, p.result);
            return {
              taskId: id.toString(),
              resultHash: hashPayload(p.result),
              hash: res.hash,
            };
          },
        }),
    },
    {
      name: "sic_accept",
      description: "Accept a Submitted task and release USDC to the worker minus protocol fee (poster only).",
      readOnly: false,
      inputSchema: taskIdSchema,
      execute: (input) =>
        runWrite<{ taskId: string }>({
          tool: "sic_accept",
          schema: taskIdSchema,
          rawInput: input,
          summarize: (p) => `Accept task #${parseTaskId(p.taskId).toString()} and release funds`,
          action: async (activeClient, p) => {
            const id = parseTaskId(p.taskId);
            const res = await activeClient.acceptTask(id);
            return {
              taskId: id.toString(),
              hash: res.hash,
            };
          },
        }),
    },
    {
      name: "sic_finalize",
      description: "Finalize a Submitted task after the review window expires without dispute.",
      readOnly: false,
      inputSchema: taskIdSchema,
      execute: (input) =>
        runWrite<{ taskId: string }>({
          tool: "sic_finalize",
          schema: taskIdSchema,
          rawInput: input,
          summarize: (p) => `Finalize task #${parseTaskId(p.taskId).toString()} after review window`,
          action: async (activeClient, p) => {
            const id = parseTaskId(p.taskId);
            const res = await activeClient.finalizeTask(id);
            return {
              taskId: id.toString(),
              hash: res.hash,
            };
          },
        }),
    },
    {
      name: "sic_dispute",
      description: "Open a dispute on a Submitted task within the review window (poster or worker).",
      readOnly: false,
      inputSchema: disputeSchema,
      execute: (input) =>
        runWrite<{ taskId: string; reason: string }>({
          tool: "sic_dispute",
          schema: disputeSchema,
          rawInput: input,
          summarize: (p) =>
            `Dispute task #${parseTaskId(p.taskId).toString()} (reasonHash=${hashPayload(p.reason)})`,
          action: async (activeClient, p) => {
            const id = parseTaskId(p.taskId);
            const res = await activeClient.disputeTask(id, p.reason);
            return {
              taskId: id.toString(),
              reasonHash: hashPayload(p.reason),
              hash: res.hash,
            };
          },
        }),
    },
    {
      name: "sic_resolve",
      description: "Resolve a Disputed task by splitting funds according to workerShareBps (arbiter only).",
      readOnly: false,
      inputSchema: resolveSchema,
      execute: (input) =>
        runWrite<{ taskId: string; workerShareBps: number }>({
          tool: "sic_resolve",
          schema: resolveSchema,
          rawInput: input,
          summarize: (p) =>
            `Resolve dispute on task #${parseTaskId(p.taskId).toString()} with workerShareBps=${p.workerShareBps}`,
          action: async (activeClient, p) => {
            const id = parseTaskId(p.taskId);
            const res = await activeClient.resolveDispute(id, p.workerShareBps);
            return {
              taskId: id.toString(),
              workerShareBps: p.workerShareBps,
              hash: res.hash,
            };
          },
        }),
    },
    {
      name: "sic_refund",
      description: "Refund escrowed USDC to poster once deadline passes on an Open or Assigned task.",
      readOnly: false,
      inputSchema: taskIdSchema,
      execute: (input) =>
        runWrite<{ taskId: string }>({
          tool: "sic_refund",
          schema: taskIdSchema,
          rawInput: input,
          summarize: (p) => `Refund expired task #${parseTaskId(p.taskId).toString()}`,
          action: async (activeClient, p) => {
            const id = parseTaskId(p.taskId);
            const res = await activeClient.refundTask(id);
            return {
              taskId: id.toString(),
              hash: res.hash,
            };
          },
        }),
    },
    {
      name: "sic_cancel",
      description: "Cancel an Open unassigned task and return escrowed USDC to poster (poster only).",
      readOnly: false,
      inputSchema: taskIdSchema,
      execute: (input) =>
        runWrite<{ taskId: string }>({
          tool: "sic_cancel",
          schema: taskIdSchema,
          rawInput: input,
          summarize: (p) => `Cancel open task #${parseTaskId(p.taskId).toString()}`,
          action: async (activeClient, p) => {
            const id = parseTaskId(p.taskId);
            const res = await activeClient.cancelTask(id);
            return {
              taskId: id.toString(),
              hash: res.hash,
            };
          },
        }),
    },
  ];

  return tools;
}

export function toolByName(tools: readonly SicTool[], name: string): SicTool {
  const found = tools.find((t) => t.name === name);
  if (!found) {
    throw new Error(`Unknown SIC tool "${name}".`);
  }
  return found;
}

export function readOnlyTools(tools: readonly SicTool[]): SicTool[] {
  return tools.filter((t) => t.readOnly);
}

export function writeTools(tools: readonly SicTool[]): SicTool[] {
  return tools.filter((t) => !t.readOnly);
}
