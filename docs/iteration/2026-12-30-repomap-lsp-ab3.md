# 2026-12-30 repo-map / LSP 第三轮多采样 A/B（agnes-flash 经 model-hub）

上一轮（2026-12-29）对 repo-map 与 LSP 各任务只跑了 1 次，结论是二者继续 opt-in、下一步扩采样或挑真实仓库难例。本轮按该待办推进：**每个任务/配置重复 3 次采样**，并补了 repo-map 无提示词偏置版本与 Auriga 真实仓库任务。**结论先行：两者继续 opt-in、不改产品代码；repo-map 的效率收益在多采样和真实仓中更稳定，LSP 在本轮陷阱题上出现一致的 3/9→7/9 正确率方向，但样本仍小（n=9/组，Fisher 双侧 p=0.153），不宣称统计显著。**

## 1. 运行条件与夹具

- 模型：经 model-hub 的 `agnes-flash`（`agnes-3.0-flash`，Agnes 中国站），全部显式 `--model agnes-flash`。
- 夹具与上一轮相同，由 `.auriga/ab2-20261229/setup-fixtures.mjs` 重置：
  - LSP：3 个严格 TypeScript 陷阱题（`exact-optional` / `window` / `patch-map`），D1、`--max-turns 10`，有 LSP 侧加 `--lsp`；`typescript-language-server@6.1.0` + `typescript@5.9.3` 临时安装在 `/tmp/auriga-lsp-20261227` 并加入 PATH。
  - repo-map 合成仓：81 文件行为定位仓，3 任务（`coupon` / `shipping` / `inventory`）各 3 个目标，D0、`--max-turns 8`，有 map 侧加 `--repo-map`。
- 新增变体：
  - **neutral**：去掉原 goal 末尾的 `Prefer the repository map when it directly answers the question.`，只保留行为描述与输出格式，验证收益是否依赖显式提示。
  - **real**：在 Auriga 自身仓库跑 2 个只读定位任务 ×3 次采样：`runtime-symbols`（行为描述：权限上限类 + slash 解析函数）与 `eval-symbols`（直接点名 `runHiddenTest` / `exportRepoSnapshot`）。运行前已确认 `--repo-map` 对这两个 query 的渲染结果包含全部目标符号。
- 本轮新增运行脚本与结果在 `.auriga/ab3-20261230/`（未跟踪、不提交）；**未修改任何受跟踪产品代码**。

## 2. LSP 三轮采样结果（每任务/配置 3 次）

| 任务 | 配置 | 通过 | turns（3 次） | total tokens（3 次） |
|---|---|---:|---|---:|
| `exact-optional` | 无 LSP | 2/3 | 10 / 10 / 6 | 145,303 / 151,697 / 85,508 |
| `exact-optional` | `--lsp` | 2/3 | 3 / 3 / 6 | 42,027 / 41,969 / 88,411 |
| `window` | 无 LSP | 0/3 | 3 / 3 / 3 | 41,537 / 41,483 / 41,609 |
| `window` | `--lsp` | **3/3** | 4 / 5 / 5 | 55,878 / 70,135 / 70,340 |
| `patch-map` | 无 LSP | 1/3 | 10 / 4 / 10 | 148,547 / 56,852 / 142,449 |
| `patch-map` | `--lsp` | 2/3 | 4 / 10 / 8 | 57,157 / 149,740 / 119,351 |
| **合计** | **无 LSP** | **3/9** | **59**（均值 6.56） | **854,985**（均值 94,998） |
| **合计** | **`--lsp`** | **7/9** | **48**（均值 5.33） | **695,008**（均值 77,223） |

- 汇总变化：通过率 `3/9 → 7/9`（+44.4pp）；turns `59 → 48`（-18.6%）；tokens `854,985 → 695,008`（-18.7%）；三次采样总耗时 `324s → 89s`（-72.5%，均值为 36.0s → 9.9s）。
- LSP 侧共产生 **21 次 `diagnostics` 事件**，其中 **11 次带非空 error**，分布在 **7/9** 次运行；无 LSP 侧为 0 次。典型轨迹：`window` 三次 `--lsp` 运行都先收到 `TS2532: Object is possibly 'undefined'`，随后修复并 `PASS`；无 LSP 三次都在 3 turns 后以 compile error 结束。`exact-optional` 的 s3 也出现 3→2→1 条错误的修复轨迹后 `PASS`。
- 失败分布：
  - 无 LSP `window` 三次均为“3 轮即结束、未类型检查”，最终编译失败；`--lsp` 三次全过。这是本轮正确率差距的主要来源。
  - `exact-optional` 两侧均 2/3；无 LSP s3 因 TS2412 编译失败，`--lsp` s2 类型通过但运行时字段保持语义错误（`host` 被覆盖）。
  - `patch-map` 无 LSP 1/3（s1 编译失败、s3 含禁用 type assertion 且运行时错），`--lsp` 2/3（s2 类型通过但运行时保留了不该保留的 `score`）。
- 与 2026-12-29 的 1 次采样（两侧各 2/3）合并看，每任务总共 4 次采样时 `--lsp` 为 9/12 PASS，无 LSP 为 5/12 PASS；方向一致但仍属小样本。

## 3. repo-map 多采样结果（每任务/配置 3 次）

### 3.1 81 文件合成仓：带“Prefer the repository map”提示

| 配置 | 任务通过 | 目标命中 | turns 合计 | tokens 合计 | 耗时合计 |
|---|---:|---:|---:|---:|---:|
| 无 map | 9/9 | 27/27 | 56 | 783,244 | 210s |
| `--repo-map` | 9/9 | 27/27 | **24** | **386,269** | 100s |
| 变化 | 持平 | 持平 | **-57.1%** | **-50.7%** | -52.4% |

每个采样轮次 map 侧都更省：三次采样 turns 分别 `17→8`、`20→3`、`19→13`，tokens 分别 `237,697→128,959`、`279,594→47,598`、`265,953→209,712`。

### 3.2 81 文件合成仓：neutral（去掉 Prefer map 提示）

| 配置 | 任务通过 | 目标命中 | turns 合计 | tokens 合计 | 耗时合计 |
|---|---:|---:|---:|---:|---:|
| 无 map | 8/9 | 24/27 | 55 | 768,829 | 152s |
| `--repo-map` | **9/9** | **27/27** | **35** | **566,514** | 103s |
| 变化 | +1 任务 | +3 目标 | **-36.4%** | **-26.3%** | -32.2% |

- 无 map 的 1 次失败是 `inventory` s2 用满 8 轮 `max_turns`；map 侧 3 次全部 `completed`。
- 去掉提示后收益缩小但仍稳定存在：每轮采样 map 侧 turns 都更少（`20→13`、`21→12`、`14→10`），tokens 都更低。
- neutral 首轮 `inventory` s1 的两次运行遇到上游 `ETIMEDOUT`（0 turns/0 tokens），已按相同配置单独重跑并覆盖结果；最终统计使用重跑后的成功结果。

### 3.3 合成仓合并（带提示 + neutral，每任务/配置共 6 次）

| 配置 | 任务通过 | turns 合计 | tokens 合计 |
|---|---:|---:|---:|
| 无 map | 17/18 | 111 | 1,552,073 |
| `--repo-map` | **18/18** | **59** | **952,783** |
| 变化 | +1 任务 | **-46.8%** | **-38.6%** |

### 3.4 Auriga 真实仓库（2 任务 ×3 次采样）

| 任务 | 配置 | 通过 | turns 合计 | tokens 合计 |
|---|---|---:|---:|---:|
| `runtime-symbols`（行为描述） | 无 map | 3/3 | 13 | 314,244 |
| `runtime-symbols` | `--repo-map` | 3/3 | **9** | **192,011** |
| `eval-symbols`（直接点名符号） | 无 map | 3/3 | 9 | 183,104 |
| `eval-symbols` | `--repo-map` | 3/3 | 10 | 186,130 |
| **合计** | **无 map** | **6/6** | **22** | **497,348** |
| **合计** | **`--repo-map`** | **6/6** | **19** | **378,141** |
| 变化 | | 持平 | -13.6% | **-24.0%** |

- 真实仓的行为描述任务 `runtime-symbols` 上，map 把 tokens 降低 38.9%；直接点名符号的 `eval-symbols` 上 map 基本无收益（tokens +1.7%、turns +1），说明 map 价值取决于任务是否需要从行为描述发现符号。
- 本轮真实仓 wall-clock 合计被 2 次单次约 65 秒的上游延迟拉高（map 147s vs no-map 27s）；这不是 repo-map 的计算成本，故真实仓结论只看 turns/tokens，不看耗时。

## 4. 决策与下一步

- **产品代码与默认值不变**：`--lsp` 与 `--repo-map` 继续保持 opt-in，不把局部 A/B 外推为全局默认。本轮未改受跟踪文件。
- **repo-map** 成为下一轮默认开启评估的首选候选：在带提示、neutral、真实仓三组共 12 个新采样任务中，tokens 均更低、turns 更少，neutral 还补回 1 个 `max_turns` 失败任务；但样本仍集中在 TypeScript 仓库/一个模型，且直接点名符号的任务没有收益，需要更多真实仓库与任务类型再决定默认。
- **LSP** 的正确率与效率信号更强（陷阱题 `window` 0/3→3/3，整体 3/9→7/9；21 次诊断事件、11 次非空 error），但依赖外部 `typescript-language-server`，且样本仅 3 个合成严格 TS 任务；继续 opt-in，等待更广泛语言/真实仓库任务验证后再评估默认或自动启用。
- 后续若继续投入，建议按任务类型拆分评估默认策略（行为发现类任务 vs 已点名符号类任务），并记录 `--repo-map` 是否实际被模型读取，而不是只看最终通过率。

## 5. 限制

- 每任务/配置各 3 次采样（带提示与 neutral 合并为 6 次），单个模型 `agnes-flash`，LSP 夹具为合成严格 TS 任务，repo-map 合成仓 81 文件；不宣称统计显著性。
- 真实仓任务只有 2 个、每个 3 次，且因上游瞬时延迟导致 wall-clock 噪声大。
- 没有产品代码改动，不需要运行 `npm test` / `npm run build`；文档改动已做 `git diff --check`。
- 证据文件（已 gitignore，不提交）：`.auriga/ab3-20261230/run.sh`、`run-repomap-neutral.sh`、`run-repomap-real.sh`、`neutral/`、`real/` 及全部 `*.jsonl` / `*.grade.json` / `*.out` / `*.err`。