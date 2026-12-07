/**
 * electron-store 轻量化持久化：只存连接配置与偏好，不存业务数据（技术方案 十-3）。
 */
import { randomUUID } from 'node:crypto'
import Store from 'electron-store'
import type { ConnectionConfig, ThemeMode } from '../../shared/ipc-types'

/** 窗口位置记忆：保存的是「非最大化 / 非最小化」状态下的边界，最大化状态单独记一个开关 */
export interface WindowState {
  x: number
  y: number
  width: number
  height: number
  maximized: boolean
}

interface PersistSchema {
  connections: ConnectionConfig[]
  theme: ThemeMode
  /** 首次启动没有记录 */
  windowState?: WindowState
  /** 全局快捷键（显示 / 隐藏主窗口）；空串 = 关闭；从未设置时由调用方取默认值 */
  hotkey?: string
}

const store = new Store<PersistSchema>({
  defaults: {
    connections: [],
    theme: 'light'
  }
})

export function listConnections(): ConnectionConfig[] {
  return store.get('connections')
}

export function findConnection(id: string): ConnectionConfig | undefined {
  return store.get('connections').find((c) => c.id === id)
}

export function saveConnection(config: ConnectionConfig): ConnectionConfig {
  const connections = store.get('connections')
  const idx = connections.findIndex((c) => c.id === config.id)
  if (idx >= 0) connections[idx] = config
  else connections.push(config)
  store.set('connections', connections)
  return config
}

export function removeConnection(id: string): void {
  store.set(
    'connections',
    store.get('connections').filter((c) => c.id !== id)
  )
}

export function newConnectionId(): string {
  return randomUUID()
}

export function getTheme(): ThemeMode {
  return store.get('theme')
}

export function setTheme(theme: ThemeMode): void {
  store.set('theme', theme)
}

export function getWindowState(): WindowState | undefined {
  return store.get('windowState')
}

export function setWindowState(state: WindowState): void {
  store.set('windowState', state)
}

/** 已保存的全局快捷键；undefined = 从未设置过（调用方回落到默认值） */
export function getSavedHotkey(): string | undefined {
  return store.get('hotkey')
}

export function setSavedHotkey(accelerator: string): void {
  store.set('hotkey', accelerator)
}
