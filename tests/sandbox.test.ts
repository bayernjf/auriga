import { afterEach, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "../src/cli/args.js";
import { SandboxBackend, cleanupSandboxHome } from "../src/execution/sandbox.js";
import { runShellTool } from "../src/tools/builtin/run-shell.js";
import {
  SANDBOX_EXEC,
  buildSandboxProfile,
  escapeSchemeString,
  findBwrapPath,
  sandboxAvailable,
  sandboxBackendInfo,
  sandboxUnavailableError,
  wrapShellCommand,
} from "../src/tools/sandbox.js";

const dirs: string[] = [];
function makeDir(prefix = "auriga-sandbox-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("sandbox home cleanup", () => {
  it("retries transient failures and swallows cleanup errors", () => {
    const calls: Array<{ path: string; options: unknown }> = [];
    expect(() =>
      cleanupSandboxHome("/tmp/auriga-sandbox-home-test", (path, options) => {
        calls.push({ path, options });
        throw Object.assign(new Error("directory not empty"), { code: "ENOTEMPTY" });
      }),
    ).not.toThrow();
    expect(calls).toEqual([
      {
        path: "/tmp/auriga-sandbox-home-test",
        options: { recursive: true, force: true, maxRetries: 5, retryDelay: 50 },
      },
    ]);
  });
});

describe("sandbox profile", () => {
  it("denies network and file writes outside the workspace by default", () => {
    const profile = buildSandboxProfile({ cwd: "/work/project", allowNetwork: false, home: "/Users/me" });
    expect(profile).toContain("(version 1)");
    expect(profile).toContain("(allow default)");
    expect(profile).toContain("(deny network*)");
    expect(profile).toContain("(deny file-write*)");
    expect(profile).toContain('(subpath "/work/project")');
    expect(profile).toContain('(subpath "/private/tmp")');
    expect(profile.match(/\(subpath "\/private\/tmp"\)/g)).toHaveLength(1);
    expect(profile).toContain('(subpath "/Users/me/.auriga")');
    // Last matching rule wins: allows come after the deny.
    expect(profile.indexOf("(deny file-write*)")).toBeLessThan(profile.indexOf("(allow file-write*"));
  });

  it("omits the network deny when network is allowed", () => {
    const profile = buildSandboxProfile({ cwd: "/work", allowNetwork: true, home: "/home/me" });
    expect(profile).not.toContain("(deny network*)");
    expect(profile).toContain("(allow file-write*");
  });

  it("can allow localhost network while denying external network", () => {
    const profile = buildSandboxProfile({
      cwd: "/work",
      allowNetwork: false,
      allowLoopbackNetwork: true,
      home: "/home/me",
    });
    const deny = profile.indexOf("(deny network*)");
    expect(deny).toBeGreaterThan(-1);
    expect(profile.indexOf('(allow network-bind (local ip "localhost:*"))')).toBeGreaterThan(deny);
    expect(profile.indexOf('(allow network-inbound (local ip "localhost:*"))')).toBeGreaterThan(deny);
    expect(profile.indexOf('(allow network-outbound (remote ip "localhost:*"))')).toBeGreaterThan(deny);
    expect(profile).not.toContain('(remote ip "*:*")');
  });

  it("escapes quotes and backslashes in paths", () => {
    expect(escapeSchemeString('/tmp/a"b\\c')).toBe('/tmp/a\\"b\\\\c');
    const profile = buildSandboxProfile({ cwd: '/tmp/a"b', allowNetwork: false, home: "/home/me" });
    expect(profile).toContain('(subpath "/tmp/a\\"b")');
  });

  it("wraps the command in sandbox-exec with sh -c", () => {
    const wrapped = wrapShellCommand("echo hi", {
      cwd: "/work",
      allowNetwork: false,
      home: "/home/me",
      platform: "darwin",
    });
    expect(wrapped.file).toBe(SANDBOX_EXEC);
    expect(wrapped.args.slice(0, 3)).toEqual(["-p", expect.stringContaining("(version 1)"), "/bin/sh"]);
    expect(wrapped.args.slice(3)).toEqual(["-c", "echo hi"]);
  });

  it("builds bubblewrap arguments for workspace, network and read isolation", () => {
    // Use any existing executable path so the builder runs on macOS too; the
    // directories must exist because bwrap bind mounts cannot target missing paths.
    const fakeBwrap = process.execPath;
    const cwd = realpathSync(makeDir());
    const sandboxHome = realpathSync(makeDir("auriga-bwrap-home-"));
    const readable = realpathSync(makeDir("auriga-bwrap-readable-"));
    const base = wrapShellCommand("echo hi", {
      cwd,
      allowNetwork: false,
      home: "/home/me",
      platform: "linux",
      bwrapPath: fakeBwrap,
    });
    expect(base.file).toBe(fakeBwrap);
    expect(base.args).toContain("--ro-bind");
    expect(base.args).toContain("--unshare-all");
    expect(base.args).not.toContain("--share-net");
    expect(base.args).not.toContain("--ro-bind-try");
    expect(base.args).toContain("--tmpfs");
    expect(base.args.join(" ")).toContain("--tmpfs /tmp");
    expect(base.args.join(" ")).not.toContain("--bind /tmp /tmp");
    expect(base.args.join(" ")).toContain(`--bind ${cwd} ${cwd}`);
    expect(base.args.slice(-4)).toEqual(["--", "/bin/sh", "-c", "echo hi"]);

    const net = wrapShellCommand("echo hi", {
      cwd: "/work",
      allowNetwork: true,
      home: "/home/me",
      platform: "linux",
      bwrapPath: fakeBwrap,
    });
    expect(net.args).toContain("--share-net");

    const isolated = wrapShellCommand("echo hi", {
      cwd,
      allowNetwork: false,
      allowLoopbackNetwork: true,
      home: "/home/me",
      isolateReads: true,
      sandboxHome,
      readableDirs: [readable],
      platform: "linux",
      bwrapPath: fakeBwrap,
    });
    expect(isolated.args).not.toContain("--ro-bind");
    expect(isolated.args).toContain("--ro-bind-try");
    expect(isolated.args).not.toContain("--share-net");
    expect(isolated.args).toContain("--unshare-all");
    const isolatedText = isolated.args.join(" ");
    expect(isolatedText).toContain("--ro-bind-try /usr /usr");
    expect(isolatedText).toContain(`--ro-bind-try ${readable} ${readable}`);
    expect(isolatedText).toContain(`--bind ${cwd} ${cwd}`);
    expect(isolatedText).toContain(`--bind ${sandboxHome} ${sandboxHome}`);
    // The host /tmp itself is not writable or readable in isolated mode.
    expect(isolatedText).not.toContain("--bind /tmp /tmp");
    expect(isolated.args[isolated.args.length - 1]).toContain("ip link set lo up");
    expect(isolated.args[isolated.args.length - 1]).toContain("echo hi");
  });

  it("reports availability by platform", () => {
    expect(sandboxAvailable("linux", "/nonexistent/bwrap-for-test")).toBe(false);
    expect(sandboxAvailable("linux", process.execPath)).toBe(true);
    expect(sandboxAvailable("linux")).toBe(findBwrapPath() !== undefined);
    expect(sandboxAvailable("win32")).toBe(false);
    expect(sandboxAvailable("darwin")).toBe(existsSync(SANDBOX_EXEC));
  });

  it("describes the sandbox backend for doctor and eval fallback reporting", () => {
    const present = sandboxBackendInfo("linux", process.execPath);
    expect(present).toMatchObject({
      platform: "linux",
      wrapper: "bubblewrap",
      available: true,
      wrapperPath: process.execPath,
      readIsolationSupported: true,
    });
    expect(present.reason).toBeUndefined();

    const missing = sandboxBackendInfo("linux", "/nonexistent/bwrap-for-test");
    expect(missing.available).toBe(false);
    expect(missing.readIsolationSupported).toBe(false);
    expect(missing.reason).toContain("bubblewrap (bwrap) was not found");

    expect(sandboxBackendInfo("win32")).toMatchObject({
      wrapper: "unsupported",
      available: false,
      readIsolationSupported: false,
    });
  });

  it("fails closed with an explicit message on unavailable platforms", () => {
    expect(sandboxUnavailableError("linux", "/nonexistent/bwrap-for-test")).toContain("bubblewrap (bwrap) was not found");
    expect(sandboxUnavailableError("win32")).toContain("not supported on win32");
    if (existsSync(SANDBOX_EXEC)) expect(sandboxUnavailableError("darwin")).toBeUndefined();
    else expect(sandboxUnavailableError("darwin")).toContain("was not found");
  });

  it("parses --sandbox, --sandbox-network and --sandbox-read-isolation, rejecting bad modes", () => {
    const args = parseArgs([
      "--sandbox",
      "workspace",
      "--sandbox-network",
      "--sandbox-loopback",
      "--sandbox-read-isolation",
      "go",
    ]);
    expect(args.sandbox).toBe("workspace");
    expect(args.sandboxNetwork).toBe(true);
    expect(args.sandboxLoopback).toBe(true);
    expect(args.sandboxReadIsolation).toBe(true);
    const off = parseArgs(["--sandbox", "off", "go"]);
    expect(off.sandbox).toBe("off");
    expect(off.sandboxLoopback).toBeUndefined();
    expect(off.sandboxReadIsolation).toBeUndefined();
    const bad = parseArgs(["--sandbox", "chroot", "go"]);
    expect(bad.usageError).toContain("--sandbox");
    expect(parseArgs(["--sandbox-loopback", "go"]).usageError).toContain("requires the sandbox");
    expect(parseArgs(["--backend", "local", "--sandbox-loopback", "go"]).usageError).toContain(
      "requires the sandbox",
    );
    expect(parseArgs(["--sandbox-read-isolation", "go"]).usageError).toContain("requires the sandbox");
    expect(parseArgs(["--backend", "local", "--sandbox-read-isolation", "go"]).usageError).toContain(
      "requires the sandbox",
    );
  });

  it("default-denies host reads except explicit allow paths when isolateReads is on", () => {
    const profile = buildSandboxProfile({
      cwd: "/work/project",
      allowNetwork: false,
      home: "/Users/me",
      isolateReads: true,
      sandboxHome: "/private/tmp/auriga-sandbox-home-x",
      readableDirs: ["/opt/tools"],
    });
    const deny = profile.indexOf("(deny file-read-data)");
    expect(deny).toBeGreaterThan(-1);
    expect(profile).not.toContain("(deny file-read-data (subpath");
    expect(profile.indexOf("(allow file-read-data")).toBeGreaterThan(deny);
    expect(profile).toContain('(subpath "/work/project")');
    expect(profile).toContain('(subpath "/private/tmp/auriga-sandbox-home-x")');
    expect(profile).toContain('(subpath "/opt/tools")');
    expect(profile).not.toContain('(subpath "/Users/me/.auriga")');
    // Only the workspace, synthetic HOME, runtime/system dirs and explicit
    // readableDirs are in the read/write allow lists; host home and global
    // /tmp are denied and not re-admitted.
    const writeAllow = profile.slice(profile.indexOf("(allow file-write*"), deny);
    const readAllow = profile.slice(profile.indexOf("(allow file-read-data"));
    for (const allow of [writeAllow, readAllow]) {
      expect(allow).toContain('(subpath "/work/project")');
      expect(allow).toContain('(subpath "/private/tmp/auriga-sandbox-home-x")');
      expect(allow).not.toContain('(subpath "/tmp")');
      expect(allow).not.toContain('(subpath "/private/tmp")');
      expect(allow).not.toContain('(subpath "/Users/me")');
    }
    expect(readAllow).toContain('(literal "/")');
    expect(readAllow).toContain('(subpath "/System")');
    expect(readAllow).toContain('(subpath "/usr")');
    // Allow-list entries come after the deny: last matching rule wins.
    const allowStart = profile.indexOf("(allow file-read-data");
    expect(profile.slice(allowStart)).toContain('(subpath "/work/project")');
  });
});

describe.skipIf(!sandboxAvailable())("workspace sandbox loopback", () => {
  it("allows localhost test servers and denies them on macOS without allowLoopbackNetwork", async () => {
    const cwd = makeDir("auriga-sandbox-loopback-");
    const script =
      "node -e \"const http=require('http');const s=http.createServer((q,r)=>r.end('ok'));s.listen(0,'127.0.0.1',()=>{const p=s.address().port;fetch('http://127.0.0.1:'+p).then(r=>r.text()).then(t=>{s.close();process.exit(t==='ok'?0:1)}).catch(()=>{s.close();process.exit(2)})})\"";
    const denied = await runShellTool.execute(
      { command: script },
      { cwd, sandbox: { mode: "workspace", allowNetwork: false } },
    );
    // macOS SBPL shares the host network stack and denies loopback by default.
    // Linux bwrap already runs in a private network namespace where loopback
    // is isolated from the host, so self-bound local servers may work without
    // the opt-in; host access remains blocked either way.
    if (process.platform === "darwin") expect(denied.ok).toBe(false);

    const allowed = await runShellTool.execute(
      { command: script },
      { cwd, sandbox: { mode: "workspace", allowNetwork: false, allowLoopbackNetwork: true } },
    );
    expect(allowed.ok).toBe(true);
  }, 60_000);

  it("allows loopback through SandboxBackend while external network stays denied", async () => {
    const cwd = makeDir("auriga-sandbox-loopback-backend-");
    const backend = new SandboxBackend({
      workspaceRoot: cwd,
      allowNetwork: false,
      allowLoopbackNetwork: true,
    });
    const script =
      "node -e \"const http=require('http');const s=http.createServer((q,r)=>r.end('ok'));s.listen(0,'127.0.0.1',()=>{const p=s.address().port;fetch('http://127.0.0.1:'+p).then(r=>r.text()).then(t=>{s.close();process.exit(t==='ok'?0:1)}).catch(()=>{s.close();process.exit(2)})})\"";
    const result = await backend.exec({ command: script });
    expect(result.exitCode).toBe(0);
  }, 60_000);
});

const macSandbox = process.platform === "darwin" && existsSync(SANDBOX_EXEC);

describe.skipIf(!macSandbox)("sandbox-exec integration", () => {
  it("allows writes inside the workspace and refuses writes outside it", async () => {
    const root = makeDir();
    const cwd = join(root, "ws");
    const outside = join(root, "outside");
    mkdirSync(cwd);
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep", "utf8");
    const ctx = { cwd, sandbox: { mode: "workspace" as const, allowNetwork: false } };

    const inside = await runShellTool.execute({ command: "touch inside.txt" }, ctx);
    expect(inside.ok).toBe(true);
    expect(existsSync(join(cwd, "inside.txt"))).toBe(true);

    const denied = await runShellTool.execute({ command: `touch "${join(outside, "pwn.txt")}"` }, ctx);
    expect(denied.ok).toBe(false);
    expect(existsSync(join(outside, "pwn.txt"))).toBe(false);

    const kept = await runShellTool.execute({ command: `rm -f "${join(outside, "keep.txt")}"` }, ctx);
    expect(kept.ok).toBe(false);
    expect(existsSync(join(outside, "keep.txt"))).toBe(true);
  }, 60_000);

  it("blocks host reads outside the allowlist while keeping workspace, node, npm and git usable", async () => {
    const root = makeDir("auriga-sandbox-read-");
    const cwd = join(root, "ws");
    mkdirSync(cwd);
    // A secret under the real home directory (fallback: outside tmp) that the
    // default HOME-deny profile must not let the shell read.
    const fakeHome = mkdtempSync(join(homedir(), ".auriga-sandbox-read-test-"));
    dirs.push(fakeHome);
    const secret = join(fakeHome, "secret.txt");
    writeFileSync(secret, "top-secret", "utf8");
    const backend = new SandboxBackend({ workspaceRoot: cwd, allowNetwork: false, isolateReads: true, home: fakeHome });

    const inside = await runShellTool.execute(
      { command: "echo inside > inside.txt && cat inside.txt" },
      { cwd, sandbox: { mode: "workspace", allowNetwork: false, isolateReads: true } },
    );
    expect(inside.ok).toBe(true);
    expect(inside.output).toContain("inside");

    const shellHostRead = await runShellTool.execute(
      { command: `cat "${secret}"` },
      { cwd, sandbox: { mode: "workspace", allowNetwork: false, isolateReads: true } },
    );
    expect(shellHostRead.ok).toBe(false);
    expect(shellHostRead.output).not.toContain("top-secret");

    const hostRead = await backend.exec({ id: "read-home", command: `cat "${secret}"` });
    expect(hostRead.exitCode).not.toBe(0);
    expect(hostRead.output).not.toContain("top-secret");

    // A sibling host temp file outside the synthetic HOME is also off-limits.
    const outsideTmp = mkdtempSync(join("/tmp", "auriga-sandbox-outside-"));
    dirs.push(outsideTmp);
    const outsideSecret = join(outsideTmp, "secret.txt");
    writeFileSync(outsideSecret, "tmp-secret", "utf8");
    const tmpRead = await backend.exec({ id: "read-tmp", command: `cat "${outsideSecret}"` });
    expect(tmpRead.exitCode).not.toBe(0);
    expect(tmpRead.output).not.toContain("tmp-secret");
    const tmpWrite = await backend.exec({ id: "write-tmp", command: `touch "${join(outsideTmp, "pwn.txt")}"` });
    expect(tmpWrite.exitCode).not.toBe(0);
    expect(existsSync(join(outsideTmp, "pwn.txt"))).toBe(false);

    // An absolute host path outside home and tmp (e.g. /Users/Shared, /Volumes)
    // is also denied by the default-deny read profile.
    const sharedDir = mkdtempSync(join("/Users/Shared", "auriga-sandbox-outside-"));
    dirs.push(sharedDir);
    const sharedSecret = join(sharedDir, "secret.txt");
    writeFileSync(sharedSecret, "shared-secret", "utf8");
    const sharedRead = await backend.exec({ id: "read-shared", command: `cat "${sharedSecret}"` });
    expect(sharedRead.exitCode).not.toBe(0);
    expect(sharedRead.output).not.toContain("shared-secret");

    const tools = await backend.exec({
      id: "tools",
      command: 'node -v && npm --version && git init -q && git status --short',
    });
    expect(tools.exitCode).toBe(0);
    expect(tools.output).toMatch(/v\d+\./);
    expect(tools.output).toMatch(/\d+\.\d+\.\d+/);
  }, 60_000);

  it("denies network unless allowNetwork is set", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const cwd = makeDir("auriga-sandbox-net-");
    const command = `node -e "fetch('http://127.0.0.1:${port}').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(2))"`;
    try {
      const denied = await runShellTool.execute(
        { command },
        { cwd, sandbox: { mode: "workspace", allowNetwork: false } },
      );
      expect(denied.ok).toBe(false);

      const allowed = await runShellTool.execute(
        { command },
        { cwd, sandbox: { mode: "workspace", allowNetwork: true } },
      );
      expect(allowed.ok).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 60_000);
});

describe.runIf(process.env.CI === "true" && process.platform === "linux")(
  "CI sandbox availability",
  () => {
    it("requires bubblewrap on Linux CI", () => {
      expect(sandboxAvailable("linux")).toBe(true);
    });
  },
);

const linuxBwrap = process.platform === "linux" && sandboxAvailable("linux");

describe.skipIf(!linuxBwrap)("bubblewrap integration", () => {
  it("allows workspace writes, denies writes outside it and denies network by default", async () => {
    const root = makeDir();
    const cwd = join(root, "ws");
    const outside = join(root, "outside");
    mkdirSync(cwd);
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep", "utf8");
    const ctx = { cwd, sandbox: { mode: "workspace" as const, allowNetwork: false } };

    const inside = await runShellTool.execute({ command: "touch inside.txt" }, ctx);
    expect(inside.ok).toBe(true);
    expect(existsSync(join(cwd, "inside.txt"))).toBe(true);

    const denied = await runShellTool.execute({ command: `touch "${join(outside, "pwn.txt")}"` }, ctx);
    expect(denied.ok).toBe(false);
    expect(existsSync(join(outside, "pwn.txt"))).toBe(false);

    const kept = await runShellTool.execute({ command: `rm "${join(outside, "keep.txt")}"` }, ctx);
    expect(kept.ok).toBe(false);
    expect(existsSync(join(outside, "keep.txt"))).toBe(true);

    const server = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const command = `node -e "fetch('http://127.0.0.1:${port}').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(2))"`;
    try {
      const deniedNet = await runShellTool.execute({ command }, ctx);
      expect(deniedNet.ok).toBe(false);
      const allowedNet = await runShellTool.execute(
        { command },
        { cwd, sandbox: { mode: "workspace", allowNetwork: true } },
      );
      expect(allowedNet.ok).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 60_000);

  it("denies host reads outside the allowlist while keeping node, npm and git usable", async () => {
    const root = makeDir("auriga-bwrap-read-");
    const cwd = join(root, "ws");
    mkdirSync(cwd);
    const fakeHome = mkdtempSync(join(homedir(), ".auriga-bwrap-read-test-"));
    dirs.push(fakeHome);
    const secret = join(fakeHome, "secret.txt");
    writeFileSync(secret, "top-secret", "utf8");
    const backend = new SandboxBackend({
      workspaceRoot: cwd,
      allowNetwork: false,
      isolateReads: true,
      home: fakeHome,
    });

    const inside = await backend.exec({ command: "echo inside > inside.txt && cat inside.txt" });
    expect(inside.ok).toBe(true);
    expect(inside.output).toContain("inside");

    const hostRead = await backend.exec({ id: "read-home", command: `cat "${secret}"` });
    expect(hostRead.exitCode).not.toBe(0);
    expect(hostRead.output).not.toContain("top-secret");

    const outsideTmp = mkdtempSync(join("/tmp", "auriga-bwrap-outside-"));
    dirs.push(outsideTmp);
    const outsideSecret = join(outsideTmp, "secret.txt");
    writeFileSync(outsideSecret, "tmp-secret", "utf8");
    const tmpRead = await backend.exec({ id: "read-tmp", command: `cat "${outsideSecret}"` });
    expect(tmpRead.exitCode).not.toBe(0);
    expect(tmpRead.output).not.toContain("tmp-secret");

    const tools = await backend.exec({ id: "tools", command: "node -v && npm --version && git init -q && git status --short" });
    expect(tools.exitCode).toBe(0);
    expect(tools.output).toMatch(/v\d+\./);
    expect(tools.output).toMatch(/\d+\.\d+\.\d+/);
  }, 60_000);
});
