# Handoff 归档 — auriga — 2026-12-27-b

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-26（隐藏测试判分沙箱化，AU-106）：`runHiddenTest` 用合成 HOME/TMPDIR 与最小环境运行隐藏测试，清除宿主密钥变量；macOS 下经 `sandbox-exec` 应用默认拒绝读 profile，新增 `allowLoopbackNetwork` 仅放行 localhost（本地 HTTP 测试服务器可用，外部网络仍拒绝）；新增环境清洗/临时目录/loopback/宿主路径拒绝与 sandbox profile 单测；验证门 typecheck + **128 文件 / 1256 项** + build 全绿，golden 6/6；详见 `docs/iteration/2026-12-26-au-106.md`。
