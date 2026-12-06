# RedisViewer

跨平台 Redis 可视化管理客户端（Windows / macOS / Linux）。基于《RedisViewer-技术方案.md》v1.0 生成。

**技术栈**：Vue3 + TypeScript + Naive UI + Electron-Vite + ioredis + CodeMirror + electron-store

> 本项目只做「连接 + 管理」，不负责 Redis 服务的下载、安装与启动。

## 功能（一期 MVP）

- **连接管理**：新增 / 编辑 / 删除连接（名称、Host、Port、密码、DB、TLS、备注、SSH 隧道），连接测试返回服务端版本，本地持久化（electron-store），重启不丢
- **Key 浏览器**：左侧按 DB 分组的 Key 树（`:` 前缀分层 + 类型图标），基于 `SCAN` 的模糊搜索（禁止 `KEYS`），右键菜单支持复制名称 / 修改 TTL / 删除 / 刷新
- **值编辑器**：String（CodeMirror，JSON 高亮 / 格式化 / 压缩，大值截断预览）、Hash / List / Set / ZSet（NDataTable 虚拟滚动 + 分页懒加载 + 增删改），TTL 查看与修改
- **命令控制台**：原生命令执行 + redis-cli 风格回显，历史记录（↑/↓ 切换），危险命令（FLUSHALL / FLUSHDB 等）二次确认，按服务端版本提示不支持的命令
- **主题**：深色 / 浅色切换（n-config-provider 统一控制）
- **无边框标题栏 + 系统托盘**：顶栏可拖动/双击最大化；右上角「关闭」隐藏到系统托盘驻留后台（首次会气泡提示），左键点托盘恢复窗口，右键托盘菜单提供「显示主窗口 / 关于 / 退出」，**只有托盘「退出」才真正结束进程**

## 快速开始

```bash
pnpm install       # Node >= 18
pnpm run dev       # 开发模式（Vite 热更新）
```

可选：开启 SSH 隧道支持（原生模块，按需安装）

```bash
pnpm add ssh2
```

## 常用脚本

| 命令 | 说明 |
|---|---|
| `pnpm run dev` | 开发模式 |
| `pnpm run typecheck` | 主进程 + 渲染进程 TS 检查 |
| `pnpm run icons` | 由 `src/assets/logo.svg` 重新生成 `build/` 下全平台图标 |
| `pnpm run build:win` | 打 Windows 包（NSIS 向导式安装包 + 便携版），产物在 `release/` |
| `pnpm run build:win:msi` | 单独打 MSI 包（WiX 偶发清理卡锁，故独立成命令） |
| `pnpm run build:mac` | 打 macOS 包（dmg） |
| `pnpm run build:linux` | 打 Linux 包（AppImage / deb / rpm） |

打包提示：跨平台打 Linux 包建议在 Linux 本机或 CI 上构建；ssh2 等原生模块需分平台构建；Mac 正式发布需签名公证。

## Logo 与图标

- 设计源文件：`src/assets/logo.svg`（红色圆角底 + 数据库圆柱 + 放大镜，顶栏同款）；
- `pnpm run icons`（依赖 devDependency `sharp`）生成：
  - `build/icon.png`（1024 主图标，同时用于开发态窗口图标）
  - `build/icon.ico`（Windows，16/32/48/64/256）
  - `build/icon.icns`（macOS，32~1024）
  - `build/icons/NxN.png`（Linux 目录约定）
- 改 logo 后重跑 `pnpm run icons` 再打包即可。

### 自动更新（托盘「检查更新」）

基于 electron-updater，更新源在**构建期**确定，无需（也不允许）用户配置：

1. 开发者发布前把 `electron-builder.config.js` 的 `publish.url` 改为真实更新服务器（generic 静态目录）
2. 每次 `pnpm run build:win` 会产出 `latest.yml` + 安装包，把 `RedisViewer Setup x.y.z.exe`、`.blockmap`、`latest.yml` 上传到该目录
3. 打包后的应用内置 `app-update.yml`（由 publish 配置生成），用户点托盘「检查更新」即可比对版本、下载（带进度条）并重启安装
4. 开发模式下检查更新会提示不可用（无 app-update.yml），属预期行为

说明：自动更新仅对 **NSIS 安装包** 形态生效（便携版 / MSI 请手动下载覆盖）。

### 本机打包环境备注（Windows）

1. **网络**：Electron 与 electron-builder 二进制默认从 GitHub 下载，国内网络易超时。用镜像：
   ```bash
   ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
   ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/ \
   pnpm run build:win
   ```
2. **winCodeSign 符号链接坑**：非管理员运行时，解压 `winCodeSign-2.6.0.7z` 会因包内 macOS 符号链接报「客户端没有所需的特权」而失败。本机已通过预置缓存解决（`%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\winCodeSign-2.6.0`，解压时排除了 darwin 目录）。换机器遇到同样报错时，用项目内 7za 排除 darwin 手动解压一次即可。

## 目录结构

```
redis-viewer/
├── electron/
│   ├── main/
│   │   ├── index.ts      # 主进程入口、IPC 注册、内存打点、闲置连接回收
│   │   ├── redis.ts      # 连接池管理、SCAN、读写、命令执行、版本获取
│   │   ├── store.ts      # electron-store 连接配置持久化
│   │   └── ssh.ts        # SSH 隧道（可选依赖 ssh2，未装则友好报错）
│   └── preload/
│       └── index.ts      # contextBridge 白名单 API
├── shared/
│   ├── ipc-types.ts      # 跨进程共享类型 + IPC 通道契约
│   └── commands.ts       # 命令解析 / 危险命令表 / 版本兼容表
├── src/
│   ├── components/
│   │   ├── KeyTree.vue          # 左侧 Key 树（SCAN 分页 + 前缀分层）
│   │   ├── ValueEditor.vue      # 多类型值编辑器
│   │   ├── CommandConsole.vue   # 命令控制台
│   │   ├── ConnectionForm.vue   # 连接表单弹窗
│   │   └── icons.ts             # 内联 SVG 图标
│   ├── views/MainView.vue       # 主视图（连接管理 + 布局编排）
│   ├── composables/useTheme.ts  # 主题单例
│   ├── utils/                   # IPC 解包 / 回显格式化 / glob 转义 / CM6 redis 语法
│   ├── App.vue / main.ts / index.html / env.d.ts / assets/styles.css
├── electron.vite.config.ts      # renderer root = src，Naive UI 自动按需导入
├── electron-builder.config.js   # 三平台打包配置
└── tsconfig.{json,node,web}.json
```

## 安全设计要点

- 渲染进程不持有任何 Redis 连接，全部请求经 IPC 走主进程；
- `contextIsolation: true` + `sandbox: true` + `nodeIntegration: false`，preload 只暴露白名单方法；
- 遍历 Key 一律 `SCAN`，严禁 `KEYS`；
- 连接实例统一管理：切换即释放、退出全量释放、闲置 30 分钟自动回收；
- 控制台拦截 `SUBSCRIBE / MONITOR` 等占用连接的命令，`FLUSHALL / FLUSHDB / SHUTDOWN` 等破坏性命令需二次确认。

## 内存优化落地

- Key 列表 / 表格全部走虚拟滚动（NDataTable 显式 `row-height` + `flex-height`）；
- String 预览上限 512 KB（超限只读预览），Hash / Set / ZSet / List 每页 100 条懒加载；
- CodeMirror 单实例复用，切换 Key 只更新内容，面板关闭即销毁；
- 主进程每 5 分钟 `process.memoryUsage()` 打点输出到控制台；
- electron-store 只存连接配置与主题，不存业务数据。

## 与技术方案的少量差异（实现取舍）

1. **`@codemirror/lang-redis` 不存在**（官方无此包）：用 `StreamLanguage` 自实现极简 Redis 命令高亮（`src/utils/redis-lang.ts`），零额外依赖；
2. **IPC 增加统一返回包装 `IpcResult<T>`**：所有 `ipcMain.handle` 失败时返回 `{ ok:false, error }`，渲染进程用 `unwrap()` 解包，避免裸异常跨进程传播；
3. **新增 3 个辅助通道**：`prefs:getTheme` / `prefs:setTheme`（主题同步到 electron-store）、`app:writeText`（剪贴板，走主进程保证 file:// 下可用）；
4. **ssh2 保持可选**：`electron/main/ssh.ts` 通过 `require` 动态探测，未安装时给出安装指引，基础功能不受影响；
5. **图标**：打包配置中的 icon 字段注释保留，放入 `build/icon.*` 后取消注释即可。

## 后续规划

二期：集群 / 哨兵、批量删除、导出、Pub/Sub 面板；三期：Info 监控、慢查询、导入导出、自动更新。详见技术方案文档第四节。
