# 2027-01-02 AU-161 显式沙箱请求启动前预检

> 状态：done（commit `c7a49b3`）
> 最后核对：2027-01-02
> 事实源：本文档 + `src/cli.ts` + `src/cli/eval.ts` + `tests/cli-eval.test.ts`

## 1. 背景

- 普通 CLI 会话只在 `--sandbox strict` 时检查 `sandboxAvailable()`；显式 `--backend sandbox` 或 `--sandbox workspace` 在缺少 `sandbox-exec`（macOS）/ `bwrap`（Linux）的宿主上仍会启动会话，直到每次 `run_shell` 才失败。
- eval/improve/memory-ab 路径的 `evalBackendChoice()` 在显式 `--backend sandbox` / `--sandbox workspace` 且无 wrapper 时仍返回 `backend: "sandbox"`，没有拒绝启动；因此会先启动用例（eval 还会消耗模型调用/预算），随后才在 shell 工具里暴露 wrapper 缺失，或者产生误导性的失败报告。
- 期望契约：显式要求 sandbox 时必须 fail-closed，并在启动前（eval 在第一次模型调用前）以退出码 2 结束；只有 eval 家族未显式指定后端时的默认回落才允许降级到 local 并记录 `settings.sandboxFallback=true`。

## 2. 实现

- `src/cli/eval.ts`：
  - `EvalBackendChoice` 新增 `sandboxUnavailable?: string`，用于显式 `--backend sandbox` / `--sandbox workspace` 缺 wrapper 时携带 `sandboxUnavailableReason(platform)`。
  - 新增 `evalBackendRefusal(choice)`，统一返回 `strictUnavailable ?? sandboxUnavailable` 供调用方判断。
  - `evalBackendChoice()` 对显式 sandbox 请求在 `available=false` 时设置 `sandboxUnavailable`；显式 `--backend local` 不受影响；默认（无 flag）仍返回 `fallbackReason` 并回落 local。
- `src/cli.ts`：
  - `resolveEvalBackend()` 使用 `evalBackendRefusal()`；对 `--eval` / `--improve` / `--memory-ab` 的显式 sandbox 请求在启动前写 stderr 并以退出码 2 返回，不进入模型调用或用例执行。
  - 普通会话启动前检查从仅 `--sandbox strict` 扩展到任意 `backendKind === "sandbox"`；缺 wrapper 时同样写 `[sandbox] ...` 并退出 2，不再运行到首个 `run_shell` 失败。
  - `--help` 文案同步说明显式 sandbox/workspace/strict 缺 wrapper 时退出 2，默认 eval 回落 local 语义不变（AU-154 的 `sandboxFallback` 仍保留）。
- 未改：实际沙箱实现、默认 local 行为、`--sandbox strict` 的 read isolation 语义、doctor 检查。

## 3. 测试与验证

- `tests/cli-eval.test.ts`：覆盖显式 `--backend sandbox` / `--sandbox workspace` 无 wrapper 时返回 `sandboxUnavailable` 且 `evalBackendRefusal` 非空；`--backend local`、默认 fallback、有 wrapper 时 `evalBackendRefusal` 均为 undefined；`--sandbox strict` 既有断言保留。
- 验证门：`npm run typecheck` 通过；`npm test` **137 文件 / 1485 passed / 3 skipped（1488 项）** 全绿；`npm run build` 通过。
- 说明：macOS 本机 `sandbox-exec` 存在，无法在本机真实触发缺 wrapper 的 CLI 子进程路径；该路径通过 `evalBackendChoice` 的 pure function 测试与平台参数覆盖。Linux/缺 bwrap 宿主上的行为由同一判断驱动。

## 4. 限制

- 普通会话与 eval 的前置检查共享 `sandboxAvailable()`，但不验证 wrapper 可执行权限/运行时内核限制；wrapper 存在但执行失败仍会在工具调用时暴露。
- 未新增 `--sandbox` 预检的 doctor 变更；`auriga doctor` 已报告 wrapper 可用性（AU-146 等）。
