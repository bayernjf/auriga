# 2026-12-25 fallback 独立端点与超时覆盖（AU-96）

## 1. 问题

AU-90 的 `fallbackModels` 只接受字符串，直连形态下所有 fallback 复用同一个 `baseUrl`/`apiKey`，只替换模型名；hub 形态下也只能按 alias 走同一个 hub。真实环境里常见的是**主端点不可达/账号订阅失效**（例如 `apihub.agnes-ai.com` 超时、Ark alias 返回 `InvalidSubscription`），同端点 fallback 无法救场；同时不同提供商需要各自的 key 和请求超时设置。

## 2. 实现

- `src/model/config.ts`：
  - 新增 `FallbackModelConfig` / `FallbackModelSpec`：`fallbackModels` 数组元素可以是原有字符串，也可以是对象：
    ```json
    {
      "model": "agnes-3.0-flash",
      "baseUrl": "https://api.agnes-ai.cn/v1",
      "apiKey": "...",
      "requestTimeoutMs": 120000,
      "firstResponseTimeoutMs": 30000,
      "streamIdleTimeoutMs": 30000
    }
    ```
  - 对象字段校验 fail-closed：`model` 必填非空；`baseUrl` 与 `apiKey` 必须成对出现且非空；超时字段必须是正整数；未知字段拒绝；相同对象/字符串去重。
  - 不提供 `baseUrl`/`apiKey` 的对象沿用主配置 provider（hub alias 或直连同端点），只覆盖模型名和超时；提供 `baseUrl` + `apiKey` 时构成独立直连 target，可与主配置跨 provider（包括 hub 主配置 + 直连 fallback）。
- `src/cli.ts`：
  - `singleAdapterFor` 增加可选 overrides（独立 baseUrl/apiKey 与三类超时）；当 overrides 带独立端点时直接构建 `OpenAIAdapter`，否则按主配置 hub/direct 构建。
  - `adapterFor` 对 `fallbackModels` 的对象/字符串统一去重：纯字符串或没有端点覆盖且模型名等于主模型的项继续跳过；带独立端点的对象即使模型名相同也保留。
  - fallback target 的 audit label 使用对象里的 `model`；CLI `--fallback-models` 仍只接受逗号分隔字符串，不暴露 key 到命令行。

## 3. 测试与验证

- `tests/model-config.test.ts`：+2 项（对象 fallback 去重、超时覆盖、独立端点；对象字段非法值 fail-closed），并把旧 malformed 用例适配到新数组格式。
- `tests/cli-model-fallback.test.ts`：+1 项真实 CLI 子进程测试——主端点返回 503，fallback 对象指向另一个本地 HTTP 端点并使用不同 `apiKey`，验证实际请求落到备用端点且 Authorization 分别为两个 key；`startUpstream` 记录 auth 头。
- 相关测试 3 文件 / 72 项通过。
- 验证门：`npm run typecheck` 通过；`npm test` **125 文件 / 1231 项**全通过；`npm run build` 通过；`git diff --check` 通过。

## 4. 限制与后续

- 对象的独立端点覆盖目前只支持直连 `baseUrl`/`apiKey`；不支持在 fallback 对象里另起一个 hub（需要 `hubUrl`/`hubToken` 单独设计），也不支持每个目标配置独立模型协议。
- 独立端点的 key 仍保存在 `~/.auriga/model.json`（明文，建议 0600）；不要写进仓库或日志。
- 尚未用真实第三方端点做故障切换验证；本次用本地 HTTP 双端点覆盖了切换、重试预算和独立鉴权路径。
