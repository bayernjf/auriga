# handoff 归档（2026-12-05 第八次）

> 从 [`../handoff.md`](../handoff.md) 的「最近变更」滚出，冻结只读，不再追加。

- 2026-12-05（AU-52）：HR-09 宿主可发现性——owner 提出诉求（auriga 要能被 Orca、Multica 这类多 agent 宿主发现并驱动，遵循行业通用规范）。评估结论：目前不能，卡点是结构性的（这类宿主按写死的名单识别 agent；auriga 无会话协议、`-p` 失败时退出码为 0、不认 `--`、未发布）。已登记 PRD v0.2（HR-09 + §8 需求分解）、设计文档（ACP 提前落地、命令行对齐 Claude Code 无头惯例、经 ACP Registry 登记；六个里程碑 H1–H6 与验收）、ADR-0009（Proposed）。未改代码；方案待 owner 拍板（AU-53），里程碑 AU-54～59 为 planned。详见 `docs/design/11-host-integration.md`。
