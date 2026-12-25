# Handoff 归档 — auriga — 2026-12-25-t

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（v0.8.0 发布与真实模型验证）：PR #43（dev→main）以 merge commit `6f7edca` 合并，main CI `51783707529` Node 22/24 全绿；annotated tag `v0.8.0` 与 GitHub Release 上线，附件 `bayjf-auriga-0.8.0.tgz`（480 文件，SHA-256 `12ba4d38…539b1`）+ `.sha256`，下载校验通过、隔离安装 `--version` 0.8.0 / `doctor` / `doctor --acp` 通过；`9873393` dev push CI Node 24 的 LSP 日志读取竞态由 `38ab870` 修复后全绿；npm 仍待 `bayjf` token（latest 0.4.0）。真实模型（直连 `agnes-3.0-flash`）sandbox+repo-map+verify 修复任务 6 轮 / 测试 2/2 / verify exit 0，`run_shell` 沙箱任务 2 轮 / `sandbox-ok`；详见 `docs/iteration/2026-12-25-release-v0.8.0.md`。
