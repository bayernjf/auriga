# ACP Registry 条目

`auriga.entry.example.json` 是提交给 ACP Registry 的字段模板，`auriga.svg` 是对应图标。许可证已定为 Apache-2.0，但它**还不是可提交的条目**：

- `version` / `distribution.npx.package` 必须与实际发布到 npm 的版本一致。当前 npm `latest` 是 `0.2.0`；本条按下一次发布的 `0.2.1` 预填，发布前要复核。
- `icon` 指向 Registry 的托管路径，提交 PR 时以 Registry 仓库要求的文件名和位置为准。
- 只有在 `0.2.1` 发布到 npm 后，才把 `auriga.entry.example.json` 复制成 `auriga.entry.json`、核对版本并向上游 Registry 提 PR。

`license` 字段已经是 `Apache-2.0`，`license_url` 指向仓库 `LICENSE`；不要再改回占位符。
