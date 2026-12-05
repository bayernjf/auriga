# 2026-12-06 发布准备：包元数据、D1 默认与公开文档

本轮是首次公开发布前的工程准备，不新增产品功能。对应 handoff 的 AU-64、AU-65、AU-67，以及 AU-66 的 CHANGELOG 部分。

## 1. 包元数据（AU-64）

`package.json`：

- 删除 `private: true`。
- 新增 `publishConfig: { "access": "public" }`，scoped 包发布必需。
- 新增 `repository` / `homepage` / `bugs` / `keywords` / `author`。
- `engines` 从 `>=20.3.0` 上调到 `>=22.0.0`；Node 20 已于 2026-04-30 EOL。
- `files` 从 `["dist"]` 扩到 `["dist", "SECURITY.md", "README.en.md", "CHANGELOG.md"]`。
- CI 矩阵从 `[20, 22, 24]` 改为 `[22, 24]`。

验证：

- `npm pack --dry-run`：250 个文件，163.6 KB（未压缩），包含 `README.md` / `README.en.md` / `SECURITY.md`，`bin` 指向 `dist/cli.js`。
- `npm install --package-lock-only` 同步了 lockfile 的 `engines`。

## 2. CLI 默认危险等级 D1（AU-67）

- `src/cli/args.ts` 新增 `DEFAULT_DANGER_LEVEL = 1` 与 `resolveDangerLevel()`。
- `src/cli.ts` 的运行路径与 `--eval` 子进程路径改用 `resolveDangerLevel()`；帮助文本改为 `default: 1`。
- `auriga acp` 的默认 D0 不变；显式 `--danger-level` 不被覆盖；`--dangerously-skip-permissions` / `bypassPermissions` 仍然等价 D3。
- 新增 `tests/cli-args.test.ts` 的默认值用例：不传时 D1，显式 D0 / D3 保持。

行为影响：公开 CLI 默认只能写当前工作区，执行 shell 或写工作区外必须显式 `--danger-level 3`。`--mock` 的脚本 demo 仍能跑完（被拒绝的 shell 调用会作为工具错误回给脚本，最终正常结束）。

## 3. 公开文档（AU-65）

- `README.md`：新增 BYO-key 快速开始（配置文件与环境变量两种形态）、安全与隐私小节、平台支持说明；安装前提改为 Node ≥ 22；发布状态改为「`private` 已移除」。
- `README.en.md`：英文首屏，覆盖安装、模型配置、常用命令、安全默认、文档入口与许可证现状。
- `SECURITY.md`：支持范围、GitHub 私密漏洞报告入口、威胁模型（无 OS 沙箱）、密钥与会话数据说明。
- `CHANGELOG.md`：Keep a Changelog 风格，`[Unreleased]` 目标 `0.2.0`；记录 0.1.0 从未发布。

## 4. 验证门

- `npm run typecheck`：通过。
- `npm test`：67 文件 / 577 项全绿（新增 2 项默认值用例）。
- `npm run build`：通过。
- `npm pack --dry-run`：见上。
- 本机 Node：v22.23.2。

## 5. 首发执行（2026-12-06）

- 版本从 `0.1.0` 升到 `0.2.0`，CHANGELOG 改为 `[0.2.0] - 2026-12-06`，中英文 README 与发布设计文档同步。
- `publishConfig.registry` 固定到 `https://registry.npmjs.org/`，避免本机默认 `npmmirror` 镜像误发。
- PR #30 `Release v0.2.0`：CI Node 22 / 24 全绿后合入 `main`，merge commit `58f8fa5`。
- annotated tag `v0.2.0` 推送；GitHub Release 创建并附 `bayjf-auriga-0.2.0.tgz` + `.sha256`。
- `npm publish --access public` 用 `bayjf` 完成；账号为 `auth-and-writes` 2FA，通过浏览器授权页确认。
- 线上核对：`npm view @bayjf/auriga version` = `0.2.0`；npm `dist.shasum` = `26066a647996b59cfab0e375abab1c21e257a389`，与 Release 附件 SHA-1 一致。
- 冒烟：临时目录 `npm install @bayjf/auriga@0.2.0` 后 `auriga --version` 输出 `0.2.0`，`--help` 正常。
- 未做：tag 触发式发布 workflow（`NPM_TOKEN` / Trusted Publishing）仍后置；LICENSE 仍延后，挡对外宣布与 ACP Registry。
