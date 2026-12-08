import { describe, expect, it } from "vitest";
import {
  SCHEMA_VIOLATION,
  coerceOutputArray,
  coerceOutputObject,
  describeContractFailure,
  getPath,
  validateContract,
  type ContractSpec,
 } from "../src/tools/contract.js";

describe("validateContract — object root", () => {
  it("passes when no contract is declared", () => {
    expect(validateContract(undefined, "anything")).toEqual({ ok: true });
    expect(validateContract(null, "anything")).toEqual({ ok: true });
  });

  it("passes a contract with no assertions", () => {
    expect(validateContract({}, { a: 1 })).toEqual({ ok: true });
  });

  it("reports missing required fields", () => {
    const result = validateContract({ requiredFields: ["title", "body"] }, { title: "t" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errorCode).toBe(SCHEMA_VIOLATION);
    expect(result.missing).toEqual(["body"]);
  });

  it("treats empty strings, empty arrays and empty objects as missing", () => {
    const result = validateContract({ requiredFields: ["a", "b", "c"] }, { a: "  ", b: [], c: {} });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.missing).toEqual(["a", "b", "c"]);
  });

  it("resolves dot paths", () => {
    expect(getPath({ a: { b: { c: 1 } } }, "a.b.c")).toBe(1);
    expect(getPath({ a: {} }, "a.b.c")).toBeUndefined();
    expect(getPath(null, "a")).toBeUndefined();
    const result = validateContract({ requiredFields: ["meta.source"] }, { meta: { source: "x" } });
    expect(result.ok).toBe(true);
  });

  it("reports type mismatches without calling absent fields mismatched", () => {
    const result = validateContract({ types: { count: "number", flag: "boolean" } }, { count: "3" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.typeMismatches).toEqual([{ field: "count", expected: "number", actual: "string" }]);
  });

  it("parses a JSON string output before validating", () => {
    expect(validateContract({ requiredFields: ["title"] }, '{"title":"x"}')).toEqual({ ok: true });
  });

  it("flags non-object output as notObject with every assertion unmet", () => {
    const result = validateContract({ requiredFields: ["title"], types: { n: "number" } }, "plain text");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.notObject).toBe(true);
    expect(result.shapeExpected).toBe("object");
    expect(result.missing).toEqual(["title"]);
    expect(result.typeMismatches).toEqual([{ field: "n", expected: "number", actual: "string" }]);
  });
});

describe("validateContract — array root", () => {
  const spec: ContractSpec = {
    root: "array",
    items: { requiredFields: ["id", "name"], types: { score: "number" } },
  };

  it("accepts a JSON array string whose elements satisfy the item spec", () => {
    expect(validateContract(spec, '[{"id":1,"name":"a","score":2}]')).toEqual({ ok: true });
  });

  it("reports item violations with an index prefix", () => {
    const result = validateContract(spec, [{ id: 1 }, { id: 2, name: "b", score: "high" }]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.missing).toEqual(["[0].name"]);
    expect(result.typeMismatches).toEqual([{ field: "[1].score", expected: "number", actual: "string" }]);
  });

  it("requires at least minItems elements", () => {
    const result = validateContract({ root: "array", minItems: 3 }, "[]");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.emptyArray).toBe(true);
  });

  it("flags a non-array root", () => {
    const result = validateContract(spec, '{"not":"an array"}');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.notObject).toBe(true);
    expect(result.shapeExpected).toBe("array");
  });

  it("reports a non-object element once instead of per declared field", () => {
    const result = validateContract(spec, ["string element"]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.typeMismatches).toEqual([{ field: "[0]", expected: "object", actual: "string" }]);
  });

  it("bounds the number of reported item violations", () => {
    const many = Array.from({ length: 40 }, () => ({ id: 1 }));
    const result = validateContract(spec, many);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.missing.length).toBeLessThanOrEqual(20);
  });
});

describe("coercion helpers", () => {
  it("only treats JSON-ish strings as structured output", () => {
    expect(coerceOutputObject('{"a":1}')).toEqual({ a: 1 });
    expect(coerceOutputObject("[1]")).toBeNull();
    expect(coerceOutputObject("hello")).toBeNull();
    expect(coerceOutputObject("{oops")).toBeNull();
    expect(coerceOutputArray("[1,2]")).toEqual([1, 2]);
    expect(coerceOutputArray('{"a":1}')).toBeNull();
  });
});

describe("describeContractFailure", () => {
  it("names each kind of failure in one line", () => {
    const result = validateContract({ requiredFields: ["title"], types: { n: "number" } }, { n: "x" });
    if (result.ok) throw new Error("expected failure");
    const text = describeContractFailure(result);
    expect(text).toContain("missing/empty fields: title");
    expect(text).toContain("n expected number got string");
  });

  it("names the shape when the root is wrong", () => {
    const result = validateContract({ root: "array", items: { requiredFields: ["id"] } }, "text");
    if (result.ok) throw new Error("expected failure");
    expect(describeContractFailure(result)).toContain("not a JSON array");
  });
});
