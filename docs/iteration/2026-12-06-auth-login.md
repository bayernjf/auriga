# auriga auth login（2026-12-06）

> 状态：implemented（本地提交，未推送）
> 关联：model-hub `docs/20-unified-identity.md` §7.2–§7.4、bayjf `Tier0-model-hub接入策略与统一身份决策-2026-12-06.md`

## 1. 目标

model-hub 统一身份的 auriga 侧 P0：`auriga auth login` 用浏览器完成登录，把用户 token 存到本地，供后续 usage 归因与受保护入口使用。当前只做登录，不改模型调用链路；未登录仍按 §7.4 继续可用。

## 2. 实现

- `src/cli/auth.ts`
  - loopback 监听 `127.0.0.1:0`，回调路径 `/callback`，redirect URI 为 `http://127.0.0.1:<port>/callback`（匹配 hub 注册的通配端口）。
  - PKCE S256 + 随机 `state`；回调校验 state，拒绝 / 缺 code / 超时都落为 `AuthLoginError`。
  - 调 kit `createSsoClient`：`client_id=auriga`，project token 作 `client_secret`（Authorization Bearer），`authorizeUrl` 带 `code_challenge`，`exchangeCode` 带 `code_verifier`。
  - token 写入 `~/.auriga/identity.json`：目录 0700、文件 0600、临时文件 + rename 原子替换；stdout/stderr 不打印 token。
  - 浏览器打开失败不致命：URL 已先打印到 stderr，用户可手动打开；命令继续等待回调。
- `src/cli/args.ts`：`Subcommand` 加 `auth`。
- `src/cli.ts`：`auriga auth login` 分发；帮助文本与 README 同步。
- 默认超时 5 分钟；可用 `MODEL_HUB_URL` + `MODEL_HUB_TOKEN` 或 hub 形态的 `~/.auriga/model.json` / `--model-config`。

## 3. 行为

| 场景 | 退出码 |
|---|---|
| 登录成功，identity 写入 | 0 |
| 未配置 hub 模型源（mock / 直连） | 2（`hub_required`） |
| 用户拒绝、state 不匹配、缺 code、超时、兑换失败 | 1 |
| `auriga auth` 不带 `login` | 2（打印用法） |

## 4. 验证

- Node 22.23.4：`npm run typecheck`、`npm test`（**79 文件 / 704 项，合并另一组 tools 后**）、`npm run build` 全绿。
- `tests/cli-auth.test.ts`：
  - 成功闭环：假 token 端点 + 模拟浏览器回调 → 写 0600 identity，校验 exchange 带 project token，结果不含 token。
  - state 不匹配 / 用户拒绝 / 超时：不写文件。
  - 无 hub 配置：`hub_required`，退出码 2。
  - CLI 级：`auriga auth login` 分发与 `--help` 文案。
- **未做真实 hub 端到端**：没有用本地 `127.0.0.1:8791` 的真实账号跑一遍；协议侧以 kit + 假端点覆盖，hub 的 authorize/token 端点已由 model-hub 侧 smoke-sso 验证。

## 5. 未做 / 下一步

- `auriga auth logout` / `status` / 自动 refresh；当前只存 token，模型调用还没有带 `user_id`。
- 受保护入口：CLI 还没有需要用户身份的入口；ACP/HTTP 入口接入时用 `createUserAuthMiddleware`。
- 真实 hub 端到端（需一个测试用户；hub 目前没有用户删除接口）。
- 跨产品免登：需要第二个 web UI 产品接入后验证。
- `@model-hub/model-kit` 仍是 `file:` 依赖；发 npm 前要改版本号或改为可选前置。
