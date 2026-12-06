# handoff 归档（2026-12-06 第一次）

> 从 [`../handoff.md`](../handoff.md) 的「最近变更」滚出，冻结只读，不再追加。

- 2026-12-05（AU-54）：宿主接入 H1 命令行基线落地（分支 `feature/au-54-cli-baseline`，叠在 AU-52 之上，未推送、未合入 `dev`）——① `-p` 失败非零退出（0 成功 / 1 运行未正常结束 / 2 用法或配置错误）；② 认 `--`，之后的 token 一律当提示词；③ `--output-format text|json`（`stream-json` 指向 H3），`--json` 保留为独立别名，两者不一致时退出 2；④ `--dangerously-skip-permissions` 与 `--permission-mode bypassPermissions` 等价 `--danger-level 3`，其他取值退出 2；⑤ `auriga doctor` 逐项检查 Node / 模型配置来源与 endpoint（不打印 token）/ 会话目录可写，有失败退出 1；⑥ 包可发布（`files: ["dist"]` + `prepack`，`private` 留到 H6），顺带修掉「基线 eval 集在 import 期读仓库文件」导致装包后任何命令崩溃；⑦ CI 矩阵 Node 20 / 22 / 24，`engines` 按实测下调到 `>=20.3.0`；⑧ 修掉测试并发重建 `dist/` 的偶发失败（改为 globalSetup 只构建一次）。验证门 53 文件 / 404 项，Node 20.20.2 / 22.23.1 / 24.22.2 均通过；9 条验收实测 8 条成立，验收 ② 的字面命令需补 `--json`（待 owner 认可）。详见 `docs/iteration/2026-12-05-au-54.md`。
