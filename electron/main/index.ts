/**
 * 主进程入口：窗口创建、IPC 注册、内存打点与闲置连接回收。
 * 安全约束：contextIsolation + sandbox + nodeIntegration:false，
 * 渲染进程不持有任何 Redis 连接与 Node 原生能力。
 */
import { app, BrowserWindow, clipboard, ipcMain, Menu, nativeImage, Tray } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ConnectionConfig, ThemeMode } from '../../shared/ipc-types'
import {
  deleteKey,
  destroyAllConnections,
  destroyConnection,
  execCommand,
  getDbList,
  getKeyDetail,
  reapIdleConnections,
  scanKeys,
  setKeyValue,
  setTtl,
  testConnection
} from './redis'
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

function createWindow(): BrowserWindow {
  // 开发态窗口/任务栏图标（打包后使用 exe 内嵌图标）
  const iconPath = findIconFile()
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1080,
    minHeight: 640,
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

  win.on('ready-to-show', () => win.show())

  // 关闭（右上角按钮 / Alt+F4 / 任务栏关闭）统一隐藏到托盘，程序驻留后台
  win.on('close', (e) => {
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
  fn: (payload: any, event: Electron.IpcMainInvokeEvent) => T | Promise<T>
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
    stopBackgroundJobs()
    tray?.destroy()
    tray = null
    // 退出时主动释放全部连接，避免泄漏（技术方案 十一-3）
    destroyAllConnections()
  })
}
