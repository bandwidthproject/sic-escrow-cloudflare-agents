# Cloudflare Worker `McpAgent` Example

Minimal Cloudflare Worker + Durable Object (`McpAgent`) serving SIC USDC escrow tools over Streamable HTTP MCP at `/mcp`.

## Local & Deploy Quickstart

1. Build the parent library first:

```bash
cd ../..
npm install
npm run build
```

2. Install example dependencies and run locally with Wrangler:

```bash
cd examples/cloudflare-worker
npm install
npm run dev
```

3. Optional: add an isolated signer private key via Cloudflare Secrets (never put keys in `wrangler.toml`):

```bash
npx wrangler secret put SIC_PRIVATE_KEY
```

By default `SIC_ALLOW_WRITES="false"` and `SIC_REQUIRE_CONFIRMATION="true"`, so all write tools run in safe dry-run mode unless you explicitly opt in and supply a confirmation callback in `SicAgent.init()`.
