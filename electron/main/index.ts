/**
 * 主进程入口：窗口创建、IPC 注册、内存打点与闲置连接回收。
 * 安全约束：contextIsolation + sandbox + nodeIntegration:false，
 * 渲染进程不持有任何 Redis 连接与 Node 原生能力。
 */
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, screen, shell, Tray } from 'electron'
import type { IpcMainInvokeEvent, Rectangle } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type {
  ConnectionConfig,
  DeleteKeysParams,
  ExportConnectionsParams,
  ExportKeysParams,
  PubSubSubscribeParams,
  PubSubUnsubscribeParams,
  SaveFileOptions,
  SlowLogParams,
  ThemeMode
} from '../../shared/ipc-types'
import { cancelBatch, deleteKeys, exportKeys } from './batch'
import { sendToRenderer, setRendererSender } from './bridge'
import { exportConnections, readConnectionFile } from './connections-io'
import { getHotkey, initHotkey, setHotkey, unregisterHotkey } from './hotkey'
import { pubsubSubscribe, pubsubUnsubscribe } from './pubsub'
import {
  deleteKey,
  destroyAllConnections,
  destroyConnection,
  execCommand,
  getDbList,
  getKeyDetail,
  publishMessage,
  reapIdleConnections,
  scanKeys,
  setKeyValue,
  setTtl,
  testConnection
} from './redis'
import { getServerInfo, getSlowLog, resetSlowLog } from './server-info'
import * as store from './store'
import { checkForUpdates, downloadUpdate, installUpdate } from './updater'

process.on('uncaughtException', (err) => console.error('[main] uncaughtException:', err))
process.on('unhandledRejection', (reason) => console.error('[main] unhandledRejection:', reason))

// Chromium 参数调优（按需开启；改动后必须实测内存与渲染表现，不要盲目堆叠，见技术方案 十-4）
// app.commandLine.appendSwitch('js-flags', '--max-old-space-size=256')
// app.commandLine.appendSwitch('enable-low-end-device-mode')
// app.commandLine.appendSwitch('disable-gpu')

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
/** 仅托盘「退出」或 app.quit() 才真正退出；其余关闭路径一律隐藏到托盘 */
let isQuitting = false
let trayBalloonShown = false

/** 运行时图标文件：开发态取项目 build/，打包后取 resources/（由 extraFiles 放入） */
function findIconFile(): string | null {
  const candidates = app.isPackaged
    ? [
        join(process.resourcesPath, 'icons', '64x64.png'),
        join(process.resourcesPath, 'icon.png')
      ]
    : [
        join(__dirname, '../../build/icons/64x64.png'),
        join(__dirname, '../../build/icon.png')
      ]
  return candidates.find((p) => existsSync(p)) ?? null
}

/**
 * 上次关闭时的窗口位置 / 大小。
 * 显示器被拔掉或分辨率变化后，保存的位置可能已不在任何屏幕内，校验不过就回到默认值。
 */
function restoreBounds(): Partial<Rectangle> {
  const saved = store.getWindowState()
  if (!saved) return {}
  const rect: Rectangle = { x: saved.x, y: saved.y, width: saved.width, height: saved.height }
  if (!Object.values(rect).every((n) => Number.isFinite(n)) || rect.width < 200 || rect.height < 200) {
    return {}
  }
  try {
    const area = screen.getDisplayMatching(rect).workArea
    const visibleW = Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x)
    const visibleH = Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y)
    return visibleW < 200 || visibleH < 200 ? {} : rect
  } catch {
    return {}
  }
}

/** 保存窗口状态：记录的是非最大化 / 非最小化时的边界，最大化单独记开关 */
function saveWindowState(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  const b = win.getNormalBounds()
  if (b.width < 200 || b.height < 200) return
  store.setWindowState({ x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() })
}

/**
 * 带 x/y 创建窗口时，Electron 在 Windows 上会把位置连设两次（上游为 electron/electron#10862 留下的 workaround）。
 * 显示缩放不是 100% 时，每设一次尺寸都会被向上取整一点，窗口就每重启一次变大几像素，重启几次才停下来。
 * 所以窗口建好后再按保存值设一次边界，去掉创建过程中多出来的那部分。
 */
function reapplyRestoredBounds(win: BrowserWindow, saved: Partial<Rectangle>): void {
  if (saved.x === undefined || saved.y === undefined || saved.width === undefined || saved.height === undefined) return
  const b = win.getBounds()
  if (b.x !== saved.x || b.y !== saved.y || b.width !== saved.width || b.height !== saved.height) {
    win.setBounds({ x: saved.x, y: saved.y, width: saved.width, height: saved.height })
  }
}

let stateTimer: NodeJS.Timeout | null = null

/** 拖动 / 缩放过程中事件很密，停下来 500ms 再落盘 */
function saveWindowStateLater(win: BrowserWindow): void {
  if (stateTimer) clearTimeout(stateTimer)
  stateTimer = setTimeout(() => {
    stateTimer = null
    saveWindowState(win)
  }, 500)
}

function createWindow(): BrowserWindow {
  // 开发态窗口/任务栏图标（打包后使用 exe 内嵌图标）
  const iconPath = findIconFile()
  const restored = restoreBounds()
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1080,
    minHeight: 640,
    ...restored,
    show: false,
    autoHideMenuBar: true,
    title: 'RedisViewer',
    // 无边框自定义标题栏：去掉系统标题栏（含左上角图标与系统菜单）
    // macOS 由红绿灯按钮承担窗口控制，Win/Linux 由渲染进程自绘按钮
    titleBarStyle: 'hidden',
    icon: iconPath ?? undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  mainWindow = win
  reapplyRestoredBounds(win, restored)
  if (store.getWindowState()?.maximized) win.maximize()

  // 主进程主动推送（Pub/Sub 消息、批量进度）统一从这里发往渲染进程
  setRendererSender((channel, payload) => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return
    win.webContents.send(channel, payload)
  })

  win.on('ready-to-show', () => win.show())

  // 关闭（右上角按钮 / Alt+F4 / 任务栏关闭）统一隐藏到托盘，程序驻留后台
  win.on('close', (e) => {
    saveWindowState(win)
    if (!isQuitting) {
      e.preventDefault()
      win.hide()
      showTrayBalloonOnce()
    }
  })

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })

  // 同步最大化状态给渲染进程（用于最大化/还原图标切换）
  const sendState = (): void => {
    if (!win.isDestroyed()) win.webContents.send('window:stateChanged', win.isMaximized())
  }
  win.on('maximize', sendState)
  win.on('unmaximize', sendState)
  win.on('resize', () => saveWindowStateLater(win))
  win.on('move', () => saveWindowStateLater(win))

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}

function getOrCreateWindow(): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow
  return createWindow()
}

/** 显示窗口并通知渲染进程（托盘动作 -> 打开应用内弹窗） */
function showWindowAndSend(channel: string): void {
  const win = getOrCreateWindow()
  win.show()
  win.focus()
  const send = (): void => {
    if (!win.isDestroyed()) win.webContents.send(channel)
  }
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send)
  else send()
}

/** 全局快捷键：窗口在前台时收起，否则唤到前台 */
function toggleMainWindow(): void {
  const win = getOrCreateWindow()
  if (win.isVisible() && !win.isMinimized() && win.isFocused()) {
    win.hide()
    showTrayBalloonOnce()
  } else {
    win.show()
    win.focus()
  }
}

/** 系统托盘：右键菜单提供「关于 / 退出」，退出是唯一的真正退出入口 */
function createTray(): void {
  const iconPath = findIconFile()
  if (!iconPath) {
    console.warn('[tray] 未找到托盘图标（请先执行 pnpm run icons），托盘功能停用')
    return
  }

  const image = nativeImage.createFromPath(iconPath)
  // Windows 托盘显示 16px，缩放后取返回值（resize 不修改原对象）
  const trayIcon =
    process.platform === 'win32' ? image.resize({ width: 16, height: 16 }) : image
  tray = new Tray(trayIcon)
  tray.setToolTip('RedisViewer')

  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: '打开应用',
        click: () => {
          const win = getOrCreateWindow()
          win.show()
          win.focus()
        }
      },
      { type: 'separator' },
      {
        label: '检查更新',
        click: () => showWindowAndSend('app:showUpdate')
      },
      {
        label: '关于',
        click: () => showWindowAndSend('app:showAbout')
      },
      {
        label: '退出',
        click: () => {
          isQuitting = true
          app.quit()
        }
      }
    ])
  )

  // 左键单击托盘：显示主窗口（Windows 惯例）
  tray.on('click', () => {
    const win = getOrCreateWindow()
    win.show()
    win.focus()
  })
}

/** 首次隐藏到托盘时气泡提示，告知退出入口（仅 Windows） */
function showTrayBalloonOnce(): void {
  if (trayBalloonShown || !tray) return
  trayBalloonShown = true
  if (process.platform === 'win32') {
    tray.displayBalloon({
      title: 'RedisViewer',
      content: '已最小化到系统托盘，右键托盘图标可选择「退出」关闭程序'
    })
  }
}

/** 统一 IPC 包装：成功返回 { ok, data }，失败返回 { ok:false, error }，渲染进程不会收到裸异常 */
function handle<T>(
  channel: string,
  fn: (payload: any, event: IpcMainInvokeEvent) => T | Promise<T>
): void {
  ipcMain.handle(channel, async (event, payload) => {
    try {
      return { ok: true, data: await fn(payload, event) }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error(`[ipc:${channel}]`, message)
      return { ok: false, error: message }
    }
  })
}

function registerIpc(): void {
  // ---- 连接配置持久化 ----
  handle('connection:list', () => store.listConnections())
  handle('connection:save', (config: ConnectionConfig) => {
    const saved = { ...config, id: config.id || store.newConnectionId() }
    store.saveConnection(saved)
    // 配置可能已变更：销毁旧连接，下次操作按新配置重建
    destroyConnection(saved.id)
    return saved
  })
  handle('connection:remove', (id: string) => {
    destroyConnection(id)
    store.removeConnection(id)
    return null
  })

  // ---- 连接配置导入 / 导出 ----
  handle('connection:exportFile', (p: ExportConnectionsParams, event) =>
    exportConnections(p, BrowserWindow.fromWebContents(event.sender) ?? undefined)
  )
  handle('connection:readFile', (_p, event) =>
    readConnectionFile(BrowserWindow.fromWebContents(event.sender) ?? undefined)
  )
  handle('connection:saveBulk', (configs: ConnectionConfig[]) => {
    for (const config of configs) {
      store.saveConnection(config)
      destroyConnection(config.id)
    }
    return null
  })

  // ---- Redis 操作 ----
  handle('redis:testConnection', (config: ConnectionConfig) => testConnection(config))
  handle('redis:getDbList', (connectionId: string) => getDbList(connectionId))
  handle('redis:scanKeys', (p: Parameters<typeof scanKeys>[0]) => scanKeys(p))
  handle('redis:getKeyDetail', (p: Parameters<typeof getKeyDetail>[0]) => getKeyDetail(p))
  handle('redis:setKeyValue', (p: Parameters<typeof setKeyValue>[0]) => setKeyValue(p))
  handle('redis:deleteKey', (p: Parameters<typeof deleteKey>[0]) => deleteKey(p))
  handle('redis:setTtl', (p: Parameters<typeof setTtl>[0]) => setTtl(p))
  handle('redis:execCommand', (p: Parameters<typeof execCommand>[0]) => execCommand(p))
  handle('redis:disconnect', (connectionId: string) => {
    destroyConnection(connectionId)
    return null
  })

  // ---- 批量删除 / 导出 ----
  handle('redis:deleteKeys', (p: DeleteKeysParams) => deleteKeys(p, (progress) => sendToRenderer('redis:batchProgress', progress)))
  handle('redis:exportKeys', (p: ExportKeysParams) => exportKeys(p, (progress) => sendToRenderer('redis:batchProgress', progress)))
  handle('redis:cancelBatch', (connectionId: string) => {
    cancelBatch(connectionId)
    return null
  })

  // ---- Pub/Sub ----
  handle('pubsub:subscribe', (p: PubSubSubscribeParams) => pubsubSubscribe(p))
  handle('pubsub:unsubscribe', (p: PubSubUnsubscribeParams) => pubsubUnsubscribe(p))
  handle('pubsub:publish', (p: Parameters<typeof publishMessage>[0]) => publishMessage(p))

  // ---- Info 监控 / 慢查询 ----
  handle('redis:getServerInfo', (connectionId: string) => getServerInfo(connectionId))
  handle('redis:getSlowLog', (p: SlowLogParams) => getSlowLog(p))
  handle('redis:resetSlowLog', (connectionId: string) => resetSlowLog(connectionId))

  // ---- 偏好 & 工具 ----
  handle('prefs:getTheme', () => store.getTheme())
  handle('prefs:setTheme', (theme: ThemeMode) => {
    store.setTheme(theme)
    return null
  })
  handle('app:writeText', (text: string) => {
    clipboard.writeText(text)
    return null
  })
  handle('app:getPlatform', () => process.platform)
  handle('app:getInfo', () => ({
    appVersion: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  }))
  handle('dialog:save', async (options: SaveFileOptions, event) => {
    const parent = BrowserWindow.fromWebContents(event.sender) ?? undefined
    const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options)
    return { cancelled: result.canceled, filePath: result.filePath }
  })
  handle('app:showItemInFolder', (path: string) => {
    shell.showItemInFolder(path)
    return null
  })
  handle('app:getHotkey', () => getHotkey())
  handle('app:setHotkey', (accelerator: string) => {
    setHotkey(accelerator)
    return null
  })

  // ---- 自定义标题栏窗口控制 ----
  handle('window:minimize', (_p, event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize()
    return null
  })
  handle('window:toggleMaximize', (_p, event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win) {
      if (win.isMaximized()) win.unmaximize()
      else win.maximize()
    }
    return null
  })
  handle('window:close', (_p, event) => {
    // 「关闭」= 隐藏到托盘驻留后台，不退出程序（退出仅走托盘菜单）
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win) {
      win.hide()
      showTrayBalloonOnce()
    }
    return null
  })
  handle('window:isMaximized', (_p, event) => BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false)

  // ---- 检查更新 ----
  handle('update:check', () => checkForUpdates())
  handle('update:download', (_p, event) =>
    downloadUpdate((percent) => {
      if (!event.sender.isDestroyed()) event.sender.send('update:progress', percent)
    })
  )
  handle('update:install', () => {
    installUpdate()
    return null
  })
}

/** 主进程内存打点 + 闲置连接回收（技术方案 十-3 / 十-6） */
let memoryTimer: NodeJS.Timeout | null = null
let idleTimer: NodeJS.Timeout | null = null

function toMB(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(1)
}

function startBackgroundJobs(): void {
  memoryTimer = setInterval(() => {
    const m = process.memoryUsage()
    console.log(`[mem] rss=${toMB(m.rss)}MB heapUsed=${toMB(m.heapUsed)}MB heapTotal=${toMB(m.heapTotal)}MB`)
  }, 5 * 60_000)
  idleTimer = setInterval(() => reapIdleConnections(), 60_000)
  memoryTimer?.unref?.()
  idleTimer?.unref?.()
}

function stopBackgroundJobs(): void {
  if (memoryTimer) clearInterval(memoryTimer)
  if (idleTimer) clearInterval(idleTimer)
  if (stateTimer) clearTimeout(stateTimer)
}

// 单实例锁：防止多开导致出现多个托盘图标；重复启动时唤起已有窗口后自行退出
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const win = getOrCreateWindow()
    win.show()
    win.focus()
  })

  void app.whenReady().then(() => {
    Menu.setApplicationMenu(null)
    registerIpc()
    createWindow()
    createTray()
    initHotkey(toggleMainWindow)
    startBackgroundJobs()
  })

  app.on('activate', () => {
    const win = getOrCreateWindow()
    win.show()
    win.focus()
  })

  app.on('window-all-closed', () => {
    // 正常情况下窗口只隐藏不关闭；走到这里说明窗口被销毁（如异常），直接退出
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', () => {
    isQuitting = true
    if (mainWindow && !mainWindow.isDestroyed()) saveWindowState(mainWindow)
    stopBackgroundJobs()
    tray?.destroy()
    tray = null
    // 退出时主动释放全部连接，避免泄漏（技术方案 十一-3）
    destroyAllConnections()
  })

  app.on('will-quit', () => {
    unregisterHotkey()
  })
}
