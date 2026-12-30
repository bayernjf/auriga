# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [0.11.0] - 2026-12-30

This release rolls up AU-142 through AU-149 that landed on `dev` after 0.10.0:
MCP caller and server-request cancellation, repo-map and LSP diagnostics on by
default for ordinary CLI and ACP sessions, and doctor preflight checks for LSP
availability/config, MCP config, and hooks settings.

### Added

- `auriga doctor` LSP config check (AU-149): `--lsp-config <path>` is now validated by `doctor`; invalid config fails (exit 1) with the CLI error message, valid config reports each custom server as available or missing without printing `args`/`initializationOptions`, and missing server commands or no available server warn without failing. Also reports built-in TypeScript server availability alongside custom servers.
- `auriga doctor` hooks settings check (AU-148): validates the optional user-level `~/.auriga/settings.json` hook config with `loadHookSettings`, reports event and command counts without printing commands, and warns (non-fatal, exit code unchanged) on malformed JSON or invalid hook definitions since sessions continue without hooks.
- `auriga doctor` MCP config check (AU-147): validates `--mcp-config` files with `loadMcpConfig` without starting servers, reports server count and names (never `command`/`url`/`env`/`headers` values), warns when zero servers are defined, and fails (exit 1) on unreadable or invalid config. Passes `args.mcpConfig` from the doctor command.
- `auriga doctor` LSP check (AU-146): reports whether `typescript-language-server` is executable in `node_modules/.bin` or on `PATH`, as a warning when missing without failing the command; explains that default `--lsp` silently skips diagnostics and how to disable it with `--no-lsp`.
- MCP caller cancellation (AU-142): `McpClient` methods accept optional
  `{ signal?: AbortSignal }`; stdio, Streamable HTTP and legacy SSE transports
  abort in-flight requests, send best-effort `notifications/cancelled` with
  the caller's reason, and reject with an `AbortError`. Pre-aborted signals do
  not send a request. MCP adapter tools forward `ToolContext.signal` so
  tool-level cancellation reaches the server.
- MCP server request cancellation (AU-143): server-initiated requests receive
  an abort signal in `McpServerRequestHandler`; a peer
  `notifications/cancelled` aborts the handler and suppresses its late
  response across stdio, Streamable HTTP and legacy SSE transports. Closing or
  failing a transport aborts all in-flight server request handlers.

### Changed

- Repository map default on (AU-144): ordinary CLI sessions and ACP sessions
  now inject the repository symbol map by default; `--no-repo-map` disables it
  and conflicts with explicit repo-map flags. Eval, improve and memory-AB child
  runs keep explicit opt-in (`--no-repo-map` is forwarded when not configured)
  so existing baselines stay comparable. Fix `--repo-map` being treated as a
  value-taking flag during subcommand detection.
- LSP diagnostics default on (AU-145): ordinary CLI sessions and ACP sessions
  now load post-edit LSP diagnostics by default; `--no-lsp` disables it and
  conflicts with `--lsp` / `--lsp-config`. Eval, improve and memory-AB child
  runs keep explicit opt-in (`--no-lsp` is forwarded when not configured) so
  existing baselines stay comparable. Missing language servers remain silently
  skipped.

## [0.10.0] - 2026-12-30

This release rolls up AU-125 through AU-141 that landed on `dev` after 0.9.0:
MCP protocol and transport completeness (SSE reconnect polish, stdio timeouts,
protocol version 2025-06-18, pagination, structured content and output schema
validation, resource templates, HTTP session cleanup and expiry recovery,
argument completion, notifications and resource subscriptions, GET SSE listener,
server-initiated requests and ping, dynamic tool refresh, subscription recovery,
roots/list, and timeout cancellation), plus the unified 120-second tool
execution timeout.

### Added

- MCP list pagination (AU-129): `tools/list`, `resources/list` and
  `prompts/list` follow `nextCursor` until the final page, reject invalid or
  repeated cursors, and cap traversal at 1,000 pages.
- MCP structured tool results (AU-129): `McpTool.outputSchema` and
  `McpCallToolResult.structuredContent` are typed, and tool results without
  text content expose the serialized structured JSON (including `isError`
  results).
- MCP output schema validation (AU-132): tools declaring `outputSchema` now
  require `structuredContent` on successful results and validate it against a
  dependency-free JSON Schema subset (types, properties, required, additional
  properties, items, enum/const, numeric/string/array constraints, and
  allOf/anyOf/oneOf/not). Validation failures return a failed tool result with
  the offending JSON path while keeping the formatted output; `isError`
  results stay exempt.
- MCP resource templates (AU-130): support paginated
  `resources/templates/list` in the client and expose
  `mcp__<server>__list_resource_templates` when a server advertises resources.
- MCP HTTP session cleanup (AU-131): `StreamableHttpMcpTransport.close()`
  sends a best-effort `DELETE` with `Mcp-Session-Id` and negotiated protocol
  headers for stateful sessions, ignores 405/404/network errors, and stays
  idempotent.
- MCP HTTP session expiry recovery (AU-133): a 404 response to a request
  carrying `Mcp-Session-Id` now clears the stale session and protocol version,
  re-runs `initialize` + `notifications/initialized`, and retries the original
  request once; concurrent expirations share one reconnect, and a second
  failure propagates without looping.
- MCP argument completion (AU-134): add `McpClient.complete()` for
  `completion/complete` with prompt/resource references and optional
  `context.arguments`, validating the `completion.values` response; when a
  server declares the `completions` capability, load a read-only
  `mcp__<server>__complete_argument` tool that validates inputs and formats
  suggestions.
- MCP notifications and resource subscriptions (AU-135): stdio, legacy SSE,
  and inline Streamable HTTP responses now dispatch server notifications to
  `McpClient.onNotification()` listeners; add `subscribeResource()` /
  `unsubscribeResource()` and capability-gated read-only
  `subscribe_resource` / `unsubscribe_resource` tools.
- Streamable HTTP GET SSE listener (AU-136): after initialization the
  transport opens a GET `text/event-stream` stream, dispatches notifications,
  reconnects with exponential backoff and `Last-Event-ID`, stops on 405 or
  non-SSE responses, and restarts cleanly after 404 session reinitialization.
- MCP server-initiated requests and ping (AU-137): transports recognize
  inbound JSON-RPC requests (id + method), answer built-in `ping` with `{}`,
  return `-32601` for unhandled methods, and expose `McpClient.setRequestHandler()`
  for custom methods; add `McpClient.ping()` with response validation.
- MCP dynamic tool refresh (AU-138): add optional `unregisterTool` on hosts
  and registries, track MCP-owned tool names, and refresh tool definitions,
  removals and additions when the server emits `notifications/tools/list_changed`.
- MCP resource subscription recovery (AU-139): remember successful
  `resources/subscribe` URIs, drop them on unsubscribe, and re-subscribe
  desired URIs after a 404 session reinitialization when the new session
  advertises `resources.subscribe`.
- MCP roots support (AU-140): advertise `{ roots: {} }` and answer
  `roots/list` when configured roots are provided; pass each CLI/ACP session's
  working directory as a file root to its MCP servers.
- MCP request cancellation on timeout (AU-141): stdio, Streamable HTTP and
  legacy SSE transports send best-effort `notifications/cancelled` with the
  request id and `"request timed out"` reason before rejecting timed-out calls.
- MCP protocol version negotiation through 2025-06-18 (AU-128): stdio and
  Streamable HTTP now offer `2025-06-18` and accept `2024-11-05`,
  `2025-03-26` and `2025-06-18`; legacy SSE keeps offering `2024-11-05`.
  HTTP-based transports send `MCP-Protocol-Version` on requests after a
  `2025-06-18` negotiation.
- Unified per-tool execution timeout (AU-127): `DefaultToolExecutor` now bounds
  tool calls at 120 seconds by default and returns a failed result instead of
  hanging the loop when a plugin or custom tool never settles. `Tool.timeoutMs`
  overrides the default (`0` opts out for self-timed tools), the executor aborts
  a derived signal on timeout, and built-ins/MCP tools that own their own
  deadlines opt out. `--tool-timeout <ms>` configures the default across CLI,
  ACP, eval, improve, memory-ab and regression runs.
- MCP stdio request timeout and lifecycle cleanup (AU-126): stdio requests now
  default to a 30-second timeout (`StdioMcpOptions.timeoutMs`), late responses
  are ignored after a timeout, and pending requests are rejected when the child
  exits, errors, or the transport is closed instead of hanging forever.
  `--mcp-config` accepts a positive integer `timeoutMs` per server (stdio,
  Streamable HTTP and legacy SSE) to override the default.
- MCP SSE reconnect polish (AU-125): honor the server SSE `retry:` field as
  the reconnect backoff base, apply bounded random jitter (±20% by default)
  to reconnect delays, and queue `notify()` calls issued during reconnect
  until the endpoint returns instead of failing immediately. Queued
  notifications time out or are rejected on `close()`/transport failure.

### Changed

- Real eval goal clarity follow-up (2026-12-28): `credential-paths` goal now
  explicitly covers credential directory descendants and requires the carrier
  reason in read errors (`dotenv` for `.env`); `usage-gaps` goal now requires
  skipping the usage report when a successful provider response omits usage,
  and its per-case `maxTurns` is raised from 80 to 120.
- Real eval baseline with `deepseek-v4.1-flash` via model-hub (2026-12-29):
  full `evals/real` run is **6/6 PASS** (254 turns / 1,981,606ms /
  11,229,609 tokens); `usage-gaps` passes all hidden tests at the 120-turn
  cap (`reason=max_turns`), while the other five cases complete normally.
- `usage-gaps` natural completion follow-up (2026-12-29): raise its per-case
  `maxTurns` from 120 to 160; single-case rerun passes with
  `reason=completed` at 139 turns (1,452,565ms / 10,830,034 tokens).

## [0.9.0] - 2026-12-28

This release rolls up AU-93 through AU-124 that landed on `dev` after 0.8.0:
hardened eval isolation and gates, the Linux bubblewrap sandbox, MCP
Streamable HTTP and legacy SSE transports, resources/prompts support, slash
completion improvements, ACP MCP and hook lifecycle fixes, improvement pipeline
proposals and rollback, and rate-limit retries.

### Added

- Legacy MCP SSE transport (AU-122): `--mcp-config` and ACP `mcpServers`
  accept `type: "sse"` (`url`, `headers`) alongside stdio and Streamable HTTP,
  with endpoint discovery, incremental event parsing, request timeouts and
  secret redaction.
- Real eval prompt clarity (AU-121): `usage-gaps` goal now states the
  hidden report contract that cache tokens must also set `cached=true` on the
  report input (`degraded` stays false).
- Per-case real-eval turn caps (AU-120): `case.json` accepts optional positive
  integer `maxTurns`, real eval results/report round-trip it, and child runs
  pass it as `--max-turns`; `usage-gaps` is set to 80.
- Real eval scope prompts (AU-119): real cases now append the exact
  `allowPaths` list and a "do not modify tests or any other files" reminder to
  the agent goal unless the case goal already states that scope; grading stays
  unchanged.
- Sandbox loopback opt-in (AU-118): `--sandbox-loopback` keeps external
  network denied while allowing localhost bind/inbound/outbound for local test
  servers; it requires the sandbox backend and is forwarded to eval/improve/
  memory-ab children and recorded in eval settings.
- Pipeline rollback CLI (AU-116): `--pipeline-rollback <version>` restores the
  `--pipeline-file` selection to an earlier version as a fresh version
  (missing file/unknown version exit 1 with version list, invalid version
  exits 2), completing the rollback path alongside `--strategy-rollback`.
- Pipeline proposals and versioned pipeline selection (AU-115):
  `ImprovementKind` gains `"pipeline"` with `pipelineModule`, approved
  pipeline proposals append a `VersionedPipeline` version persisted to
  `--pipeline-file` (default `.auriga/pipeline.json`); `--improve` auto-loads
  the selected module, CLI validates it before saving, and pipeline
  proposals skip A/B eval.
- CLI dynamic pipeline loading (AU-114): `--improve-pipeline <path>` loads a
  custom JS module exporting an `ImprovementPipeline` (default object, default
  factory, named `pipeline`, or `createPipeline`) and passes it to `--improve`,
  exiting 2 before any model budget when the module is missing or invalid.
- LLM strategy proposal generator (AU-113): `ModelStrategyProposalGenerator`
  asks the model for a complete validated `ImprovementStrategy` JSON and turns
  it into a `kind: "strategy"` proposal (falling back to the current strategy
  when the reply is unusable); new `--improve-proposal prompt|strategy` flag
  selects it for `--improve` (default `prompt`).
- ACP sessions now accept Streamable HTTP MCP servers (AU-112): `session/new`,
  `session/load` and `session/resume` accept `mcpServers` entries with
  `type: "http"` and `headers: [{name, value}]`, reusing the AU-110 HTTP
  transport; legacy `type: "sse"` is rejected with `-32602`.
- Interactive slash completion improvements (AU-111): typing a lone `/` on a
  TTY now shows the command menu immediately (same native list as Tab, guarded
  on readline's internal hook); `/model <TAB>` completes model aliases from
  the cached catalog and `/skill <TAB>` completes skill names, alongside the
  existing `/skill:<TAB>` and `@` path completion.
- MCP protocol completion (AU-110): `initialize` now negotiates the protocol
  version and refuses unsupported or missing versions; servers advertising
  `resources` / `prompts` capabilities get read-only discovery/read tools
  (`list_resources`, `read_resource`, `list_prompts`, `get_prompt`); and
  `--mcp-config` accepts Streamable HTTP servers (`url` / `headers`) alongside
  stdio, with JSON/SSE responses, session-id replay, timeout and header
  credential redaction.
- Sandbox policy observability (AU-109): `auriga doctor` now reports the
  workspace sandbox backend (`sandbox-exec` on macOS, `bubblewrap` on Linux,
  read-isolation support, or a warning + reason when unavailable);
  `--eval` / `--improve` / `--eval-memory-ab` now print why the default fell
  back to `local`; new `--sandbox strict` demands sandbox + read isolation and
  exits 2 instead of falling back when the host has no wrapper.
- CI now installs `bubblewrap` on `ubuntu-latest` and asserts it is available,
  so Linux workspace/read-isolation sandbox and hidden-test grading tests run
  in the Node 22/24 matrix instead of skipping (AU-108).
- Linux workspace sandbox via bubblewrap (AU-107): `--backend sandbox` /
  `--sandbox workspace` and `--sandbox-read-isolation` now work on Linux when
  `bwrap` is installed (read-only root plus private tmpfs `/tmp` in default
  mode; empty-root read isolation binding only runtime/system dirs, workspace,
  synthetic HOME and readable dirs). Hidden-test grading and eval/improve use
  the same wrapper on Linux when available; unsupported hosts fail closed.
- Hidden-test grading now runs under the read-isolation sandbox on macOS
  (AU-106): a per-test synthetic HOME/TMPDIR, a minimal sanitized environment
  without host/model secrets, default-deny host reads and loopback-only
  network (external network stays denied) so local HTTP test servers still
  work while agent-modified workspace source cannot read host files.
- Hidden-test grading now refreshes trusted dependency dirs from the host
  checkout before running repo-based eval checks (AU-105), closing gitignored
  `node_modules` tampering (e.g. replacing vitest) that `git status` cannot
  see. Hidden-test injection also refuses symlink path components or targets
  that escape the workspace.
- Model timeout guards (AU-94/AU-95): optional `firstResponseTimeoutMs`
  (deadline before the first streaming delta or a complete non-streaming
  response) and `streamIdleTimeoutMs` (maximum silence between streaming
  chunks). Both are accepted by hub and direct configs and forwarded through
  `ModelKitAdapter`; a `stream_idle` stall after partial output fails fast
  without retrying or falling back.
- Independent fallback targets (AU-96): `fallbackModels` entries may be objects
  with `model`, paired `baseUrl`/`apiKey`, and optional `requestTimeoutMs`,
  `firstResponseTimeoutMs`, `streamIdleTimeoutMs`, enabling cross-provider
  fallback while keeping string entries compatible.
- Real eval golden PASS gate (AU-98): each `evals/real/*/case.json` now
  declares its `goldenCommit`; loading validates the commit and that the test
  file exists there. The golden gate applies only the golden commit's diffs
  under `allowPaths`, enforces the same path allow list, and requires the
  hidden test to pass against a temporary `baseCommit` worktree.
- Hidden-test diagnostics (AU-98): failed hidden tests now carry `detail` with
  exit/signal or timeout reason and a bounded ANSI-stripped stdout/stderr tail;
  the field flows through `CheckResult`, runner results, samples and JSON eval
  reports alongside `reason`.
- Repo-based eval workspaces now export an isolated one-commit snapshot with
  `git archive` instead of a shared-object `git worktree`, so agents cannot
  read later commits or hidden tests through the host repository's refs
  (AU-99). The `credential-paths` goal now explicitly limits edits to its
  three allowed source files and forbids changing tests.
- Host-home read isolation for the workspace sandbox (AU-101): the new
  `--sandbox-read-isolation` flag denies `file-read-data` under the canonical
  home directory except the workspace, temp dirs, a synthetic HOME and the
  Node runtime, with npm/XDG/Git config environment pointers cleared. Eval,
  improve and memory-ab runs default to the sandbox + read isolation on
  platforms with `sandbox-exec`; explicit `--backend local` remains the
  opt-out.
- Repo eval snapshots now exclude the tracked `evals/` tree from the exported
  archive (AU-102), hiding case specs (hidden test paths, golden commits and
  allow lists) from the agent workspace while grading still reads tests from
  the host repository.
- Read-isolated sandbox shells now use a default-deny read profile (AU-104):
  a global `file-read-data` deny is followed by a narrow allowlist for the
  workspace, synthetic HOME, Node runtime, system runtime dirs, present
  Xcode/Homebrew/local toolchains and explicit readable directories, keeping
  host home, global `/tmp`, `/Volumes`, `/Users/Shared` and other absolute
  host paths unreadable while `node`/`npm`/`git` stay usable.

- Read-isolated sandbox shells now also deny file reads and writes under the
  global `/tmp` and `/private/tmp` trees, keeping only the workspace and their
  per-exec synthetic HOME writable/readable temp area (AU-103).

### Changed

- Rate-limit retry window (AU-118): HTTP 429 now gets six attempts with
  2s/4s/8s/16s/30s backoff (about 60s without Retry-After), enough to cross the
  observed free-tier minute window; other transient failures keep three
  attempts and deterministic 4xx responses still fail fast.
- Real eval hidden tests now read the test file as of each case's
  `goldenCommit` instead of HEAD, so tests added by later features no longer
  grade older fixes (caught by the golden gate for `credential-paths` and
  `usage-gaps`). Eval workspaces alias the legacy `@model-hub/model-kit`
  specifier to the installed `@bayjf/model-kit` package for older base
  commits without mutating the host repository (AU-98).
- Eval workspaces now copy dependency directories instead of symlinking
  entries back to the host checkout, and the legacy model-kit alias is a real
  copy, so no workspace symlink exposes the host path or shares writable
  files. Eval children spawn with the workspace as cwd and a sanitized
  environment with host-repository paths removed from PWD/OLDPWD/INIT_CWD,
  npm metadata, and PATH (AU-100).
- Explicit `--eval-timeout` now overrides per-case timeouts, including
  `case.json` `timeoutSec` in real eval sets, across `--eval`, `--improve`,
  and `regression`; omitting the flag preserves the existing per-case timeout
  behavior (AU-93).

### Fixed

- MCP legacy SSE resilience (AU-124): dropped streams reconnect automatically
  with `Last-Event-ID` and capped exponential backoff, queued requests are
  posted after the endpoint returns, already-posted requests wait for replayed
  responses, failed reconnect GETs retry, and `close()` stops reconnection.
  ACP hook events now carry the real session `transcript_path` instead of an
  empty string.
- Hook lifecycle correctness (AU-123): a `Stop` hook that returns
  `{"decision":"block"}` on a normal completion now feeds its reason back to
  the model (`Stop hook feedback: …`) and continues the loop with
  `stop_hook_active: true` on retries, capped at three consecutive blocks;
  ACP now fires `SessionStart` once when a session opens (`startup` for new,
  `resume` for load/resume) instead of on every prompt, and its handshake
  advertises HTTP/SSE MCP capabilities that it already accepts.
- Isolated sandbox HOME cleanup (AU-117): retry transient recursive-delete
  failures (such as Node compile-cache ENOTEMPTY races) and make cleanup
  best effort so it never masks the tool result or crashes the CLI.
- `http_fetch` now honors the execution backend's `available` and `network`
  capabilities, refusing unavailable backends and network-denied sandboxes
  before opening a socket (AU-97).

## [0.8.0] - 2026-12-25

This release rolls up the 0.6.0 (complex coding agent), 0.7.0 (capability
reuse and sessions), and 0.8.0 (execution backends) capability batches
(AU-84 through AU-91) that landed on `dev` after 0.5.0.

### Added

- Pluggable execution backends (AU-91): `ExecutionBackend` now defines
  `exec`, `cancel`, `stat`, `read`, `write`, `readDir`, `cleanup` and
  capability declarations, with `LocalBackend` and the macOS `SandboxBackend`
  implementations. Built-in tools and the loop verify command no longer call
  `spawn`/`fs` directly; `run_shell`, `run_skill_script`, file tools, document
  readers and `search_files` execute through the session backend. Timeout,
  cancellation (`signal` and `cancel(execId)`), bounded output and workspace
  boundaries are enforced in the backend. `--backend local|sandbox` selects the
  backend (conflicting `--sandbox` combinations exit 2; legacy `--sandbox`
  remains supported), and eval/improve child processes forward it. Sandbox
  commands run with credential-like environment variables filtered; tools that
  require host files (`query_sqlite`, `run_skill_script`) refuse non-local
  backends instead of silently reading host state.
- Session branching and history tools (AU-89): `auriga sessions fork <session>
  --at <line>` creates a new, independently hash-chained session through any
  source event line without modifying the original log; `auriga sessions search`
  supports AND keywords, `--project`, `--since`, and failure filters
  (`permission`, `tool`, `model`, `verify`, `budget`, `termination`, `any`);
  `auriga sessions tree` renders the parent-child forest with the same
  integrity verdict as `sessions verify` and marks the current branch. Fork
  points are 1-based physical lines; the new session logs `fork@line` metadata
  and resumes with existing pending-effect semantics so settled tool effects
  are never repeated.
- Unified model request resilience (AU-90): 429 keeps its existing five-attempt
  budget and `Retry-After` handling; 408, 5xx, connection failures and
  per-attempt timeouts retry with a bounded three-attempt budget, while
  400/401/403/404 fail fast. Each attempt gets a fresh `requestTimeoutMs`
  deadline. Streaming responses retry only before any text/tool-call delta is
  emitted and otherwise fail explicitly with `StreamInterruptedError` when the
  stream ends without `finish_reason` or `[DONE]` (never returning partial
  output as success).
- Optional fallback model chains via `fallbackModels` in the model config or
  `--fallback-models <a,b,...>` (forwarded to eval/improve/memory-ab child
  processes). Fallback is sticky for the session and only switches on
  transient failures; all original errors survive in `ModelFallbackError`.
  Session logs record `model_switch` events with reason and failed-attempt
  usage, and `model_call` / `usage` events carry the final `model`.
- Skill 2.0 packages (AU-88): `SKILL.md` frontmatter accepts optional
  `version`, `source` and `permissions`; `scripts/`, `references/` and
  `assets/` are resolved with canonical path checks (no traversal, absolute
  paths or symlink escapes); `read_skill` can read a resource via `path`; the
  new D3 `run_skill_script` tool runs skill scripts only when the skill declares
  `permissions: shell`, and always goes through the unified executor, D0-D3
  permission gate, approval hooks and workspace sandbox. Interactive sessions
  support `/skill:name [input]` explicit invocation and `/skill` listing with
  hot reload; old `SKILL.md` files keep working unchanged.
- Opt-in post-edit LSP diagnostics (`--lsp`, `--lsp-config <path>`): after a
  successful `write_file` or `edit_file`, a minimal LSP client asks the configured
  server (TypeScript/JavaScript built in; other languages via config) for
  diagnostics and feeds them back as a `[diagnostics]` system message before the
  next model request. Timeouts and crashes never block edits or the loop; paths
  outside the workspace are refused; CLI, ACP, eval and `--improve` children are
  wired (AU-86).
- Opt-in `--repo-map` injects a per-turn, relevance-ranked repository symbol
  summary with hard token/symbol ceilings (`--repo-map-tokens`,
  `--repo-map-symbols`), explicit omission counts, and best-effort fallback for
  unreadable or unsupported files (AU-85).
- Read-only plan mode (`--plan`, `/plan`) with structured `update_plan` drafts,
  human approval, per-step status, and resumable `auriga plan execute` runs.
  Completed steps are skipped and settled tool effects are not repeated after
  an interruption (AU-84).
- Workspace checkpoints (`auriga checkpoint create|list|show|restore`) store
  file hashes, modes and optional plan state. Restore prints a diff and only
  writes to a new or empty directory outside the live workspace (AU-84).

### Fixed

- `--danger-level 0` is now parsed as read-only D0 instead of falling back to
  D3; the previous positive-integer parser silently enabled writes and shell
  execution for an explicitly read-only invocation.

## [0.5.0] - 2026-12-25

### Added

- `run_shell` accepts an optional `timeoutMs` (1–600000ms, default 30000ms).
- Session logs are chained with SHA-256 (`prevHash`/`hash` on each event);
  `auriga sessions verify [<id|last|path>]` recomputes the chain and names the
  line of a truncated, edited or removed event, exiting 1 on any issue. Logs
  written before hash chains are still readable and reported as unchained
  (AU-87).
- `auriga trace <session>` (id, `last`, or a log file) prints a session
  timeline and calls out the first problem of the run (failed model call,
  tool error, failed verify, budget abort, length finish, non-completed
  termination); `--json` emits the `TraceReport` (version 1) for tools
  (AU-87).
- `--eval-history <path>` appends each finished eval run to a JSONL history
  index and prints its noise-aware verdict against the previous entry;
  `auriga history [<file>] [--json]` shows the trend table, and
  `auriga regression [<manifest>]` runs the fixed regression set in
  `evals/regression.json` (`auriga-hard` and `real`) and records history
  (AU-87).
- `--improve-budget-runs`, `--improve-budget-turns`, `--improve-budget-time` and
  `--improve-budget-tokens` make the A/B budget configurable, with a total token
  ceiling on reported usage and a pre-flight review that refuses a plan which
  cannot fit before the first model call (AU-92).
- `--improve --eval-set` accepts a real-eval directory, which implies its repo.
- An eval case's `check` may return `{ passed, reason }`, so a real case names a
  change outside `allowPaths`, an untouched workspace or a failing hidden test
  instead of repeating the run's termination reason; eval reports record which
  model answered, without any credential (AU-92).

### Fixed

- Shell commands, `--verify`, and eval children now run in a dedicated process
  group on POSIX; timeout/cancel terminates descendants instead of only the
  direct child. Shell and eval stderr capture is bounded, and ordinary eval runs
  default to a 10-minute per-case timeout (AU-83).
- `--sandbox workspace` now fails closed on unsupported platforms instead of
  silently running without isolation (AU-83).
- Eval budgets now charge a run's reported tokens before grading and charge a
  timed-out case for the wall clock it burned; a run that rejects on abort is
  recorded as a timeout instead of an infrastructure error (AU-92).

## [0.4.0] - 2026-12-25

### Added

- Memory P2 — Dream 2.0 propose/adopt split: `--dream --out <dir>` writes a
  `proposal.jsonl` + `diff.md` with event-level `sources` and drops candidates
  without sources; `--dream --apply <dir>` snapshots, deduplicates, reviews
  and marks superseded entries via `store.rewrite` (AU-74).
- Memory P3 — versioned snapshots and rollback: `--memory-rollback <snapshot>`
  takes a pre-rollback snapshot before replacing the store (byte-identical
  restore, snapshots pruned to the newest 20) (AU-75).
- Memory P4 — memory A/B baseline runner: `auriga --eval-memory-ab <dir>`
  runs `evals/memory-ab/` (12 tasks) with vs without memory, reporting pass
  rate, mean turns/tokens, `read_memory` calls and an output-level misuse rate.
  Sets no pass threshold and refuses `--mock` (AU-76). First real baseline
  (`--eval-runs 3`): with-memory 31/36 (86.1%) vs without-memory 2/36 (5.6%),
  misuse 0/36 on both sides.
- `--strategy-rollback <version>` (with `--strategy <path>`) restores an
  earlier strategy version as a new version and persists the full history, so
  a bad strategy edit is reversible without hand-editing JSON (`ea18542`).
- `OpenAIAdapter` now retries HTTP 429 responses with backoff (up to 5
  attempts; `Retry-After` honoured up to 60s, otherwise exponential backoff
  2s/4s/8s/16s capped at 30s, abortable via `signal`) on both `generate()` and
  `generateStream()`. Non-429 4xx/5xx errors still fail immediately (`263f243`).

### Changed

- `--dream` now requires an explicit two-step invocation: propose with
  `auriga --dream --log-file PATH|--log-dir DIR --out DIR`, then adopt with
  `auriga --dream --apply DIR`. Calling `--dream` without `--out` or `--apply`
  prints this usage and does not write to the memory store.

### Fixed

- Eval child processes now receive `--context-window` and `--no-budget` on all
  three subprocess paths (`--eval`, `--improve`, `--eval-memory-ab`), instead of
  silently running with the budget always off (`90f6c43`).
- `--mock` now explicitly selects the scripted demo even when
  `~/.auriga/model.json` or environment credentials point to a real model
  (previously `--mock` only permitted fallback mock and could silently spend
  real model tokens).

## [0.3.0] - 2026-12-24

### Added

- Pre-request token budget: `src/context/budget.ts` estimates the request with
  a calibrated EWMA factor and trims in four steps (`trim-tools` → `drop-turns`
  → `compress` → `abort`), recording `budget` events. Enabled with
  `--context-window <n>` or `contextWindowTokens`, disabled with `--no-budget`;
  passed through to ACP sessions.
- `auriga stats [--since <Nd|Nh|Nm|YYYY-MM-DD>] [--cwd <path>] [--json]`:
  streams session logs line by line and reports sessions, terminations, turn
  percentiles, tokens, tool calls, memory reads, and bad lines.
- Memory write boundary (P1): `memory_note` writes only `unverified` entries
  with session provenance, exact-hash and near-duplicate detection (writes
  `disputed` when similar), `read_memory` filters and history, and ADR-0010.
- Opt-in `run_shell` sandbox on macOS: `--sandbox workspace` wraps commands in
  `sandbox-exec` with writes limited to the workspace, temp dirs and
  `~/.auriga`; `--sandbox-network` allows network. Default remains off.
- Real-task eval set `evals/real/` with six cases and `auriga --eval <dir>`
  support: per-case base commit worktree, `allowPaths` diff gate, and the HEAD
  test file injected and run for grading.
- Outbound fetch SSRF guard and connection pinning; `http_fetch` follows
  redirects and file tools refuse credential paths; tool output contracts and
  a declarative permission policy layer.
- Tools for CSV, XLSX, SQLite, HTTP, PDF, DOCX and PPTX; bounded zip
  decompression with entry-count and byte ceilings.
- Memory P0: v2 entry model (type/status/hash/provenance/supersedes) and memory
  index injection into the system prompt.
- `audit.config.json` with `fast` and `release` profiles for themis.

### Fixed

- Resumed CLI sessions (`--resume` / `--continue`) now compensate `maxTurns`
  for turns already spent.
- ACP runs flush pending hub usage reports before exit and honor `--compress`.
- `resolveWithinCwd` resolves symlinks and missing cwd prefixes, closing a
  symlink escape.
- Compressing summaries report their usage so it counts toward session totals.
- CLI usage report failures are no longer swallowed: 4xx reports `usage report
  REJECTED` with the HTTP status, other failures report `usage report failed`.
- `@bayjf/model-kit` bumped to 0.5.1 and kept a runtime dependency.

## [0.2.2] - 2026-12-07

### Fixed

- Ship `@bayjf/model-kit` as a runtime dependency. The `0.2.1` tarball left it
  in `devDependencies`, so a clean `npx @bayjf/auriga@0.2.1 --version` failed
  with `ERR_MODULE_NOT_FOUND` from `dist/cli/auth.js`. `0.2.1` is deprecated;
  use `0.2.2`.

## [0.2.1] - 2026-12-07

### Added

- Host lifecycle hooks: `SessionStart`, `UserPromptSubmit`, `PreToolUse`,
  `PostToolUse`, `PermissionRequest`, and `Stop`, read from the user-level
  `~/.auriga/settings.json`. `PreToolUse` can deny a tool call; `PermissionRequest`
  can allow one after the danger-level gate.
- `auriga update`: skips source checkouts, updates global npm installs from the
  `latest` tag, and supports `AURIGA_UPDATE_DRY_RUN`.
- `auriga auth login`: loopback callback with PKCE, storing a `0600` identity
  file without printing the token.
- Apache-2.0 `LICENSE` and `NOTICE`, a contributor CLA that preserves future
  relicensing rights, and `CONTRIBUTING.md`.
- `search_files`: literal or regex content search over the working tree, one
  match per line as `path:line:text`, skipping `.git`, `node_modules`, `dist`,
  binaries and files over 1 MB.
- `edit_file`: exact-string replacement that requires a unique match unless
  `replace_all` is set, so a small change no longer rewrites the whole file.
- Interactive session UI: streamed markdown, per-tool cards with result and
  elapsed time, a gutter diff for `write_file`, a spinner, and a one-line turn
  summary with token usage.
- Slash commands: `/clear`, `/new`, `/model`, `/cost`, `/status`, `/danger`,
  with tab completion.
- `@` path completion in the goal line, one directory level at a time.
- A permission question for calls above the session's danger ceiling
  (`y` once / `a` always this session / `n` no), asked only at a terminal.
- `auriga` with no arguments now starts an interactive session when stdin is a
  terminal.
- An eval case that injects an ambiguous `edit_file` replacement and requires
  the ambiguity error to be restored.

### Changed

- Usage reporting now records failed requests with their real HTTP status (or
  `499` for a timeout and `0` for a transport failure), parses cached and
  reasoning tokens, and tags calls as `chat`, `eval`, `dream`, or `analysis`.
- `--eval` and `--improve` subprocesses default to danger level 3 inside their
  disposable worktrees, so graded tests can run even though the interactive
  default remains D1.
- Streaming requests ask for usage (`stream_options.include_usage`) by default,
  so interactive turns report tokens; a gateway that rejects the field is
  retried once without it.
- `@model-hub/model-kit` is loaded on first use instead of at import time, so an
  install without it can still run `auriga --version`, `doctor`, and plain
  OpenAI-compatible models.
- `@model-hub/model-kit` moved from `dependencies` to `devDependencies`: a
  published install no longer points at a private sibling checkout, and hub mode
  is a local integration (`npm ci` in this repo still links the kit).
- The package now ships `CONTRIBUTING.md` and `CLA.md` alongside `LICENSE` and
  `NOTICE`.

### Fixed

- Interactive replies no longer lose their text: each streamed delta opened a
  fresh markdown buffer, dropping the pending half-line and fence state, so a
  chunked answer could reach the screen as blank lines.

## [0.2.0] - 2026-12-06

The first public release. Version `0.1.0` was never published.

### Added

- Agent loop with built-in tools: `read_file`, `write_file`, `read_dir`, and
  `run_shell`.
- Session persistence, resume (`--resume`, `--continue`), and context
  compression.
- Workspace context from `AGENTS.md` and skill discovery from `.agents/skills`.
- MCP stdio client, plugin host, and hook lifecycle.
- Dream memory and the eval / self-improvement pipeline.
- ACP v1 server over stdio (`auriga acp`) with sessions, permissions, and model
  selection.
- Headless output formats: `text`, `json`, and `stream-json`.
- `auriga doctor` diagnostics.

### Changed

- The public CLI now defaults to danger level **D1** (workspace writes only).
  Shell execution requires an explicit `--danger-level 3`.
- `engines` raised to Node.js >= 22; CI covers Node 22 and 24.
- Package metadata prepared for publishing: `private` removed,
  `publishConfig.access` set to `public`, repository and homepage fields added.

### Security

- Documented that D0–D3 are in-process gates, not an OS sandbox.
- Added `SECURITY.md` with the threat model and private reporting channel.

## [0.1.0] - unreleased

Internal development baseline. Never published to npm.
