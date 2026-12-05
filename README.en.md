# Auriga

A self-owned agent harness: a model + tool loop that reads files, writes files,
and runs shell commands in your terminal.

Auriga is built from scratch in TypeScript. It targets the same workflow as
Claude Code, Codex, OpenCode, and similar terminal coding agents, with a
long-term goal of an auditable self-improvement loop.

## Status

- Version 0.1.0; the first public release is planned as 0.2.0.
- Core loop, sessions and resume, context compression, Dream memory, MCP
  client, skills, plugins, the ACP v1 server, structured output, eval and
  self-improvement are implemented.
- Development happens on `dev`; `main` only receives release PRs.

## Requirements

- Node.js >= 22
- macOS or Linux. Windows is not verified.
- An OpenAI-compatible model endpoint.

## Install (before the first npm release)

From source:

```bash
git clone https://github.com/bayernjf/auriga
cd auriga
npm ci
npm run build
npm link          # or: npm i -g .
auriga --version
```

From a tarball:

```bash
npm pack          # prepack builds first
npm i -g ./bayjf-auriga-0.1.0.tgz
auriga --version
```

After the first release, `npm i -g @bayjf/auriga` and
`npx @bayjf/auriga@latest` will be the normal paths.

## Configure a model (bring your own key)

Write `~/.auriga/model.json` (recommended mode `0600`):

```json
{
  "baseUrl": "https://api.openai.com/v1",
  "apiKey": "sk-...",
  "model": "gpt-4.1"
}
```

Or use environment variables:

```bash
export MODEL_HUB_BASE_URL=https://api.openai.com/v1
export MODEL_HUB_API_KEY=sk-...
export MODEL_NAME=gpt-4.1
```

Any OpenAI-compatible endpoint works; `baseUrl` must include `/v1`. Run
`auriga doctor` first. Without a model configuration, `-p` refuses to fall back
to the scripted demo and exits 2; `--mock` is only for the demo.

## Usage

```bash
auriga "add a test for the parser"
auriga -p --output-format json "fix the failing build"   # headless
auriga --continue "now update the docs"                   # resume this directory
auriga acp                                                # ACP v1 over stdio
```

Exit codes in headless mode: `0` success, `1` run did not finish cleanly,
`2` usage or configuration error.

Security defaults:

- The CLI starts at danger level **D1**: workspace writes only.
- Shell execution and writes outside the workspace require an explicit
  `--danger-level 3` or `--dangerously-skip-permissions`.
- `auriga acp` starts at **D0** and asks the ACP client before D1+ tools.
- There is no OS sandbox. D0–D3 are in-process gates. Do not run D3 on
  untrusted repositories or prompts.

Session logs are stored under `~/.auriga/sessions/` and may contain source code.
Model credentials are stored in plain text in `~/.auriga/model.json`. Auriga
does not collect telemetry.

## Documentation

The full documentation is in Chinese:

- [`README.md`](./README.md) — full command reference and model configuration
- [`docs/design/13-release-and-distribution.md`](./docs/design/13-release-and-distribution.md) — release status, gates, and runbook
- [`handoff.md`](./handoff.md) — current work and roadmap
- [`SECURITY.md`](./SECURITY.md) — vulnerability reporting and threat model

## License

No license file has been added yet. Until one is, the repository is
all rights reserved; do not redistribute or reuse it as if it were open source.
