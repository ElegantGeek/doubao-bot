# 豆包BOT 2.6.0

更新源切到 GitHub Releases。

## Added

- 更新检查支持 GitHub Releases：读 `releases/latest` 的 tag 判版本，不需要 API token，不受 API 限流。
- `update.url` 为空时明确提示「还没配置更新地址」，不再假装查过。

## 2.5.0

公司化版本：一个对话当 CEO，活交给部门。

## Added

- 公司章程十二条（`ego charter`）：项目根、命名、并发、树深、时限、权限、模型档、汇报节奏、确认清单、语言、清场、更新渠道。
- 部门建制（`ego org init`）：调研部 / 实施部 / 质检部 三个常设槽位，可重入。
- 更新渠道（`ego update check`）：读 123 云盘公开分享，比对 `豆包BOT/versions/` 最大版本，24 小时缓存，`--quiet` 供激活时静默检查。
- 版本自证（`ego version`）：输出名称与版本号。
- 首次安装改为两轮弹窗问答（每轮四项），装完即落章程。
- 改章程流程：`ego charter` 摆现状 → 弹窗选条目 → 逐项问 → `config set` → 前后对照。

## Changed

- 全体文档改为公司建制说法：老板 / CEO / 部门；项目 `AGENTS.md` 与本技能正文同口径。
- 技能描述前置版本号（`V2.5.0 · ...`），平台卡片可直接确认版本。

## Fixed

- `charter` 兼容 `confirm` 被写成字符串的旧配置，不再崩。
- `gc` 顺带清理指向已删项目的 `current.json`，避免后续命令找不到项目。

## 沿用（2.4.x）

- 真并发后台投递与跨进程写锁；`collect` 默认等待收敛。
- 独立验收 `collect --verify`；失败判 `verify_failed`。
- 交付清单 `ego deliver`；`DELIVERY.md` 随项目。
- 越界自检 `ego audit`：无人认领文件、未收轮次、失败投递。
- 服务不可达 / 未登录单独归因（`network` / `auth`），不再误判回执缺行；投递失败留痕。
- 清场纪律：`--ephemeral`、`purge`、`gc`、doctor 探针自删、测试脚本自清。
