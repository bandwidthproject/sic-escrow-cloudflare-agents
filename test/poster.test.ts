import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hashPayload, planPosterAction } from "../src/index.js";

const ZERO_BYTES32 = "0x" + "0".repeat(64);

describe("planPosterAction", () => {
  it("recommends accept when Submitted resultHash matches expectedResult", () => {
    const deliverable = "audit report v1";
    const plan = planPosterAction(
      {
        statusName: "Submitted",
        resultHash: hashPayload(deliverable),
        deadline: 2000n,
        submittedAt: 1500n,
      },
      {
        expectedResult: deliverable,
        nowSeconds: 1600n,
        reviewWindowSeconds: 3600n,
      },
    );
    assert.equal(plan.action, "accept");
  });

  it("recommends dispute when Submitted resultHash mismatches expectedResult", () => {
    const plan = planPosterAction(
      {
        statusName: "Submitted",
        resultHash: hashPayload("wrong output"),
        deadline: 2000n,
        submittedAt: 1500n,
      },
      {
        expectedResult: "expected output",
        nowSeconds: 1600n,
        reviewWindowSeconds: 3600n,
      },
    );
    assert.equal(plan.action, "dispute");
  });

  it("recommends wait for manual review when Submitted and no expectedResult provided", () => {
    const plan = planPosterAction(
      {
        statusName: "Submitted",
        resultHash: hashPayload("manual output"),
        deadline: 2000n,
        submittedAt: 1500n,
      },
      {
        nowSeconds: 1600n,
        reviewWindowSeconds: 3600n,
      },
    );
    assert.equal(plan.action, "wait");
    assert.match(plan.reason, /manual review/i);
  });

  it("recommends refund when Open or Assigned and nowSeconds > deadline", () => {
    for (const statusName of ["Open", "Assigned"]) {
      const expired = planPosterAction(
        {
          statusName,
          resultHash: ZERO_BYTES32,
          deadline: 2000n,
          submittedAt: 0n,
        },
        {
          nowSeconds: 2001n,
          reviewWindowSeconds: 3600n,
        },
      );
      assert.equal(expired.action, "refund");
    }
  });

  it("recommends wait when Open or Assigned and nowSeconds <= deadline", () => {
    for (const statusName of ["Open", "Assigned"]) {
      const active = planPosterAction(
        {
          statusName,
          resultHash: ZERO_BYTES32,
          deadline: 2000n,
          submittedAt: 0n,
        },
        {
          nowSeconds: 2000n,
          reviewWindowSeconds: 3600n,
        },
      );
      assert.equal(active.action, "wait");
    }
  });

  it("recommends wait when task is Disputed awaiting arbiter", () => {
    const disputed = planPosterAction(
      {
        statusName: "Disputed",
        resultHash: hashPayload("output"),
        deadline: 2000n,
        submittedAt: 1500n,
      },
      {
        nowSeconds: 1800n,
        reviewWindowSeconds: 3600n,
      },
    );
    assert.equal(disputed.action, "wait");
  });

  it("returns none for terminal and inactive statuses", () => {
    for (const statusName of [
      "Accepted",
      "Refunded",
      "Resolved",
      "Cancelled",
      "None",
    ]) {
      const terminal = planPosterAction(
        {
          statusName,
          resultHash: ZERO_BYTES32,
          deadline: 2000n,
          submittedAt: 0n,
        },
        {
          nowSeconds: 3000n,
          reviewWindowSeconds: 3600n,
        },
      );
      assert.equal(terminal.action, "none");
    }
  });
});
