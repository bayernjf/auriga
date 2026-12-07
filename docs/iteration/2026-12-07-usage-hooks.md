# 2026-12-07：usage 完整性、H5 hooks、update 与登记模板

本轮按 owner 的“1 到 4 依次搞”推进：① usage 上报完整性；② AU-58 H5 hooks；③ AU-59 H6 里不依赖许可证的部分；④ eval 扩容与采样标定的现状核对。工作区在 `dev` 上，**未提交、未推送、未发布**。

## 一、usage 上报完整性

三个缺口都来自 `docs/2026-12-07-usage-integrity.md`：

1. **失败请求不上报**。`ModelKitAdapter` 原来只有 `report(httpStatus)`，`OpenAIAdapter` 失败时抛普通 `Error`，没有状态码，调用方无法记账。现在 `ModelRequestError` 带 `status`；`reportFailure` 沿 `cause` 链找状态：真实 HTTP 用状态码，auriga 自己的超时用 499，`fetch failed` / ECONN / ENOTFOUND / socket / aborted 用 0。请求未发出（catalog 解析失败、协议不支持）不记行。
2. **只认 prompt/completion/total**。`parseUsage` 现在读 `prompt_tokens_details.cached_tokens`、`completion_tokens_details.reasoning_tokens`，兼容扁平字段 `cache_read_input_tokens` / `cached_tokens` / `reasoning_tokens` / `reasoningTokens`；`addUsage` 累加 `cacheReadTokens` / `reasoningTokens`，两边都没有该字段时保持 `undefined`，不造 0。
3. **`feature` 硬编码 `chat`**。`ModelKitConfig.feature` + 适配器公开 `feature` 字段；CLI 读 `AURIGA_USAGE_FEATURE`；eval 子进程设 `eval`；Dream / 分析调用分别设 `dream` / `analysis`。上报体带 `cached`（`cacheReadTokens > 0`）与 `degraded`（当前固定 false），满足 hub schema 的严格校验。

**真实 hub 核对**：调用前 `usage_events` 最大 `rowid=716`，跑一次真实 `auriga -p` 后新行：

```json
{"rowid":717,"feature":"chat","http_status":200,"input_tokens":6528,"output_tokens":17,"cache_read_tokens":824,"reasoning_tokens":16,"cached":1,"degraded":0}
```

这是历史 51 行 cache/reasoning 全为 0 之后第一次看到非零值，说明嵌套字段解析生效。**未做**：真实制造一次 503 / 断网来核对失败行的 `http_status` 与 `cost_micros=null`；目前只有单测覆盖 503、传输失败 0、超时 499。

## 二、AU-58 H5 hooks

规格是设计 §11，事件名沿用 Claude Code：

- 新增 `src/host/hooks/{types,settings,runner,settings-hooks}.ts`。
- 只读用户级 `~/.auriga/settings.json`，不读仓库级配置；未知顶层键 / 未知事件忽略；坏 JSON 由 CLI 捕获后 warning，不崩溃；matcher 必须是合法正则。
- 六类事件：`SessionStart`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`PermissionRequest`、`Stop`。命令用 `sh -c` 在会话 cwd 执行，事件 JSON 紧凑写 stdin，默认超时 60 秒。
- `PreToolUse` 可 allow/deny；deny 时工具不执行，理由回给模型。allow 会跳过危险等级检查。
- `PermissionRequest` 在危险等级拒绝后触发，allow 可放行。
- `Stop` / `UserPromptSubmit` 的 `block` 决策已解析；`UserPromptSubmit` block 会终止本轮，`Stop` block 目前只产生决策、不重新进入 loop（代码注释写明，后续要补）。
- CLI 与 ACP 都接：CLI 加载 settings 并注入 `hostHooks`；ACP 的每个会话也创建 `SettingsHooks`，并把插件 hooks 数组传给 loop。
- `buildRuntime` 新增 `plugins?: Plugin[]`，让插件 hooks 真的能进 loop（内置插件目前没有 hooks，H5-1 的“插件 hooks 被调用”现在有测试与接线）。

验证：`tests/hooks.test.ts` 11 项，覆盖 settings 解析、坏 JSON、非法 matcher、事件顺序 `SessionStart → UserPromptSubmit → PreToolUse → PostToolUse → Stop`、PreToolUse deny 不执行工具、PermissionRequest allow 放行、插件 hooks 进 loop。另有临时 `HOME` 下的 CLI 冒烟：mock 模型跑一轮，hook 命令收到 `SessionStart` / `UserPromptSubmit` / `Stop` 三条紧凑 JSON，字段 `session_id`、`transcript_path`、`cwd`、`hook_event_name`、`permission_mode` 都正确。

**限制**：`Stop` block 未重入；ACP 的 `SessionStart` 在 `--input-format stream-json` 多轮里可能多次触发；settings 是用户级，意味着同账号所有会话共享。

## 三、AU-59 H6 的可做部分

- `auriga update` 已实现（`src/cli/update.ts`）：源码 checkout 安全跳过并提示 `git pull && npm install && npm run build`；全局 npm 安装才查 `npm view @bayjf/auriga version`，已是最新则退出 0，否则 `npm install -g @bayjf/auriga@<latest>`；`AURIGA_UPDATE_DRY_RUN=1` 只打印命令。测试 4 项。
- `registry/auriga.svg` 与 `registry/auriga.entry.example.json` 已落，字段含 `id` / `name` / `version` / `description` / `repository` / `authors` / `license` / `license_url` / `distribution.npx` / `icon`。**它仍不是可提交条目**：`license` 已填 `Apache-2.0`，但 `0.2.1` 还没发布到 npm，版本字段与真实包不一致。
- 许可证已由 owner 拍板 **Apache-2.0**（2026-12-07）：`LICENSE` + `NOTICE` 已落，`package.json` / `package-lock` / Registry 模板同步；`0.2.0` 及更早的已分发快照不倒推适用。
- 仍不能创建正式 `auriga.entry.json`：版本 `0.2.1` 还没发布到 npm，Registry 条目的 `version` / `distribution.npx.package` 必须与实际包一致。因此没有提 Registry PR，也没有联系 Multica / Orca 上游。
- 版本已从 `0.2.0` 升到 `0.2.1`（`package.json` + lock），**未发布 npm**；`npm latest` 仍是 `0.2.0`。发布是单独授权动作，本轮没做。

## 四、eval 现状与标定

现有集合：`baseline` 10、`hard` 5、`auriga` 6、`auriga-hard` 4（本轮新增 1 例）、`auriga-ambiguous` 2、`auriga-scale` 3。`auriga-hard` / `auriga-ambiguous` / `auriga-scale` 是真实仓库工作区 + `hidden_test` + `git_unchanged` + `npm test` / `typecheck` 的行为判分。

**本轮发现并修掉一个 eval 回归**：AU-67 把交互 CLI 默认危险等级从 D3 改成 D1 时，`--eval` 和 `--improve` 的子进程也继承了 D1，导致 agent 无法执行 `run_shell`（`npm test` 永远被拒），hard 集在 50 turns 内全部误判失败。现在两处显式回退到 D3（工作区是 `git worktree` 的一次性副本），`--danger-level` 仍可覆盖。

AU-51 的标定仍是当前唯一可信的噪声基线：轮数 2%–4%、token 2%–6%、耗时 15%–17%；5 次采样只能分辨约 25% 的耗时差异；hard 集两轮各 5 采样均 25/25，耗时差 -12.6% 仍判 `equal`。

本轮核对确认 `tests/eval-repo.test.ts` 的 hidden_test 在 agent 运行期不存在，判分时才注入；AU-48 记录的“repo-based hidden_test 可读”在当前测试里不成立，但 `evals/auriga-scale.json` 的隐藏测试内容仍会随 `evals/*.json` 进入 worktree，这一点要按最新代码继续核对，不能直接宣称隔离成立。

本轮新增 1 例 `restore-edit-file-uniqueness`：注入一个把“多处匹配”静默替换成第一处的 `edit-file.ts`，隐藏测试要求歧义必须失败、`replace_all` 才能全替换。它不依赖未提交的 H5，golden 在 HEAD 上成立；no-op 集校验通过（`tests/eval-set-integrity.test.ts`）。

**修正后的 hard 集真实采样**：`--eval-runs 1`、D3、4 例全部 PASS，75 turns / 583,984ms / 1,201,560 tokens（cache 1,104,723、reasoning 15,824）；新增例 19 turns / 191,796ms / 271,419 tokens。这是单样本，不是噪声标定；多采样标定仍沿用 AU-51 的 5 次基线，新用例需再补样本。没有继续加同质用例，因为现有 hard / ambiguous / scale 的通过率天花板仍未破。

## 五、许可证与贡献政策

owner 拍板 Apache-2.0 后，补齐了后续换许可证所需的治理层：

- `LICENSE` 使用 Apache-2.0 标准全文；`NOTICE` 保留项目名与版权行。
- 仓库根新增 `CONTRIBUTING.md`：外部代码、文档、测试贡献在合并前必须接受 CLA；issue 与设计讨论不需要。
- 仓库根新增 `CLA.md`：轻量个人 CLA，**不是版权转让**。贡献者保留版权，但授予维护者永久、全球、非独占、免版税、不可撤销、可转让、可再许可的版权许可，明确包含“按任何许可证条款再许可”，包括 proprietary / commercial。另含专利许可与专利诉讼终止条款。
- 接受方式：PR 内评论 `I have read and agree to the Auriga CLA (CLA.md).`，维护者记录后再合并。没有 CLA 的外部贡献不合并，避免未来换许可证时被单个贡献者卡住。
- `README.md` / `README.en.md` 的 License 段已同步；`package.json` 的 `files` 加入 `CONTRIBUTING.md` / `CLA.md`，随 npm 包分发。

边界：CLA 只约束贡献者给维护者的授权，不改变已经发给下游用户的 Apache-2.0 权利；`0.2.0` 及更早快照仍不追溯适用。CLA 文本是工程侧轻量版本，正式对外大规模接收贡献前建议让律师复核。

## 六、验证门

- `npm run typecheck` 通过。
- `npm test`：82 文件 / 729 项（新增 `cli-update` 4 项、hooks 1 项、doctor 改写 1 项）；0.2.2 修复后为 82 文件 / 730 项。
- `npm run build` 通过。
- 真实 hub 调用 1 次：`rowid=717`，cache/reasoning 非零。

## 七、未做 / 待 owner

- 发布 `0.2.1` 后创建正式 Registry 条目并提 PR。
- npm 发布 `0.2.1`、Registry PR、Multica / Orca 上游沟通——对外动作需逐项授权。
- 真实失败请求的 hub 记账核对。
- `Stop` block 重入、ACP 多轮 SessionStart 去重。
- 新用例的真实模型采样与 hard / ambiguous / scale 的噪声重标定。

## 八、发布后修复：0.2.2

`0.2.1` 发布后在干净目录跑 `npx --yes --registry=https://registry.npmjs.org/ @bayjf/auriga@latest --version`，报：

```text
Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@bayjf/model-kit'
imported from .../@bayjf/auriga/dist/cli/auth.js
```

根因是 `src/cli/auth.ts` 静态 import `@bayjf/model-kit/auth`，但 `package.json` 把它放在 `devDependencies`；npm 安装不会带开发依赖。`tests/cli-package.test.ts` 又把仓库 `node_modules` 软链进临时包目录，掩盖了真实安装缺陷。

修复：`@bayjf/model-kit` 移到 `dependencies`，版本升 `0.2.2`；`tests/cli-package.test.ts` 增加「必须在 `dependencies`、不在 `devDependencies`」断言；README / CHANGELOG 标注 `0.2.1` 弃用。验证门 typecheck + 82 文件 / 730 项 + build；`npm pack` 后在空目录 `npm install <tgz> --omit=dev`，`auriga --version` = `0.2.2`、`auriga doctor` 正常；发布后干净 `npx @bayjf/auriga@latest --version` = `0.2.2`。
