import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  defaultModelConfigPath,
  loadModelConfigFile,
  parseModelConfig,
  resolveModel,
} from "../src/model/config.js";

const temps: string[] = [];
function tempDir(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `auriga-model-config-${name}-`));
  temps.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

describe("parseModelConfig", () => {
  it("parses the hub shape", () => {
    const source = parseModelConfig(
      JSON.stringify({ hubUrl: "http://127.0.0.1:8791", hubToken: "t", model: "doubao-seed-evolving" }),
    );
    expect(source.kind).toBe("hub");
    if (source.kind !== "hub") throw new Error("expected hub");
    expect(source.hubUrl).toBe("http://127.0.0.1:8791");
    expect(source.model).toBe("doubao-seed-evolving");
  });

  it("parses the direct shape", () => {
    const source = parseModelConfig(
      JSON.stringify({ baseUrl: "https://ark.example/api/v3", apiKey: "k", model: "m" }),
    );
    expect(source.kind).toBe("openai");
  });

  it("rejects unknown keys so typos fail loudly", () => {
    expect(() => parseModelConfig(JSON.stringify({ hubUrl: "u", hubToken: "t", tokn: "typo" }))).toThrow(
      /unknown keys/,
    );
  });

  it("rejects a missing hubToken", () => {
    expect(() => parseModelConfig(JSON.stringify({ hubUrl: "u" }))).toThrow(/hubToken/);
  });

  it("rejects a missing apiKey in the direct shape", () => {
    expect(() => parseModelConfig(JSON.stringify({ baseUrl: "u", model: "m" }))).toThrow(/apiKey/);
  });

  it("rejects a document with neither shape", () => {
    expect(() => parseModelConfig(JSON.stringify({ nothing: true }))).toThrow(/expected hubUrl/);
  });

  it("rejects invalid JSON", () => {
    expect(() => parseModelConfig("{ nope")).toThrow(/not valid JSON/);
  });

  it("accepts an optional requestTimeoutMs in both shapes", () => {
    const hub = parseModelConfig(JSON.stringify({ hubUrl: "http://hub", hubToken: "t", requestTimeoutMs: 120_000 }));
    expect(hub.kind === "hub" ? hub.requestTimeoutMs : undefined).toBe(120_000);
    const direct = parseModelConfig(
      JSON.stringify({ baseUrl: "https://x", apiKey: "k", model: "m", requestTimeoutMs: 90_000 }),
    );
    expect(direct.kind === "openai" ? direct.requestTimeoutMs : undefined).toBe(90_000);
  });

  it("leaves requestTimeoutMs absent when it is not configured", () => {
    expect(parseModelConfig(JSON.stringify({ hubUrl: "http://hub", hubToken: "t" }))).not.toHaveProperty(
      "requestTimeoutMs",
    );
  });

  it("rejects a requestTimeoutMs that is not a positive integer", () => {
    for (const bad of [0, -1, 1.5, "1000"]) {
      const text = JSON.stringify({ hubUrl: "http://hub", hubToken: "t", requestTimeoutMs: bad });
      expect(() => parseModelConfig(text)).toThrow(/requestTimeoutMs: expected a positive integer/);
    }
  });

  it("accepts an optional firstResponseTimeoutMs in both shapes", () => {
    const hub = parseModelConfig(JSON.stringify({ hubUrl: "http://hub", hubToken: "t", firstResponseTimeoutMs: 30_000 }));
    expect(hub.kind === "hub" ? hub.firstResponseTimeoutMs : undefined).toBe(30_000);
    const direct = parseModelConfig(
      JSON.stringify({ baseUrl: "https://x", apiKey: "k", model: "m", firstResponseTimeoutMs: 45_000 }),
    );
    expect(direct.kind === "openai" ? direct.firstResponseTimeoutMs : undefined).toBe(45_000);
  });

  it("leaves firstResponseTimeoutMs absent when it is not configured", () => {
    expect(parseModelConfig(JSON.stringify({ hubUrl: "http://hub", hubToken: "t" }))).not.toHaveProperty(
      "firstResponseTimeoutMs",
    );
  });

  it("rejects a firstResponseTimeoutMs that is not a positive integer", () => {
    for (const bad of [0, -1, 1.5, "1000"]) {
      const text = JSON.stringify({ hubUrl: "http://hub", hubToken: "t", firstResponseTimeoutMs: bad });
      expect(() => parseModelConfig(text)).toThrow(/firstResponseTimeoutMs: expected a positive integer/);
    }
  });

  it("accepts an optional streamIdleTimeoutMs in both shapes", () => {
    const hub = parseModelConfig(JSON.stringify({ hubUrl: "http://hub", hubToken: "t", streamIdleTimeoutMs: 30_000 }));
    expect(hub.kind === "hub" ? hub.streamIdleTimeoutMs : undefined).toBe(30_000);
    const direct = parseModelConfig(
      JSON.stringify({ baseUrl: "https://x", apiKey: "k", model: "m", streamIdleTimeoutMs: 45_000 }),
    );
    expect(direct.kind === "openai" ? direct.streamIdleTimeoutMs : undefined).toBe(45_000);
  });

  it("leaves streamIdleTimeoutMs absent when it is not configured", () => {
    expect(parseModelConfig(JSON.stringify({ hubUrl: "http://hub", hubToken: "t" }))).not.toHaveProperty(
      "streamIdleTimeoutMs",
    );
  });

  it("rejects a streamIdleTimeoutMs that is not a positive integer", () => {
    for (const bad of [0, -1, 1.5, "1000"]) {
      const text = JSON.stringify({ hubUrl: "http://hub", hubToken: "t", streamIdleTimeoutMs: bad });
      expect(() => parseModelConfig(text)).toThrow(/streamIdleTimeoutMs: expected a positive integer/);
    }
  });

  it("accepts an optional contextWindowTokens in both shapes", () => {
    const hub = parseModelConfig(JSON.stringify({ hubUrl: "http://hub", hubToken: "t", contextWindowTokens: 128_000 }));
    expect(hub.kind === "hub" ? hub.contextWindowTokens : undefined).toBe(128_000);
    const direct = parseModelConfig(
      JSON.stringify({ baseUrl: "https://x", apiKey: "k", model: "m", contextWindowTokens: 32_000 }),
    );
    expect(direct.kind === "openai" ? direct.contextWindowTokens : undefined).toBe(32_000);
  });

  it("leaves contextWindowTokens absent when it is not configured", () => {
    expect(parseModelConfig(JSON.stringify({ hubUrl: "http://hub", hubToken: "t" }))).not.toHaveProperty(
      "contextWindowTokens",
    );
  });

  it("rejects a contextWindowTokens that is not a positive integer", () => {
    for (const bad of [0, -1, 1.5, "1000"]) {
      const text = JSON.stringify({ hubUrl: "http://hub", hubToken: "t", contextWindowTokens: bad });
      expect(() => parseModelConfig(text)).toThrow(/contextWindowTokens: expected a positive integer/);
    }
  });

  it("accepts and deduplicates fallbackModels in both shapes", () => {
    const hub = parseModelConfig(
      JSON.stringify({ hubUrl: "http://hub", hubToken: "t", fallbackModels: ["backup", " back2 ", "backup"] }),
    );
    expect(hub.kind === "hub" ? hub.fallbackModels : undefined).toEqual(["backup", "back2"]);
    const direct = parseModelConfig(
      JSON.stringify({ baseUrl: "https://x", apiKey: "k", model: "m", fallbackModels: ["m2"] }),
    );
    expect(direct.kind === "openai" ? direct.fallbackModels : undefined).toEqual(["m2"]);
    expect(parseModelConfig(JSON.stringify({ hubUrl: "http://hub", hubToken: "t" }))).not.toHaveProperty(
      "fallbackModels",
    );
  });

  it("accepts fallback objects with an independent endpoint and timeout overrides", () => {
    const parsed = parseModelConfig(
      JSON.stringify({
        baseUrl: "https://primary.example/v1",
        apiKey: "primary-key",
        model: "primary",
        fallbackModels: [
          {
            model: " backup ",
            baseUrl: "https://backup.example/v1",
            apiKey: "backup-key",
            requestTimeoutMs: 120000,
            firstResponseTimeoutMs: 30000,
            streamIdleTimeoutMs: 30000,
          },
          {
            model: "backup",
            baseUrl: "https://backup.example/v1",
            apiKey: "backup-key",
            requestTimeoutMs: 120000,
            firstResponseTimeoutMs: 30000,
            streamIdleTimeoutMs: 30000,
          },
          "same-endpoint",
          { model: "same-endpoint-with-timeout", firstResponseTimeoutMs: 15000 },
        ],
      }),
    );
    expect(parsed.kind === "openai" ? parsed.fallbackModels : undefined).toEqual([
      {
        model: "backup",
        baseUrl: "https://backup.example/v1",
        apiKey: "backup-key",
        requestTimeoutMs: 120000,
        firstResponseTimeoutMs: 30000,
        streamIdleTimeoutMs: 30000,
      },
      "same-endpoint",
      { model: "same-endpoint-with-timeout", firstResponseTimeoutMs: 15000 },
    ]);
  });

  it("rejects malformed fallbackModels", () => {
    for (const bad of ["backup", [""], ["ok", 1], [null]]) {
      const text = JSON.stringify({ baseUrl: "https://x", apiKey: "k", model: "m", fallbackModels: bad });
      expect(() => parseModelConfig(text)).toThrow(/fallbackModels/);
    }
  });

  it("validates fallback object fields fail closed", () => {
    const badObjects: Array<[unknown, RegExp]> = [
      [{}, /fallbackModels\[0\]\.model/],
      [{ model: "x", baseUrl: "https://b" }, /baseUrl and apiKey must be provided together/],
      [{ model: "x", apiKey: "k" }, /baseUrl and apiKey must be provided together/],
      [{ model: "x", baseUrl: "", apiKey: "k" }, /fallbackModels\[0\]\.baseUrl/],
      [{ model: "x", unknown: true }, /unknown keys for fallback object/],
      [{ model: "x", firstResponseTimeoutMs: 0 }, /fallbackModels\[0\]\.firstResponseTimeoutMs/],
    ];
    for (const [item, pattern] of badObjects) {
      const text = JSON.stringify({ baseUrl: "https://x", apiKey: "k", model: "m", fallbackModels: [item] });
      expect(() => parseModelConfig(text)).toThrow(pattern);
    }
  });
});

describe("resolveModel", () => {
  const hubEnv = { MODEL_HUB_URL: "http://hub", MODEL_HUB_TOKEN: "tok" };

  it("prefers the hub env over a config file", () => {
    const home = tempDir("hub-wins");
    mkdirSync(join(home, ".auriga"), { recursive: true });
    writeFileSync(join(home, ".auriga", "model.json"), JSON.stringify({ baseUrl: "b", apiKey: "k", model: "m" }));
    const resolved = resolveModel({ env: hubEnv, home });
    expect(resolved.kind).toBe("hub");
  });

  it("uses the direct env when the hub env is incomplete", () => {
    const resolved = resolveModel({
      env: { MODEL_HUB_URL: "http://hub", MODEL_HUB_BASE_URL: "b", MODEL_HUB_API_KEY: "k", MODEL_NAME: "m" },
      home: tempDir("direct-env"),
    });
    expect(resolved.kind).toBe("openai");
  });

  it("falls back to the config file in the home directory", () => {
    const home = tempDir("home-file");
    mkdirSync(join(home, ".auriga"), { recursive: true });
    writeFileSync(
      join(home, ".auriga", "model.json"),
      JSON.stringify({ hubUrl: "http://hub", hubToken: "tok" }),
    );
    const resolved = resolveModel({ env: {}, home });
    expect(resolved.kind).toBe("hub");
  });

  it("ignores a missing default config file and returns mock", () => {
    expect(resolveModel({ env: {}, home: tempDir("no-file") }).kind).toBe("mock");
  });

  it("throws when an explicitly requested config file is missing", () => {
    expect(() =>
      resolveModel({ env: {}, home: tempDir("explicit"), explicitPath: join(tempDir("explicit2"), "nope.json") }),
    ).toThrow(/not found/);
  });

  it("prefers an explicit path over the default home location", () => {
    const home = tempDir("explicit-wins-home");
    mkdirSync(join(home, ".auriga"), { recursive: true });
    writeFileSync(join(home, ".auriga", "model.json"), JSON.stringify({ hubUrl: "http://home", hubToken: "t" }));
    const dir = tempDir("explicit-wins");
    const path = join(dir, "model.json");
    writeFileSync(path, JSON.stringify({ baseUrl: "https://explicit", apiKey: "k", model: "m" }));
    const resolved = resolveModel({ env: {}, home, explicitPath: path });
    expect(resolved.kind).toBe("openai");
  });
});

describe("loadModelConfigFile / defaultModelConfigPath", () => {
  it("places the default config under ~/.auriga/model.json", () => {
    expect(defaultModelConfigPath("/Users/someone")).toBe("/Users/someone/.auriga/model.json");
  });

  it("loads a valid file", () => {
    const dir = tempDir("load");
    const path = join(dir, "model.json");
    writeFileSync(path, JSON.stringify({ baseUrl: "https://x", apiKey: "k", model: "m" }));
    expect(loadModelConfigFile(path).kind).toBe("openai");
  });

  it("throws for a missing file", () => {
    expect(() => loadModelConfigFile(join(tempDir("load-missing"), "none.json"))).toThrow(/not found/);
  });
});
