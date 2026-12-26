# Handoff 归档 — auriga — 2026-12-27-d

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-26（CI 强制 Linux bubblewrap 沙箱回归，AU-108）：CI verify job 增加 `Install bubblewrap`（apt 安装并打印 `bwrap --version`）；`tests/sandbox.test.ts` 新增 CI Linux 可用性断言，Linux 集成测试不再跳过；GitHub Actions Node 22/24 全绿；详见 `docs/iteration/2026-12-26-au-108.md`。
