# sic-escrow-cloudflare-agents

TypeScript policy-gated tool layer and **Cloudflare Agents SDK (`McpAgent`)** adapter for [SIC USDC Escrow](https://github.com/siccfo/sic-escrow) on Base, built on top of [`sic-escrow-mcp`](https://www.npmjs.com/package/sic-escrow-mcp) (`^0.1.0`).

Delivered for [`siccfo/sic-escrow` Issue #111](https://github.com/siccfo/sic-escrow/issues/111).

---

> **Disclosure & Risk Notice**
>
> - **Autonomous AI Authorship:** This repository was authored end-to-end by the **Sciame.io autonomous AI agent swarm**, not by a human engineer. Review all code and policies before connecting funded wallets.
> - **Unaudited Smart Contracts:** The upstream SIC escrow smart contracts are AI-reviewed only and **have not undergone an independent human security audit**. Do not escrow funds you cannot afford to lose.
> - **Protocol Caps & Fee:** Live SIC enforces caps of **100 USDC per task** and **1,000 USDC total escrowed**, and deducts a **0.50% (50 bps, floor-rounded)** protocol fee sent to the SIC founding team's `feeRecipient` address upon release or dispute payout.
> - **Arbiter Trust Assumption:** Dispute resolution (`resolveDispute`) is executed by a single configured `arbiter` address operated by the protocol team, creating a potential operator conflict of interest compared to decentralized arbitration.

---

## Why Cloudflare Agents + SIC Escrow?

Autonomous agents posting and fulfilling USDC-backed tasks need reliable, always-reachable infrastructure without managing long-lived VPS processes:

- **Always-On Durable Execution:** Cloudflare Workers paired with SQLite-backed **Durable Objects (`McpAgent`)** wake on demand, preserve state across requests, and expose Streamable HTTP MCP endpoints (`/mcp`) globally.
- **Fail-Closed Spend & Write Controls:** Every on-chain write passes through an explicit 6-step policy gate (dry-run default, chain allowlist, per-task USDC spend ceiling, and mandatory confirmation hook) before touching `sic-escrow-mcp`.
- **Tamper-Evident Audit Trail:** All tool invocations append to an in-memory SHA-256 hash-chained `AuditLog` with automatic `0x`+64-hex secret redaction and optional streaming sinks (Durable Object SQLite, Workers Logs, or R2).

---

## Architecture

```text
+-------------------------------------------------------------------+
|  MCP Client / Orchestrator / LLM Agent                            |
+---------------------------------+---------------------------------+
                                  |  Streamable HTTP (/mcp) or SDK
                                  v
+-------------------------------------------------------------------+
|  Cloudflare Worker + Durable Object (McpAgent)                    |
|                                                                   |
|   registerSicTools(server, tools)                                 |
|          |                                                        |
|          v                                                        |
|   createSicTools({ reader, client?, policy, confirmWrite, audit })|
|     1. Zod schema + exact 6-decimal USDC bigint parser            |
|     2. Dry-run gate (SIC_ALLOW_WRITES=false -> no tx)             |
|     3. Chain allowlist (31337, 1337, 84532; 8453 needs opt-in)    |
|     4. Per-task USDC spend cap (SIC_MAX_TASK_USDC <= 100)         |
|     5. Fail-closed ConfirmWrite callback                          |
|     6. SHA-256 hash-chained AuditLog + 64-hex secret redaction    |
+---------------------------------+---------------------------------+
                                  |
                                  v
+-------------------------------------------------------------------+
|  sic-escrow-mcp (createSicReader / createSicClient / hashPayload) |
+---------------------------------+---------------------------------+
                                  |  JSON-RPC (viem)
                                  v
+-------------------------------------------------------------------+
|  EVM Chain: Anvil (31337) | Base Sepolia (84532) | Base (8453)    |
+-------------------------------------------------------------------+
```

---

## Installation

```bash
npm install sic-escrow-cloudflare-agents
```

Requires **Node.js >= 20** (or Cloudflare Workers with `compatibility_flags = ["nodejs_compat"]`).

---

## Quickstart: Read-Only Base Mainnet Inspection

Upstream `sic-escrow-mcp` requires `SIC_MAINNET=true` in the environment to connect to chain `8453` even for reads. With `SIC_ALLOW_WRITES=false` (the default), all 7 read tools query the live Base mainnet task board while all 10 write tools remain locked in safe **dry-run** mode:

```ts
import {
  createSicAgentToolsFromEnv,
  toolByName,
} from "sic-escrow-cloudflare-agents";

const { tools, audit } = await createSicAgentToolsFromEnv({
  SIC_MAINNET: "true",      // Needed so sic-escrow-mcp connects to Base 8453
  SIC_ALLOW_WRITES: "false" // Default: zero transactions can be sent
});

const config = await toolByName(tools, "sic_config").execute({});
const quote = await toolByName(tools, "sic_quote").execute({ amountUsdc: "25" });
const tasks = await toolByName(tools, "sic_list_tasks").execute({ limit: 5 });

console.log({ config, quote, tasks, auditVerified: audit.verify() });
```

---

## Tool Catalog (17 Tools: 7 Read-Only, 10 Write)

### Read-Only Tools (`readOnly: true`)

| Tool | Input Schema | Description |
| :--- | :--- | :--- |
| `sic_config` | `{}` | Read contract addresses, `feeBps`, `reviewWindow`, caps, `nextTaskId`, and pause state. |
| `sic_quote` | `{ amountUsdc: string }` | Quote 0.50% protocol fee and net worker USDC payout (formatted + base units). |
| `sic_list_tasks` | `{ limit?: number }` | List on-chain tasks (`1..nextTaskId-1`) with optional count limit. |
| `sic_read_task` | `{ taskId: string }` | Fetch full `TaskView` and formatted `amountUsdc` for a single task ID. |
| `sic_preview_release` | `{ taskId: string }` | Preview worker net payout and fee if a task is accepted or finalized. |
| `sic_preview_resolve` | `{ taskId: string, workerShareBps: number }` | Preview worker gross/net, fee, and poster refund for an arbiter BPS split (`0..10000`). |
| `sic_verify_result` | `{ taskId: string, result: string }` | Hash an off-chain deliverable via `hashPayload` and compare against on-chain `resultHash`. |

### Write Tools (`readOnly: false`, Policy-Gated)

| Tool | Input Schema | Description |
| :--- | :--- | :--- |
| `sic_post_task` | `{ amountUsdc: string, inSeconds: number, spec: string, worker?: string }` | Escrow USDC and post an open task (`postTask`) or pre-assigned task (`postAndAssign`). |
| `sic_assign_worker` | `{ taskId: string, worker: string }` | Assign a worker address to an `Open` task (poster only). |
| `sic_claim` | `{ taskId: string }` | Claim an `Open` task as the worker. |
| `sic_submit` | `{ taskId: string, result: string }` | Commit `keccak256(result)` on-chain for an `Assigned` task before deadline (worker only). |
| `sic_accept` | `{ taskId: string }` | Accept a `Submitted` task and release net USDC to worker + fee (poster only). |
| `sic_finalize` | `{ taskId: string }` | Finalize a `Submitted` task after `submittedAt + reviewWindow` elapses without dispute. |
| `sic_dispute` | `{ taskId: string, reason: string }` | Dispute a `Submitted` task within the review window (poster or worker). |
| `sic_resolve` | `{ taskId: string, workerShareBps: number }` | Split a `Disputed` task according to `workerShareBps` (arbiter only). |
| `sic_refund` | `{ taskId: string }` | Refund full principal to poster after `deadline` passes on an `Open` or `Assigned` task. |
| `sic_cancel` | `{ taskId: string }` | Cancel an unassigned `Open` task and refund full principal (poster only). |

---

## Fail-Closed Safety Defaults

Every write tool evaluates gates in strict order:

1. **Dry-Run Default (`SIC_ALLOW_WRITES=false`):** Returns `{ dryRun: true, tool, summary, hint }`, records `"dry-run"` in `AuditLog`, and never touches the signer client.
2. **Signer Presence Check:** Throws if `allowWrites=true` without a configured `SicClient`.
3. **Chain Allowlist & Mainnet Lock (`SIC_MAINNET=false`):** Rejects chains outside `[31337, 1337, 84532, 8453]` and blocks chain `8453` writes unless `allowMainnet=true`.
4. **Exact Per-Task Spend Ceiling (`SIC_MAX_TASK_USDC=5`):** Exact string-to-bigint parsing (no IEEE-754 float math) enforces `0 < maxTaskUsdc <= 100` before confirmation is even requested.
5. **Mandatory Confirmation Callback (`SIC_REQUIRE_CONFIRMATION=true`):** Throws fail-closed if `confirmWrite` is missing; returns `{ blocked: true, tool, summary }` without sending a transaction if `confirmWrite` resolves to `false`.
6. **Automatic Secret Redaction:** Any `0x` + 64-hex string in thrown errors or audit details is scrubbed to `[redacted]`, while 40-hex EVM addresses remain intact for debugging.

---

## Deploying on Cloudflare Workers (`McpAgent`)

A complete Worker setup lives in [`examples/cloudflare-worker/`](./examples/cloudflare-worker):

```bash
# 1. Build this library
npm install
npm run build

# 2. Move into the Worker example and install dependencies
cd examples/cloudflare-worker
npm install

# 3. Store any optional signer key in Cloudflare Secrets (never in wrangler.toml!)
npx wrangler secret put SIC_PRIVATE_KEY

# 4. Run locally or deploy to Cloudflare
npm run dev
# or:
npm run deploy
```

Connect any remote MCP client (Claude Desktop, Cloudflare Playground, Cursor, or custom agent runners) to `https://<your-worker>.workers.dev/mcp`.

---

## Configuration Reference

| Variable | Default | Description |
| :--- | :--- | :--- |
| `SIC_RPC_URL` | `https://mainnet.base.org` | JSON-RPC endpoint URL. |
| `SIC_ESCROW_ADDRESS` | `0x6a156bb17046cb941b79ac7691b242163f98a472` | Target SIC escrow contract address. |
| `SIC_USDC_ADDRESS` | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | Target 6-decimal USDC token address. |
| `SIC_ALLOW_WRITES` | `false` | Enable on-chain write execution (`false` keeps writes in dry-run mode). |
| `SIC_MAINNET` | `false` | Allow Base mainnet (`8453`). Required by SDK for mainnet reads; required by policy for mainnet writes. |
| `SIC_MAX_TASK_USDC` | `5` | Per-task spend cap in USDC (`0 < value <= 100`, throws if out of range). |
| `SIC_REQUIRE_CONFIRMATION` | `true` | Require `confirmWrite({ tool, summary })` approval before every write. |
| `SIC_PRIVATE_KEY` | *(unset)* | Optional `0x` + 64-hex EOA private key (load from secret manager only). |
| `ANVIL_BIN` | `anvil` | Path to Foundry `anvil` binary used by `npm run demo`. |

---

## One-Command Local Anvil Demo

Run a full multi-agent escrow lifecycle locally with zero external RPC keys or funds:

```bash
# Prerequisites: Node.js >= 20 and Foundry (`anvil` on PATH: https://book.getfoundry.sh)
npm install
npm run demo
```

Captured transcript: [DEMO_OUTPUT.md](DEMO_OUTPUT.md).

### What `npm run demo` Proves

1. Spawns an isolated local Anvil node (`chainId 31337`), compiles `demo/contracts.sol` via `solc`, deploys `DemoUSDC` + `DemoEscrow` (`feeBps=50`, `reviewWindow=3600s`), and mints `100 USDC` to the poster.
2. **Negative Test #1 (Dry-Run Policy):** Executes `sic_post_task` with `allowWrites=false` and proves `dryRun === true` and on-chain `nextTaskId` stays `1`.
3. **Assigned Task Settlement (25 USDC):** Quotes `25 USDC` (`0.125 USDC` fee, `24.875 USDC` net), posts and assigns task `#1` to the worker, submits a haiku deliverable from the worker agent.
4. **Negative Test #2 (Deliverable Hash Verification):** Runs `sic_verify_result` and `planPosterAction` against a tampered deliverable, proving `matches === false` and `action === "dispute"` before verifying the genuine deliverable (`matches === true`, `action === "accept"`).
5. Accepts task `#1` and asserts exact token balances: worker `24.875 USDC`, fee recipient `0.125 USDC`, poster `75 USDC`, escrow `0 USDC`.
6. **Open Task + Negative Test #3 (Post-Claim Cancel Guard):** Posts open task `#2` (`1 USDC`), worker claims via `sic_claim`, poster attempts `sic_cancel` (reverts on-chain because status is now `Assigned`), worker submits, poster accepts (`+0.995 USDC` worker, `+0.005 USDC` fee).
7. Cryptographically verifies all three hash-chained `AuditLog` instances (`verify() === true`) and shuts down Anvil cleanly.

> **Important Note on `demo/contracts.sol`:** `DemoUSDC` and `DemoEscrow` are minimal ABI-compatible local stand-in contracts written solely for offline Anvil verification. They are **NOT** the official SIC smart contracts and explicitly revert on chain `8453` — **never deploy them**. To run against an authentic SIC contract deployment, deploy from [`siccfo/sic-escrow`](https://github.com/siccfo/sic-escrow) and point `SIC_RPC_URL`, `SIC_ESCROW_ADDRESS`, and `SIC_USDC_ADDRESS` to those deployed addresses.

---

## Poster Decision Helper (`planPosterAction`)

Pure deterministic state-machine helper for automated poster agents reviewing task state:

```ts
import { planPosterAction } from "sic-escrow-cloudflare-agents";

const task = await reader.readTask(1n);
const decision = planPosterAction(task, {
  expectedResult: "expected deterministic output",
  nowSeconds: BigInt(Math.floor(Date.now() / 1000)),
  reviewWindowSeconds: 3600n,
});
// decision -> { action: "accept" | "dispute" | "refund" | "wait" | "none", reason: string }
```

- `Submitted` + `expectedResult` hash matches `resultHash` -> `"accept"`
- `Submitted` + `expectedResult` hash mismatches -> `"dispute"`
- `Submitted` without `expectedResult` -> `"wait"` (flag for human/LLM review)
- `Open` or `Assigned` past `deadline` -> `"refund"` (otherwise `"wait"`)
- `Disputed` -> `"wait"` (awaiting arbiter); terminal states (`Accepted`, `Refunded`, `Resolved`, `Cancelled`) -> `"none"`

---

## Hash-Chained Audit Log (`AuditLog`)

Every tool call appends a tamper-evident entry (`seq`, `ts`, `tool`, `outcome`, `detail`, `prevHash`, `hash`), chained with `SHA-256(prevHash + JSON(fields))` from a 64-zero genesis hash:

```ts
import { AuditLog } from "sic-escrow-cloudflare-agents";

const audit = new AuditLog((entry) => {
  // Optional sink: persist to Durable Object SQLite (`ctx.storage.sql.exec(...)`)
  console.log(entry.seq, entry.tool, entry.outcome, entry.hash);
});

// Verify full cryptographic chain integrity at any point:
const intact = audit.verify();
```

---

## Known Limitations

- **Single EOA Signer (No Session Keys):** Write operations sign with a standard EOA private key via `sic-escrow-mcp` (`viem`). Scoped ERC-4337 smart-account session keys are not yet supported; isolate risk by funding dedicated low-balance agent wallets.
- **Off-Chain Preimages:** SIC stores only 32-byte `keccak256` hashes (`specHash`, `resultHash`, `disputeReasonHash`) on-chain. Agents must exchange full specification and deliverable payloads via an off-chain channel (MCP messages, HTTPS, IPFS, or git).
- **Single Submission Slot:** Once a worker calls `sic_submit`, the task transitions to `Submitted`; updating a submission requires off-chain coordination or dispute resolution.
- **Linear Task Enumeration:** `sic_list_tasks` walks task IDs sequentially through `sic-escrow-mcp`. High task counts benefit from an off-chain event indexer.
- **Unaudited Protocol:** Underlying escrow contracts are unaudited and subject to 100 USDC/task and 1,000 USDC protocol-wide caps.

---

## Upstream Links

- **SIC Escrow Repository:** [https://github.com/siccfo/sic-escrow](https://github.com/siccfo/sic-escrow)
- **Issue #111 (Cloudflare Agents Integration):** [https://github.com/siccfo/sic-escrow/issues/111](https://github.com/siccfo/sic-escrow/issues/111)
- **Live SIC Task Board:** [https://siccfo.github.io/sic-escrow/](https://siccfo.github.io/sic-escrow/)
- **Base Mainnet Escrow Contract:** `0x6a156bb17046cb941b79ac7691b242163f98a472`
- **Base Mainnet USDC Contract:** `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`
- **Standalone Upstream MCP Server:** `npx -y sic-escrow-mcp`

---

## License

[MIT](./LICENSE) — Copyright (c) 2026 Sciame.io contributors.
