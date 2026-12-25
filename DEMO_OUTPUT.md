# Demo output (captured 2026-12-25, local Anvil chainId 31337)

Command: `npm run demo` (requires Foundry `anvil` on PATH and Node >= 20).

```text
=== sic-escrow-cloudflare-agents :: End-to-End Anvil Demo ===
[1/10] Starting local Anvil node (chainId 31337)...
       Anvil RPC ready at http://127.0.0.1:18545
[2/10] Compiling local stand-in contracts (DemoUSDC + DemoEscrow)...
[3/10] Deploying DemoUSDC and DemoEscrow (feeBps=50, reviewWindow=3600s)...
       DemoUSDC:   0x5fbdb2315678afecb367f032d93f642f64180aa3
       DemoEscrow: 0xe7f1725e7734ce288f8367e1bb143e90bb3f0512
       Minted 100 USDC to poster. Initial balances verified.
[4/10] Initializing poster, worker, and dry-run agent toolsets...
[5/10] Negative test #1: dry-run sic_post_task must NOT send tx...
       Dry-run blocked on-chain execution; nextTaskId remained 1.
[6/10] Quoting 25 USDC task & posting assigned task #1...
       Quote 25 USDC -> fee=0.125 USDC, workerNet=24.875 USDC
       [confirm:poster] APPROVED sic_post_task -> Post task for 25 USDC (deadline +3600s, worker=0x70997970C51812dc3A010C7d01b50e0d17dc79C8)
[7/10] Worker inspects assigned task #1 and submits haiku result...
       [confirm:worker] APPROVED sic_submit -> Submit result ([redacted]) for task #1
[8/10] Poster verifies result hash (negative mismatch + positive match) & accepts...
       Negative test #2: wrong deliverable -> matches=false, plan=dispute
       [confirm:poster] APPROVED sic_accept -> Accept task #1 and release funds
       Task #1 Accepted: worker=24.875 USDC, fee=0.125 USDC, poster=75 USDC, escrow=0 USDC
[9/10] Running open-task mini-flow (post 1 USDC -> claim -> failed cancel -> submit -> accept)...
       [confirm:poster] APPROVED sic_post_task -> Post task for 1 USDC (deadline +3600s)
       [confirm:worker] APPROVED sic_claim -> Claim task #2
       [confirm:poster] APPROVED sic_cancel -> Cancel open task #2
       Negative test #3: sic_cancel after worker claim rejected on-chain as expected.
       [confirm:worker] APPROVED sic_submit -> Submit result ([redacted]) for task #2
       [confirm:poster] APPROVED sic_accept -> Accept task #2 and release funds
[10/10] Verifying hash-chained audit logs & printing summary...

┌────────────────────────────┬──────────────────────────────┐
│ Metric                     │ Value                        │
├────────────────────────────┼──────────────────────────────┤
│ Chain ID                   │ 31337                        │
│ Poster final USDC          │ 74 USDC                      │
│ Worker final USDC          │ 25.87 USDC                   │
│ Fee recipient final USDC   │ 0.13 USDC                    │
│ Escrow locked USDC         │ 0 USDC                       │
│ Poster audit entries (OK)  │ 8 (verified=true)            │
│ Worker audit entries (OK)  │ 5 (verified=true)            │
│ Dry-run audit entries (OK) │ 1 (verified=true)            │
└────────────────────────────┴──────────────────────────────┘
DEMO OK
```
