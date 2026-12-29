# 2026-12-29 repo-map / LSP 第二轮真实 A/B（agnes-3.0-flash 经 model-hub）

上一轮（2026-12-27）LSP 两任务都是“首次编辑即正确”，只观测到空诊断；repo-map 仅两个样本，结果不足以区分能力。本轮把任务设计成模型容易踩坑的严格 TypeScript 语义题与 81 文件合成仓行为定位题，再跑无/有 `--lsp`、无/有 `--repo-map` 的真模型 A/B。**结论先行：两项能力都按设计生效，本轮不改产品代码、不上调为默认开启，保持 opt-in。**

## 1. 模型与 model-hub 前置修正

- 本轮开始前 `~/.auriga/model.json` 默认 alias `deepseek-v4.1-flash` 实测返回 StepFun `402 quota_exceeded`，`code` / `code-payg` 也不可用；Agnes provider 在 model-hub 中仍指向旧地址 `https://apihub.agnes-ai.com/v1`，调用超时。
- 已通过 model-hub admin API 在线更新 Agnes provider（不记录明文密钥）：
  - `base_url` 改为中国站 `https://api.agnes-ai.cn/v1`；`billing_type=payg`、enabled。
  - 主 key 池切到新 key（label `agnes-cn`，active），旧 key 停用；连接测试 247ms、provider 测试（`model_echo: agnes-3.0-flash`）531ms、文本模型测试 541ms 均成功。
  - Agnes provider 下现有文本 `agnes-3.0-flash`、视频 `agnes-video-2.5-flash`，并补充登记了图像模型 `agnes-image-2.5-flash`（`modalities=["image"]`、`endpoints.images="/images/generations"`、零价、enabled；未改任何项目分配）。
  - `GET /pub/v1/models` 投影 revision 116：`auriga` 的 `agnes-flash` → `agnes-3.0-flash`、`base_url=https://api.agnes-ai.cn/v1`、仅 1 把 active key。
- 因 StepFun 配额不可用，Auriga 本地默认 `model` 已从 `deepseek-v4.1-flash` 切到 `agnes-flash`（保留 hubUrl/hubToken，文件权限 600）；去掉 `--model` 的最小调用返回 `OK`、exit 0、1 turn。A/B 全部显式使用 `--model agnes-flash`。

## 2. 夹具与判分设计

夹具生成脚本：`.auriga/ab2-20261229/setup-fixtures.mjs`（写入专用测试仓 `git-e2e-test` 的 `lsp-ab2/`、`repomap-ab2/`，不提交）。

### 2.1 LSP：3 个严格 TypeScript 陷阱题

统一 `tsconfig.json`：`strict` + `exactOptionalPropertyTypes` + `noUncheckedIndexedAccess`；任务注释明确禁止 `any`、类型断言、非空断言，判分扫描这些绕过方式。

| 任务 | 文件 | 要求 | 朴素实现预期踩的坑 |
|---|---|---|---|
| `exact-optional` | `src/settings.ts` | `applySettingsPatch` 区分补丁键“缺失 / 存在且为 undefined / 存在且有值” | TS2375（exactOptionalPropertyTypes） |
| `window` | `src/window.ts` | `centeredMovingAverage`，负 radius 当 0，空数组返回 `[]` | TS2322（noUncheckedIndexedAccess：`values[j]` 可能 undefined） |
| `patch-map` | `src/items.ts` | `applyItemPatches` 按 id 合并多补丁，未知 id 忽略，`undefined` 删除可选字段，未提到字段保留，不改入参 | TS2412（对 exactOptionalPropertyTypes 字段赋 undefined） |

判分脚本 `.auriga/lsp-ab-20261229/grade.mjs`：`tsc --noEmit` + 编译后运行时断言 + 禁用写法扫描；参考实现 3/3 通过、TODO 占位失败。运行参数：D1、`--max-turns 10`、可选 `--lsp`；每组每任务 1 次。

### 2.2 repo-map：81 文件合成仓行为定位

- 合成仓包含 coupon / shipping / inventory 三组功能代码共 81 个文件；`RepositoryMap` 默认截断输出 155/425 symbols，预先验证 9 个目标符号全部排在前 12 行内，不会因截断丢失。
- 每题给出 3 个行为目标（只给行为描述不给路径），要求同时命中目标 file path + symbol；goal 明确提示可直接用 repository map。
- 判分脚本 `.auriga/repomap-ab-20261229/grade.mjs`。运行参数：D0、`--max-turns 8`，有 map 侧加 `--repo-map`；每组每任务 1 次。

## 3. LSP A/B 结果（`agnes-flash`）

| 任务 | 配置 | 判分 | tsc | turns / calls | total tokens | diagnostics 事件 |
|---|---|---|---|---:|---:|---|
| `exact-optional` | 无 LSP | PASS | 通过 | 4 / 4 | 56,723 | 0 |
| `exact-optional` | `--lsp` | PASS | 通过 | 3 / 3 | 42,337 | 1（total 0） |
| `window` | 无 LSP | PASS | 通过 | 9 / 9 | 127,296 | 0 |
| `window` | `--lsp` | PASS | 通过 | 4 / 4 | 55,804 | 2（1 条非空 error + 1 条 total 0） |
| `patch-map` | 无 LSP | FAIL | 失败：TS2322 + TS2412，且命中禁用 `type-assertion` | 10 / 10 | 147,063 | 0 |
| `patch-map` | `--lsp` | FAIL（运行时） | 通过 | 4 / 4 | 56,998 | 1（total 0） |
| **合计无 LSP** | | **2/3 PASS** | | **23 / 23** | **331,082** | 0 |
| **合计 `--lsp`** | | **2/3 PASS** | | **11 / 11** | **155,139** | 4（其中 1 条非空 error） |

关键观察：

- **首次出现真实非空诊断 → 修复轨迹**：`window` 的 `--lsp` 侧第一次编辑后在 `src/window.ts` line 18 col 14 收到 `Object is possibly 'undefined'.`（severity=error），下一轮模型加 `const v = values[j]; if (v !== undefined) ...` 修复，再诊断 total=0，最终 PASS。无 LSP 侧靠模型自己多轮试错（9 turns）。
- **开销方向明显**：`--lsp` 侧总 turns 23→11（-52.2%）、total tokens 331,082→155,139（-53.1%）；三项 token 均下降（`exact-optional` -25.4%、`window` -56.2%、`patch-map` -61.2%）。
- **正确率未拉开**：两侧均 2/3 PASS。`patch-map` 暴露两类不同失败：
  - 无 LSP 侧：直接写 `updated[key] = patch[key]` / `result.score = patch.score`，触发 TS2412/TS2322，并用 `as const` 触发禁用断言；对“缺失 vs undefined”语义也没区分。
  - `--lsp` 侧：类型通过且无禁用写法，但用 `patch.score === undefined` / `patch.label === undefined` 同时判断未提及字段，导致传入 `{score: undefined}` 时把未被补丁提到的 `label:'x'` 一并删掉；运行时断言失败（期望 `{id:'a',label:'x'}`，实际 `{id:'a'}`）。**这是“类型通过但语义错”的差异失败，说明 LSP 不能替代行为判分。**

## 4. repo-map A/B 结果（`agnes-flash`）

| 任务 | 配置 | 命中 | turns | total tokens | reason |
|---|---|---:|---:|---:|---|
| coupon | 无 map | 0/3 | 8 | 111,414 | `max_turns`（无最终回答） |
| coupon | `--repo-map` | 3/3 | 8 | 130,110 | `completed` |
| shipping | 无 map | 0/3 | 8 | 111,078 | `max_turns`（无最终回答） |
| shipping | `--repo-map` | 3/3 | 5 | 81,655 | `completed` |
| inventory | 无 map | 3/3 | 7 | 97,487 | `completed` |
| inventory | `--repo-map` | 3/3 | 3 | 47,997 | `completed` |
| **合计无 map** | | **1/3 任务（3/9 目标）** | **23** | **319,979** | 2 个 `max_turns` |
| **合计 `--repo-map`** | | **3/3 任务（9/9 目标）** | **16** | **259,762** | 全部 `completed` |

关键观察：

- 8 轮预算下，无 map 侧在 `coupon`、`shipping` 都耗尽回合没有给出最终答案；有 map 侧三个任务全部完成，命中由 3/9 目标提升到 9/9。
- turns 23→16（-30.4%）、total tokens 319,979→259,762（-18.8%）；map 会给首轮增加约 8.2KB 上下文，但后续减少目录搜索/试错后总 tokens 仍更低。
- 轨迹显示 map 侧模型仍会先尝试 `run_shell`（D0 下被拒）、`search_files` / `read_dir`，随后按 map 中路径直接 `read_file`；并非一开始就完全信任 map。`coupon-map` 也用满 8 轮，但最后一轮给出了最终答案。
- 工具调用结构：无 map 侧共 4+3+2+2+4+3+3+5 = 26 次（read_dir 11、search_files 5、read_file 10）；map 侧共 1+1+3+3+2+5+1+1=17 次（run_shell 1 被拒、search_files 2、read_dir 4、read_file 10）。

## 5. 决策与限制

- **不改产品代码、不把 `--lsp` / `--repo-map` 改为默认**：本轮逐格仅 1 次采样、单模型 `agnes-3.0-flash`；LSP 正确率未提升（2/3 vs 2/3），repo-map 仅方向性证据。二者继续 opt-in，等更大样本验证后再评估默认化。
- **A/B 设计有效**：严格 TS 陷阱题能稳定制造“朴素实现报错”，repo-map 合成仓能在 8 轮预算内拉开完成率差距，可留作后续回归夹具；运行脚本会重置夹具，但测试仓内 `lsp-ab2/`、`repomap-ab2/` 属临时目录，收尾后清理。
- **局限**：每个任务 1 次采样，无重复/无方差估计；模型只测了 `agnes-flash`；`patch-map` 的运行时失败提示后续 real eval 必须保留行为断言；repo-map 判分只看目标路径+符号是否被回答提到，不等于最终代码改动正确。
- **证据文件**（`.auriga/` 被 gitignore，不提交）：`.auriga/ab2-20261229/setup-fixtures.mjs`、`.auriga/lsp-ab-20261229/{run.sh,grade.mjs,summary.txt,*.jsonl,*.grade.json,*.src.txt}`、`.auriga/repomap-ab-20261229/{run.sh,grade.mjs,summary.txt,*.jsonl,*.grade.json}`。
- **模型状态**：`deepseek-v4.1-flash` 在 model-hub 中的配置仍保留（alias/assignment 未删），但 StepFun 当前 402 quota_exceeded；auriga 本机默认已指向 `agnes-flash`，后续续费 StepFun 或切回只需改 `~/.auriga/model.json` 的 `model` 字段或 `/model` 选择。