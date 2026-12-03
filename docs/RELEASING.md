# 发布手册

本文件记录发布 `cortico-world-bigfish-reminder` 新版本的完整步骤。按顺序执行，每步都有检查方法。

## 前置条件

- 已安装 Node.js 22+ 和 pnpm（`npm install -g pnpm`）。
- 已登录 npm（`npm login`）。
- 代码改动已完成并通过测试。

## 发布步骤

### 1. 改版本号

修改 `package.json` 里的 `version`，遵循[语义化版本](https://semver.org/lang/zh-CN/)：

- 修 bug → 最后一位 +1（如 `1.0.0` → `1.0.1`）
- 加功能 → 中间位 +1（如 `1.0.0` → `1.1.0`）
- 不兼容改动 → 第一位 +1（如 `1.0.0` → `2.0.0`）

### 2. 更新 CHANGELOG

在 `CHANGELOG.md` 顶部加一节新版本记录，格式沿用已有条目：

```markdown
## [新版本号] - 发布日期

### 新增 / 变更 / 修复

- 逐条列出这个版本改了什么
```

### 3. 跑测试

```bash
npm test
```

**检查**：输出「失败 0 项」。有失败先修，不要发布。

### 4. 发布到 npm

```bash
npm publish
```

**检查**：命令成功退出，且 `https://registry.npmjs.org/cortico-world-bigfish-reminder` 能查到新版本号。

> 首次发布如果提示包名被占用，说明名字已被别人注册，需要换名或联系官方。

### 5. 让市场收录（进官方索引）

发布到 npm 后，市场不会立刻收录，需要在官方索引仓开一个同步 issue：

```bash
gh issue create -R Pal-AI-Lab/cortico-extensions \
  --title "[sync] cortico-world-bigfish-reminder" \
  --body ""
```

**检查**：issue 被 Action 自动回帖并关闭，说明包已进入扫描名单，稍后在 Coopanion 扩展市场里就能搜到。

## 首次发布额外事项

首次发布（`1.0.0`）还需确认：

- [ ] `LICENSE`、`README.md`、`CHANGELOG.md`、`describe.json`、`assets/icon.png` 都在包内。
- [ ] `package.json` 里 `license`、`author`、`keywords`、`cortico` 块各字段齐全。
- [ ] 已通过官方 `check:extension` 校验（需在 Coopanion 源码仓库内运行，见官方文档）。
