import { describe, expect, it } from "vitest";
import { ACTION_STATUSES, canTransition } from "./transitions.js";

const allowed = new Set([
  "PENDING_APPROVAL>APPROVED",
  "PENDING_APPROVAL>REJECTED",
  "APPROVED>PENDING_APPROVAL",
  "APPROVED>EXECUTING",
  "EXECUTING>DONE",
  "EXECUTING>FAILED",
]);

describe("canTransition (même liste que le déclencheur de la base)", () => {
  it("6 transitions autorisées sur 36", () => {
    expect(ACTION_STATUSES).toHaveLength(6);
    for (const from of ACTION_STATUSES) for (const to of ACTION_STATUSES) expect([from, to, canTransition(from, to)]).toEqual([from, to, allowed.has(`${from}>${to}`)]);
  });
});
