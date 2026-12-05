# Security Policy

## Supported versions

Only the latest published minor version receives security fixes. Before 1.0,
that means the latest 0.x release.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub private vulnerability reporting:

<https://github.com/bayernjf/auriga/security/advisories/new>

Include the affected version, a minimal reproduction, and the impact. We aim to
acknowledge reports within 7 days and to ship a fix or mitigation as soon as a
patch can be verified.

## Threat model and security defaults

Auriga executes tools proposed by a language model with the permissions of the
user who started it.

- **D0–D3 are in-process gates, not an OS sandbox.** `run_shell` runs as the
  host user. There is no container, VM, or seccomp boundary.
- **The public CLI default is D1**: writes are limited to the current workspace.
  Shell execution and writes outside the workspace require an explicit
  `--danger-level 3` or `--dangerously-skip-permissions`.
- **`auriga acp` defaults to D0** and asks the ACP client for permission before
  any D1+ tool call.
- **Do not use D3 on untrusted repositories or prompts.** A prompt-injected
  model can run arbitrary commands with your user's access.

## Secrets and local data

- Model credentials live in `~/.auriga/model.json` as plain text. Use
  `chmod 600` and never commit the file.
- Session logs under `~/.auriga/sessions/` contain full conversations and tool
  output, which may include source code. Delete files you no longer need.
- Auriga does not collect telemetry.

## Scope

Out of scope: vulnerabilities that require the attacker to already control the
user's shell, the model endpoint, or the repository being worked on; and
findings that only restate the documented absence of an OS sandbox.
