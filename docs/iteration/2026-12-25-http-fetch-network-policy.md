# 2026-12-25 http_fetch 遵守执行后端网络策略（AU-97）

## 1. 问题

AU-91 的执行后端提供 `capabilities.network`（`local` 为 `host`，`sandbox` 在默认 `--sandbox-network` 关闭时为 `denied`，显式开启时为 `allowed`），并把 `run_shell`/`run_skill_script` 等工具迁到后端；但 `http_fetch` 仍直接从宿主进程发起请求，**绕过了沙箱的 `network: denied`**，也绕过了 `available: false` 的 fail-closed 语义（原限制记在 `docs/iteration/2026-12-25-au-91.md`）。这意味着用户以为沙箱禁网时，模型仍可通过 `http_fetch` 访问外网。

## 2. 实现

- `src/tools/builtin/http-fetch.ts`：`execute` 在 URL 校验后、任何 DNS/socket 之前检查 `ctx.backend?.capabilities`：
  - `available === false` → 返回失败（带 `unavailableReason`，无原因时用通用说明），fail closed；
  - `network === "denied"` → 返回失败 `http_fetch is denied: network access is denied by the current execution backend`；
  - `network === "allowed"` 或 `host`（包括未注入 backend 的默认本地调用）→ 继续原有 SSRF/重定向/超时/响应体上限流程。
- 不改变 `http_fetch` 的 D3 权限等级、SSRF 校验或参数校验顺序；无 backend 的既有调用完全兼容。

## 3. 测试与验证

- `tests/tool-http-fetch.test.ts`：+3 项（`network: denied` 拒绝且不发请求；`available: false` 拒绝并带原因；`network: allowed` 正常请求）。
- 相关测试 2 文件 / 36 项通过。
- 验证门：`npm run typecheck` 通过；`npm test` **125 文件 / 1234 项**全通过；`npm run build` 通过；`git diff --check` 通过。

## 4. 限制与后续

- 该检查依赖工具运行时被注入同一 `ExecutionBackend` 的 capabilities；未注入 `ctx.backend` 的直接工具调用（库调用/单测）仍按 host 网络处理，不改变既有行为。
- 非 `http_fetch` 的外部网络路径（例如未来新增网络工具）仍需逐个服从 `capabilities.network`；可考虑抽公共 `assertNetworkAllowed(ctx)` 辅助（当前只有 `http_fetch` 一个网络工具）。
- 本次无源码外配置变更；无需更新发布版本号。
