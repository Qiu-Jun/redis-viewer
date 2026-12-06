/**
 * electron-store 轻量化持久化：只存连接配置与主题偏好，不存业务数据（技术方案 十-3）。
 */
import { randomUUID } from 'node:crypto'
import Store from 'electron-store'
import type { ConnectionConfig, ThemeMode } from '../../shared/ipc-types'

interface PersistSchema {
  connections: ConnectionConfig[]
  theme: ThemeMode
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
