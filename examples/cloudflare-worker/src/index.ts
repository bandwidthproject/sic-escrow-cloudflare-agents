import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpAgent } from "agents/mcp";
import {
  createSicAgentToolsFromEnv,
  registerSicTools,
} from "sic-escrow-cloudflare-agents";

export interface Env {
  MCP_OBJECT: unknown;
  SIC_RPC_URL?: string;
  SIC_ESCROW_ADDRESS?: string;
  SIC_USDC_ADDRESS?: string;
  SIC_ALLOW_WRITES?: string;
  SIC_MAINNET?: string;
  SIC_MAX_TASK_USDC?: string;
  SIC_REQUIRE_CONFIRMATION?: string;
  SIC_PRIVATE_KEY?: string;
}

export class SicAgent extends McpAgent<Env> {
  server = new McpServer({
    name: "sic-escrow-cloudflare-agents",
    version: "0.1.0",
  });

  async init(): Promise<void> {
    const { tools } = await createSicAgentToolsFromEnv(
      this.env as unknown as Record<string, string | undefined>,
    );
    registerSicTools(this.server as any, tools);
  }
}

export default {
  fetch(request: Request, env: Env, ctx: unknown): Promise<Response> {
    return SicAgent.serve("/mcp").fetch(request, env, ctx as any);
  },
};
