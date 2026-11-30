# 豆包BOT

一个对话当 CEO，把活拆给各部门并行干的多会话总控技能。

- 当前版本：V2.6.0
- 形态：一个 Skill（`豆包BOT-v<版本>.zip`），装一次；日常靠 `ego` 命令与项目文件运转
- 触发：豆包BOT、总控台、开公司、开个项目、建部门、改章程、改设置
- 依赖：豆包 CLI（`doubao`）已登录

## 安装

1. 下载 `豆包BOT-v2.5.0.zip`，解压到技能目录（或直接导入技能）。
2. 首次使用按技能提问回答两轮，落盘公司章程。
3. 把 `~/.ego/bin` 加进 PATH，之后直接敲 `ego`。
4. `ego doctor` 必须全绿。

## 校验

```bash
# 哈希
awk '{print $1"  "$3}' SHA256SUMS-2.5.0.txt | sha256sum -c -
# 字节数
while read -r hash size name; do
  [ "$(wc -c < "$name")" -eq "$size" ] || echo "SIZE MISMATCH: $name"
done < SHA256SUMS-2.5.0.txt
```

## 版本历史

| 版本 | 日期 | 摘要 |
|---|---|---|
| 2.6.0 | 2026-11-30 | 更新源切 GitHub Releases；未配置时明确提示 |
| 2.5.0 | 2026-11-30 | 公司化：章程、部门建制、更新渠道、版本自证 |
| 2.4.1 | 2026-11-30 | CEO 只做四件事；越界自检 `audit` |
| 2.4.0 | 2026-11-30 | 真并发、写锁、交付清单、独立验收、故障归因 |
| 2.3.1 | 2026-11-29 | 清场纪律、槽位、只编排 |

## 目录

```
豆包BOT/
├── README.md
└── versions/<版本>/
    ├── 豆包BOT-v<版本>.zip
    ├── 豆包BOT-CHANGELOG-v<版本>.md
    └── SHA256SUMS-<版本>.txt
```

## 更新渠道

`ego update check` 支持 GitHub Releases：`ego config set update.url=https://github.com/<owner>/<repo>`，读 `releases/latest` 的 tag。也保留 123 云盘分享模式：`update.root` 填项目文件夹名，分享根即项目根填 `.`。

## 已知问题

- 更新检查依赖 123 云盘公开分享可读；分享失效时静默降级，不阻塞工作。
- 服务端偶发 `service_unavailable`，判 `unknown` 并留痕，恢复后 `feed` 重投。
