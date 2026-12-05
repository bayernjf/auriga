# 宿主接入（HR-09）会话交接快照

> 状态：active
> 最后核对：2026-12-05
> 事实源：本文档只记「会话交接」层面的易变事实与启动方式。进度与活跃待办在 [`../../handoff.md`](../../handoff.md)，
> 规格在 [`../design/11-host-integration.md`](../design/11-host-integration.md)，排期、任务拆解与验收在
> [`../design/12-host-integration-rollout.md`](../design/12-host-integration-rollout.md)。三者已有内容本文不重复。

## 1. 这份文档回答什么

下一个接手宿主接入的会话开工前读。内容是**会变的东西**（git / PR / 本机环境）和**怎么起手**，
不是方案也不是进度。方案与排期已定稿，不要在这里重新论证。

## 2. 开工前置

- **owner 已于 2026-12-05 授权开工**（H1 / AU-54）。此前只授权「把方案记详尽、排期、定顺序」。
- PR #29（`dev → main`）仍开着，所以 `dev` 冻结：不往 `dev` 合任何东西，开发只在本地叠加分支上做，**不推送**。
  合并、推送、开 PR 归另一个会话；合并顺序先 AU-51 分支，再 AU-52 分支及其后续。
- 只动 auriga 仓库。bayjf 的事（含它的文档索引）归另一个会话。
- 提交：英文原子提交，subject ≤ 50 字符，必须带 body；作者 `bayernjf`；禁止 AI co-author trailer。
  功能提交自带测试，文档另提；提交前过验证门。不用破坏性 git 命令，出现冲突停下并报告。

## 3. 仓库与 PR 快照（2026-12-05 18:12～18:25 CST 实测）

| 引用 | 提交 | 状态 |
|---|---|---|
| `dev` = `origin/dev` | `665d99d` | 主检出所在分支，工作区干净 |
| `origin/main` | `06b859b` | 本地 `main` 是 `50421c7`，落后 97 个提交，不要用本地 `main` |
| PR #29 `dev → main` | head `665d99d` | OPEN、非 draft、MERGEABLE、`mergeStateStatus` CLEAN、43 个提交 |
| `feature/au-51-eval-runs` | `76828e3` | 本地；tracking `origin/dev`，领先 8 个提交；远端无此分支 |
| `feature/au-52-host-integration` | `749cc17` | 本地；叠在 AU-51 上 11 个提交（AU-51 是其祖先）；无 upstream |

补充事实：

- 远端只有 `dev` 与 `main` 两个分支。
- AU-52 相对 AU-51 的 diff 是 14 个文件、+1358 / −20，**没有 `src/` 与 `tests/` 改动**（纯文档）。
- 设计 11、设计 12、ADR-0009、`docs/iteration/2026-12-05-au-52.md`、`…-au-53.md` 在 `dev` 上都不存在，只在分支上。
- 分支上 `handoff.md` 是 158 行（规范上限 300 行）。
- 验证门实跑（Node 22.23.1）：分支 tip `749cc17` 与 AU-51 tip `76828e3` 都是 typecheck 通过、
  **48 个文件 / 364 项全绿**、build 通过。

复核命令（只读）：

```bash
cd ~/000mycodes/auriga
git branch -vv --no-color
git status --short --branch
gh pr view 29 --json number,state,isDraft,baseRefName,headRefName,headRefOid,mergeable,mergeStateStatus
git rev-list --count origin/dev..feature/au-51-eval-runs
git rev-list --count feature/au-51-eval-runs..feature/au-52-host-integration
```

## 4. 起手方式（H1）

```bash
cd ~/000mycodes/auriga
gh pr list --state open                      # 只读确认 PR #29 是否仍开着
git worktree add /tmp/auriga-wt-h1 -b feature/au-54-cli-baseline feature/au-52-host-integration
cd /tmp/auriga-wt-h1
ln -s ~/000mycodes/auriga/node_modules node_modules      # 或者 npm ci
fnm exec --using 22.23.1 -- npm run typecheck
fnm exec --using 22.23.1 -- npm test
fnm exec --using 22.23.1 -- npm run build
```

H1 的 8 个任务、7 个提交的切分与 9 条验收见排期文档 §5 H1；规格见设计 §8、§12。

## 5. 本机环境坑

- **验证门必须显式 `fnm exec --using 22.23.1`。** fnm 的默认别名是 20.20.2，但 Agent 沙箱 shell 自带
  `node v22.23.2`；直接跑 `node -v` 看到 22.23.2 不代表验证门用的就是 22.23.1。
- fnm 里 20.20.2、22.23.1、22.23.4、24.0.0、24.20.0、24.22.2 都在，H1-7 的三版本矩阵本机可跑。
- **worktree 里的 `node_modules` 软链不会被忽略。** `.gitignore` 写的是 `node_modules/`（带斜杠，只匹配目录），
  git 把软链当文件，会显示成 `?? node_modules`。提交时只 `git add` 明确路径，不要 `git add -A`；
  收尾先 `rm node_modules` 再 `git worktree remove`。
- `--mock` 的 demo 会往 cwd 写 `auriga-demo.txt`，测试一律用临时目录加 `-C`。
- 模拟失败不需要联网：把 `MODEL_HUB_URL` 指向本机死端口即可得到 `reason: "error"`。
- `npm whoami` 的实际报错是 `npm error need auth You need to authorize this machine using npm adduser`
  （不是字面的 401）。发布前要 owner 重新 `npm login`。

## 6. 口径与待确认

- `handoff.md` 原先写「2026-12-06 开工」，与「开工需 owner 明确指令」冲突，已改为按 owner 2026-12-05 的授权开工。
- ADR-0009 现为 `Accepted`（决策人 owner），依据是 owner 说「方案搞好了」。本轮已把「该依据待确认」明确提给 owner，
  owner 仍授权开工，按「已认可」处理。**若 owner 否认**：ADR 改回 `Proposed`，设计 11 改回 `draft`。
- 许可证（AU-61）仍 open，截止 2026-12-12，只挡 H6。

## 7. 未核对

设计 11 §17 已列 8 项未验证项（官方 SDK 在 Node 20 上能否用、`acp-tck` 的草稿 schema、并发 prompt 无成文规则、
`.agents/skills` 约定、Multica 的 ACP 推断、Orca 的 PATH 解析、伪终端里流式与提示符交错、`run_shell` 30 秒超时）。
在此之外：

- **调用方怎么处理 auriga 的退出码**：`~/000mycodes` 下确认没有 `apollo` 与 `agent-ops` 目录（2026-12-05 实测），
  所以 H1-1 改退出码后仍需重新确认上游怎么读。
- **联网方式**：上一会话记录「WebFetch 与本机 curl 都连不上 agentclientprotocol.com，用 `mcp__web_reader__webReader`
  读 `.md`（v1 页面在 `/protocol/v1/`）」，本轮未复核。
- **Orca 名单 45 个 / ACP Registry 当日 46 个**：是 2026-12-05 的快照，两家都变得很快，动手前重新核对版本。
