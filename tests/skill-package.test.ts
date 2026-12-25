import { chmodSync, existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SkillCatalog } from "../src/skill/catalog.js";
import { renderSkillInvocation } from "../src/skill/invoke.js";
import { loadSkill, loadSkills, parseSkillMarkdown } from "../src/skill/load.js";
import { makeReadSkillTool } from "../src/skill/read-skill.js";
import { listSkillResources } from "../src/skill/resources.js";
import { makeRunSkillScriptTool } from "../src/skill/run-script.js";
import { DangerLevelPermission } from "../src/permission/danger-level.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import type { Skill } from "../src/skill/types.js";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeSkill(
  dir: string,
  options: { name: string; description: string; version?: string; source?: string; permissions?: string; body?: string },
): void {
  mkdirSync(dir, { recursive: true });
  const lines = ["---", `name: ${options.name}`, `description: ${options.description}`];
  if (options.version !== undefined) lines.push(`version: ${options.version}`);
  if (options.source !== undefined) lines.push(`source: ${options.source}`);
  if (options.permissions !== undefined) lines.push(`permissions: ${options.permissions}`);
  lines.push("---", options.body ?? "# Skill", "");
  writeFileSync(join(dir, "SKILL.md"), lines.join("\n"));
}

function writeScript(dir: string, name: string, content: string, executable = true): string {
  const scriptDir = join(dir, "scripts");
  mkdirSync(scriptDir, { recursive: true });
  const path = join(scriptDir, name);
  writeFileSync(path, content);
  chmodSync(path, executable ? 0o755 : 0o644);
  return path;
}

function skillWith(dir: string, overrides: Partial<Skill> = {}): Skill {
  return { name: "demo", description: "d", dir, body: "body", ...overrides };
}

describe("Skill metadata (AU-88)", () => {
  it("parses optional version, source and permissions while keeping old files compatible", () => {
    const old = parseSkillMarkdown("---\nname: a\ndescription: b\n---\nbody");
    expect(old.meta).toEqual({ name: "a", description: "b" });

    const next = parseSkillMarkdown(
      "---\nname: a\ndescription: b\nversion: 1.2.0\nsource: local\npermissions: [Shell, read]\n---\nbody",
    );
    expect(next.meta).toEqual({
      name: "a",
      description: "b",
      version: "1.2.0",
      source: "local",
      permissions: ["shell", "read"],
    });
  });

  it("carries metadata through loadSkill", async () => {
    const dir = join(tempDir("auriga-skill-meta-"), "demo");
    writeSkill(dir, { name: "demo", description: "d", version: "0.2.0", source: "project", permissions: "shell" });
    const skill = await loadSkill(dir);
    expect(skill.version).toBe("0.2.0");
    expect(skill.source).toBe("project");
    expect(skill.permissions).toEqual(["shell"]);
  });
});

describe("Skill package resources (AU-88)", () => {
  it("reads references and assets and lists package files", async () => {
    const dir = join(tempDir("auriga-skill-res-"), "demo");
    writeSkill(dir, { name: "demo", description: "d" });
    mkdirSync(join(dir, "references"), { recursive: true });
    writeFileSync(join(dir, "references", "guide.md"), "guide text");
    mkdirSync(join(dir, "assets"), { recursive: true });
    writeFileSync(join(dir, "assets", "data.txt"), "asset data");
    writeScript(dir, "hello.sh", "#!/bin/sh\necho hello\n");
    const skill = await loadSkill(dir);
    const tool = makeReadSkillTool([skill]);

    const body = await tool.execute({ name: "demo" }, { cwd: dir });
    expect(body).toEqual({ ok: true, output: "# Skill", truncated: false });
    const guide = await tool.execute({ name: "demo", path: "references/guide.md" }, { cwd: dir });
    expect(guide).toEqual({ ok: true, output: "guide text", truncated: false });
    const asset = await tool.execute({ name: "demo", path: "assets/data.txt" }, { cwd: dir });
    expect(asset).toEqual({ ok: true, output: "asset data", truncated: false });
    expect(listSkillResources(skill)).toEqual(["scripts/hello.sh", "references/guide.md", "assets/data.txt"]);
  });

  it("rejects traversal, absolute paths and symlink escapes", async () => {
    const root = tempDir("auriga-skill-escape-");
    const dir = join(root, "demo");
    writeSkill(dir, { name: "demo", description: "d" });
    writeFileSync(join(root, "secret.txt"), "secret");
    mkdirSync(join(dir, "references"), { recursive: true });
    symlinkSync(join(root, "secret.txt"), join(dir, "references", "link.md"));
    const skill = await loadSkill(dir);
    const tool = makeReadSkillTool([skill]);

    for (const path of ["../SKILL.md", "/etc/passwd", "references/../SKILL.md", "references/link.md", "SKILL.md"]) {
      const result = await tool.execute({ name: "demo", path }, { cwd: dir });
      expect(result.ok, path).toBe(false);
    }
  });
});

describe("run_skill_script (AU-88)", () => {
  it("executes executable scripts and passes arguments", async () => {
    const dir = join(tempDir("auriga-skill-run-"), "demo");
    writeSkill(dir, { name: "demo", description: "d", permissions: "shell" });
    writeScript(dir, "echo.sh", '#!/bin/sh\necho "args:$*"\n');
    const skill = await loadSkill(dir);
    const tool = makeRunSkillScriptTool([skill]);
    const result = await tool.execute(
      { skill: "demo", script: "echo.sh", args: ["one", "two"] },
      { cwd: dir },
    );
    expect(result.ok).toBe(true);
    expect(result.output).toBe("args:one two");
  });

  it("runs non-executable scripts through their shebang", async () => {
    const dir = join(tempDir("auriga-skill-run-"), "demo");
    writeSkill(dir, { name: "demo", description: "d", permissions: "shell" });
    writeScript(dir, "shebang.sh", "#!/bin/sh\necho shebang-ok\n", false);
    const skill = await loadSkill(dir);
    const tool = makeRunSkillScriptTool([skill]);
    const result = await tool.execute({ skill: "demo", script: "shebang.sh" }, { cwd: dir });
    expect(result.ok).toBe(true);
    expect(result.output).toBe("shebang-ok");
  });

  it("requires the skill's shell permission declaration", async () => {
    const dir = join(tempDir("auriga-skill-run-"), "demo");
    writeSkill(dir, { name: "demo", description: "d" });
    writeScript(dir, "echo.sh", "#!/bin/sh\necho no\n");
    const tool = makeRunSkillScriptTool([await loadSkill(dir)]);
    const result = await tool.execute({ skill: "demo", script: "echo.sh" }, { cwd: dir });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("shell");
  });

  it("rejects scripts outside scripts/ and symlink escapes", async () => {
    const root = tempDir("auriga-skill-run-escape-");
    const dir = join(root, "demo");
    writeSkill(dir, { name: "demo", description: "d", permissions: "shell" });
    writeFileSync(join(root, "outside.sh"), "#!/bin/sh\necho outside\n");
    mkdirSync(join(dir, "scripts"), { recursive: true });
    symlinkSync(join(root, "outside.sh"), join(dir, "scripts", "link.sh"));
    const tool = makeRunSkillScriptTool([await loadSkill(dir)]);
    for (const script of ["../SKILL.md", "/bin/echo", "link.sh"]) {
      const result = await tool.execute({ skill: "demo", script }, { cwd: dir });
      expect(result.ok, script).toBe(false);
    }
  });

  it("is gated by the D0-D3 executor permission gate", async () => {
    const dir = join(tempDir("auriga-skill-gate-"), "demo");
    writeSkill(dir, { name: "demo", description: "d", permissions: "shell" });
    const marker = join(dir, "marker.txt");
    writeScript(dir, "write.sh", `#!/bin/sh\necho ran > ${JSON.stringify(marker)}\n`);
    const registry = new MapToolRegistry();
    registry.register(makeRunSkillScriptTool([await loadSkill(dir)]));

    const denied = new DefaultToolExecutor(registry, 8000, new DangerLevelPermission(1));
    const deniedResult = await denied.run(
      { id: "1", name: "run_skill_script", arguments: { skill: "demo", script: "write.sh" } },
      { cwd: dir },
    );
    expect(deniedResult.ok).toBe(false);
    expect(deniedResult.error).toContain("danger level 3");
    expect(existsSync(marker)).toBe(false);

    const allowed = new DefaultToolExecutor(registry, 8000, new DangerLevelPermission(3));
    const allowedResult = await allowed.run(
      { id: "2", name: "run_skill_script", arguments: { skill: "demo", script: "write.sh" } },
      { cwd: dir },
    );
    expect(allowedResult.ok).toBe(true);
    expect(existsSync(marker)).toBe(true);
  });

  it("honors the workspace sandbox (fail closed when unavailable)", async () => {
    const workspace = tempDir("auriga-skill-ws-");
    const outside = tempDir("auriga-skill-out-");
    const dir = join(workspace, "demo");
    writeSkill(dir, { name: "demo", description: "d", permissions: "shell" });
    writeScript(dir, "write.sh", '#!/bin/sh\necho x > "$1"\n');
    const target = join(outside, "out.txt");
    const tool = makeRunSkillScriptTool([await loadSkill(dir)]);
    const blocked = await tool.execute(
      { skill: "demo", script: "write.sh", args: [target] },
      { cwd: workspace, sandbox: { mode: "workspace", allowNetwork: false } },
    );
    expect(blocked.ok).toBe(false);
    expect(existsSync(target)).toBe(false);

    const unsandboxed = await tool.execute(
      { skill: "demo", script: "write.sh", args: [target] },
      { cwd: workspace },
    );
    expect(unsandboxed.ok).toBe(true);
    expect(existsSync(target)).toBe(true);
  });
});

describe("SkillCatalog hot reload (AU-88)", () => {
  it("reloads changed definitions in place and isolates failures", async () => {
    const root = tempDir("auriga-skill-catalog-");
    const a = join(root, "a");
    const b = join(root, "b");
    writeSkill(a, { name: "demo", description: "first", body: "old body" });
    const catalog = new SkillCatalog([a, b]);
    const shared = catalog.skills;

    const first = await catalog.reload();
    expect(catalog.list().map((skill) => skill.name)).toEqual(["demo"]);
    expect(first.failures).toHaveLength(1);
    expect(shared).toBe(catalog.skills);

    writeSkill(a, { name: "demo", description: "second", version: "2.0.0", body: "new body" });
    writeSkill(b, { name: "other", description: "other skill" });
    const second = await catalog.reload();
    expect(second.changed).toEqual(["demo"]);
    expect(second.added).toEqual(["other"]);
    expect(second.failures).toHaveLength(0);
    expect(shared.map((skill) => skill.name)).toEqual(["demo", "other"]);
    expect(shared[0]?.body).toBe("new body");
    expect(shared[0]?.version).toBe("2.0.0");
  });

  it("keeps first-name priority based on directory order", async () => {
    const root = tempDir("auriga-skill-priority-");
    const first = join(root, "first");
    const second = join(root, "second");
    writeSkill(first, { name: "same", description: "winner" });
    writeSkill(second, { name: "same", description: "loser" });
    const catalog = new SkillCatalog([first, second]);
    await catalog.reload();
    expect(catalog.get("same")?.description).toBe("winner");
    expect(catalog.list()).toHaveLength(1);
  });
});

describe("explicit skill invocation (AU-88)", () => {
  it("renders metadata, body and user request", () => {
    const skill = skillWith("/tmp/demo", { version: "1.0.0", source: "project" });
    const prompt = renderSkillInvocation(skill, "do the thing");
    expect(prompt).toContain("[skill:demo] (version 1.0.0, source project)");
    expect(prompt).toContain("body");
    expect(prompt).toContain("User request: do the thing");
  });

  it("separates a broken skill from valid siblings", async () => {
    const root = tempDir("auriga-skill-isolation-");
    const good = join(root, "good");
    const broken = join(root, "broken");
    writeSkill(good, { name: "good", description: "valid" });
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, "SKILL.md"), "---\nname: broken\n---\nno description\n");
    const result = await loadSkills([good, broken]);
    expect(result.skills.map((skill) => skill.name)).toEqual(["good"]);
    expect(result.failures).toHaveLength(1);
  });
});
