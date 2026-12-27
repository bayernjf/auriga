# Auriga

A self-owned agent harness: a model + tool loop that reads files, writes files,
and runs shell commands in your terminal.

Auriga is built from scratch in TypeScript. It targets the same workflow as
Claude Code, Codex, OpenCode, and similar terminal coding agents, with a
long-term goal of an auditable self-improvement loop.

## Status

- Version 0.8.0: GitHub tag `v0.8.0`, GitHub Release, and npm
  `@bayjf/auriga@0.8.0` published (`latest = 0.8.0`; 0.5.0 remains
  unpublished on npm and is tracked separately). 0.8.0 rolls up the 0.6.0–0.8.0
  capability batches (AU-84 through AU-91): plan mode and checkpoints, repo
  map, post-edit LSP diagnostics, Skill 2.0 packages, session fork/search/
  verify, resilient model requests with fallback, and pluggable local/sandbox
  execution backends. 0.4.0 was released on 2026-12-25; 0.3.0 on 2026-12-24;
  0.2.0 was the first public release; 0.2.1 is deprecated because its tarball
  omitted a runtime dependency.
- Core loop, sessions and resume, context compression, Dream memory, MCP
  client, skills, plugins, the ACP v1 server, structured output, eval and
  self-improvement are implemented.
- Real evaluation status (2026-12-27): with the direct `agnes-3.0-flash`
  endpoint, AU-120 full `evals/real` rerun is **4/6 PASS** (package-model-kit,
  usage-drain, usage-swallow, zip-bomb-bound); credential-paths stopped empty
  after 3 turns and usage-gaps passed 14/15 hidden tests in 80 turns. Totals:
  182 turns / 806,371ms / 8,003,327 tokens (single sample, sandbox + loopback).
  See `docs/iteration/2026-12-27-au-120.md`.
- Unreleased on `dev` (awaiting next release): AU-93 to AU-124 (eval timeout
  override, first-response/stream-idle model timeouts, independent fallback
  endpoints, `http_fetch` backend network policy, real eval golden PASS gate
  and hidden-test failure diagnostics, isolated repo-eval snapshots,
  materialised workspace dependencies, scrubbed child environments,
  default-deny host reads for eval shells with a narrow runtime/workspace
  allowlist, trusted dependency refresh before hidden-test grading, sandboxed
  hidden-test grading with a synthetic HOME and loopback-only network,
  Linux bubblewrap workspace/read-isolation sandboxes, CI-enforced bubblewrap
  sandbox tests on ubuntu-latest, sandbox policy observability (doctor sandbox
  check, eval fallback reasons, `--sandbox strict`), MCP protocol completion
  (version negotiation, resources/prompts read tools, Streamable HTTP and legacy SSE),
  interactive slash completion (auto command menu, model/skill argument
  completion), Streamable HTTP and legacy SSE MCP servers in ACP sessions, LLM-authored
  strategy proposals (`--improve-proposal strategy`), dynamic custom
  improvement pipelines (`--improve-pipeline`, plus versioned pipeline
  proposals persisted via `--pipeline-file` and rolled back with
  `--pipeline-rollback`), eval-spec removal from repo snapshots, AU-117
  synthetic-HOME cleanup retries, AU-118 sandbox loopback opt-in and 60-second
  429 backoff, AU-119 real-eval allowPaths scope prompts (real cases append
  their exact allowed paths and a "do not modify tests or any other files"
  scope note unless already stated), AU-120 per-case real-eval `maxTurns`
  (usage-gaps set to 80), AU-122 legacy MCP SSE transport, AU-123 hook
  lifecycle fixes — Stop-hook block continuation with `stop_hook_active` and a
  three-block cap, one-time ACP `SessionStart` on session open, and HTTP/SSE
  `mcpCapabilities` advertised in the ACP handshake — and AU-124 MCP SSE
  reconnection (`Last-Event-ID` resume, capped exponential backoff, queued
  requests during reconnect) plus real ACP hook `transcript_path`) are recorded
  under `CHANGELOG.md` `[Unreleased]`.
- Development happens on `dev`; `main` only receives release PRs.

## Requirements

- Node.js >= 22
- macOS or Linux. Windows is not verified.
- An OpenAI-compatible model endpoint.

## Install

npm serves `0.8.0` as `latest`; the `0.8.0` GitHub Release tarball
(`bayjf-auriga-0.8.0.tgz`) and source are also available.

From npm (`latest` is `0.8.0`):

```bash
npm i -g @bayjf/auriga@0.8.0
# or
npx @bayjf/auriga@0.8.0 --version
```

From the `0.8.0` GitHub Release tarball:

```bash
npm i -g ./bayjf-auriga-0.8.0.tgz
auriga --version
```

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
npm pack          # prepack builds first; current source produces bayjf-auriga-0.8.0.tgz
npm i -g ./bayjf-auriga-0.8.0.tgz
auriga --version
```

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

Optional timeout fields in the hub/direct config: `requestTimeoutMs` (per-attempt
cap, default 600000ms, `0` disables), `firstResponseTimeoutMs` (deadline before
the first streaming delta or complete non-streaming response), and
`streamIdleTimeoutMs` (maximum silence between streaming chunks; a stall after
partial output fails fast with phase `stream_idle`, without retry/fallback).

Optional `fallbackModels` (or `--fallback-models a,b,...`) configures an ordered
fallback chain. Entries may be strings (same provider/endpoint) or objects
`{ model, baseUrl?, apiKey?, requestTimeoutMs?, firstResponseTimeoutMs?,
streamIdleTimeoutMs? }`; providing paired `baseUrl`/`apiKey` creates an
independent direct fallback target that can cross providers. Transient failures
(408, 429, 5xx, connection errors, timeouts, streams interrupted before any
output) switch models; 400/401/403/404 and caller aborts fail fast. Retries are
bounded (429 gets six attempts with 2s/4s/8s/16s/30s backoff, about 60s total
without Retry-After; other transient errors get three attempts), and session
logs record `model_switch` events with reason and
failed-attempt usage plus the final `model` on `model_call` and `usage` events.
A stream that drops after partial output or ends without `finish_reason`/`[DONE]`
fails explicitly instead of returning half a reply.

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
- D0–D3 are in-process gates. Optional `--backend sandbox` (`sandbox-exec`
  on macOS, `bubblewrap` on Linux) confines shell writes to the workspace,
  denies child network access by default (`--sandbox-network` re-enables it;
  `--sandbox-loopback` keeps external network denied while allowing localhost
  test servers), and with `--sandbox-read-isolation` denies host reads by default, allowing
  only the workspace, synthetic HOME, Node runtime, system runtime dirs,
  present Xcode/Homebrew/`/usr/local` toolchains (macOS) or `/usr`, `/bin`,
  `/sbin`, `/lib*`, `/etc` and runtime dirs (Linux), and explicit readable
  dirs (host home, global `/tmp`, `/Volumes`, `/Users/Shared` and other
  absolute host paths stay unreadable; Linux uses a private tmpfs for
  `/tmp`/`/var/tmp` in default mode). Eval/improve default to sandbox + read
  isolation when a wrapper is available; explicit sandbox fails closed when
  it is missing (eval falls back to local with a stderr reason unless
  `--sandbox strict` is set, which exits 2). `auriga doctor` reports the
  sandbox wrapper and read-isolation support (warn when unavailable).
  `http_fetch` also honors the
  backend's `network` and `available` capabilities, refusing denied/unavailable
  backends before opening a socket. Do not run D3 on untrusted repositories
  or prompts.

Session history tools: `auriga sessions verify` checks log hash chains; `auriga sessions search <query...>` matches AND keywords and supports `--project`, `--since`, and `--failure` (`permission`, `tool`, `model`, `verify`, `budget`, `termination`, `any`), reporting `session:line`; `auriga sessions tree` shows the fork forest with integrity labels and the current branch; `auriga sessions fork <session> --at <line>` creates an independently hash-chained branch through that 1-based source line without modifying the original log. Resuming a fork keeps existing pending-effect semantics, so settled tool effects are never repeated.

Execution backends: `--backend local|sandbox` selects the backend (default local; `--backend sandbox` is equivalent to `--sandbox workspace`, conflicting `--sandbox` combinations exit 2, and legacy `--sandbox <mode>` still works). `LocalBackend` owns shell/script execution, timeout, cancellation, bounded output and workspace file operations; `SandboxBackend` uses `sandbox-exec` on macOS or `bubblewrap` on Linux for write/network isolation and filters credential-like environment variables (Linux default mode mounts a read-only root with a private tmpfs `/tmp`/`/var/tmp` and binds only allowlisted dirs writable; read isolation starts from an empty root and binds system/runtime dirs, workspace, synthetic HOME and readable dirs); `--sandbox-loopback` keeps external network denied while allowing localhost bind/inbound/outbound for local test servers, and `--sandbox-read-isolation` also default-denies host reads, admitting only the workspace, synthetic HOME, Node runtime, system runtime dirs, present Xcode/Homebrew/`/usr/local` toolchains (macOS) or `/usr`, `/bin`, `/sbin`, `/lib*`, `/etc` and runtime dirs (Linux), and explicit readable dirs. It fails closed when the wrapper is unavailable. Built-in tools, `search_files`, document readers, `run_shell`, `run_skill_script` and loop verify all execute through the same backend; `query_sqlite` and skill scripts require a local-files backend, and eval/improve child runs forward `--backend` and `--sandbox-loopback`; when `sandbox-exec` or `bwrap` is available eval/improve default to sandbox + read isolation (explicit `--backend local` opts out).

Session logs are stored under `~/.auriga/sessions/` and may contain source code.
Model credentials are stored in plain text in `~/.auriga/model.json`. Auriga
does not collect telemetry.

Skill 2.0 packages: `SKILL.md` frontmatter may declare `version`, `source`
and `permissions` (for example `permissions: shell`); skill directories support
`scripts/`, `references/` and `assets/` resource resolution, and `read_skill`
accepts an optional `path` for reading resources (traversal, absolute paths and
symlink escapes are refused). `run_skill_script` is a D3 tool that runs skill
scripts only when the skill declares `permissions: shell`, and always goes
through the unified executor's D0-D3 permission gate, approval hooks and
workspace sandbox. Interactive sessions support `/skill:<name> [input]` explicit
invocation plus `/skill` listing with hot reload; old `SKILL.md` files remain
compatible.

Optional repository context: `--repo-map` injects a symbol summary ranked for
the current goal before each model request. Use `--repo-map-tokens <n>` (default
2048) and `--repo-map-symbols <n>` (default 250) to cap its size; omitted symbols
are counted explicitly. The index skips generated/hidden directories and
symlinks, and read/parse failures degrade to no map rather than failing a run.
It is off by default and composes after AGENTS.md, memory, and host instructions.

Optional post-edit LSP diagnostics: `--lsp` queries a language server after
`write_file` / `edit_file` and feeds `[diagnostics]` system messages back to the
model before the next request. TypeScript/JavaScript works out of the box (needs
`typescript-language-server` on PATH or in `node_modules/.bin`; a missing server
is skipped silently). Other languages are enabled with `--lsp-config <path>`
(JSON `servers` array, implies `--lsp`; configured servers take precedence over
the built-in TypeScript profile). Startup, diagnostics waits, and shutdown are
all bounded; a crash or timeout only records an unavailable diagnostics event
and never blocks the edit or the loop. Only paths inside the workspace are
diagnosed (`..` and symlink escapes are refused). ACP and eval/improve children
accept the same flags; eval reports record `settings.lsp`.

Read-only planning and checkpoints are also available:

```bash
auriga -p --plan "inspect the auth flow and propose changes"
auriga plan list
auriga plan approve <id>
auriga plan execute <id>
auriga checkpoint create
auriga checkpoint restore <id> --out /tmp/auriga-restore
```

`--plan` (or `/plan` in the interactive UI) allows only D0 tools and the
structured `update_plan` tool. Writes and shell commands are rejected until a
human approves the plan. Each executed step owns a session log; completed steps
are skipped and interrupted steps resume without repeating settled effects.
Checkpoint restore prints added/modified/deleted paths and only writes to a new
or empty directory outside the live workspace. ACP accepts `--plan` at startup,
but approval currently uses the CLI.

## Documentation

The full documentation is in Chinese:

- [`README.md`](./README.md) — full command reference and model configuration
- [`docs/design/13-release-and-distribution.md`](./docs/design/13-release-and-distribution.md) — release status, gates, and runbook
- [`handoff.md`](./handoff.md) — current work and roadmap
- [`SECURITY.md`](./SECURITY.md) — vulnerability reporting and threat model
- [`CONTRIBUTING.md`](./CONTRIBUTING.md) — contribution process and CLA requirement

## License

Auriga is licensed under [Apache-2.0](./LICENSE) from `0.2.1` onward. Versions
`0.2.0` and earlier were released without a LICENSE and remain all rights
reserved; Apache-2.0 does not apply retroactively.

Keep [`LICENSE`](./LICENSE) and [`NOTICE`](./NOTICE) when redistributing.

External code, documentation, and test contributions require the
[Auriga CLA](./CLA.md) before merge. The CLA is not a copyright assignment:
contributors keep copyright but grant the Maintainers a broad license that
includes the right to relicense. See [`CONTRIBUTING.md`](./CONTRIBUTING.md)
for the process.
