# ai-studio · 本地 AI 创作智能体

技术栈：Electron + React 19 + Vite（electron-vite）+ TypeScript

## 启动方式

双击 `start.bat`，或在本目录执行：

```bat
npm install
npm run dev
```

## 阶段路线

P0 起窗口 → P1 状态/项目页 → P2 数据安全 → P4 对话通道 → P5-A 策划方案 → P5-B 封面图 → P8 悬浮助手 → P9 便携打包

1.0 不做（归 2.0）：知识库、录制、剪辑台、NSIS 安装包。

### 阶段状态

- P0 已完成：最小可起窗口骨架
- P1 已完成：zustand 状态管理 + zod 校验 + 项目页
- P2 已完成：本地 db 持久化 + 数据安全三条
- P4 已完成：对话通道 chat:start / chat:event / chat:cancel
- P5-A 已完成：策划方案生成（素材解析、10k 截断、结构化输出、落盘与复制、失败分支）；配图属 P5-B，本轮不做
- P5-B 已完成：封面图生成（轮询 180s、落盘 images、失败分支、取消、重试 1 次）。**真接口出图未验证：缺 XQ_API_KEY，验证时用本地假服务器模拟**
- P8 已完成：全局悬浮 AI 助手（可拖动记忆位置、380×520 面板、复用 P4 通道、指令跳转、最近 20 条、取消）。401/超时待真实上游接入后验证
- P9 已完成：electron-builder 打 Windows 便携版（portable），不做 NSIS 安装包；业务数据目录写死 `%APPDATA%\ai-studio`；版本 1.0.0；图标 `build/icon.ico`（含 256×256）已在 `build.win.icon` 引用

### 基线记录

- `p5a-baseline`：P5-A 策划方案基线
- `p5b-baseline`：P5-B 封面图基线（真接口未验，假服务器模拟通过）

## 数据安全

1. **删数据前先备份**：任何清理或批量删除，动手前先把 `db` 目录整体复制成 `db-backup-时间戳`，备份目录在 `db` 同级可见。
2. **只按明确 id 列表删除**：删除只允许传入固定 id 列表走集合过滤；禁止按项目名字前缀匹配，禁止按条件扫描全表。
3. **测试数据固定 id**：测试数据统一用 `TEST-` 开头的固定 id，写死在代码里（见 `src/main/services/db.service.ts` 的 `TEST_PROJECT_IDS`）。
