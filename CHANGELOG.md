# Changelog

本项目的所有值得注意的变更都会记录在此文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

## [未发布]

### 改进

- 「一次性」提醒的表单重构：拆成「定时器」与「时间点」两种触发方式。
  - 定时器：填「几小时 + 几分钟」后提醒，无需算绝对时间。
  - 时间点：日期与时间分开选，日期用日历（不可选过去日期），时间独立选择。
  - 时间点会校验必须是未来，过去的日期/时间会被拒绝。

### 修复

- 一次性/长间隔事项跨天时，列表与「下次约」提示补显示日期（不再只显示时刻）。
- 切换类型不再静默改写「重启后保留」勾选，改为由用户显式控制。
- daily 型时刻标注时区（北京时间）。
- 编辑一次性事项时提示「统一按时间点编辑」。
- 「恢复内置久坐提醒」按钮仅在内置项缺失时显示。
- 文案与样式清理：desc 补「编辑」、去掉冗余 CSS 与非官方 chip tone、时间点/定时器两控件窄屏自动换行。
- World id 由 `reminder` 改为 `bigfish-reminder`，数据目录同步改为 `bigfish-reminder/`，避免与市场上已有 `cortico-world-reminder` 的 id 与数据文件冲突、互相覆盖。
- 图标由 1024×1024（约 1.1 MB）压缩到 512×512（约 350 KB），满足市场 512 KB 上限。

## [1.0.0] - 2026-12-03

首个版本，由 `cortico-world-walk-reminder`（久坐提醒）升级而来。

### 新增

- 通用提醒事项引擎：三种类型 `interval`（间隔）/ `daily`（每天）/ `once`（一次性）。
- 内置久坐提醒（每 40 分钟），首次启动自动注入，可删除、可恢复。
- 统一低频率 ticker 调度，系统休眠唤醒后补触发、不堆积。
- 每条事项可选「重启后保留」（`persist`），保留项落盘到 `dataDir/reminder/reminders.json`。
- 只读工具 `reminder_list`（列出事项）与 `reminder_status`（运行状态）。
- 控制台「运行状态」与「事项管理」两个面板，支持新建、编辑、开关、删除、恢复默认。
- 事件 `reminder.due`：到点唤醒桌宠，正文只给事项与角度，措辞交给模型。
- 中英文双语显示名与描述。

[1.0.0]: https://github.com/BokiYBB/cortico-world-bigfish-reminder/releases/tag/v1.0.0
