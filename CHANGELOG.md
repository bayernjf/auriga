# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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
