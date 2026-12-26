# Handoff 归档 — auriga — 2026-12-26-e

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-26（npm 0.8.0 发布）：用 owner 临时提供的 `bayjf` granular token（仅命令行参数传递，不落盘）确认身份后，从 GitHub Release 下载并校验 `bayjf-auriga-0.8.0.tgz`（SHA-256 `12ba4d38…539b1`），`npm publish --access public` 成功；传播后 `latest = 0.8.0`，注册表 tarball SHA-256 与 Release 附件一致，`dist.shasum = b36af6af…230`；全新 cache 隔离安装 `--version` 0.8.0、`doctor` exit 0、`doctor --acp` exit 0。`0.5.0` 仍未发 npm。详见 `docs/iteration/2026-12-25-release-v0.8.0.md`。
