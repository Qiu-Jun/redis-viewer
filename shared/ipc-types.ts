/**
 * 跨进程共享类型：主进程 / preload / 渲染进程共用。
 * 所有 IPC 调用统一返回 IpcResult 包装，避免渲染进程收到裸异常。
 */

export type ThemeMode = 'light' | 'dark'

export interface SshConfig {
  host: string
  port: number
  username: string
  password?: string
  privateKeyPath?: string
  passphrase?: string
}

export interface ConnectionConfig {
  id: string
  name: string
  host: string
  port: number
  password?: string
  db: number
  tls: boolean
  remark?: string
  ssh?: SshConfig | null
}

export type RedisKeyType = 'string' | 'hash' | 'list' | 'set' | 'zset' | 'stream' | 'none' | 'unknown'

export interface DbInfo {
  index: number
  keys: number
  expires: number
}

export interface ScanKey {
  name: string
  type: RedisKeyType
}

export interface ScanResult {
  cursor: string
  keys: ScanKey[]
  done: boolean
}

export interface ScanParams {
  connectionId: string
  db: number
  pattern: string
  cursor?: string
  count?: number
}

export interface KeyValueEntry {
  field: string
  value: string
}

export interface ZSetEntry {
  member: string
  score: number
}

export interface KeyDetailCommon {
  key: string
  type: RedisKeyType
  /** -1 = 永久，-2 = Key 不存在 */
  ttl: number
  /** string 为字节长度，集合类型为元素个数 */
  size: number
}

export interface StringKeyDetail extends KeyDetailCommon {
  type: 'string'
  value: string
  truncated: boolean
  totalBytes: number
}

export interface HashKeyDetail extends KeyDetailCommon {
  type: 'hash'
  entries: KeyValueEntry[]
  cursor: string
  hasMore: boolean
}

export interface ListKeyDetail extends KeyDetailCommon {
  type: 'list'
  items: string[]
  offset: number
  hasMore: boolean
}

export interface SetKeyDetail extends KeyDetailCommon {
  type: 'set'
  members: string[]
  cursor: string
  hasMore: boolean
}

export interface ZSetKeyDetail extends KeyDetailCommon {
  type: 'zset'
  entries: ZSetEntry[]
  offset: number
  hasMore: boolean
}

/**
 * 兜底详情（stream / none / 模块自定义类型）。
 * type 字段与五个具体类型不重叠，保证联合类型可以正确收窄。
 */
export interface OpaqueKeyDetail extends KeyDetailCommon {
  type: Exclude<RedisKeyType, 'string' | 'hash' | 'list' | 'set' | 'zset'>
}

export type KeyDetail =
  | StringKeyDetail
  | HashKeyDetail
  | ListKeyDetail
  | SetKeyDetail
  | ZSetKeyDetail
  | OpaqueKeyDetail

export interface KeyDetailParams {
  connectionId: string
  db: number
  key: string
  /** 追加加载下一页（cursor 或 offset 二选一） */
  page?: { cursor?: string; offset?: number }
}

export type WriteOp =
  | { kind: 'string'; value: string }
  | { kind: 'hash-set'; field: string; value: string }
  | { kind: 'hash-del'; field: string }
  | { kind: 'list-set'; index: number; value: string }
  | { kind: 'list-push'; side: 'left' | 'right'; value: string }
  | { kind: 'list-del'; index: number }
  | { kind: 'set-add'; value: string }
  | { kind: 'set-del'; value: string }
  | { kind: 'zset-add'; member: string; score: number }
  | { kind: 'zset-del'; member: string }

export interface WriteParams {
  connectionId: string
  db: number
  key: string
  op: WriteOp
}

export interface DeleteKeyParams {
  connectionId: string
  db: number
  key: string
}

export interface SetTtlParams {
  connectionId: string
  db: number
  key: string
  /** 秒；-1 表示移除过期时间（持久化） */
  ttl: number
}

export interface ExecCommandParams {
  connectionId: string
  db: number
  command: string
}

export interface DbListResult {
  dbs: DbInfo[]
  version: string
}

export interface TestConnectionResult {
  version: string
}

export interface IpcResult<T> {
  ok: boolean
  data?: T
  error?: string
}

/** 「关于」弹窗所需的运行环境信息 */
export interface AppInfo {
  appVersion: string
  electron: string
  chrome: string
  node: string
}

/** 检查更新结果 */
export interface UpdateCheckResult {
  /** unavailable = 开发模式等场景不可用（更新源在打包时写入 app-update.yml） */
  status: 'unavailable' | 'latest' | 'available' | 'error'
  currentVersion: string
  latestVersion?: string
  releaseNotes?: string
  error?: string
}

/** preload 通过 contextBridge 暴露给渲染进程的安全 API（渲染进程禁止直连 Redis） */
export interface RendererApi {
  // 连接配置持久化（electron-store）
  listConnections(): Promise<IpcResult<ConnectionConfig[]>>
  saveConnection(config: ConnectionConfig): Promise<IpcResult<ConnectionConfig>>
  removeConnection(id: string): Promise<IpcResult<null>>

  // Redis 操作（全部在主进程执行）
  testConnection(config: ConnectionConfig): Promise<IpcResult<TestConnectionResult>>
  getDbList(connectionId: string): Promise<IpcResult<DbListResult>>
  scanKeys(params: ScanParams): Promise<IpcResult<ScanResult>>
  getKeyDetail(params: KeyDetailParams): Promise<IpcResult<KeyDetail>>
  setKeyValue(params: WriteParams): Promise<IpcResult<null>>
  deleteKey(params: DeleteKeyParams): Promise<IpcResult<number>>
  setTtl(params: SetTtlParams): Promise<IpcResult<null>>
  execCommand(params: ExecCommandParams): Promise<IpcResult<unknown>>
  disconnect(connectionId: string): Promise<IpcResult<null>>

  // 偏好与工具
  getTheme(): Promise<IpcResult<ThemeMode>>
  setTheme(theme: ThemeMode): Promise<IpcResult<null>>
  writeClipboard(text: string): Promise<IpcResult<null>>
  getPlatform(): Promise<IpcResult<string>>
  getAppInfo(): Promise<IpcResult<AppInfo>>
  /** 托盘「关于」触发时回调（渲染进程打开自绘 About 弹窗） */
  onShowAbout(callback: () => void): () => void

  // 检查更新（electron-updater，更新源打包时由 publish 配置写入 app-update.yml）
  checkUpdate(): Promise<IpcResult<UpdateCheckResult>>
  downloadUpdate(): Promise<IpcResult<null>>
  installUpdate(): Promise<IpcResult<null>>
  /** 托盘「检查更新」触发 / 下载进度回调 */
  onShowUpdate(callback: () => void): () => void
  onUpdateProgress(callback: (percent: number) => void): () => void

  // 自定义标题栏的窗口控制
  minimizeWindow(): Promise<IpcResult<null>>
  toggleMaximizeWindow(): Promise<IpcResult<null>>
  closeWindow(): Promise<IpcResult<null>>
  isWindowMaximized(): Promise<IpcResult<boolean>>
  /** 订阅窗口最大化状态变化，返回取消订阅函数 */
  onWindowState(callback: (maximized: boolean) => void): () => void
}
