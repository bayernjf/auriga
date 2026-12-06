# Usage 上报完整性实测（2026-12-07）

> 本文是 auriga 侧视角；hub 侧的完整报告在
> `model-hub/docs/24-usage-integrity-2026-12-07.md`。

## 结论

auriga 作为 hub 的第一个 usage 联调产品，**成功调用的记账是准确的**：单轮 1 行、多轮 3 行，token/成本/状态/时间齐全，`project_id` 正确归到 auriga。

**有 3 处要改，全在 auriga 侧，hub 能力已具备：**

| # | 文件 | 问题 | 改法 |
|---|---|---|---|
| 1 | `src/model/kit.ts` | `report()` 只在成功后调用，`httpStatus` 硬编码 200；失败请求完全不上报 | catch 分支补 `report(实际状态码)`，网络异常用 0/499；必须带 `cached`/`degraded`（hub schema 严格，漏了返回 400） |
| 2 | `src/model/usage.ts` | `parseUsage` 只认 prompt/completion/total，不读 `prompt_tokens_details.cached_tokens` 与 `completion_tokens_details.reasoning_tokens` | 补两个字段，`kit.ts` 透传 `cacheReadTokens` / `reasoningTokens` |
| 3 | `src/model/kit.ts` | `feature: "chat"` 硬编码 | 从调用点传入（chat / dream / eval） |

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
