/**
 * 预加载脚本：通过 contextBridge 只暴露白名单方法，
 * 不向渲染进程透出 ipcRenderer 本体与任何 Node 原生能力。
 */
import { contextBridge, ipcRenderer } from 'electron'
import type { RendererApi } from '../../shared/ipc-types'

const api: RendererApi = {
  // 连接配置持久化
  listConnections: () => ipcRenderer.invoke('connection:list'),
  saveConnection: (config) => ipcRenderer.invoke('connection:save', config),
  removeConnection: (id) => ipcRenderer.invoke('connection:remove', id),

  // Redis 操作
  testConnection: (config) => ipcRenderer.invoke('redis:testConnection', config),
  getDbList: (connectionId) => ipcRenderer.invoke('redis:getDbList', connectionId),
  scanKeys: (params) => ipcRenderer.invoke('redis:scanKeys', params),
  getKeyDetail: (params) => ipcRenderer.invoke('redis:getKeyDetail', params),
  setKeyValue: (params) => ipcRenderer.invoke('redis:setKeyValue', params),
  deleteKey: (params) => ipcRenderer.invoke('redis:deleteKey', params),
  setTtl: (params) => ipcRenderer.invoke('redis:setTtl', params),
  execCommand: (params) => ipcRenderer.invoke('redis:execCommand', params),
  disconnect: (connectionId) => ipcRenderer.invoke('redis:disconnect', connectionId),

  // 偏好与工具
  getTheme: () => ipcRenderer.invoke('prefs:getTheme'),
  setTheme: (theme) => ipcRenderer.invoke('prefs:setTheme', theme),
  writeClipboard: (text) => ipcRenderer.invoke('app:writeText', text),
  getPlatform: () => ipcRenderer.invoke('app:getPlatform'),
  getAppInfo: () => ipcRenderer.invoke('app:getInfo'),
  onShowAbout: (callback) => {
    const listener = (): void => callback()
    ipcRenderer.on('app:showAbout', listener)
    return () => ipcRenderer.removeListener('app:showAbout', listener)
  },

  // 检查更新
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onShowUpdate: (callback) => {
    const listener = (): void => callback()
    ipcRenderer.on('app:showUpdate', listener)
    return () => ipcRenderer.removeListener('app:showUpdate', listener)
  },
  onUpdateProgress: (callback) => {
    const listener = (_e: unknown, percent: number): void => callback(percent)
    ipcRenderer.on('update:progress', listener)
    return () => ipcRenderer.removeListener('update:progress', listener)
  },

  // 自定义标题栏窗口控制
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('window:toggleMaximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  isWindowMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  onWindowState: (callback) => {
    const listener = (_e: unknown, maximized: boolean): void => callback(maximized)
    ipcRenderer.on('window:stateChanged', listener)
    return () => ipcRenderer.removeListener('window:stateChanged', listener)
  }
}

contextBridge.exposeInMainWorld('api', api)
