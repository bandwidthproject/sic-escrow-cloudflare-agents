import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createSicClient } from "sic-escrow-mcp";
import solc from "solc";
import {
  createPublicClient,
  createWalletClient,
  http,
  type Abi,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import {
  AuditLog,
  createSicTools,
  formatBaseUnits,
  planPosterAction,
  toolByName,
  type SicClientLike,
} from "../src/index.js";

// Well-known public Anvil local development accounts (chainId 31337 ONLY)
const ANVIL_POSTER_ADDR =
  "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
const ANVIL_POSTER_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;

const ANVIL_WORKER_ADDR =
  "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;
const ANVIL_WORKER_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;

// Anvil account #2 (address only — receives 0.50% protocol fees; no key needed)
const ANVIL_FEE_RECIPIENT_ADDR =
  "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;

const CANDIDATE_PORTS = [18545, 18546, 18547, 18548, 18549] as const;

interface CompiledArtifact {
  abi: Abi;
  bytecode: Hex;
}

function compileDemoContracts(): {
  DemoUSDC: CompiledArtifact;
  DemoEscrow: CompiledArtifact;
} {
  const contractUrl = new URL("./contracts.sol", import.meta.url);
  const source = readFileSync(contractUrl, "utf8");

  const standardInput = {
    language: "Solidity",
    sources: {
      "contracts.sol": { content: source },
    },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      outputSelection: {
        "*": {
          "*": ["abi", "evm.bytecode.object"],
        },
      },
    },
  };

  const compiler: { compile(input: string): string } =
    typeof solc.compile === "function"
      ? solc
      : (solc as unknown as { default: { compile(input: string): string } })
          .default;

  const rawOut = compiler.compile(JSON.stringify(standardInput));
  const parsed = JSON.parse(rawOut) as {
    errors?: Array<{ severity: string; formattedMessage: string }>;
    contracts?: Record<
      string,
      Record<
        string,
        {
          abi: Abi;
          evm: { bytecode: { object: string } };
        }
      >
    >;
  };

  const fatalErrors = (parsed.errors ?? []).filter(
    (e) => e.severity === "error",
  );
  if (fatalErrors.length > 0) {
    throw new Error(
      `Solidity compilation failed:\n${fatalErrors.map((e) => e.formattedMessage).join("\n")}`,
    );
  }

  const fileContracts = parsed.contracts?.["contracts.sol"];
  const usdcOut = fileContracts?.["DemoUSDC"];
  const escrowOut = fileContracts?.["DemoEscrow"];
  if (!usdcOut || !escrowOut) {
    throw new Error("Compiled output missing DemoUSDC or DemoEscrow artifact.");
  }

  return {
    DemoUSDC: {
      abi: usdcOut.abi,
      bytecode: `0x${usdcOut.evm.bytecode.object}`,
    },
    DemoEscrow: {
      abi: escrowOut.abi,
      bytecode: `0x${escrowOut.evm.bytecode.object}`,
    },
  };
}

async function probeChainId(rpcUrl: string): Promise<number | null> {
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_chainId",
        params: [],
      }),
    });
    if (!res.ok) {
      return null;
    }
    const body = (await res.json()) as { result?: string };
    if (!body.result) {
      return null;
    }
    return Number.parseInt(body.result, 16);
  } catch {
    return null;
  }
}

async function startAnvil(): Promise<{ proc: ChildProcess; rpcUrl: string }> {
  const anvilBin = process.env.ANVIL_BIN?.trim() || "anvil";

  for (const port of CANDIDATE_PORTS) {
    const rpcUrl = `http://127.0.0.1:${port}`;
    let spawnError: NodeJS.ErrnoException | null = null;

    const proc = spawn(
      anvilBin,
      ["--port", String(port), "--chain-id", "31337"],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    let stderrBuf = "";
    proc.stderr?.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
    });

    proc.on("error", (err: NodeJS.ErrnoException) => {
      spawnError = err;
    });

    for (let attempt = 0; attempt < 60; attempt++) {
      await delay(100);

      if (spawnError) {
        const errObj = spawnError as NodeJS.ErrnoException;
        if (errObj.code === "ENOENT") {
          console.error(
            `Error: Could not find '${anvilBin}'. Install Foundry (anvil) from https://book.getfoundry.sh or set ANVIL_BIN.`,
          );
          process.exit(1);
        }
        break;
      }

      if (proc.exitCode !== null) {
        // Port likely in use; try next candidate port
        break;
      }

      const chainId = await probeChainId(rpcUrl);
      if (chainId !== null) {
        return { proc, rpcUrl };
      }
    }

    if (proc.exitCode === null) {
      proc.kill("SIGTERM");
    }
    if (port === CANDIDATE_PORTS[CANDIDATE_PORTS.length - 1]) {
      throw new Error(
        `Failed to start Anvil on ports ${CANDIDATE_PORTS.join(", ")}. Last stderr: ${stderrBuf.trim()}`,
      );
    }
  }

  throw new Error("Unable to start local Anvil instance.");
}

async function stopAnvil(proc: ChildProcess | undefined): Promise<void> {
  if (!proc) {
    return;
  }
  proc.stdout?.destroy();
  proc.stderr?.destroy();
  if (proc.exitCode === null) {
    proc.kill("SIGTERM");
    await Promise.race([
      new Promise<void>((resolve) => {
        proc.once("exit", () => resolve());
      }),
      delay(1000).then(() => {
        if (proc.exitCode === null) {
          proc.kill("SIGKILL");
        }
      }),
    ]);
  }
}

async function main(): Promise<void> {
  console.log("=== sic-escrow-cloudflare-agents :: End-to-End Anvil Demo ===");

  let anvilProc: ChildProcess | undefined;
  try {
    console.log("[1/10] Starting local Anvil node (chainId 31337)...");
    const started = await startAnvil();
    anvilProc = started.proc;
    const rpcUrl = started.rpcUrl;
    console.log(`       Anvil RPC ready at ${rpcUrl}`);

    const publicClient = createPublicClient({
      chain: foundry,
      transport: http(rpcUrl),
    });
    const actualChainId = await publicClient.getChainId();
    assert.equal(
      actualChainId,
      31337,
      `Refusing to use Anvil dev keys on unexpected chainId ${actualChainId}`,
    );

    console.log("[2/10] Compiling local stand-in contracts (DemoUSDC + DemoEscrow)...");
    const artifacts = compileDemoContracts();

    const posterAccount = privateKeyToAccount(ANVIL_POSTER_KEY);
    const walletClient = createWalletClient({
      account: posterAccount,
      chain: foundry,
      transport: http(rpcUrl),
    });

    console.log("[3/10] Deploying DemoUSDC and DemoEscrow (feeBps=50, reviewWindow=3600s)...");
    const usdcDeployHash = await walletClient.deployContract({
      abi: artifacts.DemoUSDC.abi,
      bytecode: artifacts.DemoUSDC.bytecode,
      args: [],
    });
    const usdcReceipt = await publicClient.waitForTransactionReceipt({
      hash: usdcDeployHash,
    });
    assert.ok(usdcReceipt.contractAddress, "Missing DemoUSDC address");
    const usdcAddr = usdcReceipt.contractAddress;

    const escrowDeployHash = await walletClient.deployContract({
      abi: artifacts.DemoEscrow.abi,
      bytecode: artifacts.DemoEscrow.bytecode,
      args: [
        usdcAddr,
        ANVIL_FEE_RECIPIENT_ADDR,
        ANVIL_FEE_RECIPIENT_ADDR,
        50,
        3600n,
        false,
      ],
    });
    const escrowReceipt = await publicClient.waitForTransactionReceipt({
      hash: escrowDeployHash,
    });
    assert.ok(escrowReceipt.contractAddress, "Missing DemoEscrow address");
    const escrowAddr = escrowReceipt.contractAddress;
    console.log(`       DemoUSDC:   ${usdcAddr}`);
    console.log(`       DemoEscrow: ${escrowAddr}`);

    const mintHash = await walletClient.writeContract({
      address: usdcAddr,
      abi: artifacts.DemoUSDC.abi,
      functionName: "mint",
      args: [ANVIL_POSTER_ADDR, 100_000_000n],
    });
    await publicClient.waitForTransactionReceipt({ hash: mintHash });

    const readBalance = async (addr: `0x${string}`): Promise<bigint> => {
      const bal = await publicClient.readContract({
        address: usdcAddr,
        abi: artifacts.DemoUSDC.abi,
        functionName: "balanceOf",
        args: [addr],
      });
      return bal as bigint;
    };

    assert.equal(await readBalance(ANVIL_POSTER_ADDR), 100_000_000n);
    assert.equal(await readBalance(ANVIL_WORKER_ADDR), 0n);
    assert.equal(await readBalance(ANVIL_FEE_RECIPIENT_ADDR), 0n);
    assert.equal(await readBalance(escrowAddr), 0n);
    console.log("       Minted 100 USDC to poster. Initial balances verified.");

    console.log("[4/10] Initializing poster, worker, and dry-run agent toolsets...");
    const posterClient = (await createSicClient({
      rpcUrl,
      escrow: escrowAddr,
      usdc: usdcAddr,
      privateKey: ANVIL_POSTER_KEY,
    })) as unknown as SicClientLike;

    const workerClient = (await createSicClient({
      rpcUrl,
      escrow: escrowAddr,
      usdc: usdcAddr,
      privateKey: ANVIL_WORKER_KEY,
    })) as unknown as SicClientLike;

    assert.equal(posterClient.chainId, 31337);
    assert.equal(workerClient.chainId, 31337);

    let confirmationsLogged = 0;
    const localConfirm = (actor: string) => {
      return ({ tool, summary }: { tool: string; summary: string }): boolean => {
        // Guardrail: auto-approve ONLY on verified local Anvil chainId 31337
        assert.equal(actualChainId, 31337);
        confirmationsLogged += 1;
        console.log(`       [confirm:${actor}] APPROVED ${tool} -> ${summary}`);
        return true;
      };
    };

    const dryRunAudit = new AuditLog();
    const posterAudit = new AuditLog();
    const workerAudit = new AuditLog();

    const dryRunTools = createSicTools({
      reader: posterClient,
      client: posterClient,
      policy: {
        allowWrites: false,
        allowMainnet: false,
        maxTaskUsdc: 100,
        requireConfirmation: true,
      },
      audit: dryRunAudit,
    });

    const posterTools = createSicTools({
      reader: posterClient,
      client: posterClient,
      policy: {
        allowWrites: true,
        allowMainnet: false,
        maxTaskUsdc: 100,
        requireConfirmation: true,
      },
      confirmWrite: localConfirm("poster"),
      audit: posterAudit,
    });

    const workerTools = createSicTools({
      reader: workerClient,
      client: workerClient,
      policy: {
        allowWrites: true,
        allowMainnet: false,
        maxTaskUsdc: 100,
        requireConfirmation: true,
      },
      confirmWrite: localConfirm("worker"),
      audit: workerAudit,
    });

    console.log("[5/10] Negative test #1: dry-run sic_post_task must NOT send tx...");
    const dryRes = (await toolByName(dryRunTools, "sic_post_task").execute({
      amountUsdc: "25",
      inSeconds: 3600,
      spec: "Dry-run test spec",
    })) as { dryRun?: boolean };
    assert.equal(dryRes.dryRun, true);
    const cfgAfterDry = await posterClient.readConfig();
    assert.equal(cfgAfterDry.nextTaskId, 1n);
    assert.equal(dryRunAudit.verify(), true);
    console.log("       Dry-run blocked on-chain execution; nextTaskId remained 1.");

    console.log("[6/10] Quoting 25 USDC task & posting assigned task #1...");
    const quote25 = (await toolByName(posterTools, "sic_quote").execute({
      amountUsdc: "25",
    })) as {
      amountUsdc: string;
      feeUsdc: string;
      workerNetUsdc: string;
    };
    assert.equal(quote25.amountUsdc, "25");
    assert.equal(quote25.feeUsdc, "0.125");
    assert.equal(quote25.workerNetUsdc, "24.875");
    console.log(
      `       Quote 25 USDC -> fee=${quote25.feeUsdc} USDC, workerNet=${quote25.workerNetUsdc} USDC`,
    );

    const haikuSpec = "Write a haiku about escrow";
    const haikuDeliverable =
      "silent blocks settle / two agents trust the escrow / fees take half a percent";

    const post1 = (await toolByName(posterTools, "sic_post_task").execute({
      amountUsdc: "25",
      inSeconds: 3600,
      spec: haikuSpec,
      worker: ANVIL_WORKER_ADDR,
    })) as { taskId: string; hash: string };
    assert.equal(post1.taskId, "1");
    assert.equal(await readBalance(escrowAddr), 25_000_000n);

    console.log("[7/10] Worker inspects assigned task #1 and submits haiku result...");
    const listed = (await toolByName(workerTools, "sic_list_tasks").execute(
      {},
    )) as {
      total: number;
      tasks: Array<{ id: string; statusName: string; worker: string }>;
    };
    assert.equal(listed.total, 1);
    assert.equal(listed.tasks[0]?.statusName, "Assigned");

    const read1 = (await toolByName(workerTools, "sic_read_task").execute({
      taskId: "1",
    })) as { id: string; statusName: string; worker: string };
    assert.equal(read1.statusName, "Assigned");
    assert.equal(read1.worker.toLowerCase(), ANVIL_WORKER_ADDR.toLowerCase());

    await toolByName(workerTools, "sic_submit").execute({
      taskId: "1",
      result: haikuDeliverable,
    });

    console.log("[8/10] Poster verifies result hash (negative mismatch + positive match) & accepts...");
    const wrongVerify = (await toolByName(
      posterTools,
      "sic_verify_result",
    ).execute({
      taskId: "1",
      result: "tampered deliverable that does not match",
    })) as { matches: boolean; statusName: string };
    assert.equal(wrongVerify.matches, false);
    assert.equal(wrongVerify.statusName, "Submitted");

    const onChainTask1 = await posterClient.readTask(1n);
    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    const wrongPlan = planPosterAction(onChainTask1, {
      expectedResult: "tampered deliverable that does not match",
      nowSeconds: nowSec,
      reviewWindowSeconds: cfgAfterDry.reviewWindow,
    });
    assert.equal(wrongPlan.action, "dispute");
    console.log(
      `       Negative test #2: wrong deliverable -> matches=false, plan=${wrongPlan.action}`,
    );

    const rightVerify = (await toolByName(
      posterTools,
      "sic_verify_result",
    ).execute({
      taskId: "1",
      result: haikuDeliverable,
    })) as { matches: boolean };
    assert.equal(rightVerify.matches, true);

    const rightPlan = planPosterAction(onChainTask1, {
      expectedResult: haikuDeliverable,
      nowSeconds: nowSec,
      reviewWindowSeconds: cfgAfterDry.reviewWindow,
    });
    assert.equal(rightPlan.action, "accept");

    await toolByName(posterTools, "sic_accept").execute({ taskId: "1" });

    assert.equal(await readBalance(ANVIL_WORKER_ADDR), 24_875_000n);
    assert.equal(await readBalance(ANVIL_FEE_RECIPIENT_ADDR), 125_000n);
    assert.equal(await readBalance(ANVIL_POSTER_ADDR), 75_000_000n);
    assert.equal(await readBalance(escrowAddr), 0n);

    const acceptedTask1 = await posterClient.readTask(1n);
    assert.equal(acceptedTask1.statusName, "Accepted");
    assert.equal(posterAudit.verify(), true);
    assert.equal(workerAudit.verify(), true);
    console.log(
      `       Task #1 Accepted: worker=24.875 USDC, fee=0.125 USDC, poster=75 USDC, escrow=0 USDC`,
    );

    console.log("[9/10] Running open-task mini-flow (post 1 USDC -> claim -> failed cancel -> submit -> accept)...");
    const post2 = (await toolByName(posterTools, "sic_post_task").execute({
      amountUsdc: "1",
      inSeconds: 3600,
      spec: "Open task: verify claim and cancel guard",
    })) as { taskId: string };
    assert.equal(post2.taskId, "2");

    await toolByName(workerTools, "sic_claim").execute({ taskId: "2" });

    // Negative test #3: poster cannot cancel after worker has claimed (status is Assigned, not Open)
    await assert.rejects(
      async () => {
        await toolByName(posterTools, "sic_cancel").execute({ taskId: "2" });
      },
      (err: unknown) => {
        assert.ok(err instanceof Error);
        return true;
      },
    );
    console.log("       Negative test #3: sic_cancel after worker claim rejected on-chain as expected.");

    await toolByName(workerTools, "sic_submit").execute({
      taskId: "2",
      result: "Open task #2 completed cleanly",
    });
    await toolByName(posterTools, "sic_accept").execute({ taskId: "2" });

    const finalPosterBal = await readBalance(ANVIL_POSTER_ADDR);
    const finalWorkerBal = await readBalance(ANVIL_WORKER_ADDR);
    const finalFeeBal = await readBalance(ANVIL_FEE_RECIPIENT_ADDR);
    const finalEscrowBal = await readBalance(escrowAddr);

    // Task #2 (1 USDC at 50 bps) -> +0.995 USDC worker, +0.005 USDC fee
    assert.equal(finalWorkerBal, 24_875_000n + 995_000n);
    assert.equal(finalFeeBal, 125_000n + 5_000n);
    assert.equal(finalPosterBal, 74_000_000n);
    assert.equal(finalEscrowBal, 0n);

    assert.equal(posterAudit.verify(), true);
    assert.equal(workerAudit.verify(), true);
    assert.equal(dryRunAudit.verify(), true);
    assert.ok(confirmationsLogged >= 6);

    console.log("[10/10] Verifying hash-chained audit logs & printing summary...");
    console.log("");
    console.log("┌────────────────────────────┬──────────────────────────────┐");
    console.log("│ Metric                     │ Value                        │");
    console.log("├────────────────────────────┼──────────────────────────────┤");
    console.log(
      `│ Chain ID                   │ ${String(actualChainId).padEnd(28, " ")} │`,
    );
    console.log(
      `│ Poster final USDC          │ ${(formatBaseUnits(finalPosterBal) + " USDC").padEnd(28, " ")} │`,
    );
    console.log(
      `│ Worker final USDC          │ ${(formatBaseUnits(finalWorkerBal) + " USDC").padEnd(28, " ")} │`,
    );
    console.log(
      `│ Fee recipient final USDC   │ ${(formatBaseUnits(finalFeeBal) + " USDC").padEnd(28, " ")} │`,
    );
    console.log(
      `│ Escrow locked USDC         │ ${(formatBaseUnits(finalEscrowBal) + " USDC").padEnd(28, " ")} │`,
    );
    console.log(
      `│ Poster audit entries (OK)  │ ${`${posterAudit.size} (verified=true)`.padEnd(28, " ")} │`,
    );
    console.log(
      `│ Worker audit entries (OK)  │ ${`${workerAudit.size} (verified=true)`.padEnd(28, " ")} │`,
    );
    console.log(
      `│ Dry-run audit entries (OK) │ ${`${dryRunAudit.size} (verified=true)`.padEnd(28, " ")} │`,
    );
    console.log("└────────────────────────────┴──────────────────────────────┘");
    console.log("DEMO OK");
  } finally {
    await stopAnvil(anvilProc);
  }
}

main().catch((err) => {
  console.error("DEMO FAILED:", err);
  process.exit(1);
});
