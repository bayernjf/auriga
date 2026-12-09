import { describe, it, expect } from "vitest";
import { usageDimensionsFromEnv } from "../src/model/usage-dimensions.js";

/**
 * The env var is the only product-side input to org attribution, so its three
 * edge cases are worth pinning: all absent (no keys at all), a blank value
 * (counts as absent, never forwarded), and a partial set (mobile sessions
 * that run under a task but outside any position).
 */
describe("usageDimensionsFromEnv", () => {
  it("returns undefined when nothing is configured", () => {
    expect(usageDimensionsFromEnv({})).toBeUndefined();
  });

  it("reads all three ids", () => {
    expect(
      usageDimensionsFromEnv({
        AURIGA_USAGE_POSITION_ID: "pos_1",
        AURIGA_USAGE_DEPARTMENT_ID: "dep_1",
        AURIGA_USAGE_TASK_ID: "task_1",
      }),
    ).toEqual({ position_id: "pos_1", department_id: "dep_1", task_id: "task_1" });
  });

  it("treats a blank value as absent", () => {
    // The hub validates each id with min(1); forwarding "  " would fail the
    // whole row rather than just drop one axis.
    expect(usageDimensionsFromEnv({ AURIGA_USAGE_TASK_ID: "   " })).toBeUndefined();
    expect(usageDimensionsFromEnv({ AURIGA_USAGE_TASK_ID: " task_1 " })).toEqual({
      task_id: "task_1",
    });
  });

  it("keeps a partial set", () => {
    expect(usageDimensionsFromEnv({ AURIGA_USAGE_TASK_ID: "task_1" })).toEqual({
      task_id: "task_1",
    });
  });
});
