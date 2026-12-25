export interface SicPolicy {
  allowWrites: boolean;
  allowMainnet: boolean;
  maxTaskUsdc: number;
  requireConfirmation: boolean;
}

export const SUPPORTED_CHAIN_IDS = [31337, 1337, 84532, 8453] as const;
export const BASE_MAINNET_CHAIN_ID = 8453;
export const PROTOCOL_MAX_TASK_USDC = 100;
export const DEFAULT_MAX_TASK_USDC = 5;
export const USDC_DECIMALS = 6;
export const USDC_SCALE = 1_000_000n;

const SECRET_HEX64_RE = /(?<![0-9a-fA-FxX])0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/g;
const DECIMAL_RE = /^\d+(?:\.\d+)?$/;

function parseEnvBoolean(
  raw: string | undefined,
  defaultValue: boolean,
  name: string,
): boolean {
  if (raw === undefined || raw.trim() === "") {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") {
    return true;
  }
  if (normalized === "false" || normalized === "0") {
    return false;
  }
  throw new Error(`Invalid boolean for ${name}: expected "true" or "false".`);
}

export function policyFromEnv(
  env: Record<string, string | undefined> = process.env,
): SicPolicy {
  const allowWrites = parseEnvBoolean(env.SIC_ALLOW_WRITES, false, "SIC_ALLOW_WRITES");
  const allowMainnet = parseEnvBoolean(env.SIC_MAINNET, false, "SIC_MAINNET");
  const requireConfirmation = parseEnvBoolean(
    env.SIC_REQUIRE_CONFIRMATION,
    true,
    "SIC_REQUIRE_CONFIRMATION",
  );

  let maxTaskUsdc = DEFAULT_MAX_TASK_USDC;
  const rawMax = env.SIC_MAX_TASK_USDC;
  if (rawMax !== undefined && rawMax.trim() !== "") {
    const trimmed = rawMax.trim();
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > PROTOCOL_MAX_TASK_USDC) {
      throw new Error(
        `Invalid SIC_MAX_TASK_USDC "${redactSecrets(trimmed)}": must satisfy 0 < value <= ${PROTOCOL_MAX_TASK_USDC}.`,
      );
    }
    // Validate that it is also representable at 6-decimal USDC precision
    parseUsdcToBaseUnits(trimmed);
    maxTaskUsdc = parsed;
  }

  return {
    allowWrites,
    allowMainnet,
    maxTaskUsdc,
    requireConfirmation,
  };
}

export function assertChainAllowed(chainId: number, policy: SicPolicy): void {
  if (!(SUPPORTED_CHAIN_IDS as readonly number[]).includes(chainId)) {
    throw new Error(
      `Unsupported chainId ${chainId}. Allowed chains: ${SUPPORTED_CHAIN_IDS.join(", ")}.`,
    );
  }
  if (chainId === BASE_MAINNET_CHAIN_ID && !policy.allowMainnet) {
    throw new Error(
      "Base mainnet (chainId 8453) writes are disabled by policy. Set SIC_MAINNET=true to allow mainnet operations.",
    );
  }
}

export function parseUsdcToBaseUnits(input: string): bigint {
  if (typeof input !== "string") {
    throw new Error("USDC amount must be a decimal string.");
  }
  const trimmed = input.trim();
  if (!DECIMAL_RE.test(trimmed)) {
    throw new Error(
      `Invalid USDC decimal amount "${redactSecrets(trimmed)}": expected non-negative decimal digits.`,
    );
  }
  const parts = trimmed.split(".");
  const wholePart = parts[0] ?? "0";
  const fracPart = parts[1] ?? "";
  if (fracPart.length > USDC_DECIMALS) {
    throw new Error(
      `USDC amount "${trimmed}" exceeds maximum ${USDC_DECIMALS} decimal places.`,
    );
  }
  const paddedFrac = fracPart.padEnd(USDC_DECIMALS, "0");
  return BigInt(wholePart) * USDC_SCALE + BigInt(paddedFrac);
}

export function formatBaseUnits(amount: bigint): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const whole = abs / USDC_SCALE;
  const frac = (abs % USDC_SCALE).toString().padStart(USDC_DECIMALS, "0").replace(/0+$/, "");
  const sign = negative ? "-" : "";
  return frac.length > 0 ? `${sign}${whole.toString()}.${frac}` : `${sign}${whole.toString()}`;
}

export function policyMaxTaskBaseUnits(policy: SicPolicy): bigint {
  if (
    !Number.isFinite(policy.maxTaskUsdc) ||
    policy.maxTaskUsdc <= 0 ||
    policy.maxTaskUsdc > PROTOCOL_MAX_TASK_USDC
  ) {
    throw new Error(
      `Invalid policy.maxTaskUsdc: must satisfy 0 < maxTaskUsdc <= ${PROTOCOL_MAX_TASK_USDC}.`,
    );
  }
  const fixed = policy.maxTaskUsdc.toFixed(USDC_DECIMALS);
  return parseUsdcToBaseUnits(fixed);
}

export function redactSecrets(text: string): string {
  return text.replace(SECRET_HEX64_RE, "[redacted]");
}
