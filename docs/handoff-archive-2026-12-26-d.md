# Handoff 归档 — auriga — 2026-12-26-d

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（http_fetch 网络策略，AU-97）：`http_fetch` 现在在执行前检查 `ctx.backend.capabilities`：`available:false` 或 `network:"denied"` 直接失败且不发起 DNS/socket，`network:"allowed"|"host"` 保持原流程；补齐 AU-91 中 `http_fetch` 绕过沙箱禁网的缺口。`tests/tool-http-fetch.test.ts` +3；验证门 typecheck + **125 文件 / 1234 项** + build 全绿；详见 `docs/iteration/2026-12-25-http-fetch-network-policy.md`。
