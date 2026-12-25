import { hashPayload } from "sic-escrow-mcp";

export type PosterActionKind = "wait" | "accept" | "dispute" | "refund" | "none";

export interface PosterTaskSnapshot {
  statusName: string;
  resultHash: string;
  deadline: bigint;
  submittedAt: bigint;
}

export interface PlanPosterOptions {
  expectedResult?: string;
  nowSeconds: bigint;
  reviewWindowSeconds: bigint;
}

export interface PosterActionPlan {
  action: PosterActionKind;
  reason: string;
}

export function planPosterAction(
  task: PosterTaskSnapshot,
  opts: PlanPosterOptions,
): PosterActionPlan {
  switch (task.statusName) {
    case "Submitted": {
      const reviewEndsAt = task.submittedAt + opts.reviewWindowSeconds;
      if (opts.expectedResult === undefined) {
        return {
          action: "wait",
          reason: `Task is Submitted without an expectedResult reference; manual review required before ${reviewEndsAt.toString()}.`,
        };
      }
      const expectedHash = hashPayload(opts.expectedResult);
      if (expectedHash.toLowerCase() === task.resultHash.toLowerCase()) {
        return {
          action: "accept",
          reason: "Submitted on-chain resultHash matches expectedResult hash.",
        };
      }
      return {
        action: "dispute",
        reason: `Submitted on-chain resultHash (${task.resultHash}) does not match expected hash (${expectedHash}).`,
      };
    }

    case "Open":
    case "Assigned": {
      if (opts.nowSeconds > task.deadline) {
        return {
          action: "refund",
          reason: `Task is ${task.statusName} and deadline (${task.deadline.toString()}) has passed at ${opts.nowSeconds.toString()}.`,
        };
      }
      return {
        action: "wait",
        reason: `Task is ${task.statusName} and deadline (${task.deadline.toString()}) has not elapsed.`,
      };
    }

    case "Disputed": {
      return {
        action: "wait",
        reason: "Task is Disputed and awaiting arbiter resolution.",
      };
    }

    case "Accepted":
    case "Refunded":
    case "Resolved":
    case "Cancelled":
    case "None":
    default: {
      return {
        action: "none",
        reason: `No poster action available in terminal or inactive status "${task.statusName}".`,
      };
    }
  }
}
