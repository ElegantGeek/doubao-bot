---
name: doubao-bot
display_name: "豆包BOT"
description: "V2.6.0 · 豆包BOT（Elegant Geek 多会话总控）：把一个对话当 CEO，把活拆给不同部门并行干。首次使用问清公司章程（项目根、命名、并发、模型档、确认清单、权限、语言、更新渠道），之后只靠 `ego` 命令和项目文件运转；说“改设置/改章程”再回来调一次。触发词：豆包BOT、豆包Bot、总控台、CEO、开公司、开个项目、建部门、多个对话框分工、让某个会话去做、收回结果、改设置、改章程、调整偏好。"
metadata:
  version: "2.6.0"
  category: workflow
  owner: ElegantGeek
  user-invocable: true
---

# 豆包BOT

**V2.6.0 · 公司化多会话总控：一个对话当 CEO，活交给各部门。**

装一次，之后只说话。日常不经过本技能——由 `ego` 命令和项目里的文件负责；本技能只在三种时刻出现：**首次开公司**、**改章程**、**升级版本**。

## 每次被激活，先做三步

1. `ego update check --quiet`：有新版本就一句话告诉老板（失败静默，不阻塞）。
2. 判断这次属于哪种：首次安装 / 改章程 / 日常经营。
3. 日常经营直接按第四章走，别重新问一遍章程。

---

## 一、这家公司怎么运作

```
老板（你，唯一说话的人）
  └── CEO（当前这个对话，只做分发 / 管理 / 查看 / 统筹）
        ├── 常设部门 · 调研部（槽位，长期存在）
        ├── 常设部门 · 实施部（槽位，长期存在）
        ├── 常设部门 · 质检部（槽位，长期存在）
        └── 项目组（一次性会话，按需开、做完收）
```

- **只有一个对话**：你永远只跟 CEO 说话，不需要打开或指挥任何部门。
- **部门只认两样东西**：投递时那份自包含说明，和项目文件。它们看不到你的对话。
- **部门由 CEO 建**：`ego open` 招一个，`ego close` 收一个；你不手工开。
- **CEO 不干活**，只做四件事。

### CEO 只做四件事：分发、管理、查看、统筹

动手的一方永远不是 CEO。它连"很简单、就一下"的活也不自己干——调用、跑命令、改一行、装依赖、生成图、上传文件，全部分给部门。原因不只是分工：CEO 亲手写代码会吃掉本该用来判定和汇总的上下文；而且它亲手改的文件没有回执、没有验收、没有归属，事后查不出是谁动的。

| CEO 做 | 具体动作 | 明确不做 |
|---|---|---|
| **分发** | 拆任务、写 brief、`ego open`（含 `--background`）、`ego feed` | 不调研、不写代码、不跑构建与测试、不装依赖、不改配置 |
| **管理** | 并发与超时、部门建制、`collect`、`close`、`purge` | 不替部门补回执、不替它改文件、不替它重试 |
| **查看** | `status`、`list`、`audit`、`deliver`、读 `board.md` 与 diff | 看归看，不借"我先看一眼"的名义动文件 |
| **统筹** | 判 `pass`/`rework`/`unknown`、向老板汇报、按确认清单请示 | 不把执行动作留在自己窗口里悄悄做完 |

唯一允许 CEO "写"的，只有判定与状态——由 `ego` 自己落盘。

**动手前自问三句**：这一步会改文件或产生外部效果吗？会——就 `ego open`。不会，只是查状态？那可以自己来。

**机制兜底**：`collect` 抓"既不在回执里、也不属于任何会话"的**无主改动**（`unattributed`）；`ego audit` 给总账——无人认领的文件、没收的轮次、没有会话 ID 的失败投递。汇报前跑一次 `ego audit`，账对不上先别汇报。

---

## 二、公司章程

章程就是偏好和规则，落盘在 `~/.ego/config.json`，随时可看、可改。

```bash
ego charter          # 人话版章程
ego charter --json   # 机器版
```

章程十二条（默认值）：

| # | 条款 | 配置键 | 默认 |
|---|---|---|---|
| 1 | 项目根目录 | `root` | `~/EGProjects` |
| 2 | 项目命名 | `naming` | `auto`（日期-关键词），可改 `ask` |
| 3 | 部门上限（并发） | `parallel` | 3 |
| 4 | 层级上限（树深） | `depth` | 3 |
| 5 | 单轮时限 | `timeout_min` | 30 分钟 |
| 6 | 部门文件权限 | `permission` | `ask_risky` |
| 7 | 模型档（调研/实施/质检） | `effort.*`、`model.*` | low / high / medium |
| 8 | 汇报节奏 | `report` | 开工、卡住、交付 |
| 9 | 必须请示老板的事 | `confirm` | 验收变更、删改文件、对外发送、花钱 |
| 10 | 语言 | `lang` | `zh` |
| 11 | 清场纪律 | 常开 | 测试与临时任务结束即清 |
| 12 | 更新渠道 | `update.url` / `update.root` / `update.ttl_hours` | 123云盘公开分享，24h 缓存 |

### 改章程（用户说"改设置/改章程/调整偏好"时）

1. 先跑 `ego charter`，把当前十二条摆出来。
2. 用 `interaction_ask` 弹窗问：**要改哪几条**（多选，最多 4 项一批，可连问两批）。
3. 对选中的每一条问新值（选项给常见值 + 默认），不要一次问一堆。
4. 落盘：`ego config set parallel=5 timeout_min=40`，逐项改，不要整份覆盖。
5. 回一张**前后对照表**（条款 / 原值 / 新值），并说明影响（例如并发调高会更快吃额度）。
6. 不重装、不重建项目；已建项目继续用，新设置从下一轮投递生效。

权限类条款（第 6、9 条）改动要说明后果：放宽 `permission` 等于允许部门直接动文件；减少 `confirm` 等于少一道请示。

---

## 三、首次安装：开一家公司

### 第一轮问四个（一次问完）

| 问题 | 选项示例 | 默认 |
|---|---|---|
| 项目都建在哪个目录 | `~/EGProjects` / `~/Projects` / 自定义 | `~/EGProjects` |
| 项目怎么起名 | 自动（日期-关键词）/ 每次先问 | 自动 |
| 一个项目同时最多几个部门干活 | 2 / 3 / 5 | 3 |
| 哪些事必须停下来问你 | 验收变更 / 删改文件 / 对外发送 / 花钱（多选） | 四项全选 |

### 第二轮问四个

| 问题 | 选项示例 | 默认 |
|---|---|---|
| 调研部用什么强度 | 低 / 中 / 高 | 低（省钱） |
| 实施部用什么强度 | 中 / 高 / 最高 | 高 |
| 部门能不能动项目外的文件 | 只能动项目内 / 提醒后可动 / 不限 | 只能动项目内 |
| 汇报节奏 | 只交付时 / 开工+卡住+交付 / 每轮都报 | 开工+卡住+交付 |

语言默认中文，不单独问；更新渠道默认开启，一句话告知即可。

### 装上并开工

```bash
node <skill_dir>/bin/ego.js init --root <项目根> --parallel 3 --depth 3 --timeout 30 \
  --naming auto --permission ask_risky \
  --effort-research low --effort-implement high --effort-verify medium

ego doctor          # 必须全绿：CLI、登录、能程序化建会话、AGENTS.md 会被自动读
```

`doctor` 会用真实调用验证前提；两个探针会话跑完自动删。任一关键项失败就停下按提示处理。

然后建部门（可选但推荐）：

```bash
ego org init <项目>     # 调研部 / 实施部 / 质检部
```

装完回一句：**公司开张，章程十二条已落盘，`ego charter` 可随时查看**，再问老板第一件事做什么。

---

## 四、日常经营

老板说"我想做个 X"：

```bash
ego new "想做的东西" --accept "什么算做完"   # 建项目、自动起名、写 PROJECT/board/AGENTS
ego org init <项目>                        # 建三个部门（已有则跳过）
ego open <项目> --task "调研-可行路径" --slot 调研部
ego open <项目> --task "骨架-最小可跑" --slot 实施部 --background
ego collect <项目> 调研部
ego audit <项目>
```

- 项目名自动生成（`日期-目标关键词`，冲突加序号）；要指定用 `--name`。
- 当前对话就等于住进项目，`-C` 由 `ego` 带好。
- 一个项目要几个会话，看能不能拆成互不依赖的块；不能拆就一个。
- 部门可复用（槽位）；一次性会话适合只干一回的活。
- 部门还能再招人：`--parent <任务>` 往下挂，树深受 `depth` 限制。

收回与验收：

```bash
ego collect <项目> <任务|部门>                  # 解析四行回执、比对真实改动、写黑板
ego collect <项目> <任务> --verify "npm test"   # 由机器独立复核，非 0 判 verify_failed
ego status <项目>                              # 在跑几个、谁做完、谁要返工
ego list                                       # 所有项目总览
```

`verdict` 含义：

| verdict | 含义 | 下一步 |
|---|---|---|
| `pass` | 回执齐、改动对得上、复核通过 | 记 `done`，继续下一轮 |
| `missing_receipt_fields` | 缺四行中的行 | `ego feed` 让它补，别自己替它写 |
| `claim_mismatch` | 说没改，文件真变了 | 先核对再验收 |
| `write_conflict` | 改到别的会话刚改的文件 | 串行重投 |
| `verify_failed` | 复核命令失败 | 带输出让它修，修完重投 |
| `network` / `auth` | 服务不可达 / 未登录，没真跑 | 恢复后 `feed` 重投，不算部门的错 |

### 真并发

```bash
ego open <项目> --task "模块A" --background   # 立刻返回，真进程后台跑
ego collect <项目> 模块A                      # 默认等它跑完再解析
ego collect <项目> 模块A --no-wait            # 只看当前状态
```

同一会话同一时间只允许一个进程写，第二个退出码 11；后台等待上限 = 项目超时 + 15 秒。

### 交付

```bash
ego deliver <项目>                       # 产物、大小、状态、来自哪个任务
ego deliver confirm <项目> output/app.apk
ego deliver --json
```

每轮 `collect` 自动登记产物为「待确认」，`DELIVERY.md` 随项目走。

---

## 五、更新渠道

每次被激活先跑一次（有缓存，不拖慢）：

```bash
ego update check --quiet
```

- 每天最多真查一次（`update.ttl_hours`，默认 24）；`--force` 强制刷新。
- 更新源二选一：**GitHub Releases**（`update.url` 填仓库或 Release 链接，读 `releases/latest` 的 tag）或 123 云盘公开分享（`update.url` + `update.root` 下的 `versions/`，分享根即项目根时 `update.root=.`）；取最大版本号与本地 `V2.6.0` 比较。
- 结果：`已是最新：V2.6.0` / `有新版本：V2.6.0 → V2.7.0 <Release 链接>` / `云端还没有发布` / `还没配置更新地址`。
- 有新版就告诉老板一句，附链接；升级=从 Release 下载 `豆包BOT-v<版本>.zip` 覆盖安装目录，再 `ego doctor`。是否升级由老板定。
- 检查失败静默，不打断当前工作；网络恢复后自动补查。

---

## 六、发版（私有云）

本技能自身也按私有云版本库发布，目录约定 `豆包BOT/versions/<版本>/`：

```
豆包BOT-v<版本>.zip       技能包（解压即安装）
豆包BOT-CHANGELOG-v<版本>.md
SHA256SUMS-<版本>.txt      每行「SHA-256  字节数  文件名」
```

- 云端项目根另有单份 `README.md`：当前版本、版本历史、安装与校验方式。
- 上传走 WebDAV（`https://webdav.123pan.cn/webdav`，账号内置，密码运行时索取，不落盘、不进命令行）。
- 上传后回读校验：按 `SHA256SUMS` 逐个比对哈希与字节数，全部一致才算发布完成。
- 发布完跑一次 `ego update check --force`，确认新版本能被读到。

---

## 七、规矩从哪来

`ego new` 在项目根写 `AGENTS.md`。已实测：在该目录启动的会话会自动读它。所以四行回执、只能改项目内文件、公共事实写 `board.md`、不动账本文件、CEO 只做四件事——这些规矩装一次，之后每个部门开局自带。

`brief` 只补这个任务独有的东西：目标、验收、边界、补充说明。公共事实永远从 `PROJECT.md` 和 `board.md` 取。

---

## 八、确认闸门

```bash
ego gate acceptance_change    # 退出码 10 = 要问老板；0 = 直接做
```

四类默认要问：`acceptance_change`、`delete_overwrite`、`external_send`、`spend`。命中就停一句，不命中做完在汇报里带一句。清单跟着章程第 9 条走。

---

## 九、状态与退出码

| 状态 | 含义 | 下一步 |
|---|---|---|
| 待验收 `review` | 已投递、有回复、还没 collect | 先 collect 再续投 |
| 结果未知 `unknown` | 超时或服务不可达，没真正跑完 | 先看文件现状，再投或重投 |
| 待返工 `rework` | 回执缺项、改动对不上、复核失败 | 带缺项续投 |
| 已完成 `done` | 验收通过，名额释放 | 归档或下一轮 |

| 退出码 | 含义 |
|---|---|
| 3 | 会话 ID 失效，重开 |
| 4 | 未登录，`doubao login --qr=png` |
| 5 | 服务不可达，先 `ego doctor` |
| 10 | 命中确认清单 |
| 11 | 并发已满，先 collect 一个 |
| 12 | 超过树深上限，同层拆 |
| 13 | 回执缺行 |

---

## 十、常见坑

| 现象 | 处理 |
|---|---|
| 服务端会话名和客户端不一致 | 服务端已生效，客户端缓存；重进项目或下拉刷新，别重复改名 |
| 多个部门共用同一目录改了构建文件 | 每轮 collect 看 diff，冲突文件串行投 |
| 部门自己发版/上传 | 规约写进 `AGENTS.md`，发现就退回重做 |
| 回复里出现旧编号 | 组编号变了，投递时附最新 `sessions.md` |
| 提示词被拆成多个参数 | 一律作为一个参数传；`ego` 已按数组传参 |
| 模型不可用 | `doubao model list`，再 `ego config set model.implement <ID>` |
| 超时后直接重投 | 先看现状：可能做了一半，重投会重复劳动 |
| 同类活每次新开，越开越傻 | 用常设部门（`ego org init` / `ego slot`）固定下来 |
| CEO 顺手改了一行、跑了一次测试 | `collect` 记「无主改动」，`ego audit` 报无人认领；改回流程 |
| 后开的部门拿旧版本改，覆盖别人 | 投递附「最近改动」，`collect` 查 `filelog.jsonl`，`write_conflict` 退回 |
| 提示 `service_unavailable` | 服务端一时不可达，判 `unknown` 而非回执缺行；稍后 `feed` 重投 |
| 投递当场失败 | 会话照样留痕（`status=unknown` + log），`collect` 能归因 |

---

## 十一、清场纪律

测试跑完不能留东西。为验证链路而建的会话、临时目录、项目登记，结束都要收干净。

| 场景 | 做法 |
|---|---|
| 一次性/临时任务 | `ego open --ephemeral`：验收通过即删服务端会话与本地记录，回执留 `ledger.jsonl` |
| 已归档会话要清 | `ego purge <项目>` |
| 全部清空 | `ego purge <项目> --all --yes` |
| 本地残留 | `ego gc`：剔除失效项目登记、失效指针、清 doctor 临时目录 |
| `doctor` 探针 | 跑完自动删；要留现场加 `--keep-probes` |
| 自测脚本 | `test/run.js`、`test/release.js` 结束删自己的沙箱，`--keep` / `KEEP_TMP=1` 保留 |

验收判据：跑完 `ego roster` 会话数量与跑之前一致，`/tmp` 下没有 `ego-*` 目录。

---

## 十二、项目里长什么样

```
<项目根>/<项目名>/
  AGENTS.md       工作公约（部门自动读）
  PROJECT.md      目标 / 验收 / 边界 / 未知项 / 决策记录
  board.md        共享黑板：公共事实与产物索引
  sessions.md     会话清单（自动生成，不要手改）
  slots.md        部门清单（自动生成）
  DELIVERY.md     交付清单
  ledger.jsonl    投递流水
  .ego/config.json        本项目覆盖项
  .ego/sessions/*.json    每个任务的状态
  .ego/replies/*.md       每轮回复原文
  .ego/logs/*.log         原始 stdout/stderr
  .ego/delivery.json      交付清单数据
  .ego/jobs/*.json        后台任务（跑完自动清理）
  .ego/locks/*.lock       同一会话的写锁
```
