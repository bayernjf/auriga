import { describe, expect, it } from "vitest";
import { validateJsonSchema } from "../src/mcp/schema.js";

describe("validateJsonSchema", () => {
  it("accepts an object matching properties, required and nested items", () => {
    const schema = {
      type: "object",
      properties: {
        temperature: { type: "number", minimum: -100, maximum: 100 },
        conditions: { type: "string", minLength: 1 },
        tags: { type: "array", items: { type: "string" }, minItems: 1, uniqueItems: true },
      },
      required: ["temperature", "conditions"],
      additionalProperties: false,
    };
    expect(
      validateJsonSchema(schema, { temperature: 22.5, conditions: "sunny", tags: ["a", "b"] }),
    ).toBeUndefined();
  });

  it("reports missing required fields and wrong nested paths", () => {
    const schema = {
      type: "object",
      properties: { weather: { type: "object", properties: { temp: { type: "number" } }, required: ["temp"] } },
      required: ["weather", "condition"],
    };
    expect(validateJsonSchema(schema, { weather: {} })).toBe('$: missing required property "condition"');
    expect(validateJsonSchema(schema, { weather: {}, condition: "ok" })).toBe(
      '$.weather: missing required property "temp"',
    );
    expect(validateJsonSchema(schema, { weather: { temp: "hot" }, condition: "ok" })).toBe(
      "$.weather.temp: expected type number",
    );
  });

  it("rejects additional properties when additionalProperties is false", () => {
    const schema = { type: "object", properties: { ok: { type: "boolean" } }, additionalProperties: false };
    expect(validateJsonSchema(schema, { ok: true, extra: 1 })).toBe("$.extra: unexpected additional property");
  });

  it("validates additionalProperties schema values", () => {
    const schema = { type: "object", properties: {}, additionalProperties: { type: "integer" } };
    expect(validateJsonSchema(schema, { a: 1 })).toBeUndefined();
    expect(validateJsonSchema(schema, { a: 1.5 })).toBe("$.a: expected type integer");
  });

  it("validates array item schemas and tuple items", () => {
    expect(validateJsonSchema({ type: "array", items: { type: "string" } }, ["a", 2])).toBe(
      "$[1]: expected type string",
    );
    expect(validateJsonSchema({ type: "array", items: [{ type: "string" }, { type: "number" }] }, ["a", "b"])).toBe(
      "$[1]: expected type number",
    );
    expect(validateJsonSchema({ type: "array", minItems: 2, uniqueItems: true }, [1])).toBe(
      "$: array has fewer than minItems 2",
    );
    expect(validateJsonSchema({ type: "array", uniqueItems: true }, [{ a: 1 }, { a: 1 }])).toBe(
      "$: array items must be unique",
    );
  });

  it("validates enum, const, string and numeric constraints", () => {
    expect(validateJsonSchema({ enum: ["a", "b"] }, "c")).toBe(
      "$: value is not one of the allowed enum values",
    );
    expect(validateJsonSchema({ const: 3 }, 2)).toBe("$: expected const 3");
    expect(validateJsonSchema({ type: "string", pattern: "^ok" }, "nope")).toBe(
      "$: string does not match pattern ^ok",
    );
    expect(validateJsonSchema({ type: "string", maxLength: 2 }, "abc")).toBe(
      "$: string is longer than maxLength 2",
    );
    expect(validateJsonSchema({ type: "number", exclusiveMinimum: 1 }, 1)).toBe(
      "$: number must be greater than 1",
    );
  });

  it("supports allOf, anyOf, oneOf and not", () => {
    expect(validateJsonSchema({ anyOf: [{ type: "string" }, { type: "number" }] }, true)).toBe(
      "$: must match at least one anyOf schema",
    );
    expect(validateJsonSchema({ oneOf: [{ type: "number" }, { type: "integer" }] }, 1)).toBe(
      "$: must match exactly one oneOf schema (matched 2)",
    );
    expect(validateJsonSchema({ allOf: [{ type: "string" }, { minLength: 2 }] }, "a")).toBe(
      "$: string is shorter than minLength 2",
    );
    expect(validateJsonSchema({ not: { type: "null" } }, null)).toBe('$: must not match the "not" schema');
  });

  it("handles boolean schemas and rejects malformed schema values", () => {
    expect(validateJsonSchema(true, 1)).toBeUndefined();
    expect(validateJsonSchema(false, 1)).toBe("$: schema rejects all values");
    expect(validateJsonSchema(null, 1)).toBe("$: invalid JSON Schema");
  });
});
