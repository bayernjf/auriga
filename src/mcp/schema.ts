/**
 * Small JSON Schema validator for MCP tool `outputSchema` checks. MCP servers
 * declare output schemas with ordinary JSON Schema; validating the subset
 * below catches the common contract violations (wrong types, missing required
 * fields, bad array items) without adding a third-party dependency.
 *
 * Unsupported keywords (for example `$ref`/`$defs`, `format`,
 * `patternProperties`) are ignored, matching JSON Schema's annotation
 * semantics. See docs/iteration/2026-12-29-au-132.md for the supported list.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
  }
  if (isRecord(a) && isRecord(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    return aKeys.length === bKeys.length && aKeys.every((key) => key in b && deepEqual(a[key], b[key]));
  }
  return false;
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case "object":
      return isRecord(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      // Unknown JSON Schema type names cannot be checked; treat as matched.
      return true;
  }
}

function childPath(path: string, key: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

/** Return the first validation problem, or undefined when the value matches. */
export function validateJsonSchema(schema: unknown, value: unknown, path = "$"): string | undefined {
  if (schema === true) return undefined;
  if (schema === false) return `${path}: schema rejects all values`;
  if (!isRecord(schema)) return `${path}: invalid JSON Schema`;

  if ("const" in schema && !deepEqual(value, schema.const)) {
    return `${path}: expected const ${JSON.stringify(schema.const)}`;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => deepEqual(value, item))) {
    return `${path}: value is not one of the allowed enum values`;
  }

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.every((type) => typeof type === "string")) {
      return `${path}: invalid schema type`;
    }
    if (!types.some((type) => matchesType(value, type as string))) {
      return `${path}: expected type ${types.join(" | ")}`;
    }
  }

  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      const problem = validateJsonSchema(sub, value, path);
      if (problem) return problem;
    }
  }
  if (Array.isArray(schema.anyOf)) {
    if (!schema.anyOf.some((sub) => validateJsonSchema(sub, value, path) === undefined)) {
      return `${path}: must match at least one anyOf schema`;
    }
  }
  if (Array.isArray(schema.oneOf)) {
    const matches = schema.oneOf.filter((sub) => validateJsonSchema(sub, value, path) === undefined).length;
    if (matches !== 1) return `${path}: must match exactly one oneOf schema (matched ${matches})`;
  }
  if ("not" in schema && validateJsonSchema(schema.not, value, path) === undefined) {
    return `${path}: must not match the "not" schema`;
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      return `${path}: string is shorter than minLength ${schema.minLength}`;
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      return `${path}: string is longer than maxLength ${schema.maxLength}`;
    }
    if (typeof schema.pattern === "string") {
      try {
        if (!new RegExp(schema.pattern).test(value)) {
          return `${path}: string does not match pattern ${schema.pattern}`;
        }
      } catch {
        return `${path}: invalid schema pattern ${schema.pattern}`;
      }
    }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      return `${path}: number is less than minimum ${schema.minimum}`;
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      return `${path}: number is greater than maximum ${schema.maximum}`;
    }
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
      return `${path}: number must be greater than ${schema.exclusiveMinimum}`;
    }
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
      return `${path}: number must be less than ${schema.exclusiveMaximum}`;
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      return `${path}: array has fewer than minItems ${schema.minItems}`;
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      return `${path}: array has more than maxItems ${schema.maxItems}`;
    }
    if (schema.uniqueItems === true) {
      for (let i = 0; i < value.length; i++) {
        for (let j = i + 1; j < value.length; j++) {
          if (deepEqual(value[i], value[j])) return `${path}: array items must be unique`;
        }
      }
    }
    if (schema.items !== undefined) {
      if (Array.isArray(schema.items)) {
        for (let i = 0; i < Math.min(schema.items.length, value.length); i++) {
          const problem = validateJsonSchema(schema.items[i], value[i], `${path}[${i}]`);
          if (problem) return problem;
        }
      } else {
        for (let i = 0; i < value.length; i++) {
          const problem = validateJsonSchema(schema.items, value[i], `${path}[${i}]`);
          if (problem) return problem;
        }
      }
    }
  }

  if (isRecord(value)) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === "string" && !(key in value)) {
          return `${path}: missing required property "${key}"`;
        }
      }
    }
    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (key in value) {
        const problem = validateJsonSchema(propertySchema, value[key], childPath(path, key));
        if (problem) return problem;
      }
    }
    if (schema.additionalProperties !== undefined) {
      for (const key of Object.keys(value)) {
        if (key in properties) continue;
        const extraPath = childPath(path, key);
        if (schema.additionalProperties === false) {
          return `${extraPath}: unexpected additional property`;
        }
        if (schema.additionalProperties !== true) {
          const problem = validateJsonSchema(schema.additionalProperties, value[key], extraPath);
          if (problem) return problem;
        }
      }
    }
  }

  return undefined;
}
