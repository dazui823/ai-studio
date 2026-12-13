# ai-studio · 本地 AI 创作智能体

技术栈：Electron + React 19 + Vite（electron-vite）+ TypeScript

## 启动方式

双击 `start.bat`，或在本目录执行：

```bat
npm install
npm run dev
```

## 阶段路线

P0 起窗口 → P1 状态/项目页 → P2 数据安全 → P4 对话通道 → P5-A 策划方案 → P5-B 封面图 → P8 悬浮助手 → P9 便携打包 → 完善①~⑬ → 2.0 交付工程化

2.0 待做：知识库。录制、剪辑台已完成；代码签名暂挂起（见下节）；自动更新 N3 已完成。

### 阶段状态

- P0 已完成：最小可起窗口骨架
- P1 已完成：zustand 状态管理 + zod 校验 + 项目页
- P2 已完成：本地 db 持久化 + 数据安全三条
- P4 已完成：对话通道 chat:start / chat:event / chat:cancel
- P5-A 已完成：策划方案生成（素材解析、10k 截断、结构化输出、落盘与复制、失败分支）；配图属 P5-B，本轮不做
- P5-B 已完成：封面图生成（落盘 images、失败分支、取消、重试 1 次）；真接口出图已在完善②接硅基流动同步绘图并实测通过
- P8 已完成：全局悬浮 AI 助手（可拖动记忆位置、380×520 面板、复用 P4 通道、指令跳转、最近 20 条、取消）。401/超时待真实上游接入后验证
- P9 已完成：electron-builder 打 Windows 便携版（portable）；业务数据目录写死 `%APPDATA%\ai-studio`；版本 1.0.0；图标 `build/icon.ico`（含 256×256）已在 `build.win.icon` 引用。NSIS 安装包在 2.0-N1 补上

### 完善阶段（1.0 增强）

- ① `f70366c`：接入对话大模型（硅基流动 OpenAI 兼容 SSE，多轮上下文只带最近 20 条、复用 apiKey，401/网络/超时/取消分支，无 key 本地回声兜底）
- ② `8ea8f40`：出图改接硅基流动同步绘图接口（Bearer 鉴权、上游/网络/超时/取消/重试 1 次、mock 兜底；真接口已实测出图）
- ③ `eb7be86`：对话历史落盘 `db/chat.json`，启动按记录恢复多轮上下文
- ④ `980f53f` + `5b450d9`：对话按项目隔离（会话/历史/落盘按 projectId，全局对话、项目详情、悬浮球跟随当前项目；策划草稿随项目切换清空）
- ⑤ `a796565`：图片素材库，汇总各项目已生成封面图，按项目分组展示提示词/模型/时间
- ⑥ `405e49e`：密钥用 safeStorage 异步加密落盘，读回解密，兼容老明文与加密不可用退化
- ⑦ `e74f0f8`：React 错误边界兜底不白屏；主进程应用日志按天落盘，未捕获异常与未处理拒绝留痕
- ⑧ 统一重打包：把以上改动打进 win portable x64 便携包，替换 release 旧包
- ⑨ `14a3876`：应用日志按天写、保留 30 天，启动时清理过期旧日志
- ⑩ `f768d64`：工作台首页概览（统计卡 + 快捷入口 + 最近项目/封面图，默认落地工作台）
- ⑪ `df037e1`：素材库按项目归档策划方案 / 对话记录 / 封面图（只读汇总）
- ⑫ `c6ad4e9`：错误分支补漏（对话补 402 余额分支、断网中文兜底；出图断网文案中文化）
- ⑬ `9cf30dd`：修方案钩子前缀重复（渲染/复制层去掉重复前缀，不动数据源）

### 2.0 阶段（交付工程化）

- N1 `97809a3`：NSIS 安装包（非一键向导、可选安装目录、桌面/开始菜单快捷方式、卸载入口；portable 免安装版保留）
- N2 代码签名：**暂挂起**，见下节
- N3 `3a99dc0` + `d949761`：接入 electron-updater 自动更新（手动检查/下载、退出时安装；事件推渲染进程；设置页「关于 / 更新」区；GitHub publish 源 `dazui823/ai-studio`）。一键发版：`npm run pack:publish`（打 NSIS 并上传 Release，读环境变量 `GH_TOKEN` 鉴权，令牌不入库）。已端到端实测：1.0.1 检查更新 → 下载 1.0.2 → 重启覆盖安装 → 版本变 1.0.2，本地配置/历史/封面图保留

### 2.0 阶段二（内容生产链路：录制 → 剪辑台）

- R1 `5858040`：屏幕录制落盘与回放（`record.service`、`media://` 特权协议、手写 Range 支持、录制页源选择/列表/系统打开/删除）
- R2 `b2f3580`：麦克风混音（默认不录，选源后用 `AudioContext` + `MediaStreamDestination` 把麦克风混成一条音轨挂到录像上；打不开时降级无声并提示）
- R3-1 `b91fc82`：剪辑台单段裁剪。ffmpeg `-ss` + `-t` + `-c copy` 无损裁剪（起点对齐关键帧，可能偏几十毫秒）；保存录制时自动 remux 补时长元数据（MediaRecorder 产物 `Duration: N/A`，不补进度条拖不动）；修复 `media://` 协议解析（`media:///record/a.webm` 会被规范成 host=record，需 `host + pathname` 拼接）
- R3-2 `59fc5a1`：多段拼接。勾选顺序即拼接顺序；参数一致走 `-c copy`（秒级无损），分辨率或音轨情况不一致时先统一转码成 1080p/30fps 再拼

### 2.0 阶段三（知识库智能增强）

- B1 `049b5ab`：知识库导入与切片。txt/md/log/csv/json 等文本文件按段落切块，本地打分检索（关键词命中 + 词频），知识库页支持查看切片、删除文档
- B2-1 `1b21112`：对话接知识库。`chat.service` 在发问前检索 top 3 切片（总长 ≤1800 字），以 system 消息注入上下文，并约定「无关就忽略、不许编造」；不命中则不注入
- B2-2 `5288bd8`：PDF / DOCX 导入。主进程用 `pdf-parse@2.4.5`（新 API：`new PDFParse({data})` → `getText()`）和 `mammoth@1.13.1` 抽正文，前端二进制走 `arrayBuffer()` 上传（限 20MB）。**只支持有文字层的文件**，扫描版 PDF 会明确提示「抽不到文字，需要 OCR，暂不支持」
- 设置页（`16b7f97`，计划外新增）：新增「拉取可用模型列表」，对话 / 视觉 / 出图三处改为可输入的下拉候选；出图模型从只读改为可编辑保存

### 对话增强（1.2.2）

- 对话可挂文件：txt / md / csv / json / log / pdf / docx，正文随消息发给模型（单条最多 3 个，单文件 20MB，超 12000 字截断）
- 助手回答走 Markdown 渲染（`react-markdown` + `remark-gfm`），标题、列表、表格、代码块正常显示
- 消息操作：复制、重答（仅最后一轮）、导出为 Markdown、追问引用、收藏（顶部可筛选「只看收藏」）

### 版本记录

- 1.1.0：阶段二整体（录制 → 剪辑台），安装包 147.2MB
- 1.2.0：阶段三整体（知识库 + 对话检索 + PDF/DOCX 导入 + 模型选择），安装包 166.3MB（+19MB 来自 pdf-parse / mammoth）
- 1.2.1：**作废**。打包时跳过了 `npm run build`，`out/renderer` 还是旧产物，装进去是 1.1.0 时代的前端界面
- 1.2.2：补完整构建后重发，安装包 166.9MB，含上面「对话增强」全部内容

### 发版注意（踩过的坑）

1. **必须先 `npm run build`**。开发模式下前端由 dev server 提供，`out/renderer` 不会更新；直接跑 electron-builder 会把旧前端打进包。用 `npm run pack:publish` 最稳（它自带 build）。
2. `electron-builder --publish always` 在本机网络下经常上传中断，失败后 Release 里可能只有 blockmap。手工补传时用 .NET `HttpClient` 流式上传（本机没有 `curl.exe`）。
3. 手工补传后要自己生成 `latest.yml`（sha512 用 `Get-FileHash -Algorithm SHA512` 转 Base64，size 用字节数），否则自动更新读不到新版本。
4. 打包前先杀掉 `release\win-unpacked` 下的进程，否则 EBUSY。

## ffmpeg（剪辑功能依赖）

剪辑台依赖 ffmpeg。二进制体积 105MB，**不进仓库**（GitHub 单文件上限 100MB），已写入 `.gitignore` 的 `resources/ffmpeg/`。

**放哪：**

```
resources/ffmpeg/ffmpeg.exe
```

开发期读 `process.cwd()/resources/ffmpeg/ffmpeg.exe`；打包后由 `build.extraResources` 复制到 `resources/ffmpeg/`，运行时读 `process.resourcesPath/ffmpeg/ffmpeg.exe`。

**怎么拿：**

1. 打开 https://www.gyan.dev/ffmpeg/builds/ ，下载 `ffmpeg-release-essentials.zip`
2. 解压，把里面 `bin/ffmpeg.exe` 拷到 `resources/ffmpeg/ffmpeg.exe`
3. 验证：`resources\ffmpeg\ffmpeg.exe -version`，能打印版本号即可

没有 ffmpeg 时程序不会崩：录制正常，剪辑/拼接报「没找到 ffmpeg」，修复时长按钮也给同样提示。

### 基线记录

- `p5a-baseline`：P5-A 策划方案基线
- `p5b-baseline`：P5-B 封面图基线（真接口未验，假服务器模拟通过）

## 代码签名（暂挂起）

- **现状**：本机无代码签名证书（`.pfx` / `.p12`），打包日志为 `signing is skipped`。自用不受影响；分发给他人首次运行可能弹 SmartScreen「未知发布者」提示，点「仍要运行」即可。
- **证书到位后接入**：证书与密码不写进 `package.json`，改走环境变量，重新 `npm run pack` 时 electron-builder 自动读取签名：
  - `CSC_LINK`：代码签名证书路径（`.pfx` / `.p12`）或证书 base64
  - `CSC_KEY_PASSWORD`：证书密码
- **验签**：右键 exe → 属性 →「数字签名」标签；或 PowerShell 执行 `Get-AuthenticodeSignature <exe 路径>`，`Status` 为 `Valid` 即签名有效。

## 数据安全

1. **删数据前先备份**：任何清理或批量删除，动手前先把 `db` 目录整体复制成 `db-backup-时间戳`，备份目录在 `db` 同级可见。
2. **只按明确 id 列表删除**：删除只允许传入固定 id 列表走集合过滤；禁止按项目名字前缀匹配，禁止按条件扫描全表。
3. **测试数据固定 id**：测试数据统一用 `TEST-` 开头的固定 id，写死在代码里（见 `src/main/services/db.service.ts` 的 `TEST_PROJECT_IDS`）。
