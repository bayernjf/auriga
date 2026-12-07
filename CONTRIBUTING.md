# Contributing to Auriga

Auriga is licensed under [Apache-2.0](./LICENSE). Bug reports, feature
requests, and design discussions are welcome.

## Issues

You do not need a CLA to open an issue or participate in a discussion.

For security vulnerabilities, follow [SECURITY.md](./SECURITY.md) instead of
opening a public issue.

## Code, documentation, and tests

External contributions require the [Auriga Individual Contributor License
Agreement](./CLA.md). The CLA is not a copyright assignment: You keep
copyright, but grant the Maintainers a broad license that includes the right
to relicense the Project in the future.

Before a pull request can be merged, add this comment to the pull request:

> I have read and agree to the Auriga CLA (CLA.md).

A Maintainer must record that acceptance in the pull request. Do not merge a
contribution before this step is complete. If You are contributing as part of
employment, make sure Your employer has approved the contribution.

If You do not agree to the CLA, please do not submit code, documentation, or
tests. You can still report bugs and propose changes in an issue.

## Development

Requirements: Node.js 22 or newer, npm, and a clean checkout.

```bash
npm ci
npm run typecheck
npm test
npm run build
```

Before submitting a pull request, run at least:

```bash
npm run typecheck && npm test && npm run build
```

Keep changes focused. Follow the engineering rules in [AGENTS.md](./AGENTS.md)
and the existing code style.

## Commits and pull requests

- Use English [Conventional Commits](https://www.conventionalcommits.org/)
  messages, for example `fix(usage): report failed requests`.
- Keep each commit focused on one purpose.
- Do not add AI co-author trailers; the commit author must be the human
  contributor.
- Describe the problem, the change, and the verification performed in the pull
  request.
