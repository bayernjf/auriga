import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { loadSkill, loadSkills, parseSkillMarkdown, SkillLoadError } from "../src/skill/load.js";
import { makeReadSkillTool } from "../src/skill/read-skill.js";
import { FullReplayAssembler } from "../src/session.js";
import type { Skill } from "../src/skill/types.js";
import type { Session } from "../src/session.js";

const fixtureDir = fileURLToPath(new URL("./fixtures/skills", import.meta.url));

describe("parseSkillMarkdown", () => {
  it("parses frontmatter and body", () => {
    const { meta, body } = parseSkillMarkdown(
      '---\nname: demo\ndescription: "a demo"\n---\n# Body\n\ncontent here\n',
    );
    expect(meta).toEqual({ name: "demo", description: "a demo" });
    expect(body).toBe("# Body\n\ncontent here");
  });

  it("strips single and double quotes from values", () => {
    expect(parseSkillMarkdown('---\nname: a\ndescription: "x"\n---\nb').meta.description).toBe("x");
    expect(parseSkillMarkdown("---\nname: a\ndescription: 'y'\n---\nb").meta.description).toBe("y");
  });

  it("rejects missing frontmatter opener", () => {
    expect(() => parseSkillMarkdown("# no frontmatter")).toThrow(SkillLoadError);
  });

  it("rejects an unclosed frontmatter block", () => {
    expect(() => parseSkillMarkdown("---\nname: a\ndescription: b\nbody")).toThrow(SkillLoadError);
  });

  it("rejects missing name or description", () => {
    expect(() => parseSkillMarkdown("---\ndescription: b\n---\nx")).toThrow(SkillLoadError);
    expect(() => parseSkillMarkdown("---\nname: a\n---\nx")).toThrow(SkillLoadError);
  });
});

describe("loadSkill / loadSkills", () => {
  it("loads a valid skill directory", async () => {
    const skill = await loadSkill(`${fixtureDir}/demo`);
    expect(skill.name).toBe("demo");
    expect(skill.description).toBe("A demo skill for tests");
    expect(skill.body).toContain("Do the demo thing");
  });

  it("isolates a broken skill and keeps the valid one (fail-closed)", async () => {
    const result = await loadSkills([`${fixtureDir}/demo`, `${fixtureDir}/broken`]);
    expect(result.skills.map((s) => s.name)).toEqual(["demo"]);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.dir).toContain("broken");
    expect(result.failures[0]?.error).toContain("description");
  });
});

describe("makeReadSkillTool", () => {
  const skills: Skill[] = [
    { name: "demo", description: "d", dir: "/tmp/demo", body: "full demo body" },
  ];
  const tool = makeReadSkillTool(skills);

  it("returns the body for a known skill", async () => {
    const result = await tool.execute({ name: "demo" }, { cwd: "/tmp" });
    expect(result.ok).toBe(true);
    expect(result.output).toBe("full demo body");
  });

  it("rejects an unknown skill", async () => {
    const result = await tool.execute({ name: "nope" }, { cwd: "/tmp" });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("unknown skill: nope");
  });

  it("rejects a non-string name", async () => {
    const result = await tool.execute({ name: 1 }, { cwd: "/tmp" });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("name must be a string");
  });
});

describe("FullReplayAssembler skill listing", () => {
  it("injects skill metadata but not bodies (progressive disclosure layer 1)", async () => {
    const skills: Skill[] = [
      { name: "demo", description: "a demo skill", dir: "/tmp/demo", body: "secret body" },
    ];
    const assembler = new FullReplayAssembler("base prompt", skills);
    const session: Session = {
      id: "s",
      config: { cwd: "/tmp", maxTurns: 1, maxOutputTokens: 8000 },
      messages: [{ role: "user", content: "hi" }],
      turns: 1,
    };
    const messages = await assembler.build(session, []);
    const system = messages[0]?.content ?? "";
    expect(system).toContain("Available skills:");
    expect(system).toContain("- demo: a demo skill");
    expect(system).not.toContain("secret body");
  });

  it("omits the skill block when no skills are loaded", async () => {
    const assembler = new FullReplayAssembler();
    const session: Session = {
      id: "s",
      config: { cwd: "/tmp", maxTurns: 1, maxOutputTokens: 8000 },
      messages: [],
      turns: 0,
    };
    const messages = await assembler.build(session, []);
    expect(messages[0]?.content).not.toContain("Available skills");
  });
});
