/**
 * 跨进程共享类型：主进程 / preload / 渲染进程共用。
 * 所有 IPC 调用统一返回 IpcResult 包装，避免渲染进程收到裸异常。
 */

export type ThemeMode = 'light' | 'dark'

/**
 * 连接模式：单机 / 哨兵 / 集群。
 * 缺省（已保存的旧配置）一律按单机处理。
 */
export type ConnectionMode = 'standalone' | 'sentinel' | 'cluster'

export interface SshConfig {
  host: string
  port: number
  username: string
  password?: string
  privateKeyPath?: string
  passphrase?: string
}

/**
 * 哨兵参数（mode = sentinel 时必填）。
 * 哨兵节点地址取连接自身的 host / port，只需填一个入口，其余哨兵由 Redis 自动发现。
 */
export interface SentinelSettings {
  /** master group 名称 */
  name: string
  /** 哨兵节点 ACL 用户名 / 密码（可选，数据节点密码仍用 ConnectionConfig.password） */
  username?: string
  password?: string
  /** 哨兵节点也走 TLS（数据节点的 TLS 由 ConnectionConfig.tls 控制） */
  tls?: boolean
}

export interface ConnectionConfig {
  id: string
  name: string
  /** 单机 / 集群：节点地址；哨兵：哨兵入口地址 */
  host: string
  port: number
  /** 数据节点密码（集群为各节点共用的密码） */
  password?: string
  db: number
  tls: boolean
  remark?: string
  /** 仅单机模式支持 SSH 隧道（哨兵 / 集群会下发内网节点地址，单端口转发无法覆盖） */
  ssh?: SshConfig | null
  mode?: ConnectionMode
  sentinel?: SentinelSettings | null
}

export type RedisKeyType = 'string' | 'hash' | 'list' | 'set' | 'zset' | 'stream' | 'none' | 'unknown'

export interface DbInfo {
  /** 单机 / 哨兵：DB 序号；集群：主节点序号（仅作分组标识） */
  index: number
  keys: number
  expires: number
  /** 仅集群模式：主节点地址 host:port，Key 树按主节点分组扫描 */
  node?: string
  /** 仅集群模式：该主节点负责的 slot 区间摘要，如 "0-5460" */
  slots?: string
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
  /** 仅集群模式：限定在该主节点上扫描（host:port） */
  node?: string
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

/**
 * 定位一个 Key。
 * 单机 / 哨兵：db 是库序号；集群：db 只是 Key 树的主节点分组序号，命令按 key 的 slot 自动路由。
 */
export interface KeyRef {
  db: number
  key: string
}

export interface DeleteKeysParams {
  connectionId: string
  keys: KeyRef[]
}

export interface DeleteKeysResult {
  removed: number
  /** 批量删除中途失败时，失败那一批的 Key 数 */
  failed: number
  /** 失败原因；有值表示任务被提前中止，剩余 Key 未处理 */
  error?: string
  cancelled: boolean
}

export type ExportFormat = 'json' | 'commands'

export interface ExportKeysParams {
  connectionId: string
  keys: KeyRef[]
  filePath: string
  format: ExportFormat
}

export interface ExportKeysResult {
  path: string
  /** 成功写入的 Key 数 */
  count: number
  /** 导出期间已不存在（过期 / 被删除）的 Key 数 */
  missing: number
  /** 不支持导出的类型数（模块自定义类型等） */
  unsupported: number
  cancelled: boolean
}

/** 批量删除 / 导出的进度事件（主进程 -> 渲染进程） */
export interface BatchProgress {
  connectionId: string
  kind: 'delete' | 'export'
  done: number
  total: number
}

export interface DbListResult {
  dbs: DbInfo[]
  version: string
  mode: ConnectionMode
  /** 模式摘要，如「集群 · 3 主 3 从」「哨兵 mymaster」 */
  summary: string
}

export interface TestConnectionResult {
  version: string
  mode: ConnectionMode
  /** 拓扑摘要，如「集群 · 3 主 3 从」「哨兵 mymaster → 127.0.0.1:6379」 */
  detail?: string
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

// ---------------- Pub/Sub ----------------

export interface PubSubMessage {
  id: number
  /** 接收时间（毫秒时间戳） */
  time: number
  type: 'message' | 'pmessage'
  channel: string
  /** type = pmessage 时命中的模式 */
  pattern?: string
  /** 超过主进程单条上限时截断 */
  payload: string
  truncated?: boolean
}

/** 主进程合并下发的一批消息（约 100ms 一批，降低高频频道下的 IPC 开销） */
export interface PubSubBatch {
  connectionId: string
  messages: PubSubMessage[]
  /** 本批次因超出主进程缓冲上限而丢弃的条数 */
  dropped: number
}

export interface PubSubState {
  connectionId: string
  state: 'connecting' | 'ready' | 'reconnecting' | 'ended'
  error?: string
}

export interface PubSubSubscription {
  channels: string[]
  patterns: string[]
}

export interface PubSubSubscribeParams {
  connectionId: string
  channels?: string[]
  patterns?: string[]
}

export interface PubSubUnsubscribeParams {
  connectionId: string
  /** 缺省 = 取消该连接的全部订阅 */
  channels?: string[]
  patterns?: string[]
}

export interface PubSubPublishParams {
  connectionId: string
  channel: string
  message: string
}

// ---------------- Info 监控 / 慢查询 ----------------

export interface InfoField {
  key: string
  value: string
}

export interface InfoSection {
  /** 小写段名，如 server / clients / memory / stats / replication / keyspace */
  name: string
  fields: InfoField[]
}

export interface ServerInfoResult {
  mode: ConnectionMode
  sections: InfoSection[]
  /** 原始 INFO 文本（集群模式为首个主节点的文本） */
  raw: string
  /** 集群模式：参与 keyspace 聚合的主节点数 */
  nodeCount?: number
}

export interface SlowLogEntry {
  id: number
  /** Unix 秒 */
  timestamp: number
  /** 耗时，微秒 */
  duration: number
  /** 命令与参数 */
  args: string[]
  clientAddress?: string
  clientName?: string
  /** 集群模式：产生该记录的主节点 */
  node?: string
}

export interface SlowLogResult {
  entries: SlowLogEntry[]
  /** SLOWLOG LEN（集群为各主节点之和） */
  length: number
  /** CONFIG slowlog-log-slower-than（微秒），读取失败（如 ACL 禁用 CONFIG）为 undefined */
  slowerThan?: number
  /** CONFIG slowlog-max-len */
  maxLength?: number
}

export interface SlowLogParams {
  connectionId: string
  count: number
}

// ---------------- 连接配置导入 / 导出 ----------------

/** 连接配置导出文件结构 */
export interface ConnectionExportFile {
  app: 'RedisViewer'
  type: 'connection-export'
  version: 1
  exportedAt: string
  connections: ConnectionConfig[]
}

/** 读取导入文件后的预览 */
export interface ImportPreview {
  fileName: string
  /** 通过校验的连接（id 合法时沿用文件中的 id） */
  connections: ConnectionConfig[]
  /** 文件中无法识别的条目数 */
  invalid: number
  /** 本地已存在相同 ID 的连接（导入即覆盖） */
  existingIds: string[]
}

export interface ExportConnectionsParams {
  ids: string[]
  /** 是否包含密码（Redis / 哨兵 / SSH），默认不包含 */
  includePasswords: boolean
}

export interface FilePickResult {
  cancelled: boolean
  filePath?: string
}

export interface FileFilter {
  name: string
  extensions: string[]
}

export interface SaveFileOptions {
  defaultPath: string
  filters: FileFilter[]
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

  // 批量删除 / 导出
  deleteKeys(params: DeleteKeysParams): Promise<IpcResult<DeleteKeysResult>>
  exportKeys(params: ExportKeysParams): Promise<IpcResult<ExportKeysResult>>
  /** 取消该连接正在执行的批量删除 / 导出 */
  cancelBatch(connectionId: string): Promise<IpcResult<null>>
  onBatchProgress(callback: (progress: BatchProgress) => void): () => void

  // Pub/Sub（订阅走主进程的独立订阅连接，不占用命令连接）
  pubsubSubscribe(params: PubSubSubscribeParams): Promise<IpcResult<PubSubSubscription>>
  pubsubUnsubscribe(params: PubSubUnsubscribeParams): Promise<IpcResult<PubSubSubscription>>
  pubsubPublish(params: PubSubPublishParams): Promise<IpcResult<number>>
  onPubSubMessage(callback: (batch: PubSubBatch) => void): () => void
  onPubSubState(callback: (state: PubSubState) => void): () => void

  // Info 监控 / 慢查询
  getServerInfo(connectionId: string): Promise<IpcResult<ServerInfoResult>>
  getSlowLog(params: SlowLogParams): Promise<IpcResult<SlowLogResult>>
  resetSlowLog(connectionId: string): Promise<IpcResult<null>>

  // 连接配置导入 / 导出
  exportConnections(params: ExportConnectionsParams): Promise<IpcResult<{ path: string; count: number } | null>>
  /** 打开文件对话框并解析；取消返回 null，格式不合法返回错误 */
  readConnectionFile(): Promise<IpcResult<ImportPreview | null>>
  /** 批量保存（按 id 覆盖）导入的连接 */
  saveConnections(configs: ConnectionConfig[]): Promise<IpcResult<null>>

  // 偏好与工具
  getTheme(): Promise<IpcResult<ThemeMode>>
  setTheme(theme: ThemeMode): Promise<IpcResult<null>>
  writeClipboard(text: string): Promise<IpcResult<null>>
  getPlatform(): Promise<IpcResult<string>>
  getAppInfo(): Promise<IpcResult<AppInfo>>
  /** 弹出保存文件对话框（导出文件用） */
  showSaveDialog(options: SaveFileOptions): Promise<IpcResult<FilePickResult>>
  /** 在文件管理器中显示该文件 */
  showItemInFolder(path: string): Promise<IpcResult<null>>
  /** 全局快捷键（显示 / 隐藏主窗口）；空字符串 = 未启用 */
  getHotkey(): Promise<IpcResult<string>>
  setHotkey(accelerator: string): Promise<IpcResult<null>>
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
