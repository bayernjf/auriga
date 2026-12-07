# Usage 上报完整性实测（2026-12-07）

> 本文是 auriga 侧视角；hub 侧的完整报告在
> `model-hub/docs/24-usage-integrity-2026-12-07.md`。

## 结论

auriga 作为 hub 的第一个 usage 联调产品，**记账现在五个维度都完整**：成功/失败、输入/输出/缓存/推理 token、成本、HTTP 状态、场景标签。

首次实测发现 3 处要改，**同日已全部改完并复测通过**：

| # | 文件 | 问题 | 状态 |
|---|---|---|---|
| 1 | `src/model/kit.ts` | `report()` 只在成功后调用，`httpStatus` 硬编码 200；失败请求完全不上报 | **已修**：拆成 `reportSuccess` / `reportFailure` + `usageInput`；`failureStatus` 按 provider 状态码、超时 499、传输层 0，未发出请求不记 |
| 2 | `src/model/usage.ts` | `parseUsage` 不读 `prompt_tokens_details.cached_tokens` 与 `completion_tokens_details.reasoning_tokens` | **已修**：两个字段都解析（兼容 `cache_read_input_tokens` / `cached_tokens` 命名），`addUsage` 一并累加 |
| 3 | `src/model/kit.ts` | `feature: "chat"` 硬编码 | **已修**：`ModelKitConfig.feature` + `AURIGA_USAGE_FEATURE` 环境变量；`--eval` 子进程自动传 `eval`，`dream`/`analysis` 调用点临时切标签 |

## 实测数据

```
T1 单轮  --max-turns 1  → 1 行
   17:32:32Z  input 7420 / output 38 / cost 19120 micros / ark-code-latest / 200

T2 多轮  --max-turns 3  → 3 行（turns=3，达上限停止）
   17:33:03Z  input 7426 / output 500 / cost 26065   ← 单轮输出被 500 截断
   17:33:07Z  input 7526 / output 85  / cost 20090
   17:33:09Z  input 7574 / output 81  / cost 20150
   （input 随上下文累积递增，符合预期）

T3 解析失败 --model nope-model → 0 行（请求未发出，正确）

T5 缓存/推理字段：当日 51 行全部 cache_read_tokens=0、reasoning_tokens=null
```

当日合计：52 次调用 / input 336,679 / output 5,171 / cost ≈ 0.919 元。

## 修复后复测

```
# G2/G3：同一 prompt 连跑两次，第二次命中缓存
rowid 713  input 7428  output 55  cache_read 6968  reasoning 39   200
rowid 714  input 7428  output 37  cache_read 7427  reasoning 21   200

# G4：AURIGA_USAGE_FEATURE=dream 生效
rowid 715  feature=chat   input 7425  output 31  cache_read 6968  reasoning 15
rowid 716  feature=dream  input 7425  output 67  cache_read 7424  reasoning 51
```

G1 用一个本地探针（models 正常、chat 固定 503）验证：CLI 报 `503`，上报体 `http_status=503`、token 记 0、成本不计。

结论：`ark-code-latest` 确实返回 `cached_tokens` 与 `reasoning_tokens`，之前的"provider 是否支持未知"已确认支持。

验证门：`tsc --noEmit` 0 error、`tsc -p tsconfig.build.json` 0 error、`vitest run` **714 passed**。

## 需要注意的历史脏数据

库里 43 行 `provider == model == 'ark-code-latest'`，是 kit 0.5.0 之前 `provider` 回退成模型名的历史 bug（`packages/model-kit/src/reporter.ts` 有注释）。**做供应商维度统计时要先过滤这批行。** 新数据（`ark-plan`）已正确。

## 改完怎么验

```bash
# 1. 记 rowid 起点
docker exec model-hub node --experimental-sqlite -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('/data/model-hub.db',{readOnly:true});console.log(db.prepare('select max(rowid) m from usage_events').get().m);db.close();"

# 2. 造一次失败（把 hubUrl 指向死端口，或临时删 provider key），跑：
cd ~/000mycodes/auriga && export PATH=/tmp/node-v24.22.2-darwin-arm64/bin:$PATH
node dist/cli.js -p "hi" --max-turns 1
# 预期：新增 1 行，http_status=4xx/5xx/0，cost_micros=null

# 3. 跑一次正常调用，检查 cache_read_tokens 是否可能 >0
#    （取决于 ark-code-latest 是否返回 prompt_tokens_details）
```

## 待确认

`ark-code-latest` 是否真的返回 `prompt_tokens_details.cached_tokens` 尚未验证 —— 需在 `openai.ts` 解析层临时打日志抓一次原始响应。若不返回，第 2 项改完仍是 0，届时在本文补一条「provider 不支持」。

## 复现口径提醒

`usage_events.created_at` 是 ISO 带 `T`，SQLite `datetime('now')` 是空格分隔，字符串比较会把当天所有行都捞进来。增量核对**只用 `rowid`**，不要用时间窗口。
