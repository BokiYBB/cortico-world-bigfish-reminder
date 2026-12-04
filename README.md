# 大肥鱼提醒事项 · cortico-world-bigfish-reminder

给 [Coopanion](https://github.com/Pal-AI-Lab/Coopanion) 桌宠用的提醒事项扩展：可自定义的提醒事项，到点把桌宠叫醒、让它用自己的话提醒你。

> 本项目由 [cortico-world-walk-reminder](https://github.com/BokiYBB/cortico-world-walk-reminder)（久坐提醒）升级而来。久坐提醒现在作为一条**内置预置事项**保留了下来。

## 它能做什么

- **三种提醒类型**：
  - 间隔（`interval`）：每隔 N 分钟提醒一次，比如「每 40 分钟起身活动」。
  - 每天（`daily`）：每天固定时刻提醒一次，比如「每天 21:00 提醒我复盘」。
  - 一次性（`once`）：到某个具体时刻提醒一次，用完即弃，比如「15:30 提醒我开会」。
- **内置久坐提醒**：首次启动自动注入「每 40 分钟起身活动」，可禁用、可删除、可在面板一键恢复。
- **每次提醒换角度、不写逐字稿**：到点只把事项和角度交给桌宠，措辞由它自己组织。
- **重启后保留可选**：每条事项可勾选「重启后保留」（`persist`），保留项落盘到 `dataDir/bigfish-reminder/reminders.json`，重启桌宠后照常触发；不勾选的只在本次会话有效。
- **控制台两个面板**：「运行状态」实时看倒计时与开关；「事项管理」新建、开关、删除、恢复默认。

## 特点

- **不打扰日常聊天**：不注入任何系统提示，平时完全不占用对话，只在到点时推一条提醒。
- **计时是程序级的**：进程内统一 ticker 调度，不依赖模型记性、不依赖闹钟持久化。
- **每轮独立触发**：某次漏说了也不会断链，下一轮照常来。
- **系统休眠唤醒后补触发**：ticker 被挂起再恢复时，到点的事项补触发一次，不会堆积一串。

## 安装

### 方式一：扩展市场一键安装（推荐）

在 Coopanion 控制台 → 扩展 → 扩展市场里搜索「大肥鱼提醒事项」或 `cortico-world-bigfish-reminder`，点安装即可，重启后生效。

> 说明：此方式需等本包正式发布到 npm 并收录进官方索引后可用。

### 方式二：手动安装（开发者 / 尝鲜）

先克隆本仓库，然后在 Coopanion 的扩展目录里用链接方式接入：

```powershell
# 在扩展目录里把本包链接进去
cd <Coopanion 数据目录>\extensions
pnpm add link:<本仓库路径>
```

然后在两处配置里各加一行（重启生效）：

- `data\extensions\package.json` 的 `dependencies`：
  `"cortico-world-bigfish-reminder": "link:../packages/cortico-world-bigfish-reminder"`
- `data\home\companion\config.json` 的 `worlds`：
  `"bigfish-reminder": { "enabled": true }`

## 使用

装好并重启后，扩展自动开始调度，无需任何操作。想确认它在正常工作：

- 让桌宠调用只读工具 `reminder_list` / `reminder_status`，查看事项与运行状态。
- 打开控制台 → World 扩展 → 大肥鱼提醒事项 →「运行状态」或「事项管理」面板。

添加/删除/开关提醒，在「事项管理」面板里做即可。

## 原理简述

- `start(host)` 挂一个低频率 ticker（默认每 1 秒扫一次，精确到秒），`stop()` 清理。
- 每条事项按 `kind` 判定到点：`interval` 看 `lastFiredAt + intervalMs`，`daily` 看当天 `atTime`，`once` 看 `atTime` 绝对时刻。
- 到点推一条 `reminder.due` 内部事件，用 `origin: internal` + `trigger: flush` 的唤醒路径叫醒桌宠（与闹钟相同路径，不受茶室 `wakeTier` 挡位影响）。
- 事件正文只给「事项 + 角度」，措辞由桌宠自己组织，不写逐字稿。
- 勾选「重启后保留」的事项落盘到 `dataDir/bigfish-reminder/reminders.json`，启动时恢复；写入走临时文件 + 重命名，避免写一半损坏。

## 设计要点：为「将来让大肥鱼自己加提醒」预留

增删改的核心逻辑放在 `ReminderWorld` 类里（`addReminder` / `removeReminder` / `updateReminder` / `toggleReminder` / `listReminders`），WebUI 面板只是**入口之一**。当前只给模型暴露只读工具（`reminder_list` / `reminder_status`），未来若要开放「让桌宠自己添加提醒」，只需在 `tools()` 里加一条声明 + 一个 handler，核心逻辑零改动。

## 边界

- 计时精度取决于桌宠进程是否一直运行；`daily` / `once` 型依赖持久化，进程关闭期间会错过（重启后补触发已过点的 `daily`，`once` 则会立即触发）。
- 「重启后保留」默认只对勾选的条目生效；内置久坐项默认保留，但计时起点每次启动重新算（它本来就是「上线后满 40 分钟」的语义）。
- 真正「开口说话」仍是模型行为，程序保证的是准时把事件送到并唤醒，不保证强制出声。

## 许可

[MIT](./LICENSE)
