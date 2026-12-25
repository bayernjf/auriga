# Handoff 归档 — auriga — 2026-12-25-c

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（模型上游诊断 + eval 透传 context-window）：AU-76 基线仍被模型卡住，但定位推进——owner 提供中国站直连端点 `https://api.agnes-ai.cn/v1`（`agnes-3.0-flash`），无需代理、单请求 200 返回 OK；建 `~/.auriga/model.agnes-cn.json`（0600 直连配置，不覆盖原 `model.json`、不在 Git），`-p` 冒烟 `turns=1` 通过。用该端点跑 `--eval-memory-ab` 冒烟（`--eval-runs 1`）：前 2 例 `build-command`/`test-command` with 侧 PASS、without 侧 FAIL（初步印证记忆有助），第 3 例起全部命中免费档 429 限流，72 子进程正式基线跑不完——基线数字仍不可得、未伪造。另一处不依赖模型的收口：`--eval`/`--improve`/`--eval-memory-ab` 三条子进程路径此前不透传 `--context-window`/`--no-budget`（子进程预算恒 off），本轮在 `EvalRunOptions`/`evalChildArgv` 加两个字段并在三处调用点透传，补 2 项测试；验证门 typecheck + 106 文件 / 991 项 + build 全绿。
