import { describe, expect, it } from "vitest";
import { describeError } from "../src/loop/errors.js";
import { runAgentLoop } from "../src/loop/loop.js";
import { FullReplayAssembler } from "../src/session.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import type { ModelAdapter } from "../src/model/adapter.js";

/** The shape Node's fetch rejects with when the upstream fails at the transport level. */
function fetchFailed(cause: unknown): TypeError {
  return Object.assign(new TypeError("fetch failed"), { cause });
}

describe("describeError", () => {
  it("keeps a plain message as is", () => {
    expect(describeError(new Error("model returned no message"))).toBe("model returned no message");
  });

  it("does not prefix a standard class whose message stands on its own", () => {
    expect(describeError(new TypeError("fetch failed"))).toBe("fetch failed");
  });

  it("appends the cause chain together with its code", () => {
    const err = fetchFailed(Object.assign(new Error("Headers Timeout Error"), { code: "UND_ERR_HEADERS_TIMEOUT" }));
    expect(describeError(err)).toBe("fetch failed ← caused by: Headers Timeout Error [UND_ERR_HEADERS_TIMEOUT]");
  });

  it("names an error whose class says more than its message", () => {
    const err = fetchFailed(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    expect(describeError(err)).toBe("fetch failed ← caused by: TimeoutError: The operation was aborted due to timeout");
  });

  it("walks more than one level of cause", () => {
    const root = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    const err = fetchFailed(new Error("terminate the response", { cause: root }));
    expect(describeError(err)).toBe(
      "fetch failed ← caused by: terminate the response ← caused by: socket hang up [ECONNRESET]",
    );
  });

  it("does not repeat a code that is already in the message", () => {
    const err = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:8787"), { code: "ECONNREFUSED" });
    expect(describeError(err)).toBe("connect ECONNREFUSED 127.0.0.1:8787");
  });

  it("stringifies a thrown non-error", () => {
    expect(describeError("boom")).toBe("boom");
  });

  it("stops on a cyclic cause chain", () => {
    const err = new Error("a");
    (err as { cause?: unknown }).cause = err;
    expect(describeError(err)).toBe("a");
  });
});

describe("runAgentLoop on a model error", () => {
  it("records why the request failed, not only that it did", async () => {
    const model: ModelAdapter = {
      async generate() {
        throw fetchFailed(Object.assign(new Error("read"), { code: "ECONNRESET" }));
      },
    };
    const registry = new MapToolRegistry();
    const t = await runAgentLoop("do x", {
      assembler: new FullReplayAssembler(),
      model,
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      config: { cwd: "/tmp", maxTurns: 5, maxOutputTokens: 8000 },
    });
    expect(t.reason).toBe("error");
    // The cause chain comes first; the request diagnostics follow in parentheses.
    expect(t.lastOutput).toMatch(
      /^fetch failed ← caused by: read \[ECONNRESET\] \(\d+ms into a ~[\d.]+ [KM]?B request, 2 messages\)$/,
    );
  });
});
