# 13 发布与分发：安装现状、公开上线清单与版本策略

> 2026-12-05 梳理，2026-12-06 owner 拍板方案。只评估、登记与写文档，不改代码、不打 tag、不发布。
> 2026-12-06 决定：方案 A′（tag 后移到发布准备完成）、公开默认危险等级 D1、首发本机手动 `npm publish`、英文 README 作为首发门槛；许可证先不做（降级为对外宣布前的前置）。
> 关联：`11-host-integration.md` §12（发布设计）、`12-host-integration-rollout.md` §6（发布航班）、`handoff.md` 的 AU-61 / AU-62。
> 文中的仓库与发布事实均来自当天的 `git` / `gh` / `npm` / `npm pack` 实测，命令与结果见 §2。

## 1. 结论先行

1. **现在没有任何对外安装渠道**：npm 上没有 `@bayjf/auriga`（404），GitHub 上 0 个 tag、0 个 Release，`package.json` 仍是 `private: true`。今天能装的只有「源码 + 本机构建」和「本机构建出的 tarball」两条路。
2. **公开上线还差五项硬前置**：包元数据（去 `private` 等）、安装与首跑文档、发布流水线与 CHANGELOG、首个 tag / Release、npm 登录与发布演练。LICENSE 已被 owner 在 2026-12-06 决定先不做，降为「对外宣布前」的前置：技术上不阻塞 npm 发布，但仓库是 public 且无 LICENSE，法律上默认保留所有权利，README 不得宣称 open source，ACP Registry 登记前仍必须补。
3. **tag 方案 A′（2026-12-06 拍板）**：`v0.2.0` = H1–H3 + 发布准备，打在发布准备批次合并后的 `main`；H4 + H5 后 `v0.3.0`；H6 后 `v0.4.0`。不把 `v0.2.0` 打在今天的 `main`（`67bee68`）——那是 `private: true`、无 LICENSE、CLI 默认 D3 的不可发布状态，tag 会与 npm 包内容不一致。也不补打历史航班 tag。
4. **公开前还要改两处默认值**：CLI 默认危险等级已拍板改为 D1（`src/cli.ts` 的 `args.dangerLevel ?? 3` 要改），要 shell 必须显式 `--danger-level 3`；模型配置默认指向本机 `127.0.0.1:8791` 的 model-hub，外部用户没有这个服务，README 要给 BYO-key 路径。前者是安全默认，后者是首次运行体验。

## 2. 现状实测（2026-12-05）

| 项 | 实测结果 | 命令 |
|---|---|---|
| 包名 / 版本 | `@bayjf/auriga` / `0.2.0` | `package.json` |
| `private` | `true`（阻止 `npm publish`） | `package.json` |
| `files` / `prepack` | `["dist"]` / `npm run build` | `package.json` |
| `engines` | `>=20.3.0` | `package.json` |
| `license` / `repository` / `homepage` / `bugs` / `keywords` / `author` | 全部缺失 | `package.json` |
| `publishConfig` | 缺失（scoped 包需要 `access: public`） | `package.json` |
| LICENSE 文件 | 不存在 | `ls LICENSE*` |
| git tag | 0 个 | `git tag -l \| wc -l` |
| GitHub Release | 0 个（没有 release 页面） | `gh release list` |
| npm 上是否存在 | 不存在（404） | `npm view @bayjf/auriga version` |
| 本机 npm 登录 | 失效（`ENEEDAUTH`；2026-12-06 复核仍未登录） | `npm whoami` |
| npm 账号 | owner 持有两个：`bayjf`、`bayernjf`。work-learn 的 `@work-learn/setup@0.1.0` 由 `bayernjf` 于 2026-08-22 发布；auriga 的 `@bayjf/auriga` 必须用 `bayjf` 登录后发布 | `npm view @work-learn/setup maintainers` + owner 确认（2026-12-05） |
| CI | push `dev` / `main` 与 PR 跑 typecheck + test + build，矩阵 Node 20 / 22 / 24；无发布任务 | `.github/workflows/ci.yml` |
| `npm pack` | 成功；`bayjf-auriga-0.2.0.tgz`，160.2 KB，248 个文件（246 个 `dist/` + `README.md` + `package.json`），解压 635.4 KB | `npm pack --dry-run --json` |
| 本机已有安装 | `~/.local/bin/auriga -> /Users/jiangfeng/000mycodes/auriga/dist/cli.js`，`--version` 输出 `0.2.0` | `ls -l ~/.local/bin/auriga` |
| 分支 | `origin/main` = `67bee68`（PR #29，H1–H3）；`origin/dev` = `e957bd8`（H4 + 发布梳理文档，领先 6 个提交） | `git log --oneline` |

补充：`dist/` 在 `.gitignore` 里，不入库；新克隆必须 `npm run build` 才有可执行文件。`materials/` 同样不入库，只存在本机。

## 3. 现在从哪安装

### 3.1 本机（已经在用）

`~/.local/bin/auriga` 是指向仓库 `dist/cli.js` 的软链（AU-37 为跨产品联调建的），`~/.zshrc` / `~/.zprofile` 已把 `~/.local/bin` 前置。它依赖仓库一直在原路径、且 `dist/` 是新的——`git pull` 之后要重新 `npm run build`。

### 3.2 从源码装（换一台机器也适用）

```bash
git clone https://github.com/bayernjf/auriga
cd auriga
npm ci
npm run build
npm link          # 或 npm i -g .
auriga --version
```

要求 Node ≥ 20.3（`engines`），开发与 CI 用 22。只在 macOS / Linux 验证过；Windows 未验证（`run_shell` 用 `spawn(command, { shell: true })`，路径分隔符与 `~` 展开没有做过适配）。

### 3.3 从 tarball 装

```bash
npm pack                                  # prepack 会先构建；产出 bayjf-auriga-0.2.0.tgz
npm i -g ./bayjf-auriga-0.2.0.tgz
auriga --version
```

这是将来挂到 GitHub Release 的同一个产物。包内容已核对：246 个 `dist/` 文件（含 `.js` / `.d.ts` / `.js.map`）+ `README.md` + `package.json`，没有源码、测试、`.env` 或素材。source map 会让包大一点，但仓库本身公开，不构成泄密。

### 3.4 目前不存在的渠道

- **npm registry**：`private: true` 且未登录，`npm publish` 现在会失败。
- **GitHub Releases**：0 个 Release，所以没有「release 页面」可下载。GitHub 自动生成的 Source code (zip/tar.gz) 不能直接安装，要自己 build；可安装的是 §3.3 的 `.tgz` 附件。
- **ACP Registry**：未登记，属 H6（AU-59），依赖 LICENSE、npm 发布与一个 SVG 图标。
- **Homebrew / 单文件二进制**：未规划。

### 3.5 装完还要模型配置

首次运行先 `auriga doctor`（检查 Node、模型配置来源与 endpoint、会话目录可写）。模型配置两种形态，放在 `~/.auriga/model.json`（建议 `chmod 600`）：

```json
{ "baseUrl": "https://你的 OpenAI 兼容端点/v1", "apiKey": "…", "model": "…" }
```

```json
{ "hubUrl": "http://127.0.0.1:8791", "hubToken": "…", "model": "code" }
```

也可以用环境变量：`MODEL_HUB_BASE_URL` + `MODEL_HUB_API_KEY` + `MODEL_NAME`（直连形态），或 `MODEL_HUB_URL` + `MODEL_HUB_TOKEN`（hub 形态）。没有配置时 `-p` 会拒绝隐式 mock（退出 2）；`--mock` 只用于演示。

## 4. 公开发布要做什么（清单）

状态标记：✅ 已有，⬜ 待做，❓ 待 owner 拍板。优先级 P0 = 公开下载的硬前置，P1 = 公开宣布前应完成，P2 = 可选。

### 4.1 法务与身份

| 编号 | 事项 | 现状 | 动作 | 优先级 |
|---|---|---|---|---|
| R-01 | LICENSE | ⏸ 不存在 | owner 2026-12-06 决定先不做（AU-61 延后）；不阻塞技术发布，但 public 仓库无 LICENSE = 默认保留所有权利，README 不得宣称 open source；ACP Registry 登记前必须补 | P1（对外宣布前） |
| R-02 | 依赖许可核对 | ⬜ 未做 | 核对 `@agentclientprotocol/sdk`、`zod` 及其传递依赖的许可，确认可再分发；把结果记进本文档 | P0 |
| R-03 | 名称与 scope | ✅ | `@bayjf/auriga` 在 npm 上 404（未被占用）；owner 确认持有 `bayjf` 账号（2026-12-05），`@bayjf` scope 归该账号；发布时必须登录 `bayjf`，用 `bayernjf` 会没权限；GitHub 仓库已存在 | P1 |
| R-04 | SECURITY.md | ✅ 已有 | 记录支持范围、私密报告入口与威胁模型 | P1 |

### 4.2 包元数据

| 编号 | 事项 | 现状 | 动作 | 优先级 |
|---|---|---|---|---|
| R-05 | 去掉 `private: true` | ✅ 已删 | — | P0 |
| R-06 | `publishConfig` | ✅ 已加 | `{ "access": "public" }` | P0 |
| R-07 | 仓库元数据 | ✅ 已补 | `repository` / `homepage` / `bugs` / `keywords` / `author` 均已加 | P1 |
| R-08 | `license` 字段 | ⏸ 缺失 | 随 R-01 延后；补 LICENSE 时一起加 SPDX 标识 | P1（对外宣布前） |
| R-09 | `engines` 复核 | ✅ `>=22.0.0` | CI 矩阵已改 22 / 24（Node 20 已于 2026-04-30 EOL，[nodejs/Release](https://github.com/nodejs/Release)） | P0 |
| R-10 | 打包体积 | ⚠️ 246 个 dist 文件 | 可选：发布构建关掉 source map；不影响正确性 | P2 |
| R-11 | `npm publish --dry-run` | ✅ 已过 | 251 个条目，无密钥、无多余文件，`bin` 指向 `dist/cli.js` | P0 |

### 4.3 发布流水线

| 编号 | 事项 | 现状 | 动作 | 优先级 |
|---|---|---|---|---|
| R-12 | CHANGELOG | ✅ 已有 | Keep a Changelog 风格；`[Unreleased]` 目标 `0.2.0` | P0 |
| R-13 | tag 规范 | ❌ 0 个 | 见 §5.3 方案 A′；annotated tag `vX.Y.Z`，打在发布准备合并后的 `main` 上 | P0 |
| R-14 | GitHub Release | ❌ 0 个 | 英文标题与说明（GitHub 元数据用英文，见 AGENTS.md）；附 `bayjf-auriga-X.Y.Z.tgz` 与 `.sha256` | P0 |
| R-15 | npm 发布工作流 | ❌ 无 | 首发由 owner 本机手动 `npm publish --access public`（2026-12-06 拍板）；`on: push: tags: v*` 的自动化（`NPM_TOKEN` 或 Trusted Publishing）随后再做 | P1 |
| R-16 | 发布后冒烟 | ⬜ 未做 | `npx @bayjf/auriga@X.Y.Z --version`、`doctor`、`acp` 握手三项 | P0 |
| R-17 | 回滚预案 | ⬜ 未写 | `npm deprecate` + 发 patch；Release 改说明；npm 不允许真正删除已发布版本 | P1 |

### 4.4 安装与首跑体验

| 编号 | 事项 | 现状 | 动作 | 优先级 |
|---|---|---|---|---|
| R-18 | README 安装段 | ✅ 本轮已加 | 源码 / tarball 两条路 + 发布后的 `npx` | P0 |
| R-19 | BYO-key 快速开始 | ✅ 已有 | README 给出配置文件与环境变量两种形态 + `doctor` | P0 |
| R-20 | 英文 README | ✅ 已有 | `README.en.md` 覆盖安装、模型配置、命令、安全与许可证现状 | P0 |
| R-21 | `auriga update` 占位 | ⚠️ 退出 2 | 公开前要么实现，要么在 README 明说「暂不支持自更新」 | P1 |
| R-22 | 平台支持说明 | ⬜ 未写 | 明确「只在 macOS / Linux 验证，Windows 未验证」 | P1 |

### 4.5 安全默认与隐私（公开前必须处理）

| 编号 | 事项 | 现状 | 动作 | 优先级 |
|---|---|---|---|---|
| R-23 | CLI 默认危险等级 | ✅ 默认 D1 | `DEFAULT_DANGER_LEVEL=1`；shell 需显式 `--danger-level 3`；ACP 仍默认 D0 | P0 |
| R-24 | 无 OS 沙箱 | ✅ 已写明 | README 与 SECURITY.md 均警告 D0–D3 不是 OS 沙箱 | P0 |
| R-25 | 会话与日志隐私 | ✅ 已写明 | README 说明路径、内容与删除方式 | P1 |
| R-26 | 密钥存放 | ✅ 已写明 | README 要求 `chmod 600`；`doctor` 权限检查仍可选 | P1 |
| R-27 | 遥测 | ✅ 无 | 当前不采集任何遥测——这是隐私卖点，写进 README | P2 |

### 4.6 分发渠道

| 编号 | 渠道 | 现状 | 说明 | 优先级 |
|---|---|---|---|---|
| R-28 | npm | ✅ 已发布 `0.2.0` | 2026-12-06 发布 `@bayjf/auriga@0.2.0`；主渠道：`npm i -g @bayjf/auriga` / `npx @bayjf/auriga`；升级、版本锁定都靠它 | P0 |
| R-29 | GitHub Releases | ✅ `v0.2.0` | 离线安装与审计用；附 `.tgz` + sha256 | P0 |
| R-30 | ACP Registry | ❌ 未登记 | H6（AU-59）：需认证支持（已有）、LICENSE、SVG 图标、`npx` 分发字段 | P1 |
| R-31 | Homebrew tap | ❌ 未规划 | macOS 用户友好，但要多维护一个 formula；可在首个公开版之后再评估 | P2 |
| R-32 | 单文件二进制 | ❌ 未规划 | Node SEA / bun compile；省掉 Node 依赖，但构建与签名成本高，后置 | P2 |

### 4.7 质量与支持

| 编号 | 事项 | 现状 | 动作 | 优先级 |
|---|---|---|---|---|
| R-33 | CI 覆盖 | ✅ 22 / 24 | 已从 20 / 22 / 24 改为 22 / 24 | P1 |
| R-34 | 验证门 | ✅ 67 文件 / 577 项 | 发布提交必须全绿；tag 前再跑一次 | P0 |
| R-35 | issue 模板 / Discussions | ❌ 无 | 可选；公开后至少给一个 bug 模板 | P2 |
| R-36 | 支持政策 | ❌ 无 | 只支持最近两个 LTS；写进 README 或 Release 说明 | P2 |

## 5. 版本与 tag 策略

### 5.1 为什么要打 tag

- **可复现**：tag 指向确定的源码快照，出问题能回到那个提交。
- **可下载**：GitHub Release 的附件是唯一不依赖 npm 登录的公开下载渠道。
- **可登记**：ACP Registry 条目里的 `version` 必须对应一个真实发布。
- **可探测**：宿主用 `auriga --version` 做兼容判断，版本号要可信。
- **可回滚**：npm 不能删版本，只能 deprecate；tag + CHANGELOG 是补丁发布的锚点。

### 5.2 现状与排期表的偏差

`12-host-integration-rollout.md` §6 原定三个航班：

| 航班 | 原内容 | 原版本 |
|---|---|---|
| A | AU-51 + AU-52/53 文档 + H1 | 0.2.0 |
| B | H2 + H3 | 0.3.0 |
| C | H4 + H5 + H6 代码 | 0.4.0 |

实际：PR #29 一次把 H1 + H2 + H3 合进了 `main`（`67bee68`），H4 已在 `dev` 上。A 与 B 的内容同批进入 `main`，无法再按原表分别发布。2026-12-06 owner 选定 §5.3 的 A′，12 号文档 §6 已同步加注。

### 5.3 已选方案 A′（2026-12-06）

| 版本 | 内容 | 锚点 |
|---|---|---|
| `v0.2.0` | H1–H3 + 发布准备（包元数据、安全默认、文档、CHANGELOG） | 发布准备批次合并后的 `main` 合并提交 |
| `v0.3.0` | H4 + H5 | 该批合并后的 `main` |
| `v0.4.0` | H6 + ACP Registry | 该批合并后的 `main` |

- 不在今天的 `main`（`67bee68`）上打 `v0.2.0`：该状态 `private: true`、无 LICENSE、CLI 默认 D3，不可发布；先打 tag 再补元数据会让 tag 与 npm 包内容不一致。
- 不补打 `v0.1.0` 或航班 A/B 的历史 tag：Release 页面不出现「从未发布过」的版本。
- 曾评估 B（等 H4 合并再打首个 tag）、C（等 H6 一次打 `v0.4.0`）、D（按原表补打历史 tag），均不采用：B 晚一个窗口、C 中间状态不可复现、D 收益低且制造假历史。

### 5.4 tag 与 Release 规范

- 格式 `vMAJOR.MINOR.PATCH`（如 `v0.2.0`）；annotated tag，不是 lightweight：`git tag -a v0.2.0 -m "v0.2.0"`。
- 打在 `main` 的合并提交上（PR merge commit），tag 前确认该提交 CI 全绿。
- 不签 signed tag（个人项目；将来要签再加，不影响已有 tag）。
- Release 标题与说明用英文（AGENTS.md 的 Git 约定：branch / commit / PR / release 都用英文；项目内中文文档不受影响）。
- 附件：`bayjf-auriga-X.Y.Z.tgz` + 同名 `.sha256`；说明里写 Node 要求、安装命令、破坏性变更。
- 说明模板：`## Install` / `## Changes` / `## Breaking changes` / `## Verification`（Node 版本与测试计数）。

### 5.5 版本递增规则

- `0.x` 阶段：新功能 → minor（0.2.0 → 0.3.0）；修 bug → patch（0.3.1）；破坏性变更也可以走 minor，但必须在 Release 说明里标 **BREAKING**。
- 到 `v1.0.0` 之后再按标准 semver（破坏性变更 → major）。
- `package.json` 的 `version` 与 CHANGELOG 在同一个 `chore: release vX.Y.Z` 提交里改，然后打 tag；不要在 `main` 上散着改版本号。
- npm dist-tag：稳定版发 `latest`；预发布用 `next`，不要占用 `latest`。

## 6. 发布 Runbook（一次完整发布）

1. 代码就绪：`dev` 上 typecheck + test + build 全绿（Node 22 / 24）。`package.json` 版本必须满足 `engines` / CI 一致的 Node 版本。
2. **在 `dev` 上做发布准备**（不在 `main` 上改版本、绝不直推 `main`）：清空 `dist` 防孤儿文件残留，跑全量验证门与 tarball 冒烟；`package.json`/`package-lock.json` 版本、`CHANGELOG` 的 `[X.Y.Z]` 段与 `README`/`README.en` 版本引用提交 `chore(release): bump version to X.Y.Z` 等原子提交并 push `dev`（随后 `dev` 进入冻结）。
3. 开 `dev → main` PR，做冲突预检并等 CI 全绿后，经 owner 明确授权用 **merge commit**（禁止 squash / rebase-merge）合并；确认 `main` 的 CI 也绿，再确认 `git diff --quiet origin/main origin/dev` 两分支树一致。
4. `git checkout main && git pull --ff-only origin main`，在 merge commit 上 `git tag -a vX.Y.Z -m "vX.Y.Z"`，**只推 tag**：`git push origin vX.Y.Z`，然后切回 `dev`。tarball 在 detached tag worktree 里干净 build 后 `npm pack` 生成，附 `shasum -a 256` 文件。
5. npm 发布（账号必须是 `bayjf`，`bayernjf` 对 scope 会 403）：**必须显式指定官方源** `--registry=https://registry.npmjs.org/`（环境默认可能是 `npmmirror` 或注入的 `NPM_CONFIG_USERCONFIG`），用 `--//registry.npmjs.org/:_authToken=<bypass-2FA-token>` 显式传有效 token 执行 `npm publish --access public`（本机 `~/.npmrc` 默认 token 可能失效）。长期方案为 tag 触发的 GitHub OIDC Trusted Publishing workflow。
6. `gh release create vX.Y.Z bayjf-auriga-X.Y.Z.tgz bayjf-auriga-X.Y.Z.tgz.sha256 --title "vX.Y.Z" --notes-file …`。
7. 冒烟：`gh release download` 下载后先 `shasum -a 256 -c` 校验再装 tarball 验 `--version`；npm 发布后用 `npm view @bayjf/auriga version --registry=https://registry.npmjs.org/` 与 `npx @bayjf/auriga@X.Y.Z --version`、`doctor` 验证（注意 CDN 缓存延迟，勿重复 publish）。
8. H6 之后：更新 ACP Registry 条目里的 `version` 与 `distribution.npx`。
9. 失败回滚：`npm deprecate @bayjf/auriga@X.Y.Z "原因"`，发 patch；Release 说明补一句；不要尝试删除已发布版本。

### 6.1 `v0.2.0` 发布记录（2026-12-06）

| 项 | 值 |
|---|---|
| npm | `@bayjf/auriga@0.2.0`，`latest` |
| tag | `v0.2.0`（annotated，指向 `58f8fa5`） |
| GitHub Release | https://github.com/bayernjf/auriga/releases/tag/v0.2.0 |
| npm tarball | https://registry.npmjs.org/@bayjf/auriga/-/auriga-0.2.0.tgz |
| SHA-1 | `26066a647996b59cfab0e375abab1c21e257a389` |
| SHA-256（Release 附件） | `5b44e0cabf8fe62c209fd8d7258708dc9ef49ee3d249ac304d064027945b7090` |
| 冒烟 | 临时目录 `npm install @bayjf/auriga@0.2.0` 后 `auriga --version` 输出 `0.2.0` |

## 7. 就绪度评估

| 维度 | 现状 | 就绪度 | 主要缺口 |
|---|---|---|---|
| 法务与许可 | 无 LICENSE、`license` 字段缺失 | 0%（owner 延后） | R-01 / R-08；不阻塞技术发布，挡对外宣布与 ACP Registry |
| 包元数据 | 去 `private`、`publishConfig`、仓库元数据、`engines` 22 已完成 | 90% | 仅 `license` 随 R-01 延后 |
| 发布流水线 | 首发手动 `npm publish` 已完成；无 tag 触发自动发布 job | 80% | R-13～R-16 的自动化与回滚演练 |
| 安装与首跑文档 | README 有 BYO-key、安全隐私、平台说明；中英文安装段已切到 npm | 100% | — |
| 安全默认 | CLI 默认 D1、ACP 默认 D0；无 OS 沙箱与隐私说明已写明 | 80% | 可选：`doctor` 检查 `model.json` 权限 |
| 分发渠道 | npm 与 GitHub Release 已上线 | 80% | ACP Registry（R-30） |
| 版本治理 | `v0.2.0` tag、Release、npm `latest` 一致 | 100% | — |

**结论**：已能公开下载：`npm i -g @bayjf/auriga@0.2.0`；`v0.2.0` tag 与 GitHub Release 已发布。剩余缺口是 LICENSE（对外宣布与 ACP Registry 前必须补）、tag 触发自动发布 job、ACP Registry 登记。

## 8. 待办登记

| 编号 | 事项 | 前置 | 归属 |
|---|---|---|---|
| AU-63 | 发布与分发梳理（本文档 + README 安装段） | — | done（2026-12-05） |
| AU-61 | 许可证拍板 | — | owner：2026-12-06 决定先不做；不阻塞 v0.2.0 技术发布，挡 ACP Registry（AU-59） |
| AU-64 | 公开版包元数据（许可证延后） | — | self |
| AU-65 | 安装与首跑文档（BYO-key、英文 README、平台说明） | — | self |
| AU-66 | 发布流水线（CHANGELOG、Release、冒烟、回滚；首发手动 publish） | AU-64 | self |
| AU-67 | 公开版安全默认与隐私说明（默认危险等级、SECURITY.md） | owner 已拍板 D1 | owner + self |
| AU-68 | 首发 tag 与 Release（方案 A′：`v0.2.0` 打在发布准备合并后的 `main`） | AU-64/65/66/67 + owner 授权（许可证不阻塞） | owner |

## 9. 已拍板与仍待定（2026-12-06）

已拍板：

1. 许可证：先不做（AU-61 延后）；不阻塞技术发布，挡对外宣布与 ACP Registry。
2. tag：方案 A′（§5.3）。
3. CLI 公开默认危险等级：D1。
4. npm 发布：首发本机手动 `npm publish`（`bayjf`），自动化随后。
5. 英文 README：作为首发门槛。

仍待定（不挡 `v0.2.0`）：

1. npm 自动化方式：`NPM_TOKEN` 还是 Trusted Publishing（OIDC）。
2. 平台承诺：只承诺 macOS / Linux，还是补 Windows。
3. Homebrew / 单文件二进制：首个公开版之后评估。
4. ACP Registry 登记时间：H6（AU-59）。

## 10. 变更记录

- 2026-12-05：首版。实测安装现状与发布状态，列 36 项门槛、三套 tag 方案与发布 Runbook，登记 AU-63～AU-68。
- 2026-12-05：补记 owner 确认的两个 npm 账号（`bayjf` / `bayernjf`）与发布账号归属：auriga 用 `bayjf`，work-learn 用 `bayernjf`。
- 2026-12-06：owner 拍板：方案 A′（tag 后移）、CLI 默认 D1、首发本机手动 `npm publish`、英文 README 作为门槛；许可证先不做，AU-61 延后，不阻塞 `v0.2.0`。
