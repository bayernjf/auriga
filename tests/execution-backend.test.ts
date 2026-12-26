import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LocalBackend,
  SandboxBackend,
  buildBackendEnvironment,
  createExecutionBackend,
  resolveBackendKind,
} from "../src/execution/index.js";
import { sandboxAvailable } from "../src/tools/sandbox.js";

const dirs: string[] = [];
function makeDir(prefix = "auriga-backend-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const node = JSON.stringify(process.execPath);

describe("execution backend capabilities (AU-91)", () => {
  it("declares accurate capabilities for LocalBackend", () => {
    const backend = new LocalBackend({ workspaceRoot: makeDir() });
    expect(backend.id).toBe("local");
    expect(backend.capabilities).toMatchObject({
      kind: "local",
      local: true,
      localFiles: true,
      sandboxed: false,
      available: true,
      exec: true,
      fileRead: true,
      fileWrite: true,
      directoryList: true,
      stat: true,
      cancel: true,
      cleanup: true,
      environment: "host",
      inheritsHostEnvironment: true,
      network: "host",
      maxOutputChars: 262_144,
    });
  });

  it("declares sandbox unavailability and fails closed when bubblewrap or platform support is missing", async () => {
    const missingLinux = new SandboxBackend({
      workspaceRoot: makeDir(),
      allowNetwork: false,
      platform: "linux",
      bwrapPath: "/nonexistent/bwrap-for-test",
    });
    expect(missingLinux.capabilities).toMatchObject({
      kind: "sandbox",
      local: true,
      localFiles: true,
      sandboxed: true,
      available: false,
      exec: false,
      environment: "filtered",
      inheritsHostEnvironment: false,
      network: "denied",
    });
    expect(missingLinux.capabilities.unavailableReason).toContain("bubblewrap (bwrap) was not found");
    const result = await missingLinux.exec({ command: "echo should-not-run" });
    expect(result.ok).toBe(false);
    expect(result.backend).toBe("sandbox");
    expect(result.error).toContain("bubblewrap (bwrap) was not found");

    const win32 = new SandboxBackend({ workspaceRoot: makeDir(), allowNetwork: false, platform: "win32" });
    expect(win32.capabilities.available).toBe(false);
    expect(win32.capabilities.unavailableReason).toContain("not supported on win32");

    const fakeLinux = new SandboxBackend({
      workspaceRoot: makeDir(),
      allowNetwork: false,
      platform: "linux",
      bwrapPath: process.execPath,
    });
    expect(fakeLinux.capabilities.available).toBe(true);
    expect(fakeLinux.capabilities.exec).toBe(true);
  });

  it("declares sandbox network and environment policy on darwin", () => {
    const backend = new SandboxBackend({
      workspaceRoot: makeDir(),
      allowNetwork: true,
      platform: "darwin",
      home: "/tmp/auriga-home",
    });
    expect(backend.capabilities).toMatchObject({
      kind: "sandbox",
      sandboxed: true,
      environment: "filtered",
      inheritsHostEnvironment: false,
      network: "allowed",
    });
    expect(backend.capabilities.available).toBe(sandboxAvailable("darwin"));
  });

  it("creates the backend selected by factory options and rejects conflicts", () => {
    const root = makeDir();
    expect(createExecutionBackend({ workspaceRoot: root })).toBeInstanceOf(LocalBackend);
    expect(createExecutionBackend({ workspaceRoot: root, backend: "local" })).toBeInstanceOf(LocalBackend);
    const sandbox = createExecutionBackend({
      workspaceRoot: root,
      sandbox: { mode: "workspace", allowNetwork: false },
    });
    expect(sandbox).toBeInstanceOf(SandboxBackend);
    expect(sandbox.capabilities.network).toBe("denied");
    const viaBackend = createExecutionBackend({ workspaceRoot: root, backend: "sandbox" });
    expect(viaBackend).toBeInstanceOf(SandboxBackend);
    expect(() =>
      createExecutionBackend({ workspaceRoot: root, backend: "local", sandbox: { mode: "workspace", allowNetwork: false } }),
    ).toThrow(/conflicts/);
    expect(resolveBackendKind({})).toBe("local");
    expect(resolveBackendKind({ sandbox: "off" })).toBe("local");
    expect(resolveBackendKind({ sandbox: "workspace" })).toBe("sandbox");
    expect(resolveBackendKind({ backend: "sandbox" })).toBe("sandbox");
  });

  it("filters credential-like keys for filtered/minimal policies and applies explicit overlays", () => {
    const source = {
      PATH: "/bin",
      HOME: "/home/me",
      LANG: "C",
      SAFE_VALUE: "ok",
      ANTHROPIC_API_KEY: "secret",
      MODEL_HUB_TOKEN: "token",
      AWS_SECRET_ACCESS_KEY: "aws",
      SOME_COOKIE: "cookie",
    };
    const filtered = buildBackendEnvironment("filtered", { OVERRIDE: "yes", SAFE_VALUE: undefined }, source);
    expect(filtered.PATH).toBe("/bin");
    expect(filtered.HOME).toBe("/home/me");
    expect(filtered.SAFE_VALUE).toBeUndefined();
    expect(filtered.ANTHROPIC_API_KEY).toBeUndefined();
    expect(filtered.MODEL_HUB_TOKEN).toBeUndefined();
    expect(filtered.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(filtered.SOME_COOKIE).toBeUndefined();
    expect(filtered.OVERRIDE).toBe("yes");

    const minimal = buildBackendEnvironment("minimal", undefined, source);
    expect(minimal.PATH).toBe("/bin");
    expect(minimal.LANG).toBe("C");
    expect(minimal.SAFE_VALUE).toBeUndefined();
    expect(minimal.HOME).toBeUndefined();
    expect(minimal.ANTHROPIC_API_KEY).toBeUndefined();

    const host = buildBackendEnvironment("host", undefined, source);
    expect(host.ANTHROPIC_API_KEY).toBe("secret");
  });
});

describe("LocalBackend exec", () => {
  it("captures stdout/stderr/exit code and supports direct argv without a shell", async () => {
    const root = makeDir();
    const backend = new LocalBackend({ workspaceRoot: root });
    const failed = await backend.exec({
      command: `${node} -e "console.log('out'); console.error('err'); process.exit(3)"`,
    });
    expect(failed).toMatchObject({
      ok: false,
      exitCode: 3,
      timedOut: false,
      aborted: false,
      cancelled: false,
      backend: "local",
    });
    expect(failed.stdout.trim()).toBe("out");
    expect(failed.stderr.trim()).toBe("err");
    expect(failed.output).toContain("[stderr]");
    expect(failed.error).toBe("exit code 3");

    const direct = await backend.exec({
      command: process.execPath,
      args: ["-e", "console.log(process.argv.slice(1).join('|'))", "a b", "c'd"],
      cwd: root,
    });
    expect(direct.ok).toBe(true);
    expect(direct.stdout.trim()).toBe("a b|c'd");
    expect(direct.exitCode).toBe(0);
  });

  it("limits noisy output per stream and reports truncation", async () => {
    const backend = new LocalBackend({ workspaceRoot: makeDir(), maxOutputChars: 2000 });
    const result = await backend.exec({
      command: `${node} -e "process.stdout.write('a'.repeat(1000) + 'b'.repeat(400000) + 'c'.repeat(1000))"`,
    });
    expect(result.ok).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.output).toContain("[truncated:");
    expect(result.output.length).toBeLessThan(10_000);
    expect(result.stdout.startsWith("a")).toBe(true);
    expect(result.stdout.endsWith("c")).toBe(true);
  });

  it("enforces timeout and abort with explicit result flags", async () => {
    const backend = new LocalBackend({ workspaceRoot: makeDir() });
    const timedOut = await backend.exec({
      command: `${node} -e "setTimeout(() => {}, 5000)"`,
      timeoutMs: 100,
      label: "script",
    });
    expect(timedOut).toMatchObject({ ok: false, timedOut: true, aborted: false, exitCode: null });
    expect(timedOut.error).toBe("script timed out after 100ms");

    const controller = new AbortController();
    const pending = backend.exec({
      command: `${node} -e "setTimeout(() => {}, 5000)"`,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 50);
    const aborted = await pending;
    expect(aborted).toMatchObject({ ok: false, timedOut: false, aborted: true, exitCode: null });
    expect(aborted.error).toBe("aborted by user");

    const preAborted = await backend.exec({
      command: "echo no",
      signal: AbortSignal.abort(),
    });
    expect(preAborted.aborted).toBe(true);
    expect(preAborted.error).toBe("aborted by user");
  });

  it("cancels a specific execution id and cancels all active executions on cleanup", async () => {
    const backend = new LocalBackend({ workspaceRoot: makeDir() });
    const first = backend.exec({ id: "job-1", command: `${node} -e "setTimeout(() => {}, 5000)"` });
    const second = backend.exec({ id: "job-2", command: `${node} -e "setTimeout(() => {}, 5000)"` });
    expect(await backend.cancel("job-1")).toBe(1);
    const firstResult = await first;
    expect(firstResult).toMatchObject({ id: "job-1", ok: false, cancelled: true, aborted: false });
    expect(firstResult.error).toBe("cancelled");
    expect(await backend.cancel("missing")).toBe(0);

    await backend.cleanup();
    const secondResult = await second;
    expect(secondResult).toMatchObject({ id: "job-2", cancelled: true });
    expect(await backend.cancel()).toBe(0);
  });

  it("rejects invalid requests and cwd outside the workspace", async () => {
    const root = makeDir();
    const outside = makeDir("auriga-outside-");
    const backend = new LocalBackend({ workspaceRoot: root });
    expect((await backend.exec({ command: "echo x", timeoutMs: 0 })).error).toContain("timeoutMs");
    expect((await backend.exec({ command: "echo x", maxOutputChars: 0 })).error).toContain("maxOutputChars");
    const escaped = await backend.exec({ command: "echo x", cwd: outside });
    expect(escaped.ok).toBe(false);
    expect(escaped.error).toContain("outside cwd");
  });

  it("applies the filtered env policy to child processes and explicit overlays", async () => {
    const root = makeDir();
    const prevKey = process.env.AURIGA_BACKEND_TEST_KEY;
    const prevSafe = process.env.AURIGA_BACKEND_TEST_SAFE;
    process.env.AURIGA_BACKEND_TEST_KEY = "do-not-leak";
    process.env.AURIGA_BACKEND_TEST_SAFE = "visible";
    try {
      const script = `${node} -e "console.log(JSON.stringify({key: process.env.AURIGA_BACKEND_TEST_KEY ?? null, safe: process.env.AURIGA_BACKEND_TEST_SAFE ?? null, extra: process.env.EXTRA_VALUE ?? null, path: Boolean(process.env.PATH)}))"`;
      const filtered = new LocalBackend({ workspaceRoot: root, envPolicy: "filtered" });
      const res = await filtered.exec({ command: script, env: { EXTRA_VALUE: "explicit" } });
      expect(res.ok).toBe(true);
      const parsed = JSON.parse(res.stdout.trim()) as { key: string | null; safe: string | null; extra: string | null; path: boolean };
      expect(parsed).toEqual({ key: null, safe: "visible", extra: "explicit", path: true });

      const host = new LocalBackend({ workspaceRoot: root });
      const hostRes = await host.exec({ command: script });
      expect(JSON.parse(hostRes.stdout.trim()).key).toBe("do-not-leak");
    } finally {
      if (prevKey === undefined) delete process.env.AURIGA_BACKEND_TEST_KEY;
      else process.env.AURIGA_BACKEND_TEST_KEY = prevKey;
      if (prevSafe === undefined) delete process.env.AURIGA_BACKEND_TEST_SAFE;
      else process.env.AURIGA_BACKEND_TEST_SAFE = prevSafe;
    }
  });
});

describe("LocalBackend file operations", () => {
  it("reads, writes, stats and lists inside the workspace", async () => {
    const root = makeDir();
    const backend = new LocalBackend({ workspaceRoot: root });
    await backend.write(join(root, "nested", "a.txt"), "hello");
    const read = await backend.read(join(root, "nested", "a.txt"));
    expect(read).toBe("hello");
    const buf = await backend.read("nested/a.txt", { encoding: "buffer" });
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.toString("utf8")).toBe("hello");
    const stat = await backend.stat("nested/a.txt");
    expect(stat.isFile()).toBe(true);
    expect(stat.isDirectory()).toBe(false);
    expect(stat.size).toBe(5);
    await backend.write("nested/b.txt", Buffer.from("bb"));
    const dir = await backend.readDir("nested");
    expect(dir.map((e) => e.name)).toEqual(["a.txt", "b.txt"]);
    expect(dir[0]!.isFile()).toBe(true);
    expect((await backend.stat("nested")).isDirectory()).toBe(true);
    expect((await backend.read("nested/a.txt", { maxBytes: 5 }))).toBe("hello");
    await expect(backend.read("nested/a.txt", { maxBytes: 4 })).rejects.toThrow(/file too large/);
  });

  it("enforces workspace boundaries and credential refusal at the backend layer", async () => {
    const root = makeDir();
    const outside = makeDir("auriga-outside-");
    writeFileSync(join(outside, "secret.txt"), "secret");
    const backend = new LocalBackend({ workspaceRoot: root });
    await expect(backend.read(join(outside, "secret.txt"))).rejects.toThrow(/outside cwd/);
    await expect(backend.write(join(outside, "new.txt"), "x")).rejects.toThrow(/outside cwd/);
    await expect(backend.stat(join(outside, "secret.txt"))).rejects.toThrow(/outside cwd/);
    await expect(backend.readDir(outside)).rejects.toThrow(/outside cwd/);
    await expect(backend.read(".env")).rejects.toThrow(/dotenv/);
    await expect(backend.write(".env", "SECRET=1")).rejects.toThrow(/dotenv/);
    expect(existsSync(join(outside, "new.txt"))).toBe(false);
  });
});

const nativeSandbox = sandboxAvailable();

describe.skipIf(!nativeSandbox)("SandboxBackend integration", () => {
  it("runs shell and argv commands inside the workspace sandbox with filtered env", async () => {
    const base = makeDir();
    const root = join(base, "ws");
    const outside = join(base, "outside");
    mkdirSync(root);
    mkdirSync(outside);
    const backend = new SandboxBackend({ workspaceRoot: root, allowNetwork: false });

    const args = await backend.exec({ command: "/bin/echo", args: ["a b", "c'd"] });
    expect(args.ok).toBe(true);
    expect(args.stdout.trim()).toBe("a b c'd");
    expect(args.backend).toBe("sandbox");

    const prev = process.env.AURIGA_BACKEND_TEST_KEY;
    process.env.AURIGA_BACKEND_TEST_KEY = "host-secret";
    try {
      const env = await backend.exec({ command: `${node} -e "console.log(process.env.AURIGA_BACKEND_TEST_KEY ?? 'hidden')"` });
      expect(env.ok).toBe(true);
      expect(env.stdout.trim()).toBe("hidden");
    } finally {
      if (prev === undefined) delete process.env.AURIGA_BACKEND_TEST_KEY;
      else process.env.AURIGA_BACKEND_TEST_KEY = prev;
    }

    const inside = await backend.exec({ command: "touch inside.txt", cwd: root });
    expect(inside.ok).toBe(true);
    expect(existsSync(join(root, "inside.txt"))).toBe(true);
    const denied = await backend.exec({ command: `touch "${join(outside, "escape.txt")}"`, cwd: root });
    expect(denied.ok).toBe(false);
    expect(existsSync(join(outside, "escape.txt"))).toBe(false);
  }, 60_000);
});
