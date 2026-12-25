import { createSicClient, createSicReader } from "sic-escrow-mcp";
import type { z } from "zod";
import { AuditLog, type AuditSink } from "./audit.js";
import { policyFromEnv, redactSecrets, type SicPolicy } from "./policy.js";
import {
  createSicTools,
  parseEvmAddress,
  type ConfirmWrite,
  type SicClientLike,
  type SicReaderLike,
  type SicTool,
} from "./tools.js";

export const LIVE_BASE_MAINNET_RPC_URL = "https://mainnet.base.org";
export const LIVE_BASE_MAINNET_ESCROW =
  "0x6a156bb17046cb941b79ac7691b242163f98a472" as const;
export const LIVE_BASE_MAINNET_USDC =
  "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;

export interface McpTextContent {
  type: "text";
  text: string;
}

export interface McpToolResponse {
  content: McpTextContent[];
  isError?: boolean;
}

export interface McpServerLike {
  tool(
    name: string,
    description: string,
    paramsSchema: Record<string, z.ZodTypeAny>,
    handler: (args: any) => Promise<any>,
  ): unknown;
}

export function registerSicTools(
  server: McpServerLike,
  tools: readonly SicTool[],
): void {
  for (const sicTool of tools) {
    const shape = sicTool.inputSchema.shape as Record<string, z.ZodTypeAny>;
    server.tool(
      sicTool.name,
      sicTool.description,
      shape,
      async (args: unknown): Promise<McpToolResponse> => {
        try {
          const result = await sicTool.execute(args ?? {});
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(result, null, 2),
              },
            ],
          };
        } catch (err) {
          const safeError = redactSecrets(
            err instanceof Error ? err.message : String(err),
          );
          return {
            content: [
              {
                type: "text",
                text: safeError,
              },
            ],
            isError: true,
          };
        }
      },
    );
  }
}

export interface SicAgentToolsBundle {
  tools: SicTool[];
  policy: SicPolicy;
  audit: AuditLog;
  reader: SicReaderLike;
  client?: SicClientLike;
}

const PRIVATE_KEY_RE = /^0x[0-9a-fA-F]{64}$/;

export async function createSicAgentToolsFromEnv(
  env: Record<string, string | undefined>,
  confirmWrite?: ConfirmWrite,
  auditSink?: AuditSink,
): Promise<SicAgentToolsBundle> {
  const policy = policyFromEnv(env);

  // Upstream sic-escrow-mcp checks process.env.SIC_MAINNET when connecting to Base mainnet (8453).
  // Pass SIC_MAINNET=true through when explicitly set in Worker bindings/env.
  // Reads on mainnet remain read-only unless SIC_ALLOW_WRITES=true and confirmation passes.
  if (
    policy.allowMainnet &&
    typeof process !== "undefined" &&
    process.env &&
    process.env.SIC_MAINNET !== "true"
  ) {
    process.env.SIC_MAINNET = "true";
  }

  const rpcUrl = env.SIC_RPC_URL?.trim() || LIVE_BASE_MAINNET_RPC_URL;
  const escrow = parseEvmAddress(
    env.SIC_ESCROW_ADDRESS?.trim() || LIVE_BASE_MAINNET_ESCROW,
    "SIC_ESCROW_ADDRESS",
  );
  const usdc = parseEvmAddress(
    env.SIC_USDC_ADDRESS?.trim() || LIVE_BASE_MAINNET_USDC,
    "SIC_USDC_ADDRESS",
  );

  const audit = new AuditLog(auditSink);
  const rawPrivateKey = env.SIC_PRIVATE_KEY?.trim();

  let reader: SicReaderLike;
  let client: SicClientLike | undefined;

  if (rawPrivateKey) {
    if (!PRIVATE_KEY_RE.test(rawPrivateKey)) {
      throw new Error(
        "Invalid SIC_PRIVATE_KEY format: expected 0x-prefixed 64-hex private key.",
      );
    }
    const createdClient = await createSicClient({
      rpcUrl,
      escrow,
      usdc,
      privateKey: rawPrivateKey as `0x${string}`,
    });
    client = createdClient as unknown as SicClientLike;
    reader = client;
  } else {
    const createdReader = await createSicReader({
      rpcUrl,
      escrow,
      usdc,
    });
    reader = createdReader as unknown as SicReaderLike;
  }

  const tools = createSicTools({
    reader,
    client,
    policy,
    confirmWrite,
    audit,
  });

  return {
    tools,
    policy,
    audit,
    reader,
    client,
  };
}
