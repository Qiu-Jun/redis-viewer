/**
 * Pub/Sub 订阅连接。
 * 连接进入订阅态后只能执行订阅类命令，因此每个连接单独维护一条订阅连接，不与命令连接共用；
 * 断开 / 切换 / 退出时随命令连接一起释放。消息在主进程合并（约 100ms 一批）再推给渲染进程，
 * 高频频道下不会把 IPC 打满。
 */
import type {
  PubSubMessage,
  PubSubState,
  PubSubSubscription,
  PubSubSubscribeParams,
  PubSubUnsubscribeParams
} from '../../shared/ipc-types'
import { getMode } from '../../shared/connection'
import { sendToRenderer } from './bridge'
import { connectClient, createClient, watchClientErrors, type AnyRedis } from './client'
import { findConnection } from './store'

/** 单条消息载荷上限：超出截断显示（只读预览，不影响 Redis 中的数据） */
const PAYLOAD_LIMIT = 64 * 1024
/** 一个下发周期内最多缓存的消息数，超出直接丢弃并计数 */
const PENDING_LIMIT = 5000
const FLUSH_INTERVAL_MS = 100

interface Subscriber {
  client: AnyRedis
  channels: Set<string>
  patterns: Set<string>
  lastError: string
}

interface PendingBatch {
  messages: PubSubMessage[]
  dropped: number
  timer: NodeJS.Timeout | null
}

/** connectionId -> 订阅连接 */
const subscribers = new Map<string, Subscriber>()
/** connectionId -> 待下发的消息批次 */
const batches = new Map<string, PendingBatch>()
/** 全局自增序号，渲染进程用它做列表 key */
let seq = 0

function emitState(connectionId: string, state: PubSubState['state'], error?: string): void {
  sendToRenderer('pubsub:state', { connectionId, state, error })
}

function clean(list?: string[]): string[] {
  return [...new Set((list ?? []).map((s) => s.trim()).filter(Boolean))]
}

function subscriptionOf(sub: Subscriber): PubSubSubscription {
  return { channels: [...sub.channels], patterns: [...sub.patterns] }
}

// ---------- 消息缓冲与合并下发 ----------

function push(connectionId: string, msg: Omit<PubSubMessage, 'id' | 'time'>): void {
  let batch = batches.get(connectionId)
  if (!batch) {
    batch = { messages: [], dropped: 0, timer: null }
    batches.set(connectionId, batch)
  }
  if (batch.messages.length >= PENDING_LIMIT) {
    batch.dropped++
  } else {
    const payload =
      msg.payload.length > PAYLOAD_LIMIT
        ? { payload: msg.payload.slice(0, PAYLOAD_LIMIT), truncated: true }
        : { payload: msg.payload }
    batch.messages.push({ ...msg, ...payload, id: ++seq, time: Date.now() })
  }
  if (!batch.timer) {
    batch.timer = setTimeout(() => flush(connectionId), FLUSH_INTERVAL_MS)
  }
}

/** 把缓冲的消息一次性推给渲染进程；订阅关闭时也会调用，保证尾包不丢 */
function flush(connectionId: string): void {
  const batch = batches.get(connectionId)
  if (!batch) return
  batches.delete(connectionId)
  if (batch.timer) clearTimeout(batch.timer)
  if (batch.messages.length || batch.dropped) {
    sendToRenderer('pubsub:message', { connectionId, messages: batch.messages, dropped: batch.dropped })
  }
}

// ---------- 订阅连接生命周期 ----------

function bind(sub: Subscriber, connectionId: string): void {
  const { client } = sub
  client.on('message', (channel: string, message: string) =>
    push(connectionId, { type: 'message', channel, payload: message })
  )
  client.on('pmessage', (pattern: string, channel: string, message: string) =>
    push(connectionId, { type: 'pmessage', pattern, channel, payload: message })
  )
  client.on('ready', () => {
    sub.lastError = ''
    emitState(connectionId, 'ready')
  })
  client.on('reconnecting', () => emitState(connectionId, 'reconnecting'))
  // 主动退订时 closeSubscriber 已经清理过，disconnect 随后触发的 end 不该再下发一次「已断开」
  client.on('end', () => {
    if (subscribers.get(connectionId) === sub) closeSubscriber(connectionId)
  })
}

async function getOrCreateSubscriber(connectionId: string): Promise<Subscriber> {
  const existing = subscribers.get(connectionId)
  if (existing && existing.client.status !== 'end') return existing
  closeSubscriber(connectionId)

  const cfg = findConnection(connectionId)
  if (!cfg) throw new Error('连接配置不存在，请先保存并选择连接')

  const client = createClient(getMode(cfg), { host: cfg.host, port: cfg.port }, cfg, 0)
  const sub: Subscriber = { client, channels: new Set(), patterns: new Set(), lastError: '' }
  subscribers.set(connectionId, sub)
  bind(sub, connectionId)
  watchClientErrors(client, `${cfg.name}/sub`, (err) => {
    // 重连期间同一个错误会反复抛出，只在内容变化时上报，避免刷屏
    if (err.message === sub.lastError) return
    sub.lastError = err.message
    emitState(connectionId, 'reconnecting', err.message)
  })
  emitState(connectionId, 'connecting')

  try {
    await connectClient(client)
  } catch (err) {
    closeSubscriber(connectionId)
    throw new Error(`订阅连接失败：${err instanceof Error ? err.message : String(err)}`)
  }
  return sub
}

/** 关闭订阅连接并下发状态；没有订阅连接时为空操作 */
export function closeSubscriber(connectionId: string): void {
  const sub = subscribers.get(connectionId)
  if (sub) {
    subscribers.delete(connectionId)
    try {
      sub.client.disconnect()
    } catch {
      /* ignore */
    }
  }
  flush(connectionId)
  emitState(connectionId, 'ended')
}

export function closeAllSubscribers(): void {
  for (const id of [...subscribers.keys()]) closeSubscriber(id)
}

/** 是否有活跃的订阅连接（闲置回收时据此跳过该连接） */
export function hasActiveSubscriber(connectionId: string): boolean {
  return subscribers.has(connectionId)
}

export async function pubsubSubscribe(params: PubSubSubscribeParams): Promise<PubSubSubscription> {
  const { connectionId } = params
  const channels = clean(params.channels)
  const patterns = clean(params.patterns)
  if (!channels.length && !patterns.length) throw new Error('请输入要订阅的频道或模式')

  const sub = await getOrCreateSubscriber(connectionId)
  if (channels.length) await sub.client.subscribe(...channels)
  if (patterns.length) await sub.client.psubscribe(...patterns)
  for (const c of channels) sub.channels.add(c)
  for (const p of patterns) sub.patterns.add(p)
  return subscriptionOf(sub)
}

export async function pubsubUnsubscribe(params: PubSubUnsubscribeParams): Promise<PubSubSubscription> {
  const { connectionId } = params
  const sub = subscribers.get(connectionId)
  if (!sub) return { channels: [], patterns: [] }

  const all = !params.channels?.length && !params.patterns?.length
  const channels = all ? [...sub.channels] : clean(params.channels)
  const patterns = all ? [...sub.patterns] : clean(params.patterns)

  // 连接可能正处于重连，取消订阅失败也不能阻塞面板关闭
  if (channels.length) await sub.client.unsubscribe(...channels).catch(() => {})
  if (patterns.length) await sub.client.punsubscribe(...patterns).catch(() => {})
  for (const c of channels) sub.channels.delete(c)
  for (const p of patterns) sub.patterns.delete(p)

  // 没有任何订阅时直接释放连接，不留空闲长连接
  if (!sub.channels.size && !sub.patterns.size) closeSubscriber(connectionId)
  return subscriptionOf(sub)
}
