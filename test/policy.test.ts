import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertChainAllowed,
  formatBaseUnits,
  parseUsdcToBaseUnits,
  policyFromEnv,
  redactSecrets,
} from "../src/index.js";

describe("policyFromEnv", () => {
  it("returns safe fail-closed defaults when env is empty", () => {
    const policy = policyFromEnv({});
    assert.deepEqual(policy, {
      allowWrites: false,
      allowMainnet: false,
      maxTaskUsdc: 5,
      requireConfirmation: true,
    });
  });

  it("parses explicit valid environment overrides", () => {
    const policy = policyFromEnv({
      SIC_ALLOW_WRITES: "true",
      SIC_MAINNET: "true",
      SIC_MAX_TASK_USDC: "42.5",
      SIC_REQUIRE_CONFIRMATION: "false",
    });
    assert.deepEqual(policy, {
      allowWrites: true,
      allowMainnet: true,
      maxTaskUsdc: 42.5,
      requireConfirmation: false,
    });
  });

  it("throws when SIC_MAX_TASK_USDC is outside 0 < x <= 100 or non-numeric", () => {
    assert.throws(() => policyFromEnv({ SIC_MAX_TASK_USDC: "0" }));
    assert.throws(() => policyFromEnv({ SIC_MAX_TASK_USDC: "-5" }));
    assert.throws(() => policyFromEnv({ SIC_MAX_TASK_USDC: "100.01" }));
    assert.throws(() => policyFromEnv({ SIC_MAX_TASK_USDC: "101" }));
    assert.throws(() => policyFromEnv({ SIC_MAX_TASK_USDC: "abc" }));
  });

  it("accepts boundary cap 100 USDC", () => {
    const policy = policyFromEnv({ SIC_MAX_TASK_USDC: "100" });
    assert.equal(policy.maxTaskUsdc, 100);
  });
});

describe("assertChainAllowed", () => {
  const defaultPolicy = policyFromEnv({});

  it("allows local Anvil (31337, 1337) and Base Sepolia (84532) without allowMainnet", () => {
    assert.doesNotThrow(() => assertChainAllowed(31337, defaultPolicy));
    assert.doesNotThrow(() => assertChainAllowed(1337, defaultPolicy));
    assert.doesNotThrow(() => assertChainAllowed(84532, defaultPolicy));
  });

  it("blocks Base mainnet (8453) unless allowMainnet is true", () => {
    assert.throws(
      () => assertChainAllowed(8453, defaultPolicy),
      /mainnet/i,
    );
    assert.doesNotThrow(() =>
      assertChainAllowed(8453, { ...defaultPolicy, allowMainnet: true }),
    );
  });

  it("rejects unknown chain IDs", () => {
    assert.throws(() => assertChainAllowed(1, defaultPolicy), /Unsupported chainId/);
    assert.throws(() => assertChainAllowed(137, defaultPolicy), /Unsupported chainId/);
  });
});

describe("parseUsdcToBaseUnits & formatBaseUnits", () => {
  it("parses exact decimal strings without floating-point rounding", () => {
    assert.equal(parseUsdcToBaseUnits("0"), 0n);
    assert.equal(parseUsdcToBaseUnits("1"), 1_000_000n);
    assert.equal(parseUsdcToBaseUnits("1.5"), 1_500_000n);
    assert.equal(parseUsdcToBaseUnits("0.000001"), 1n);
    assert.equal(parseUsdcToBaseUnits("25.875000"), 25_875_000n);
    assert.equal(parseUsdcToBaseUnits("100"), 100_000_000n);
  });

  it("throws on >6 decimals, negative numbers, or invalid strings", () => {
    assert.throws(() => parseUsdcToBaseUnits("1.0000001"), /exceeds maximum 6/);
    assert.throws(() => parseUsdcToBaseUnits("-1"));
    assert.throws(() => parseUsdcToBaseUnits("abc"));
    assert.throws(() => parseUsdcToBaseUnits(""));
    assert.throws(() => parseUsdcToBaseUnits("1.2.3"));
  });

  it("formats base units back to trimmed 6-decimal strings", () => {
    assert.equal(formatBaseUnits(0n), "0");
    assert.equal(formatBaseUnits(1_500_000n), "1.5");
    assert.equal(formatBaseUnits(1_000_000n), "1");
    assert.equal(formatBaseUnits(1n), "0.000001");
    assert.equal(formatBaseUnits(24_875_000n), "24.875");
    assert.equal(formatBaseUnits(125_000n), "0.125");
  });
});

describe("redactSecrets", () => {
  it("redacts 0x+64hex private-key-like strings while preserving 40-hex EVM addresses", () => {
    const fakeKey =
      "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
    const addr = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
    const raw = `Signer failed for ${addr} using key ${fakeKey} on RPC`;
    const cleaned = redactSecrets(raw);

    assert.equal(
      cleaned,
      `Signer failed for ${addr} using key [redacted] on RPC`,
    );
    assert.ok(!cleaned.includes(fakeKey));
    assert.ok(cleaned.includes(addr));
  });
});
