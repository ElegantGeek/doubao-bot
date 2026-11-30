# 配置项与状态机

## 全局 `~/.ego/config.json`

| 键 | 默认 | 说明 |
|---|---|---|
| `root` | `~/EGProjects` | 项目根，`ego new` 默认建在这里 |
| `naming` | `auto` | `auto` 自动起名；`ask` 强制用 `--name` 指定 |
| `confirm` | `acceptance_change, delete_overwrite, external_send, spend` | `ego gate` 的判定清单 |
| `parallel` | `3` | 单项目同时未验收的会话上限 |
| `depth` | `3` | 会话树最大深度 |
| `timeout_min` | `20` | 单次投递超时（分钟），超时记 `unknown` |
| `permission` | `ask_risky` | 透传 `--permission-mode`；无人值守建议 `always_allow` 并配合目录约束 |
| `effort.research` | `low` | 调研类强度 |
| `effort.implement` | `high` | 实现类强度 |
| `effort.verify` | `medium` | 验证类强度 |
| `model.research` / `.implement` / `.verify` | 空 | 空表示不传 `--model`，用账号默认；先 `doubao model list` 再固定 |
| `output` | `json` | 传 `--output-format`；失败可临时改 `text` 复核 |

项目级 `.ego/config.json` 只需写差异，读取时覆盖全局。

## 任务状态机

```
open ──► review ──collect──► done ──close──► closed
  │         │
  │         └─collect(缺项)──► rework ──feed──► review
  └─超时──► unknown ──feed──► review
```

- `review`：有回复、未验收；占用并发名额。
- `done` / `closed`：释放名额。
- `unknown`：超时或结果不可判定，不能当成失败直接重投。

## 文件分工

| 文件 | 谁写 | 内容 |
|---|---|---|
| `AGENTS.md` | `ego new` 生成 | 工作公约，会话自动读取 |
| `PROJECT.md` | 人是主体，会话可补 | 目标、验收、边界、未知项、决策 |
| `board.md` | 会话 + `collect` | 公共事实、产物索引 |
| `sessions.md` | `ego` 自动生成 | 会话清单，禁止手改 |
| `ledger.jsonl` | `ego` | 每次投递/收回的流水 |
| `.ego/replies/` | `ego` | 每轮回复原文，验收依据 |
| `.ego/logs/` | `ego` | 原始 stdout/stderr |
