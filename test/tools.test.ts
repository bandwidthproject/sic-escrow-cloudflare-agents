import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { z } from "zod";
import {
  AuditLog,
  createSicTools,
  hashPayload,
  readOnlyTools,
  registerSicTools,
  toolByName,
  writeTools,
  type AuditEntry,
  type EscrowConfigLike,
  type McpServerLike,
  type McpToolResponse,
  type SicClientLike,
  type SicPolicy,
  type TaskViewLike,
} from "../src/index.js";

const POSTER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const WORKER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const ESCROW = "0x6a156bb17046cb941b79ac7691b242163f98a472";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const FEE_RECIP = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const ZERO_HASH = "0x" + "0".repeat(64);
const FAKE_TX_HASH = "0x" + "ab".repeat(32);

function makeFakeSic(chainId = 84532): {
  client: SicClientLike;
  calls: Array<{ method: string; args: unknown[] }>;
  tasks: Map<bigint, TaskViewLike>;
} {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const tasks = new Map<bigint, TaskViewLike>();

  tasks.set(1n, {
    id: 1n,
    poster: POSTER,
    worker: WORKER,
    amount: 25_000_000n,
    deadline: 9_999_999_999n,
    postedAt: 1_700_000_000n,
    submittedAt: 1_700_000_100n,
    feeBpsSnapshot: 50,
    status: 3,
    statusName: "Submitted",
    specHash: hashPayload("Write unit tests"),
    resultHash: hashPayload("all tests green"),
    disputeReasonHash: ZERO_HASH,
  });

  let nextId = 2n;

  const client: SicClientLike = {
    chainId,
    escrow: ESCROW,
    usdc: USDC,
    async readConfig(): Promise<EscrowConfigLike> {
      calls.push({ method: "readConfig", args: [] });
      return {
        chainId,
        usdc: USDC,
        escrow: ESCROW,
        feeRecipient: FEE_RECIP,
        arbiter: FEE_RECIP,
        feeBps: 50,
        maxFeeBps: 99,
        reviewWindow: 3600n,
        newTasksPaused: false,
        nextTaskId: nextId,
        totalEscrowed: 25_000_000n,
        version: "0.1.0",
        maxTaskAmount: 100_000_000n,
        maxTotalEscrowed: 1_000_000_000n,
        mainnetEnabled: chainId === 8453,
      };
    },
    async readTask(taskId: bigint): Promise<TaskViewLike> {
      calls.push({ method: "readTask", args: [taskId] });
      const found = tasks.get(taskId);
      if (!found) {
        throw new Error(`Task ${taskId.toString()} not found`);
      }
      return found;
    },
    async listTasks(): Promise<TaskViewLike[]> {
      calls.push({ method: "listTasks", args: [] });
      return Array.from(tasks.values());
    },
    async quoteFee(amount: bigint) {
      calls.push({ method: "quoteFee", args: [amount] });
      const fee = (amount * 50n) / 10_000n;
      return { fee, workerNet: amount - fee };
    },
    async previewRelease(taskId: bigint) {
      calls.push({ method: "previewRelease", args: [taskId] });
      const t = await this.readTask(taskId);
      const fee = (t.amount * BigInt(t.feeBpsSnapshot)) / 10_000n;
      return { workerNet: t.amount - fee, fee, posterRefund: 0n };
    },
    async previewResolve(taskId: bigint, workerShareBps: number) {
      calls.push({ method: "previewResolve", args: [taskId, workerShareBps] });
      const t = await this.readTask(taskId);
      const workerGross = (t.amount * BigInt(workerShareBps)) / 10_000n;
      const fee = (workerGross * BigInt(t.feeBpsSnapshot)) / 10_000n;
      return {
        workerGross,
        workerNet: workerGross - fee,
        fee,
        posterRefund: t.amount - workerGross,
      };
    },
    async postTask(amount: bigint, deadline: bigint, spec: string) {
      calls.push({ method: "postTask", args: [amount, deadline, spec] });
      const id = nextId++;
      return { hash: FAKE_TX_HASH, taskId: id };
    },
    async postAndAssign(
      amount: bigint,
      deadline: bigint,
      spec: string,
      worker: `0x${string}`,
    ) {
      calls.push({
        method: "postAndAssign",
        args: [amount, deadline, spec, worker],
      });
      const id = nextId++;
      return { hash: FAKE_TX_HASH, taskId: id };
    },
    async claimTask(taskId: bigint) {
      calls.push({ method: "claimTask", args: [taskId] });
      return { hash: FAKE_TX_HASH };
    },
    async assignWorker(taskId: bigint, worker: `0x${string}`) {
      calls.push({ method: "assignWorker", args: [taskId, worker] });
      return { hash: FAKE_TX_HASH };
    },
    async submitResult(taskId: bigint, result: string) {
      calls.push({ method: "submitResult", args: [taskId, result] });
      return { hash: FAKE_TX_HASH };
    },
    async acceptTask(taskId: bigint) {
      calls.push({ method: "acceptTask", args: [taskId] });
      return { hash: FAKE_TX_HASH };
    },
    async disputeTask(taskId: bigint, reason: string) {
      calls.push({ method: "disputeTask", args: [taskId, reason] });
      return { hash: FAKE_TX_HASH };
    },
    async resolveDispute(taskId: bigint, workerShareBps: number) {
      calls.push({
        method: "resolveDispute",
        args: [taskId, workerShareBps],
      });
      return { hash: FAKE_TX_HASH };
    },
    async refundTask(taskId: bigint) {
      calls.push({ method: "refundTask", args: [taskId] });
      return { hash: FAKE_TX_HASH };
    },
    async cancelTask(taskId: bigint) {
      calls.push({ method: "cancelTask", args: [taskId] });
      return { hash: FAKE_TX_HASH };
    },
    async finalizeTask(taskId: bigint) {
      calls.push({ method: "finalizeTask", args: [taskId] });
      return { hash: FAKE_TX_HASH };
    },
  };

  return { client, calls, tasks };
}

describe("createSicTools write gating & read execution", () => {
  const safePolicy: SicPolicy = {
    allowWrites: false,
    allowMainnet: false,
    maxTaskUsdc: 10,
    requireConfirmation: true,
  };

  it("exposes 7 read-only tools and 10 write tools", () => {
    const { client } = makeFakeSic();
    const tools = createSicTools({ reader: client, policy: safePolicy });
    assert.equal(readOnlyTools(tools).length, 7);
    assert.equal(writeTools(tools).length, 10);
    assert.equal(tools.length, 17);
  });

  it("executes read-only tools without any signer client and formats JSON-safe outputs", async () => {
    const { client } = makeFakeSic(8453);
    const tools = createSicTools({ reader: client, policy: safePolicy });

    const cfg = (await toolByName(tools, "sic_config").execute()) as Record<
      string,
      unknown
    >;
    assert.equal(cfg.reviewWindow, "3600");
    assert.equal(cfg.feeBps, 50);

    const quote = (await toolByName(tools, "sic_quote").execute({
      amountUsdc: "25",
    })) as Record<string, string>;
    assert.equal(quote.amountUsdc, "25");
    assert.equal(quote.amountBaseUnits, "25000000");
    assert.equal(quote.feeUsdc, "0.125");
    assert.equal(quote.feeBaseUnits, "125000");
    assert.equal(quote.workerNetUsdc, "24.875");
    assert.equal(quote.workerNetBaseUnits, "24875000");

    const verifyMatch = (await toolByName(tools, "sic_verify_result").execute({
      taskId: "1",
      result: "all tests green",
    })) as { matches: boolean; statusName: string };
    assert.equal(verifyMatch.matches, true);
    assert.equal(verifyMatch.statusName, "Submitted");

    const verifyMismatch = (await toolByName(
      tools,
      "sic_verify_result",
    ).execute({
      taskId: "1",
      result: "different text",
    })) as { matches: boolean };
    assert.equal(verifyMismatch.matches, false);

    const releasePreview = (await toolByName(
      tools,
      "sic_preview_release",
    ).execute({ taskId: "1" })) as { workerNetUsdc: string; feeUsdc: string };
    assert.equal(releasePreview.workerNetUsdc, "24.875");
    assert.equal(releasePreview.feeUsdc, "0.125");

    const resolvePreview = (await toolByName(
      tools,
      "sic_preview_resolve",
    ).execute({ taskId: "1", workerShareBps: 5000 })) as {
      workerGrossUsdc: string;
      posterRefundUsdc: string;
    };
    assert.equal(resolvePreview.workerGrossUsdc, "12.5");
    assert.equal(resolvePreview.posterRefundUsdc, "12.5");
  });

  it("returns dryRun without calling client when allowWrites is false", async () => {
    const { client, calls } = makeFakeSic();
    const audit = new AuditLog();
    const tools = createSicTools({
      reader: client,
      client,
      policy: safePolicy,
      audit,
    });

    const res = (await toolByName(tools, "sic_post_task").execute({
      amountUsdc: "5",
      inSeconds: 600,
      spec: "Dry run check",
    })) as { dryRun: boolean; tool: string };

    assert.equal(res.dryRun, true);
    assert.equal(res.tool, "sic_post_task");
    assert.equal(calls.length, 0);
    assert.equal(audit.entries[0]?.outcome, "dry-run");
  });

  it("throws when allowWrites is true but no client is supplied", async () => {
    const { client } = makeFakeSic();
    const tools = createSicTools({
      reader: client,
      policy: { ...safePolicy, allowWrites: true },
      confirmWrite: () => true,
    });

    await assert.rejects(
      () =>
        toolByName(tools, "sic_claim").execute({
          taskId: "1",
        }),
      /no signer client/i,
    );
  });

  it("throws fail-closed when requireConfirmation is true and confirmWrite is omitted", async () => {
    const { client, calls } = makeFakeSic();
    const tools = createSicTools({
      reader: client,
      client,
      policy: { ...safePolicy, allowWrites: true, requireConfirmation: true },
    });

    await assert.rejects(
      () =>
        toolByName(tools, "sic_claim").execute({
          taskId: "1",
        }),
      /confirmWrite/i,
    );
    assert.equal(calls.length, 0);
  });

  it("returns blocked without calling client when confirmWrite returns false", async () => {
    const { client, calls } = makeFakeSic();
    const audit = new AuditLog();
    const tools = createSicTools({
      reader: client,
      client,
      policy: { ...safePolicy, allowWrites: true, requireConfirmation: true },
      confirmWrite: async () => false,
      audit,
    });

    const res = (await toolByName(tools, "sic_accept").execute({
      taskId: "1",
    })) as { blocked: boolean; tool: string };

    assert.equal(res.blocked, true);
    assert.equal(res.tool, "sic_accept");
    assert.equal(calls.length, 0);
    assert.equal(audit.entries[0]?.outcome, "blocked");
  });

  it("enforces maxTaskUsdc cap BEFORE calling confirmWrite or client", async () => {
    const { client, calls } = makeFakeSic();
    let confirmCalled = false;
    const tools = createSicTools({
      reader: client,
      client,
      policy: {
        allowWrites: true,
        allowMainnet: false,
        maxTaskUsdc: 5,
        requireConfirmation: true,
      },
      confirmWrite: () => {
        confirmCalled = true;
        return true;
      },
    });

    await assert.rejects(
      () =>
        toolByName(tools, "sic_post_task").execute({
          amountUsdc: "5.01",
          inSeconds: 600,
          spec: "Over cap task",
        }),
      /exceeds policy maxTaskUsdc cap/i,
    );
    assert.equal(confirmCalled, false);
    assert.equal(calls.length, 0);
  });

  it("blocks Base mainnet (8453) writes unless allowMainnet is true", async () => {
    const { client, calls } = makeFakeSic(8453);
    const blockedTools = createSicTools({
      reader: client,
      client,
      policy: {
        allowWrites: true,
        allowMainnet: false,
        maxTaskUsdc: 10,
        requireConfirmation: false,
      },
    });

    await assert.rejects(
      () => toolByName(blockedTools, "sic_claim").execute({ taskId: "1" }),
      /mainnet/i,
    );
    assert.equal(calls.length, 0);

    const allowedTools = createSicTools({
      reader: client,
      client,
      policy: {
        allowWrites: true,
        allowMainnet: true,
        maxTaskUsdc: 10,
        requireConfirmation: false,
      },
    });
    const ok = (await toolByName(allowedTools, "sic_claim").execute({
      taskId: "1",
    })) as { hash: string };
    assert.equal(ok.hash, FAKE_TX_HASH);
    assert.equal(calls.length, 1);
  });

  it("executes post and lifecycle writes when confirmed and returns taskId + hash", async () => {
    const { client, calls } = makeFakeSic(31337);
    const audit = new AuditLog();
    const tools = createSicTools({
      reader: client,
      client,
      policy: {
        allowWrites: true,
        allowMainnet: false,
        maxTaskUsdc: 50,
        requireConfirmation: true,
      },
      confirmWrite: () => true,
      audit,
    });

    const openPost = (await toolByName(tools, "sic_post_task").execute({
      amountUsdc: "12.5",
      inSeconds: 1800,
      spec: "Open task",
    })) as { taskId: string; hash: string; amountUsdc: string };
    assert.equal(openPost.taskId, "2");
    assert.equal(openPost.hash, FAKE_TX_HASH);
    assert.equal(openPost.amountUsdc, "12.5");

    const assignedPost = (await toolByName(tools, "sic_post_task").execute({
      amountUsdc: "10",
      inSeconds: 1800,
      spec: "Assigned task",
      worker: WORKER,
    })) as { taskId: string; worker: string };
    assert.equal(assignedPost.taskId, "3");
    assert.equal(assignedPost.worker, WORKER);

    await toolByName(tools, "sic_assign_worker").execute({
      taskId: "2",
      worker: WORKER,
    });
    await toolByName(tools, "sic_submit").execute({
      taskId: "2",
      result: "done",
    });
    await toolByName(tools, "sic_finalize").execute({ taskId: "2" });
    await toolByName(tools, "sic_dispute").execute({
      taskId: "3",
      reason: "incomplete",
    });
    await toolByName(tools, "sic_resolve").execute({
      taskId: "3",
      workerShareBps: 6000,
    });
    await toolByName(tools, "sic_refund").execute({ taskId: "2" });
    await toolByName(tools, "sic_cancel").execute({ taskId: "2" });

    assert.equal(calls.length, 9);
    assert.equal(audit.verify(), true);
  });

  it("redacts 64-hex secrets from error messages and audit logs", async () => {
    const { client } = makeFakeSic(31337);
    const leakedKey =
      "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
    client.claimTask = async () => {
      throw new Error(`RPC failure signing with ${leakedKey}`);
    };

    const audit = new AuditLog();
    const tools = createSicTools({
      reader: client,
      client,
      policy: {
        allowWrites: true,
        allowMainnet: false,
        maxTaskUsdc: 10,
        requireConfirmation: false,
      },
      audit,
    });

    await assert.rejects(
      () => toolByName(tools, "sic_claim").execute({ taskId: "1" }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.ok(!err.message.includes(leakedKey));
        assert.ok(err.message.includes("[redacted]"));
        return true;
      },
    );
    assert.ok(!audit.entries[0]!.detail.includes(leakedKey));
    assert.ok(audit.entries[0]!.detail.includes("[redacted]"));
  });
});

describe("AuditLog hash chain & tamper detection", () => {
  it("verifies intact hash chain and detects tampering", () => {
    const sinkCaptured: AuditEntry[] = [];
    const log = new AuditLog((entry) => sinkCaptured.push(entry));

    log.append({ tool: "sic_config", outcome: "ok", detail: "Read config" });
    log.append({
      tool: "sic_post_task",
      outcome: "dry-run",
      detail: "Post 5 USDC",
    });
    log.append({
      tool: "sic_accept",
      outcome: "blocked",
      detail: "Operator declined",
    });

    assert.equal(log.size, 3);
    assert.equal(sinkCaptured.length, 3);
    assert.equal(log.verify(), true);

    // Tamper with a copied chain's middle entry detail
    const tamperedDetail = log.entries.map((e) => ({ ...e }));
    tamperedDetail[1]!.detail = "Post 99 USDC";
    assert.equal(AuditLog.verifyEntries(tamperedDetail), false);

    // Tamper with sequence ordering
    const tamperedSeq = log.entries.map((e) => ({ ...e }));
    tamperedSeq[2]!.seq = 99;
    assert.equal(AuditLog.verifyEntries(tamperedSeq), false);
  });
});

describe("registerSicTools Cloudflare MCP adapter", () => {
  it("registers all tools on an MCP server and wraps outputs and redacted errors", async () => {
    const { client } = makeFakeSic(84532);
    const leakedKey =
      "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
    client.refundTask = async () => {
      throw new Error(`Upstream failure with ${leakedKey}`);
    };

    const tools = createSicTools({
      reader: client,
      client,
      policy: {
        allowWrites: true,
        allowMainnet: false,
        maxTaskUsdc: 10,
        requireConfirmation: false,
      },
    });

    const registered = new Map<
      string,
      {
        description: string;
        shape: Record<string, z.ZodTypeAny>;
        handler: (args: any) => Promise<McpToolResponse>;
      }
    >();

    const fakeServer: McpServerLike = {
      tool(name, description, paramsSchema, handler) {
        registered.set(name, { description, shape: paramsSchema, handler });
      },
    };

    registerSicTools(fakeServer, tools);
    assert.equal(registered.size, tools.length);
    assert.ok(registered.has("sic_quote"));
    assert.ok(registered.has("sic_post_task"));
    assert.ok(registered.has("sic_verify_result"));

    const quoteRes = await registered
      .get("sic_quote")!
      .handler({ amountUsdc: "10" });
    assert.equal(quoteRes.isError, undefined);
    const parsedQuote = JSON.parse(quoteRes.content[0]!.text) as {
      feeUsdc: string;
      workerNetUsdc: string;
    };
    assert.equal(parsedQuote.feeUsdc, "0.05");
    assert.equal(parsedQuote.workerNetUsdc, "9.95");

    const errRes = await registered
      .get("sic_refund")!
      .handler({ taskId: "1" });
    assert.equal(errRes.isError, true);
    assert.ok(!errRes.content[0]!.text.includes(leakedKey));
    assert.ok(errRes.content[0]!.text.includes("[redacted]"));
  });
});
