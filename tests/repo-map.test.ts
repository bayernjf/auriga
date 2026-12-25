import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { estimateTokens } from "../src/context/budget.js";
import { extractSymbols, RepositoryMap } from "../src/context/repo-map.js";
import { RepoMapAssembler } from "../src/context/repo-map-assembler.js";
import { FullReplayAssembler, type Session } from "../src/session.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "auriga-repo-map-")));
  dirs.push(dir);
  return dir;
}
function write(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("extractSymbols", () => {
  it("extracts common TypeScript declarations without requiring a valid AST", () => {
    const symbols = extractSymbols("src/example.ts", [
      "export interface User { name: string }",
      "export type Id = string;",
      "export class UserService {",
      "  async load(id: Id) {",
      "    if (id) { return; }",
      "  }",
      "}",
      "export async function main() {}",
      "export const VERSION = '1';",
      "function broken( {",
    ].join("\n"));
    expect(symbols.map((symbol) => symbol.name)).toEqual(["User", "Id", "UserService", "load", "main", "VERSION", "broken"]);
    expect(symbols.find((symbol) => symbol.name === "load")?.line).toBe(4);
  });

  it("supports Python, Go, Rust, JVM and C-family declarations", () => {
    expect(extractSymbols("a.py", "class Store:\n    def load(self):\n").map((s) => s.name)).toEqual(["Store", "load"]);
    expect(extractSymbols("a.go", "package a\nfunc New() *T {}\ntype T struct {}\n").map((s) => s.name)).toEqual(["New", "T"]);
    expect(extractSymbols("a.rs", "pub struct User;\npub trait Load {}\npub fn run() {}\n").map((s) => s.name)).toEqual(["User", "Load", "run"]);
    expect(extractSymbols("A.java", "public class A {\n  public void run() {\n  }\n}\n").map((s) => s.name)).toEqual(["A", "run"]);
    expect(extractSymbols("a.c", "typedef struct User User;\nint main(void) {\n}\n").map((s) => s.name)).toEqual(["User", "main"]);
  });

  it("ignores unsupported files and control-flow false positives", () => {
    expect(extractSymbols("README.md", "class Fake {}\n")).toEqual([]);
    const symbols = extractSymbols("a.ts", "function f() {\n  if (ok) {\n    for (;;) {\n  }\n}\n");
    expect(symbols.map((s) => s.name)).toEqual(["f"]);
  });
});

describe("RepositoryMap", () => {
  it("scans source files while skipping generated, hidden and symlinked trees", async () => {
    const root = tempDir();
    write(join(root, "src", "auth.ts"), "export class AuthService {}\n");
    write(join(root, "node_modules", "dep.ts"), "export class Dependency {}\n");
    write(join(root, "dist", "old.ts"), "export class Generated {}\n");
    write(join(root, ".hidden", "secret.ts"), "export class Hidden {}\n");
    const outside = tempDir();
    write(join(outside, "outside.ts"), "export class Outside {}\n");
    symlinkSync(outside, join(root, "linked"));
    const report = await new RepositoryMap(root).build("auth");
    expect(report.scannedFiles).toBe(1);
    expect(report.text).toContain("src/auth.ts:1 class AuthService");
    expect(report.text).not.toMatch(/Dependency|Generated|Hidden|Outside/);
    expect(report.omittedFiles).toBe(1);
  });

  it("ranks path and symbol matches above unrelated declarations", async () => {
    const root = tempDir();
    write(join(root, "src", "billing.ts"), "export class Invoice {}\nexport function total() {}\n");
    write(join(root, "src", "auth.ts"), "export class AuthService {}\nexport function login() {}\n");
    const map = new RepositoryMap(root);
    const billing = await map.build("billing");
    expect(billing.text.indexOf("src/billing.ts")).toBeLessThan(billing.text.indexOf("src/auth.ts"));
    const login = await map.build("login");
    expect(login.text.indexOf("function login")).toBeLessThan(login.text.indexOf("class AuthService"));
    expect(login.text.indexOf("src/billing.ts")).toBeGreaterThan(login.text.indexOf("src/auth.ts"));
  });

  it("matches CamelCase symbols against compact repository paths", async () => {
    const root = tempDir();
    write(join(root, "src", "context", "repo-map.ts"), "export class RepositoryMap {}\nexport function render() {}\n");
    write(join(root, "src", "memory", "index-render.ts"), "export function renderMemoryIndex() {}\n");
    const report = await new RepositoryMap(root).build("RepositoryMap render and index");
    expect(report.text.indexOf("class RepositoryMap")).toBeLessThan(report.text.indexOf("function renderMemoryIndex"));
  });

  it("enforces the token and symbol budgets and names omitted symbols", async () => {
    const root = tempDir();
    write(join(root, "many.ts"), Array.from({ length: 100 }, (_, i) => `export function symbol${i}() {}`).join("\n"));
    const report = await new RepositoryMap(root, { maxTokens: 120, maxSymbols: 7 }).build("symbol");
    expect(report.includedSymbols).toBe(7);
    expect(report.omittedSymbols).toBe(93);
    expect(report.text).toContain("omitted 93 more symbol(s)");
    expect(report.estimatedTokens).toBeLessThanOrEqual(120);
    expect(estimateTokens(report.text)).toBe(report.estimatedTokens);
  });

  it("omits the whole section when even the header cannot fit", async () => {
    const root = tempDir();
    write(join(root, "a.ts"), "export function a() {}\n");
    const report = await new RepositoryMap(root, { maxTokens: 1 }).build("a");
    expect(report.text).toBe("");
    expect(report.omittedSymbols).toBe(1);
  });

  it("counts the header and omission notes inside the hard token ceiling", async () => {
    const root = tempDir();
    write(join(root, "a.ts"), "export function alpha() {}\n");
    write(join(root, "b.ts"), "export function beta() {}\n");
    const report = await new RepositoryMap(root, { maxTokens: 30, maxFiles: 1 }).build("alpha");
    expect(report.estimatedTokens).toBeLessThanOrEqual(30);
    expect(report.text === "" || report.text.startsWith("Repository map")).toBe(true);
  });

  it("returns an empty report instead of failing on an unreadable or missing tree", async () => {
    const report = await new RepositoryMap(join(tempDir(), "missing")).build("goal");
    expect(report.text).toBe("");
    expect(report.totalSymbols).toBe(0);
  });

  it("indexes once and refreshes ranking for each new query", async () => {
    const root = tempDir();
    write(join(root, "alpha.ts"), "export function alpha() {}\n");
    write(join(root, "beta.ts"), "export function beta() {}\n");
    const map = new RepositoryMap(root);
    expect((await map.build("alpha")).text.startsWith("Repository map")).toBe(true);
    write(join(root, "later.ts"), "export function later() {}\n");
    expect((await map.build("later")).text).not.toContain("later.ts");
    expect((await map.build("beta")).text.indexOf("beta.ts")).toBeLessThan((await map.build("beta")).text.indexOf("alpha.ts"));
  });
});

describe("RepoMapAssembler", () => {
  function session(cwd: string, content: string): Session {
    return {
      id: "s",
      config: { cwd, maxTurns: 5, maxOutputTokens: 1000 },
      messages: [{ role: "user", content }],
      turns: 0,
    };
  }

  it("adds the section only when the assembler is wrapped", async () => {
    const root = tempDir();
    write(join(root, "a.ts"), "export function alpha() {}\n");
    const base = new FullReplayAssembler("base");
    const oldMessages = await base.build(session(root, "alpha"), []);
    const wrapped = new RepoMapAssembler(base, root, {});
    const messages = await wrapped.build(session(root, "alpha"), []);
    expect(messages[0]?.content).not.toBe(oldMessages[0]?.content);
    expect(messages[0]?.content).toContain("base\n\nRepository map:");
    expect(messages[0]?.content).toContain("a.ts:1 function alpha");
  });

  it("places the map after AGENTS/memory/host text and before the tool list", async () => {
    const root = tempDir();
    write(join(root, "a.ts"), "export function alpha() {}\n");
    const base = new FullReplayAssembler("base\n\nProject instructions (AGENTS.md):\nrules\n\nMemory:\nmem\n\nhost appendix");
    const assembler = new RepoMapAssembler(base, root, {});
    const messages = await assembler.build(session(root, "alpha"), []);
    const text = String(messages[0]?.content);
    expect(text.indexOf("host appendix")).toBeLessThan(text.indexOf("Repository map:"));
    expect(text.indexOf("Repository map:")).toBeLessThan(text.indexOf("Available tools:"));
    expect(messages[1]).toEqual({ role: "user", content: "alpha" });
  });

  it("does not alter messages when the map is empty", async () => {
    const root = tempDir();
    const base = new FullReplayAssembler("base");
    const expected = await base.build(session(root, "goal"), []);
    const actual = await new RepoMapAssembler(base, root, {}).build(session(root, "goal"), []);
    expect(actual).toEqual(expected);
  });
});
