import { createHash } from "node:crypto";
import { redactSecrets } from "./policy.js";

export type AuditOutcome = "ok" | "dry-run" | "blocked" | "error";

export interface AuditEntry {
  seq: number;
  ts: string;
  tool: string;
  outcome: AuditOutcome;
  detail: string;
  prevHash: string;
  hash: string;
}

export type AuditSink = (entry: AuditEntry) => void;

export const GENESIS_PREV_HASH = "0".repeat(64);

function computeEntryHash(
  prevHash: string,
  fields: {
    seq: number;
    ts: string;
    tool: string;
    outcome: AuditOutcome;
    detail: string;
  },
): string {
  const payload =
    prevHash +
    JSON.stringify({
      seq: fields.seq,
      ts: fields.ts,
      tool: fields.tool,
      outcome: fields.outcome,
      detail: fields.detail,
    });
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

export class AuditLog {
  private readonly items: AuditEntry[] = [];
  private readonly sink?: AuditSink;

  constructor(sink?: AuditSink) {
    this.sink = sink;
  }

  get entries(): readonly AuditEntry[] {
    return this.items;
  }

  get size(): number {
    return this.items.length;
  }

  append(input: {
    tool: string;
    outcome: AuditOutcome;
    detail: string;
    ts?: string;
  }): AuditEntry {
    const seq = this.items.length + 1;
    const ts = input.ts ?? new Date().toISOString();
    const tool = redactSecrets(input.tool);
    const outcome = input.outcome;
    const detail = redactSecrets(input.detail);
    const prevHash =
      this.items.length === 0
        ? GENESIS_PREV_HASH
        : this.items[this.items.length - 1]!.hash;

    const hash = computeEntryHash(prevHash, {
      seq,
      ts,
      tool,
      outcome,
      detail,
    });

    const entry: AuditEntry = {
      seq,
      ts,
      tool,
      outcome,
      detail,
      prevHash,
      hash,
    };

    this.items.push(entry);
    if (this.sink) {
      this.sink({ ...entry });
    }
    return { ...entry };
  }

  verify(): boolean {
    return AuditLog.verifyEntries(this.items);
  }

  static verifyEntries(entries: readonly AuditEntry[]): boolean {
    let expectedPrev = GENESIS_PREV_HASH;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry) {
        return false;
      }
      if (entry.seq !== i + 1) {
        return false;
      }
      if (entry.prevHash !== expectedPrev) {
        return false;
      }
      const recomputed = computeEntryHash(entry.prevHash, {
        seq: entry.seq,
        ts: entry.ts,
        tool: entry.tool,
        outcome: entry.outcome,
        detail: entry.detail,
      });
      if (entry.hash !== recomputed) {
        return false;
      }
      expectedPrev = entry.hash;
    }
    return true;
  }
}
