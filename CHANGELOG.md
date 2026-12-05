# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

Target: `0.2.0`, the first public release. Version `0.1.0` was never published.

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
