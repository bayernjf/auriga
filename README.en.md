# Auriga

A self-owned agent harness: a model + tool loop that reads files, writes files,
and runs shell commands in your terminal.

Auriga is built from scratch in TypeScript. It targets the same workflow as
Claude Code, Codex, OpenCode, and similar terminal coding agents, with a
long-term goal of an auditable self-improvement loop.

## Status

- Version 0.11.0: released on 2026-12-30 (PR #93 merged to `main`,
  annotated tag `v0.11.0`, GitHub Release and npm `@bayjf/auriga@0.11.0`
  published with `latest = 0.11.0`; 0.5.0 remains unpublished on npm and is
  tracked separately). 0.11.0 rolls up AU-142 through AU-149: MCP caller and
  server-request cancellation, repo-map and LSP diagnostics on by default for
  ordinary CLI and ACP sessions (with `--no-repo-map` / `--no-lsp` opt-outs;
  eval/improve/memory-AB keep explicit opt-in), and doctor checks for
  TypeScript LSP availability/config, `--mcp-config` and hooks settings.
  0.10.0 rolled up AU-125 through AU-141; 0.9.0 rolled up AU-93 through AU-124;
  0.8.0 rolled up the
  0.6.0–0.8.0 capability batches (AU-84 through AU-91); 0.4.0 was released on
  2026-12-25; 0.3.0 on 2026-12-24; 0.2.0 was the first public release; 0.2.1
  is deprecated because its tarball omitted a runtime dependency.
- Core loop, sessions and resume, context compression, Dream memory, MCP
  client, skills, plugins, the ACP v1 server, structured output, eval and
  self-improvement are implemented.
- Real evaluation status (2026-12-30): with the current default `agnes-flash`
  via model-hub (Agnes China endpoint, model `agnes-3.0-flash`), a full
  `evals/real` run is **4/6 PASS** (single sample, sandbox + loopback + read
  isolation; 180 turns / 775,430ms / 6,670,165 tokens). `credential-paths`,
  `package-model-kit`, `usage-drain`, and `zip-bomb-bound` passed;
  `usage-gaps` failed after 49 read-only turns without edits, and
  `usage-swallow` failed the 5xx classification hidden test. See
  `docs/iteration/2026-12-30-real-eval-agnes-flash.md`. The highest full
  baseline remains the 2026-12-29 `deepseek-v4.1-flash` run at **6/6 PASS**
  (single sample, sandbox + loopback + read isolation; 254 turns /
  1,981,606ms / 11,229,609 tokens), with a follow-up `usage-gaps` single-case
  rerun at `maxTurns=160` completing naturally in 139 turns / 1,452,565ms /
  10,830,034 tokens. See
  `docs/iteration/2026-12-29-real-eval-deepseek-v4.1-flash.md` and
  `docs/iteration/2026-12-29-usage-gaps-completion.md`. The earlier AU-120
  `agnes-3.0-flash` baseline was 4/6 PASS (182 turns / 806,371ms /
  8,003,327 tokens), see `docs/iteration/2026-12-27-au-120.md`. A 2026-12-31
  single-case recheck (AU-150 done, AU-151 open) found `usage-gaps` failing
  in 2/2 valid runs with different shapes (49-turn read-only vs 160-turn
  `max_turns` with out-of-scope `src/cli/args.ts` edits and zero test
  commands), making it the consistent bottleneck. By contrast, `usage-swallow`
  in a long-window rerun wrote a correct 4xx check, passed typecheck/build and
  the hidden test (`passed: true`); only its closing model call hit upstream
  HTTP 500 (`reason: error`), showing its 12-30 failure is intermittent. A
  candidate default system prompt passed local gates but is not merged while
  Agnes remains rate-limited to one request per 5 minutes with intermittent
  500s. The 2026-12-30 4/6 PASS run remains the latest full baseline; `--eval`
  children still default to `--no-repo-map --no-lsp`. See
  `docs/iteration/2026-12-31-real-eval-recheck.md`. On 2027-01-01 (00:05–00:35
  CST), the watchdog confirmed a healthy endpoint with two probes and
  automatically ran the `usage-gaps` prompt A/B: baseline failed after 126
  turns / 589,507ms / 11,564,311 tokens because it edited the out-of-scope
  `docs/iteration/2026-12-07-usage-gaps.md`; candidate timed out at 20 minutes
  (113 successful `model_call`s in the raw log, two ~300s calls at the tail
  hit the rate limit again, all edits stayed within `allowPaths`, but work was
  unfinished; the report's `turns=0` is timeout bookkeeping). Neither arm
  passed, so the candidate prompt remained unmerged. On 2027-01-02 (00:00 CST,
  after the daily quota reset) a candidate-only rerun with a 30-minute cap
  completed normally at 116 turns / 478,484ms / 8,717,888 tokens with all
  edits inside `allowPaths`, but the hidden `tests/kit-adapter.test.ts` failed
  14/15: its failure row set `degraded: true` while the goal requires
  `degraded stays false`. The candidate default prompt is therefore rejected
  and AU-151 is closed as done. AU-160 adds daily-quota 429 fast failure
  (`quota_exhausted`: non-retryable, fallback-eligible, maxAttempts 1) while
  keeping ordinary 429 retries and `Retry-After` behavior unchanged. AU-161
  adds startup preflight for explicit sandbox requests: when `sandbox-exec` /
  `bwrap` is unavailable, `--backend sandbox`, `--sandbox workspace` and
  `--sandbox strict` exit 2 before a session starts or an eval spends its
  first model call, while the default eval fallback to local is unchanged.
  AU-162 separates infrastructure errors from task outcomes in eval reports:
  `terminationReason`, `infraError` and `infraErrors` distinguish HTTP/model,
  timeout, stream and runner failures from check verdicts, while keeping
  `passed`/`passRate` semantics unchanged. See
  `docs/iteration/2027-01-01-au151-ab-real-result.md`,
  `docs/iteration/2027-01-02-au151-candidate-only.md`,
  `docs/iteration/2027-01-02-au-160-daily-quota-fast-fail.md`,
  `docs/iteration/2027-01-02-au-161-sandbox-preflight.md` and
  `docs/iteration/2027-01-02-au-162-eval-infra-errors.md`.
- Release record (0.9.0): the GitHub Release assets
  (`bayjf-auriga-0.9.0.tgz` and its `.sha256`, 501 files) passed download
  verification and isolated-install smoke checks; npm `@bayjf/auriga@0.9.0` is
  published as `latest`, with a registry tarball SHA-256 matching the GitHub
  Release asset and a fresh-cache isolated-install smoke pass (`--version`,
  `doctor`, `doctor --acp`). See `docs/iteration/2026-12-28-release-v0.9.0.md`
  for scope and verification.
- Release record (0.10.0): the GitHub Release assets
  (`bayjf-auriga-0.10.0.tgz`, 507 files, 533,061 bytes, SHA-256
  `cbe49719…d0fea`, and its `.sha256`) passed download verification and
  isolated-install smoke checks; npm `@bayjf/auriga@0.10.0` is published as
  `latest`, with a registry tarball SHA-256 matching the GitHub Release asset
  and a fresh-cache isolated-install smoke pass (`--version`, `doctor`,
  `doctor --acp`). See `docs/iteration/2026-12-30-release-v0.10.0.md` for
  scope and verification.
- Release record (0.11.0): the GitHub Release assets
  (`bayjf-auriga-0.11.0.tgz`, 513 files, 541,525 bytes, SHA-256
  `7b9de099…d924`, and its `.sha256`) passed download verification and
  isolated-install smoke checks; npm `@bayjf/auriga@0.11.0` is published as
  `latest`, with a registry tarball SHA-256 matching the GitHub Release asset
  and a fresh-cache isolated-install smoke pass (`--version`, `doctor`,
  `doctor --acp`). See `docs/iteration/2026-12-30-release-v0.11.0.md` for
  scope and verification.
- Development happens on `dev`; `main` only receives release PRs.

## Requirements

- Node.js >= 22
- macOS or Linux. Windows is not verified.
- An OpenAI-compatible model endpoint.

## Install

npm serves `0.11.0` as `latest`; the `0.11.0` GitHub Release tarball
(`bayjf-auriga-0.11.0.tgz`) and source are also available.

From npm (`latest` is `0.11.0`):

```bash
npm i -g @bayjf/auriga@0.11.0
# or
npx @bayjf/auriga@0.11.0 --version
```

From the `0.11.0` GitHub Release tarball:

```bash
npm i -g ./bayjf-auriga-0.11.0.tgz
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
npm pack          # prepack builds first; current source produces bayjf-auriga-0.11.0.tgz
npm i -g ./bayjf-auriga-0.11.0.tgz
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
bounded (429 gets six attempts; `Retry-After` is honored up to a 10-minute ceiling
(so multi-minute quotas like `Retry-After: 298` sleep the full cooldown instead of
retrying early inside the cooling window, still abortable by caller signal), or
2s/4s/8s/16s/30s backoff (~60s total) without Retry-After; 5xx gets three attempts
(500ms/1s backoff, ~1.5s window); other transient errors get three (250ms/500ms)), and session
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

Repository context (on by default for ordinary CLI and ACP sessions):
`--repo-map` injects a symbol summary ranked for the current goal before each
model request; `--no-repo-map` disables it. Use `--repo-map-tokens <n>` (default
2048) and `--repo-map-symbols <n>` (default 250) to cap its size; omitted symbols
are counted explicitly. The index skips generated/hidden directories and
symlinks, and read/parse failures degrade to no map rather than failing a run.
It composes after AGENTS.md, memory, and host instructions. Eval, improve and
memory-AB children keep explicit opt-in so existing baselines stay comparable.

Post-edit LSP diagnostics (on by default for ordinary CLI and ACP sessions):
`--lsp` queries a language server after `write_file` / `edit_file` and feeds
`[diagnostics]` system messages back to the model before the next request;
`--no-lsp` disables it. TypeScript/JavaScript works out of the box (needs
`typescript-language-server` on PATH or in `node_modules/.bin`; a missing server
is skipped silently). Other languages are enabled with `--lsp-config <path>`
(JSON `servers` array, implies `--lsp`; configured servers take precedence over
the built-in TypeScript profile). Startup, diagnostics waits, and shutdown are
all bounded; a crash or timeout only records an unavailable diagnostics event
and never blocks the edit or the loop. Only paths inside the workspace are
diagnosed (`..` and symlink escapes are refused). `auriga doctor` reports
whether `typescript-language-server` is executable in `node_modules/.bin` or
on `PATH` (warn when missing), and `auriga doctor --mcp-config <file>` validates
MCP config files without starting servers or printing `env`/`headers` values;
the `hooks` check validates optional `~/.auriga/settings.json` hook config
(warn, not fail, when malformed, matching non-fatal session behavior); with
`--lsp-config`, the `lsp` check validates the file and reports each custom
server as available or missing without printing args.

MCP `2026-07-28` stateless protocol (opt-in): set `"protocolVersion": "2026-07-28"` on a
server in `--mcp-config` (or pass `preferredProtocolVersion` to `McpClient`) to enable
dual-era stateless support. The default preferred revision stays `2025-06-18`, and
legacy HTTP+SSE stays on `2024-11-05`. Clients probe `server/discover` and fall back
to legacy `initialize` on non-modern errors/timeouts per the version matrix, but never
fall back on modern errors (`-32020` / `-32021`, or `-32022` without overlap). Modern
requests stamp `_meta` protocol fields and HTTP `MCP-Protocol-Version` / `Mcp-Method` /
`Mcp-Name` headers (Base64 sentinel encoding when needed), use no sessions or GET
streams, cancel HTTP calls by closing their SSE stream, and reject `ping` locally.
MRTR `input_required` (`tools/call`, `resources/read`, `prompts/get`) resolves inputs
via `roots/list` or the configured request handler with verbatim `requestState`
echoing and fresh request ids (up to 8 rounds). Subscriptions and `tools/list_changed`
use `subscriptions/listen` with ack-before-replace filter swaps and backoff reconnect
after unexpected drops (no hot-loop reconnect after server graceful close).

MCP resource subscription persistence: CLI and ACP connections (via
`connectMcpServers`) persist desired resource URIs by default to
`~/.auriga/mcp-subscriptions.json` and restore them on connect and session reconnect
(legacy `resources/subscribe` or modern `resourceSubscriptions` listen filters).
Configure `"subscriptionFile"` to change the path or `"persistSubscriptions": false`
to opt out; direct `loadMcpServer` calls remain opt-in. Store keys hash only
non-secret connection fields (`env`/`headers` credentials never enter keys), and
writes are serialized per file with fresh disk-merge and atomic temp+rename.

MCP sampling (opt-in): pass `--mcp-sampling` to the CLI or `auriga acp` (or
`AcpOptions.mcpSampling`) to advertise the `sampling` capability and answer
`sampling/createMessage` with the session model. Without it the capability is
not advertised and requests fall back to `setRequestHandler()` or `-32601`.
The built-in handler covers legacy server requests and 2026-07-28 MRTR
`inputRequests`, accepts only text content from `user`/`assistant` messages,
rejects non-empty `tools` and `toolChoice`, requires a positive integer
`maxTokens`, and caps each handler at 16 requests per session. Sampling runs
with an empty tool list, maps `finishReason: "length"` to `stopReason:
"maxTokens"`, passes through `AbortSignal`, temporarily sets
`model.feature = "mcp-sampling"`, and appends sampling `usage` and fallback
`model_switch` audit events to the session log (not counted in the main
loop's `Termination.usage`). `maxTokens`/`temperature`/`stopSequences` are
validated but not enforced by current adapters; `elicitation/create` is not
built in.

Output-truncation guard (AU-157): when a model reply is cut off by the output token limit (`finishReason: "length"`) with zero tool calls, the loop does not treat it as clean completion — it steers the model via a user message to stop long design prose and act with tools/edits (at most 3 consecutive nudges, bounded by `maxTurns` and abort); normal `stop` and tool-call turns are unchanged.

Sandbox and isolation modes: `local` is **not** an OS filesystem sandbox — only in-process file tools check workspace/credential paths (and shell `cwd` stays inside the workspace), while spawned shell processes run with host user permissions and unrestricted network. With `--sandbox strict`, Auriga demands an OS sandbox (`sandbox-exec` on macOS, `bwrap` on Linux) plus read isolation and exits 2 before running any model turn if no wrapper is installed (never falls back). Explicit `--backend sandbox` / `--sandbox workspace` also never silently falls back to `local` (`SandboxBackend` fails closed per shell command when the wrapper is missing). Only the default eval-family backend choice (no `--backend`/`--sandbox` flags) falls back to `local` when no wrapper exists; it prints an explicit stderr warning and records `settings.backend: "local"` plus `settings.sandboxFallback: true` in JSON reports (distinguishing implicit fallback from an explicit `--backend local` opt-out). Use `--sandbox strict` and `auriga doctor` for untrusted code or CI gates.

Eval, improve and memory-AB
children keep explicit opt-in; ACP and eval/improve children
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
