# RedisViewer 技术方案文档

> **技术栈**：Vue3 + TypeScript + Naive UI + Electron-Vite + ioredis
> **支持平台**：macOS / Windows / Linux（AppImage / deb / rpm）
> **定位**：跨平台 Redis 可视化管理客户端，仅作为连接工具使用，不负责下载、安装、启动 Redis 服务；遵循 Electron 安全规范，渲染进程不直连 Redis。

---

## 一、项目概述

RedisViewer 是一款面向开发者的跨平台 Redis 可视化管理工具，提供连接管理、Key 浏览、多类型值编辑、原生命令控制台等核心能力。目标是做成一个界面清爽、启动快、内存占用可控、功能稳定的桌面级 Redis 客户端。

设计原则：

1. **职责单一**：只做「连接 + 管理」，不碰 Redis 服务的安装部署；
2. **安全隔离**：渲染进程不持有任何 Redis 连接与 Node 原生能力；
3. **性能优先**：大 Key 场景必须能稳定使用，不允许一次性全量渲染；
4. **跨平台一致**：三端功能对齐，打包流程统一。

---

## 二、技术选型说明

| 模块 | 选型 | 说明 |
|---|---|---|
| 前端框架 | Vue3 + `<script setup lang="ts">` | 简洁、开发效率高，TS 支持稳定，适合工具类界面 |
| UI 组件库 | Naive UI | 原生 Vue3 + TS 编写，`NTree`、`NDataTable` 能力强，内置虚拟滚动，深色主题原生友好，样式干净，适配 Key 树与表格列表场景 |
| 桌面框架 | Electron-Vite | Vite 热更新快，electron-builder 统一打包，支持 Win / Mac / Linux 三平台 |
| Redis 驱动 | ioredis | 支持单机、集群、哨兵、TLS，连接池与重连机制成熟，生态稳定 |
| 本地持久化 | electron-store | 保存连接列表、主题配置等轻量配置 |
| 代码编辑器 | CodeMirror | Redis 命令控制台、String 值编辑、JSON 高亮格式化，体积小于 Monaco |
| 可选依赖 | ssh2 | SSH 隧道，用于访问内网 Redis 实例 |
| 构建工具 | Vite + TypeScript | 现代构建，tree-shaking 友好，产物可控 |

---

## 三、整体架构

```
┌───────────── 渲染进程（Vue3 + Naive UI）─────────────┐
│ 连接弹窗｜左侧Key树｜右侧值编辑器｜命令控制台        │
└─────────────────────── IPC ──────────────────────────┘
┌───────────────────── 主进程 ─────────────────────────┐
│ 连接配置持久化｜Redis 连接池管理｜SSH隧道｜异常捕获 │
└───────────────────────┬──────────────────────────────┘
                        ▼
               Redis Server（用户自行部署运行）
```

### 安全与规范约束

1. 渲染进程**不直接建立 Redis 连接**，所有 Redis 请求通过 IPC 交给主进程处理；
2. `preload.ts` 做 API 隔离，只暴露必要方法，不暴露 Node 原生能力，保持 `contextIsolation: true`、`nodeIntegration: false`；
3. 遍历 Key 一律使用 `SCAN`，**禁止使用 `KEYS`**，防止阻塞 Redis 服务；
4. 统一管理 Redis 连接实例，切换连接、关闭页面时主动释放，避免连接泄漏；
5. 连接成功后自动读取服务端版本（`INFO server`），用于功能兼容判断与界面展示。

---

## 四、功能规划

### 一期｜MVP（优先交付）

**1. 连接管理**

- 新增 / 编辑 / 删除连接：名称、Host、Port、Password、DB、TLS、备注、SSH 隧道配置
- 连接测试（返回连通性 + 服务端版本）
- 本地持久化保存连接列表
- 切换选中连接
- 连接成功自动识别 Redis 版本并展示

**2. Key 浏览器**

- 左侧树：按 DB 分组，不同 Redis 类型（string / list / hash / set / zset / stream）使用不同图标
- Key 搜索（基于 `SCAN` 的模糊匹配）
- 右键菜单：删除 Key、修改 TTL、复制 Key 名称

**3. 值编辑器**

- String：CodeMirror 编辑，支持 JSON 格式化预览
- Hash：表格展示 field-value，支持增删改
- List / Set / ZSet：表格展示，ZSet 附带 score 列
- 查看、修改 Key TTL

**4. 命令控制台**

- 输入原生 Redis 命令，执行并回显结果
- 命令执行历史记录
- 根据 Redis 版本提示不支持的命令

### 二期｜增强功能

- 深色 / 浅色主题切换（Naive UI `n-config-provider`）
- Redis 集群、哨兵模式支持
- SSH 隧道连接（内网场景）
- 批量删除 Key、导出选中 Key 数据
- Pub/Sub 订阅监听面板
- 大 Key 分页懒加载，防止渲染卡顿

### 三期｜高级可选

- Redis Info 监控面板
- 慢查询查看
- 连接配置导入 / 导出
- 窗口位置记忆、全局快捷键
- 程序自动更新

---

## 五、目录结构

```
RedisViewer/
├── electron
│   ├── main
│   │   ├── redis.ts      # Redis 连接池、scan、读写、命令执行、版本获取
│   │   ├── store.ts      # electron-store 连接配置持久化
│   │   ├── ssh.ts        # 可选：SSH 隧道封装
│   │   └── index.ts      # 主进程入口、IPC 注册
│   └── preload
│       └── index.ts      # 预加载脚本，安全暴露 API
├── src
│   ├── assets
│   ├── components
│   │   ├── KeyTree.vue          # 左侧 Key 树
│   │   ├── ValueEditor.vue      # 多类型值编辑器
│   │   ├── CommandConsole.vue   # Redis 命令控制台
│   │   └── ConnectionForm.vue   # 连接表单弹窗
│   ├── views
│   │   └── MainView.vue
│   ├── App.vue
│   └── main.ts
├── package.json
├── electron-builder.config.js   # 打包配置：win / mac / linux
└── tsconfig.json
```

---

## 六、环境初始化

### 1. 创建 electron-vite 模板

```bash
npm create electron-vite@latest RedisViewer -- --vue --ts
cd RedisViewer
npm install
```

### 2. 安装依赖

```bash
# 核心依赖
npm install naive-ui ioredis electron-store codemirror @codemirror/lang-redis

# 可选 SSH 隧道
npm install ssh2

# 开发依赖：自动导入 Naive UI
npm install -D unplugin-vue-components
```

### 3. Vite 配置自动导入 Naive UI

`vite.config.ts`

```ts
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import Components from 'unplugin-vue-components/vite'
import { NaiveUiResolver } from 'unplugin-vue-components/resolvers'

export default defineConfig({
  plugins: [
    vue(),
    Components({
      resolvers: [NaiveUiResolver()]
    })
  ]
})
```

### 4. 开发启动

```bash
npm run dev
```

---

## 七、IPC 接口约定

| IPC 事件 | 说明 |
|---|---|
| `redis:testConnection` | 测试 Redis 连通性，返回服务端版本 |
| `redis:getDbList` | 获取可用 DB 数量 |
| `redis:scanKeys` | SCAN 分页扫描 Key |
| `redis:getKeyDetail` | 获取 Key 类型、TTL、值 |
| `redis:setKeyValue` | 写入 / 修改 Key 值 |
| `redis:deleteKey` | 删除 Key |
| `redis:setTtl` | 修改 Key 过期时间 |
| `redis:execCommand` | 执行原始 Redis 命令 |
| `redis:disconnect` | 主动断开指定连接 |
| `connection:list` | 获取全部保存的连接 |
| `connection:save` | 保存连接配置 |
| `connection:remove` | 删除连接配置 |

---

## 八、Naive UI 组件分配

| 功能 | 组件 | 优势 |
|---|---|---|
| 连接弹窗、表单校验 | `NModal` + `NForm` | 表单校验简单稳定 |
| 左侧 Key 树 | `NTree` | 异步加载、自定义图标、右键菜单 |
| Hash / ZSet / List 列表 | `NDataTable` | 内置虚拟滚动，开箱即用，适合大量数据 |
| 消息提示 | `NMessage` | 简洁轻量 |
| 加载状态 | `NSpin` / `NSkeleton` | 避免大 Key 加载时界面空白 |
| 主题切换 | `n-config-provider` | 原生深色模式切换 |

---

## 九、打包配置与产物

### 打包命令

```bash
npm run build
```

### `electron-builder.config.js` 基础配置

```js
module.exports = {
  appId: "com.redisviewer.app",
  productName: "RedisViewer",
  win: {
    target: ["nsis", "portable"],
    icon: "build/icon.ico"
  },
  mac: {
    target: ["dmg"],
    icon: "build/icon.icns"
  },
  linux: {
    target: ["AppImage", "deb", "rpm"],
    icon: "build/icon.png"
  }
}
```

### 输出产物

| 平台 | 产物 |
|---|---|
| Windows | `.exe` 安装包（NSIS）、便携版 |
| macOS | `.dmg` 安装包 |
| Linux | `AppImage`（推荐分发）、`.deb`、`.rpm` |

### 重要提示

- 跨平台打包 Linux 包不稳定，建议在 Linux 本机或 CI（GitHub Actions）构建；
- 原生模块（如 ssh2）跨平台编译容易出问题，建议在 CI 中为每个平台分别构建；
- Mac 正式发布需要开发者证书签名与公证；本地测试可不签名；
- Electron 版本跟随 electron-vite 默认版本，不要随意升级大版本。

---

## 十、内存优化方案

Electron 内存主要来自三块：主进程（Node）、渲染进程（Chromium + Vue + DOM）、Chromium 内部进程开销。以下是可落地的优化措施，做得好可把空闲内存控制在 80～120 MB 区间。

### 1. 渲染进程优化（收益最大）

- **虚拟滚动**：Key 列表使用 `NDataTable` 内置虚拟滚动，绝不一次性渲染全部 Key；
- **缓存上限**：不要无限缓存 key 的 value，设置 LRU 上限，超出即时淘汰；
- **响应式收敛**：超大原始数据放普通变量，只把视图真正需要的字段放进 `ref` / `reactive`；
- **监听清理**：`watch`、事件监听、定时器必须在 `onUnmounted` 中移除；
- **组件销毁**：关闭 Key 详情面板时释放大对象引用，避免被闭包长期持有。

### 2. CodeMirror 专项控制

CodeMirror 是内存大户，多个实例会线性叠加：

- 同一页面尽量复用编辑器实例，切换 Key 时只更新内容，不销毁重建；
- 面板隐藏时调用销毁方法并清空文档；
- 不需要语法高亮的长文本，降级为普通文本框显示。

### 3. 主进程优化

- **单连接复用**：一个 Redis 连接只维护一个 `ioredis` 实例；
- **切换即释放**：切换连接、关闭窗口时主动 `disconnect()`，不做静默堆积；
- **闲置回收**：长期闲置连接设置超时自动回收；
- **SCAN 结果不落内存**：分页数据用完立即释放，不维护全量 Key 数组；
- **electron-store 轻量化**：只存连接配置与偏好，不存业务数据；
- **IPC 监听去重**：避免重复注册同一 IPC 事件处理器。

### 4. Chromium 参数调优（按需开启）

```ts
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=256')
app.commandLine.appendSwitch('enable-low-end-device-mode')
// 无 GPU 加速需求时可考虑（代价：滚动、动画略降级）
app.commandLine.appendSwitch('disable-gpu')
```

注意：这些是 Chromium 内部参数，不同 Electron 版本效果存在差异，改动后必须实测，不要盲目堆叠。

### 5. 进程策略

- 保持单窗口，多视图内部切换，不额外开 `BrowserWindow`；
- 命令控制台作为面板嵌入主窗口，而不是独立窗口进程。

### 6. 内存监控与泄漏排查

- 主进程：`process.memoryUsage()` 定期打点；
- 渲染进程：Chrome DevTools → Memory 面板，做堆快照对比；
- 标准回归路径：切换连接 → 依次打开 10 个大 Key → 切回 → 观察内存是否回落；持续上涨即为泄漏。

### 7. 打包层面

- 开启 tree-shaking，移除未使用依赖；
- 不把 `devDependencies` 打进产物；
- 关闭 sourcemap 生成，启用压缩；
- 可选：`electron-builder` 的 `compression` 设为 `maximum`。

---

## 十一、风险与避坑清单

1. `NDataTable` 虚拟滚动依赖固定行高，布局异常容易白屏，必须显式设置 `row-height` 与容器高度；
2. Electron 大版本不要随意升级，容易出现 preload、IPC、原生模块兼容问题；
3. Redis 连接实例必须管理生命周期，切换连接、关闭页面主动释放；
4. SSH 隧道在 Windows / macOS / Linux 断线行为不一致，必须增加断线监听与重连策略；
5. 深色模式统一由 `n-config-provider` 控制，禁止零散写样式，避免主题不一致；
6. 遍历 Key 强制使用 `SCAN`，严禁在生产环境使用 `KEYS`；
7. 大 Value（几 MB 的 String / 上万条 Hash）必须分页或截断预览，禁止整段灌入编辑器；
8. Linux 各桌面环境在字体、托盘、窗口行为上差异较大，需做基础兼容测试；
9. CodeMirror 会显著增加包体积，后续可按需引入语言包；
10. 命令控制台属于高危入口，禁止默认执行 `FLUSHALL` / `FLUSHDB` 等破坏性命令，需二次确认。

---

## 十二、建议的开发推进顺序

| 阶段 | 内容 | 验收标准 |
|---|---|---|
| 1 | 主进程 Redis 封装 + preload 暴露 + IPC 打通 | 能测试连接、拿到版本、SCAN 出 Key 列表 |
| 2 | 连接管理界面（增删改查 + 持久化） | 重启应用连接列表不丢 |
| 3 | Key 树 + 虚拟滚动 + 搜索 | 10000+ Key 不卡顿 |
| 4 | 多类型值编辑器（String / Hash / List / Set / ZSet） | 各类型可读可改并正确回写 |
| 5 | 命令控制台 + 历史记录 | 结果正确回显，错误可读 |
| 6 | 主题切换 + 内存监控打点 | 空闲内存稳定在目标区间 |
| 7 | 三平台打包 + CI | 三端产物均可正常安装运行 |

---

## 十三、后续可选扩展

- 若后续判定 Electron 包体积与内存成本过高：Vue3 + Naive UI 的页面代码基本可复用，主进程 Redis 逻辑迁移至 Rust（`redis-rs`），改用 Tauri 打包，可将安装包压缩至 5～12 MB 量级、内存基线显著降低，代价是引入 Rust 工具链与多系统 WebView 差异适配。

---

**文档版本**：v1.0
**最后更新**：2026-12-06

> （注：部分内容由豆包 AI 生成）