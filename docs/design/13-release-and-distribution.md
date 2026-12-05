# 13 发布与分发：安装现状、公开上线清单与版本策略

> 2026-12-05 梳理。只评估、登记与写文档，不改代码、不打 tag、不发布。
> 关联：`11-host-integration.md` §12（发布设计）、`12-host-integration-rollout.md` §6（发布航班）、`handoff.md` 的 AU-61 / AU-62。
> 文中的仓库与发布事实均来自当天的 `git` / `gh` / `npm` / `npm pack` 实测，命令与结果见 §2。

## 1. 结论先行

1. **现在没有任何对外安装渠道**：npm 上没有 `@bayjf/auriga`（404），GitHub 上 0 个 tag、0 个 Release，`package.json` 仍是 `private: true`。今天能装的只有「源码 + 本机构建」和「本机构建出的 tarball」两条路。
2. **公开上线还差六项硬前置**：LICENSE、包元数据（去 `private` 等）、安装与首跑文档、发布流水线与 CHANGELOG、首个 tag / Release、npm 登录与发布演练。前五项都能在本仓完成，最后一项需要 owner 在本机 `npm login`（用 `bayjf` 账号，不是 work-learn 用的 `bayernjf`）。
3. **建议打 tag，但不要补打历史**：`v0.2.0` 打在当前 `main`（`67bee68`，实际包含 H1–H3），H4 + H5 合并后 `v0.3.0`，H6 完成后 `v0.4.0`。排期文档里的航班 A（H1）与 B（H2+H3）已经被 PR #29 合成一批，硬拆成两个 tag 只会制造「从未发布过的 Release」。三种方案见 §5.3，需 owner 拍板。
4. **两个产品级默认值要先改，再谈公开**：CLI 默认 `--danger-level 3`（`src/cli.ts` 的 `args.dangerLevel ?? 3`），等于默认可以执行任意 shell、写任意文件；模型配置默认指向本机 `127.0.0.1:8791` 的 model-hub，外部用户没有这个服务。前者是安全默认，后者是首次运行体验，都属于「公开即暴露」的问题。

## 2. 现状实测（2026-12-05）

| 项 | 实测结果 | 命令 |
|---|---|---|
| 包名 / 版本 | `@bayjf/auriga` / `0.1.0` | `package.json` |
| `private` | `true`（阻止 `npm publish`） | `package.json` |
| `files` / `prepack` | `["dist"]` / `npm run build` | `package.json` |
| `engines` | `>=20.3.0` | `package.json` |
| `license` / `repository` / `homepage` / `bugs` / `keywords` / `author` | 全部缺失 | `package.json` |
| `publishConfig` | 缺失（scoped 包需要 `access: public`） | `package.json` |
| LICENSE 文件 | 不存在 | `ls LICENSE*` |
| git tag | 0 个 | `git tag -l \| wc -l` |
| GitHub Release | 0 个（没有 release 页面） | `gh release list` |
| npm 上是否存在 | 不存在（404） | `npm view @bayjf/auriga version` |
| 本机 npm 登录 | 失效（`ENEEDAUTH`） | `npm whoami` |
| npm 账号 | owner 持有两个：`bayjf`、`bayernjf`。work-learn 的 `@work-learn/setup@0.1.0` 由 `bayernjf` 于 2026-08-22 发布；auriga 的 `@bayjf/auriga` 必须用 `bayjf` 登录后发布 | `npm view @work-learn/setup maintainers` + owner 确认（2026-12-05） |
| CI | push `dev` / `main` 与 PR 跑 typecheck + test + build，矩阵 Node 20 / 22 / 24；无发布任务 | `.github/workflows/ci.yml` |
| `npm pack` | 成功；`bayjf-auriga-0.1.0.tgz`，160.2 KB，248 个文件（246 个 `dist/` + `README.md` + `package.json`），解压 635.4 KB | `npm pack --dry-run --json` |
| 本机已有安装 | `~/.local/bin/auriga -> /Users/jiangfeng/000mycodes/auriga/dist/cli.js`，`--version` 输出 `0.1.0` | `ls -l ~/.local/bin/auriga` |
| 分支 | `origin/main` = `67bee68`（PR #29，H1–H3）；`origin/dev` = `87160c1`（H4，领先 4 个提交） | `git log --oneline` |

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
npm pack                                  # prepack 会先构建；产出 bayjf-auriga-0.1.0.tgz
npm i -g ./bayjf-auriga-0.1.0.tgz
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
| R-01 | LICENSE | ❌ 不存在 | owner 在 MIT / Apache-2.0 / 其他之间拍板（AU-61，截止 2026-12-12）；加 `LICENSE` 文件与 `package.json` 的 `license` | P0 |
| R-02 | 依赖许可核对 | ⬜ 未做 | 核对 `@agentclientprotocol/sdk`、`zod` 及其传递依赖的许可，确认可再分发；把结果记进本文档 | P0 |
| R-03 | 名称与 scope | ✅ | `@bayjf/auriga` 在 npm 上 404（未被占用）；owner 确认持有 `bayjf` 账号（2026-12-05），`@bayjf` scope 归该账号；发布时必须登录 `bayjf`，用 `bayernjf` 会没权限；GitHub 仓库已存在 | P1 |
| R-04 | SECURITY.md | ❌ 不存在 | 公开一个会执行 shell 的工具，应给出漏洞报告渠道与支持范围 | P1 |

### 4.2 包元数据

| 编号 | 事项 | 现状 | 动作 | 优先级 |
|---|---|---|---|---|
| R-05 | 去掉 `private: true` | ❌ 仍为 true | 删掉该字段 | P0 |
| R-06 | `publishConfig` | ❌ 缺失 | `{ "access": "public" }`（scoped 包必须） | P0 |
| R-07 | 仓库元数据 | ❌ 缺失 | 补 `repository` / `homepage` / `bugs` / `keywords` / `author`，让 npm 页面可跳转 | P1 |
| R-08 | `license` 字段 | ❌ 缺失 | 与 LICENSE 一致（SPDX 标识） | P0 |
| R-09 | `engines` 复核 | ⚠️ `>=20.3.0` | Node 20 已于 2026-04-30 EOL（[nodejs/Release](https://github.com/nodejs/Release)）；公开版建议 `>=22.0.0`，CI 矩阵改 22 / 24 | P0 |
| R-10 | 打包体积 | ⚠️ 246 个 dist 文件 | 可选：发布构建关掉 source map；不影响正确性 | P2 |
| R-11 | `npm publish --dry-run` | ⬜ 未做 | AU-62 已要求的发布演练；确认无密钥、无多余文件、`bin` 指向正确 | P0 |

### 4.3 发布流水线

| 编号 | 事项 | 现状 | 动作 | 优先级 |
|---|---|---|---|---|
| R-12 | CHANGELOG | ❌ 无 | 新建 `CHANGELOG.md`，Keep a Changelog 风格、英文；按 tag 维护 | P0 |
| R-13 | tag 规范 | ❌ 0 个 | 见 §5；annotated tag `vX.Y.Z`，打在 `main` 的合并提交上 | P0 |
| R-14 | GitHub Release | ❌ 0 个 | 英文标题与说明（GitHub 元数据用英文，见 AGENTS.md）；附 `bayjf-auriga-X.Y.Z.tgz` 与 `.sha256` | P0 |
| R-15 | npm 发布工作流 | ❌ 无 | `on: push: tags: v*` → 三版本验证 → `npm publish --access public`；凭证用 `NPM_TOKEN` 或 npm Trusted Publishing（OIDC），落地时核对 npm 当前文档 | P0 |
| R-16 | 发布后冒烟 | ⬜ 未做 | `npx @bayjf/auriga@X.Y.Z --version`、`doctor`、`acp` 握手三项 | P0 |
| R-17 | 回滚预案 | ⬜ 未写 | `npm deprecate` + 发 patch；Release 改说明；npm 不允许真正删除已发布版本 | P1 |

### 4.4 安装与首跑体验

| 编号 | 事项 | 现状 | 动作 | 优先级 |
|---|---|---|---|---|
| R-18 | README 安装段 | ✅ 本轮已加 | 源码 / tarball 两条路 + 发布后的 `npx` | P0 |
| R-19 | BYO-key 快速开始 | ⬜ 未写 | 外部用户没有本机 model-hub；要给出 direct OpenAI 兼容端点的完整示例与 `doctor` 排错 | P0 |
| R-20 | 英文 README | ❌ 全中文 | 公开受众与 ACP Registry 都是英文；至少提供 `README.en.md` 或英文首屏 | P1 |
| R-21 | `auriga update` 占位 | ⚠️ 退出 2 | 公开前要么实现，要么在 README 明说「暂不支持自更新」 | P1 |
| R-22 | 平台支持说明 | ⬜ 未写 | 明确「只在 macOS / Linux 验证，Windows 未验证」 | P1 |

### 4.5 安全默认与隐私（公开前必须处理）

| 编号 | 事项 | 现状 | 动作 | 优先级 |
|---|---|---|---|---|
| R-23 | CLI 默认危险等级 | ⚠️ 默认 3 | `src/cli.ts` 有 `args.dangerLevel ?? 3`，等于默认全放行；公开版建议默认 0 或 1，要全放行必须显式 `--danger-level 3` / `--dangerously-skip-permissions` | P0 |
| R-24 | 无 OS 沙箱 | ⚠️ 已知 | D0–D3 是进程内权限门，`run_shell` 仍以宿主用户权限执行；README 要显著警告 | P0 |
| R-25 | 会话与日志隐私 | ⚠️ 未说明 | `~/.auriga/sessions/<cwdKey>/<sessionId>.jsonl` 存完整对话与工具输出；文档说明位置、内容与清理方式 | P1 |
| R-26 | 密钥存放 | ⚠️ 明文 JSON | `~/.auriga/model.json` 明文；要求 `0600`；后续可让 `doctor` 检查权限 | P1 |
| R-27 | 遥测 | ✅ 无 | 当前不采集任何遥测——这是隐私卖点，写进 README | P2 |

### 4.6 分发渠道

| 编号 | 渠道 | 现状 | 说明 | 优先级 |
|---|---|---|---|---|
| R-28 | npm | ❌ 未发布 | 主渠道：`npm i -g @bayjf/auriga` / `npx @bayjf/auriga`；升级、版本锁定都靠它 | P0 |
| R-29 | GitHub Releases | ❌ 0 个 | 离线安装与审计用；附 `.tgz` + sha256 | P0 |
| R-30 | ACP Registry | ❌ 未登记 | H6（AU-59）：需认证支持（已有）、LICENSE、SVG 图标、`npx` 分发字段 | P1 |
| R-31 | Homebrew tap | ❌ 未规划 | macOS 用户友好，但要多维护一个 formula；可在首个公开版之后再评估 | P2 |
| R-32 | 单文件二进制 | ❌ 未规划 | Node SEA / bun compile；省掉 Node 依赖，但构建与签名成本高，后置 | P2 |

### 4.7 质量与支持

| 编号 | 事项 | 现状 | 动作 | 优先级 |
|---|---|---|---|---|
| R-33 | CI 覆盖 | ✅ 三版本 | 发布前改为 22 / 24（Node 20 已 EOL） | P1 |
| R-34 | 验证门 | ✅ 67 文件 / 575 项 | 发布提交必须全绿；tag 前再跑一次 | P0 |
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

实际：PR #29 一次把 H1 + H2 + H3 合进了 `main`（`67bee68`），H4 已在 `dev` 上。A 与 B 的内容同批进入 `main`，无法再按原表分别发布。排期表需要按实际重排（本文档 §5.3 给方案，owner 拍板后同步改 12 号文档）。

### 5.3 三个方案

| 方案 | tag 安排 | 优点 | 缺点 | 建议 |
|---|---|---|---|---|
| **A（推荐）** | `v0.2.0` = 当前 `main`（`67bee68`，H1–H3）；`v0.3.0` = H4 + H5 合并后；`v0.4.0` = H6 完成后 | 每个 tag 都对应 `main` 上真实存在、可构建的状态；A/B 合成一个版本符合实际交付 | 与 12 号文档原表不一致，要改表 | ✅ |
| B | 等 H4 合并后打 `v0.2.0`（H1–H4）；H5 + H6 → `v0.3.0` | 首个 tag 的功能更完整 | 当前 `main` 这个稳定基线没有 tag，少一个回滚锚点 | 可接受 |
| C | 等 H6 全部完成后直接打 `v0.4.0` | 省事 | 中间所有可交付状态都不可复现；Registry 迟迟没有 version | ❌ |
| D | 按原表补打 `v0.2.0`（H1 提交）与 `v0.3.0`（H3 提交） | 严格贴合原排期 | Release 页面出现两个「当时从未发布过」的版本，附件要从旧提交重建，收益低 | ❌ |

**推荐 A 的理由**：tag 的价值是「这个状态被当作发布物验证过」，不是「补全历史」。当前 `main` 是第一次真正跑过完整验证门、且内容连贯的公开基线，用它做 `v0.2.0` 最诚实；之后每个里程碑各一个 minor，节奏也清楚。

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

1. 代码就绪：`dev` 上 typecheck + test + build 全绿（Node 22 / 24）。
2. 开 `dev → main` PR，等 CI，合并；确认 `main` 的 CI 也绿。
3. `git checkout main && git pull`，改 `package.json` 的 `version`，写 CHANGELOG 条目，提交 `chore: release vX.Y.Z`。
4. `git tag -a vX.Y.Z -m "vX.Y.Z"`，`git push origin main --follow-tags`。
5. release workflow：三版本验证 → 确认 `npm whoami` 是 `bayjf`（scoped 包要求发布者是 scope 所有者；`bayernjf` 会 403）→ `npm publish --access public`（NPM_TOKEN 或 Trusted Publishing；若账号开了 2FA，需要 OTP）。
6. `gh release create vX.Y.Z bayjf-auriga-X.Y.Z.tgz --title "vX.Y.Z" --notes-file …`，再上传 `.sha256`。
7. 冒烟：`npx @bayjf/auriga@X.Y.Z --version`、`doctor`、`acp` 握手各一次。
8. H6 之后：更新 ACP Registry 条目里的 `version` 与 `distribution.npx`。
9. 失败回滚：`npm deprecate @bayjf/auriga@X.Y.Z "原因"`，发 patch；Release 说明补一句；不要尝试删除已发布版本。

## 7. 就绪度评估

| 维度 | 现状 | 就绪度 | 主要缺口 |
|---|---|---|---|
| 法务与许可 | 无 LICENSE、`license` 字段缺失 | 0% | R-01（AU-61） |
| 包元数据 | 有 bin / files / engines / prepack；缺 6 项元数据，`private: true` | 40% | R-05～R-09 |
| 发布流水线 | CI 三版本验证齐全；无 tag / Release / CHANGELOG / 发布 job | 20% | R-12～R-16 |
| 安装与首跑文档 | README 有命令与模型配置；本轮补了安装段；无 BYO-key 与英文版 | 40% | R-19、R-20 |
| 安全默认 | ACP 默认 D0（好）；CLI 默认 D3；无 OS 沙箱；无隐私说明 | 25% | R-23～R-26 |
| 分发渠道 | 仅源码与本机 tarball | 10% | R-28～R-30 |
| 版本治理 | 0 tag、0 Release、版本号 0.1.0 | 0% | R-12～R-14 |

**结论**：距「能公开下载」还差 6 项 P0（LICENSE、去 private + 元数据、安装文档、发布流水线、首个 tag/Release、npm 登录）；距「能公开宣布」再加 3 项（安全默认、BYO-key 文档、英文 README）。

## 8. 待办登记

| 编号 | 事项 | 前置 | 归属 |
|---|---|---|---|
| AU-63 | 发布与分发梳理（本文档 + README 安装段） | — | done（2026-12-05） |
| AU-64 | 公开版包元数据与许可证 | AU-61 | self |
| AU-65 | 安装与首跑文档（BYO-key、英文 README、平台说明） | — | self |
| AU-66 | 发布流水线（CHANGELOG、tag 工作流、Release、冒烟、回滚） | AU-64 | self |
| AU-67 | 公开版安全默认与隐私说明（默认危险等级、SECURITY.md） | owner 拍板 | owner + self |
| AU-68 | 首个 tag 与 Release（建议 `v0.2.0` 打在当前 `main`） | AU-64/65/66/67 + owner 授权 | owner |

## 9. 未决与需要 owner 拍板

1. **许可证**：MIT / Apache-2.0 / 其他（AU-61，截止 2026-12-12，挡 H6 与一切发布）。
2. **tag 方案**：A（推荐）/ B / C（§5.3）。
3. **CLI 默认危险等级**：保持 3，还是公开版改 0 / 1、要求显式放开（R-23）。
4. **平台承诺**：只承诺 macOS / Linux，还是补 Windows 适配（R-22）。
5. **npm 发布方式**：`NPM_TOKEN` 还是 Trusted Publishing（R-15）。
6. **英文 README 是否作为首发门槛**（R-20）。

## 10. 变更记录

- 2026-12-05：首版。实测安装现状与发布状态，列 36 项门槛、三套 tag 方案与发布 Runbook，登记 AU-63～AU-68。
- 2026-12-05：补记 owner 确认的两个 npm 账号（`bayjf` / `bayernjf`）与发布账号归属：auriga 用 `bayjf`，work-learn 用 `bayernjf`。
