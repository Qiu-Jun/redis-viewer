/**
 * 预加载脚本：通过 contextBridge 只暴露白名单方法，
 * 不向渲染进程透出 ipcRenderer 本体与任何 Node 原生能力。
 */
import { contextBridge, ipcRenderer } from 'electron'
import type { BatchProgress, PubSubBatch, PubSubState, RendererApi } from '../../shared/ipc-types'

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

  // 批量删除 / 导出
  deleteKeys: (params) => ipcRenderer.invoke('redis:deleteKeys', params),
  exportKeys: (params) => ipcRenderer.invoke('redis:exportKeys', params),
  cancelBatch: (connectionId) => ipcRenderer.invoke('redis:cancelBatch', connectionId),
  onBatchProgress: (callback) => {
    const listener = (_e: unknown, progress: BatchProgress) => callback(progress)
    ipcRenderer.on('redis:batchProgress', listener)
    return () => ipcRenderer.removeListener('redis:batchProgress', listener)
  },

  // Pub/Sub
  pubsubSubscribe: (params) => ipcRenderer.invoke('pubsub:subscribe', params),
  pubsubUnsubscribe: (params) => ipcRenderer.invoke('pubsub:unsubscribe', params),
  pubsubPublish: (params) => ipcRenderer.invoke('pubsub:publish', params),
  onPubSubMessage: (callback) => {
    const listener = (_e: unknown, batch: PubSubBatch) => callback(batch)
    ipcRenderer.on('pubsub:message', listener)
    return () => ipcRenderer.removeListener('pubsub:message', listener)
  },
  onPubSubState: (callback) => {
    const listener = (_e: unknown, state: PubSubState) => callback(state)
    ipcRenderer.on('pubsub:state', listener)
    return () => ipcRenderer.removeListener('pubsub:state', listener)
  },

  // Info 监控 / 慢查询
  getServerInfo: (connectionId) => ipcRenderer.invoke('redis:getServerInfo', connectionId),
  getSlowLog: (params) => ipcRenderer.invoke('redis:getSlowLog', params),
  resetSlowLog: (connectionId) => ipcRenderer.invoke('redis:resetSlowLog', connectionId),

  // 连接配置导入 / 导出
  exportConnections: (params) => ipcRenderer.invoke('connection:exportFile', params),
  readConnectionFile: () => ipcRenderer.invoke('connection:readFile'),
  saveConnections: (configs) => ipcRenderer.invoke('connection:saveBulk', configs),

  // 偏好与工具
  getTheme: () => ipcRenderer.invoke('prefs:getTheme'),
  setTheme: (theme) => ipcRenderer.invoke('prefs:setTheme', theme),
  writeClipboard: (text) => ipcRenderer.invoke('app:writeText', text),
  getPlatform: () => ipcRenderer.invoke('app:getPlatform'),
  getAppInfo: () => ipcRenderer.invoke('app:getInfo'),
  showSaveDialog: (options) => ipcRenderer.invoke('dialog:save', options),
  showItemInFolder: (path) => ipcRenderer.invoke('app:showItemInFolder', path),
  getHotkey: () => ipcRenderer.invoke('app:getHotkey'),
  setHotkey: (accelerator) => ipcRenderer.invoke('app:setHotkey', accelerator),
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
