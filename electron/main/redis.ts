/**
 * Redis 连接池与数据操作（仅主进程持有连接，渲染进程通过 IPC 访问）。
 * 支持单机 / 哨兵 / 集群三种模式：哨兵对上层完全透明；集群不支持 SELECT（仅 db0），
 * 无 Key 的全库操作（SCAN / INFO / SLOWLOG）按主节点逐个执行。
 * 约束（技术方案 三 / 十一）：
 *  - 遍历 Key 一律 SCAN，禁止 KEYS；
 *  - 单连接单实例、切换即释放、闲置回收；
 *  - 大 Value 截断预览、集合分页加载，SCAN 结果不落长驻内存。
 */
import type { ConnectionConfig, ConnectionMode, DbInfo, DeleteKeyParams, ExecCommandParams, KeyDetail, KeyDetailParams, KeyValueEntry, PubSubPublishParams, RedisKeyType, ScanKey, ScanParams, ScanResult, SetTtlParams, TestConnectionResult, WriteParams, ZSetEntry, DbListResult } from '../../shared/ipc-types'
import { COMMAND_MIN_VERSION, splitCommandArgs, versionLt } from '../../shared/commands'
import { getMode } from '../../shared/connection'
import {
  connectClient,
  createClient,
  fetchVersion,
  findMasterNode,
  isClusterClient,
  masterSlotRanges,
  nodeAddress,
  watchClientErrors,
  type AnyRedis
} from './client'
import { closeAllSubscribers, closeSubscriber, hasActiveSubscriber } from './pubsub'
import { findConnection } from './store'
import { createSshTunnel, type SshTunnel } from './ssh'

export { isClusterClient, nodeAddress }
export type { AnyRedis }

/** String 预览上限：超出仅截断预览并禁用编辑（512KB） */
const STRING_PREVIEW_LIMIT = 512 * 1024
/** Hash / Set / ZSet / List 每页元素数 */
const COLLECTION_PAGE_SIZE = 100
/** SCAN 每页建议数量 */
const SCAN_PAGE_SIZE = 200
/** 闲置连接自动回收阈值 */
const IDLE_TIMEOUT_MS = 30 * 60 * 1000

interface ManagedConnection {
  client: AnyRedis
  mode: ConnectionMode
  version: string
  db: number
  lastUsed: number
  tunnel: SshTunnel | null
}

/** connectionId -> 连接实例，统一管理生命周期 */
const connections = new Map<string, ManagedConnection>()

/** 取连接配置生效的模式（旧配置缺省为单机） */
function modeOf(cfg: ConnectionConfig): ConnectionMode {
  return getMode(cfg)
}

/**
 * 解析实际入口地址：SSH 隧道只支持单机。
 * 哨兵 / 集群会向客户端下发内网节点地址（数据节点、其它哨兵 / 集群节点），
 * 单端口转发无法覆盖这些地址，隧道后必然连不上，因此直接忽略 ssh 配置。
 */
async function resolveEndpoint(cfg: ConnectionConfig, onTunnelDown?: () => void): Promise<{ endpoint: { host: string; port: number }; tunnel: SshTunnel | null }> {
  if (modeOf(cfg) !== 'standalone' || !cfg.ssh?.host) {
    return { endpoint: { host: cfg.host, port: cfg.port }, tunnel: null }
  }
  const tunnel = await createSshTunnel(cfg.ssh, { host: cfg.host, port: cfg.port }, onTunnelDown)
  return { endpoint: { host: '127.0.0.1', port: tunnel.port }, tunnel }
}

/** 建立（含 SSH 隧道的）新连接 */
async function createManaged(cfg: ConnectionConfig): Promise<ManagedConnection> {
  const mode = modeOf(cfg)
  // 隧道意外断开时销毁关联连接，下次操作按需重建
  const { endpoint, tunnel } = await resolveEndpoint(cfg, () => destroyConnection(cfg.id))

  const client = createClient(mode, endpoint, cfg)
  watchClientErrors(client, cfg.name)

  try {
    await connectClient(client)
  } catch (err) {
    client.disconnect()
    await tunnel?.close().catch(() => {})
    throw new Error(`连接失败：${err instanceof Error ? err.message : String(err)}`)
  }

  const version = await fetchVersion(client).catch(() => 'unknown')
  return { client, mode, version, db: cfg.db ?? 0, lastUsed: Date.now(), tunnel }
}

export function destroyConnection(id: string): void {
  const conn = connections.get(id)
  if (!conn) return
  connections.delete(id)
  try {
    conn.client.disconnect()
  } catch {
    /* ignore */
  }
  if (conn.tunnel) conn.tunnel.close().catch(() => {})
  // 订阅连接随命令连接一起释放（切换即释放）
  closeSubscriber(id)
}

export function destroyAllConnections(): void {
  for (const id of [...connections.keys()]) destroyConnection(id)
  closeAllSubscribers()
}

async function getOrCreate(id: string): Promise<ManagedConnection> {
  const existing = connections.get(id)
  if (existing && existing.client.status !== 'end') {
    existing.lastUsed = Date.now()
    return existing
  }
  destroyConnection(id)

  const cfg = findConnection(id)
  if (!cfg) throw new Error('连接配置不存在，请先保存并选择连接')

  // 并发调用时复用同一个创建中的 Promise，避免重复建连
  let creating = creationQueues.get(id)
  if (!creating) {
    creating = createManaged(cfg)
      .then((managed) => {
        connections.set(id, managed)
        creationQueues.delete(id)
        return managed
      })
      .catch((err) => {
        creationQueues.delete(id)
        throw err
      })
    creationQueues.set(id, creating)
  }
  return creating
}

const creationQueues = new Map<string, Promise<ManagedConnection>>()

/** 每连接操作串行化：并发 SELECT 与业务命令交错会导致跨 db 读写 */
const opQueues = new Map<string, Promise<unknown>>()

function enqueue<T>(id: string, job: () => Promise<T>): Promise<T> {
  const prev = opQueues.get(id) ?? Promise.resolve()
  const run = prev.then(job, job)
  opQueues.set(
    id,
    run.catch(() => {})
  )
  return run
}

/**
 * 在串行队列中执行一条 Redis 操作。
 * 单机 / 哨兵：db >= 0 时先切换到目标库（-1 = 沿用当前库）。
 * 集群：只有 db0，此时 db 仅是 Key 树的主节点分组序号，不参与路由，
 * 命令按 key 的 slot 自动路由；限定节点的操作（SCAN 等）由调用方用 findMasterNode 定位。
 */
export function withClient<T>(id: string, db: number, fn: (client: AnyRedis) => Promise<T>): Promise<T> {
  return enqueue(id, async () => {
    const conn = await getOrCreate(id)
    if (!isClusterClient(conn.client) && db >= 0 && conn.db !== db) {
      await conn.client.select(db)
      conn.db = db
    }
    conn.lastUsed = Date.now()
    return fn(conn.client)
  })
}

/** 连接当前生效的模式与服务端版本（批量操作据此选择 DEL / UNLINK） */
export function metaOf(id: string): { mode: ConnectionMode; version: string } {
  const conn = connections.get(id)
  return { mode: conn?.mode ?? 'standalone', version: conn?.version ?? '' }
}

/** 闲置连接回收：长期未使用的连接主动断开，下次操作时惰性重建 */
export function reapIdleConnections(maxIdleMs = IDLE_TIMEOUT_MS): void {
  const now = Date.now()
  for (const [id, conn] of connections) {
    // 有订阅在监听的连接不算闲置：Pub/Sub 面板长时间挂着收消息是正常用法
    if (now - conn.lastUsed > maxIdleMs && !hasActiveSubscriber(id)) {
      console.log(`[redis] 回收闲置连接: ${id}`)
      destroyConnection(id)
    }
  }
}

/** 解析 INFO keyspace 中的 `dbN:keys=..,expires=..` 行 */
export function parseKeyspace(info: string): Map<number, { keys: number; expires: number }> {
  const map = new Map<number, { keys: number; expires: number }>()
  for (const line of info.split('\n')) {
    const m = /^db(\d+):(.+)$/.exec(line.trim())
    if (!m) continue
    const stats: Record<string, string> = {}
    for (const pair of m[2].split(',')) {
      const [k, v] = pair.split('=')
      if (k && v !== undefined) stats[k] = v
    }
    map.set(Number(m[1]), { keys: Number(stats.keys || 0), expires: Number(stats.expires || 0) })
  }
  return map
}

/** 测试连通性：使用临时连接，返回服务端版本与拓扑摘要，测试完立即释放 */
export async function testConnection(cfg: ConnectionConfig): Promise<TestConnectionResult> {
  const mode = modeOf(cfg)
  const { endpoint, tunnel } = await resolveEndpoint(cfg)

  const client = createClient(mode, endpoint, cfg)
  watchClientErrors(client, `${cfg.name}(test)`)
  try {
    await connectClient(client)
    const version = await fetchVersion(client)
    let detail: string | undefined
    if (isClusterClient(client)) {
      detail = `集群 · ${client.nodes('master').length} 主 ${client.nodes('slave').length} 从`
    } else if (mode === 'sentinel') {
      // 连上后 socket 的对端就是哨兵选出的当前 master
      const peer = client.stream as { remoteAddress?: string; remotePort?: number } | undefined
      const master = peer?.remoteAddress ? ` → ${peer.remoteAddress}:${peer.remotePort}` : ''
      detail = `哨兵 ${cfg.sentinel?.name ?? ''}${master}`
    }
    return { version, mode, detail }
  } finally {
    client.disconnect()
    if (tunnel) tunnel.close().catch(() => {})
  }
}

/** 集群：每个主节点一组（集群只有 db0），Key 树按主节点分组扫描 */
async function getClusterDbList(conn: ManagedConnection): Promise<DbListResult> {
  const cluster = conn.client
  if (!isClusterClient(cluster)) throw new Error('内部错误：连接模式与客户端类型不一致')
  const masters = cluster.nodes('master')
  const ranges = masterSlotRanges(cluster)

  const dbs: DbInfo[] = new Array(masters.length)
  await Promise.all(
    masters.map(async (node, i) => {
      const address = nodeAddress(node)
      let keys = 0
      let expires = 0
      try {
        const db0 = parseKeyspace(await node.info('keyspace')).get(0)
        keys = db0?.keys ?? 0
        expires = db0?.expires ?? 0
      } catch {
        /* 节点暂不可达时计数显示为 0，不影响其它节点 */
      }
      dbs[i] = { index: i, keys, expires, node: address, slots: ranges.get(address) }
    })
  )
  return {
    dbs,
    version: conn.version,
    mode: 'cluster',
    summary: `集群 · ${masters.length} 主 ${cluster.nodes('slave').length} 从`
  }
}

/** 获取 Key 树的分组列表：单机 / 哨兵为 DB 列表（含 Key 数量），集群为主节点列表 */
export async function getDbList(connectionId: string): Promise<DbListResult> {
  const conn = await getOrCreate(connectionId)
  if (conn.mode === 'cluster') return getClusterDbList(conn)

  let databases = 16
  try {
    const res = (await conn.client.config('GET', 'databases')) as unknown as string[]
    const n = parseInt(res?.[1], 10)
    if (n > 0) databases = n
  } catch {
    /* 部分实例通过 ACL 禁用了 CONFIG，退回默认 16 */
  }

  const keymap = parseKeyspace(await conn.client.info('keyspace'))
  const dbs: DbInfo[] = []
  for (let i = 0; i < databases; i++) {
    dbs.push({ index: i, keys: keymap.get(i)?.keys ?? 0, expires: keymap.get(i)?.expires ?? 0 })
  }
  const cfg = findConnection(connectionId)
  const summary = conn.mode === 'sentinel' ? `哨兵 ${cfg?.sentinel?.name ?? ''}` : '单机'
  return { dbs, version: conn.version, mode: conn.mode, summary }
}

async function fetchTypes(client: AnyRedis, names: string[]): Promise<RedisKeyType[]> {
  if (!names.length) return []
  const pipe = client.pipeline()
  for (const name of names) pipe.type(name)
  const res = await pipe.exec()
  return (res ?? []).map(([err, t]) => (err ? 'unknown' : (t as RedisKeyType)))
}

/**
 * SCAN 分页扫描。SCAN 可能返回空页，这里内部重试直到拿到非空页或扫描结束。
 * 集群模式下按 node（主节点地址）只在该节点上扫描；没传时退回首个主节点，
 * 避免对整个 Cluster 实例做跨 slot 的 TYPE pipeline。
 */
export async function scanKeys(params: ScanParams): Promise<ScanResult> {
  const { connectionId, db, pattern } = params
  const count = params.count ?? SCAN_PAGE_SIZE

  return withClient(connectionId, db, async (client) => {
    const target = isClusterClient(client)
      ? findMasterNode(client, params.node ?? nodeAddress(client.nodes('master')[0]))
      : client
    let cursor = params.cursor ?? '0'
    const names: string[] = []
    for (let i = 0; i < 10; i++) {
      const res = await target.scan(cursor, 'MATCH', pattern || '*', 'COUNT', String(count))
      cursor = res[0]
      names.push(...res[1])
      if (names.length > 0 || cursor === '0') break
    }
    const types = await fetchTypes(target, names)
    const keys: ScanKey[] = names
      .map((name, idx) => ({ name, type: types[idx] }))
      .filter((k) => k.type !== 'none')
    return { cursor, keys, done: cursor === '0' }
  })
}

/** 获取 Key 详情：类型 + TTL + 首页数据（大 Key 分页/截断，禁止整段灌入编辑器） */
export async function getKeyDetail(params: KeyDetailParams): Promise<KeyDetail> {
  const { connectionId, db, key } = params
  const page = params.page

  return withClient(connectionId, db, async (client) => {
    const type = (await client.type(key)) as RedisKeyType
    const ttl = await client.ttl(key)

    if (type === 'none') return { key, type, ttl: -2, size: 0 }

    switch (type) {
      case 'string': {
        const totalBytes = await client.strlen(key)
        if (totalBytes > STRING_PREVIEW_LIMIT) {
          const value = await client.getrange(key, 0, STRING_PREVIEW_LIMIT - 1)
          return { key, type, ttl, size: totalBytes, value, truncated: true, totalBytes }
        }
        const value = (await client.get(key)) ?? ''
        return { key, type, ttl, size: totalBytes, value, truncated: false, totalBytes }
      }

      case 'hash': {
        const size = await client.hlen(key)
        let cursor = page?.cursor ?? '0'
        const flat: string[] = []
        for (let i = 0; i < 10; i++) {
          const res = await client.hscan(key, cursor, 'COUNT', String(COLLECTION_PAGE_SIZE))
          cursor = res[0]
          flat.push(...res[1])
          if (flat.length > 0 || cursor === '0') break
        }
        const entries: KeyValueEntry[] = []
        for (let i = 0; i + 1 < flat.length; i += 2) {
          entries.push({ field: flat[i], value: flat[i + 1] })
        }
        return { key, type, ttl, size, entries, cursor, hasMore: cursor !== '0' }
      }

      case 'list': {
        const size = await client.llen(key)
        const offset = page?.offset ?? 0
        const items = await client.lrange(key, offset, offset + COLLECTION_PAGE_SIZE - 1)
        return { key, type, ttl, size, items, offset, hasMore: offset + items.length < size }
      }

      case 'set': {
        const size = await client.scard(key)
        let cursor = page?.cursor ?? '0'
        const members: string[] = []
        for (let i = 0; i < 10; i++) {
          const res = await client.sscan(key, cursor, 'COUNT', String(COLLECTION_PAGE_SIZE))
          cursor = res[0]
          members.push(...res[1])
          if (members.length > 0 || cursor === '0') break
        }
        return { key, type, ttl, size, members, cursor, hasMore: cursor !== '0' }
      }

      case 'zset': {
        const size = await client.zcard(key)
        const offset = page?.offset ?? 0
        const flat = await client.zrange(key, offset, offset + COLLECTION_PAGE_SIZE - 1, 'WITHSCORES')
        const entries: ZSetEntry[] = []
        for (let i = 0; i + 1 < flat.length; i += 2) {
          entries.push({ member: flat[i], score: Number(flat[i + 1]) })
        }
        return { key, type, ttl, size, entries, offset, hasMore: offset + entries.length < size }
      }

      case 'stream': {
        const size = await client.xlen(key)
        return { key, type, ttl, size }
      }

      default:
        return { key, type, ttl, size: 0 }
    }
  })
}

/** 写入 / 修改 Key 值（按 op 分派），String 写入保留原 TTL */
export async function setKeyValue(params: WriteParams): Promise<void> {
  const { connectionId, db, key, op } = params

  return withClient(connectionId, db, async (client) => {
    switch (op.kind) {
      case 'string': {
        const version = metaOf(connectionId).version
        if (!versionLt(version, '6.0.0')) {
          await client.set(key, op.value, 'KEEPTTL')
        } else {
          // 低版本兼容：先读 TTL 再带过期写入
          const ttl = await client.ttl(key)
          if (ttl > 0) await client.set(key, op.value, 'EX', ttl)
          else await client.set(key, op.value)
        }
        return
      }
      case 'hash-set':
        await client.hset(key, op.field, op.value)
        return
      case 'hash-del':
        await client.hdel(key, op.field)
        return
      case 'list-set':
        await client.lset(key, op.index, op.value)
        return
      case 'list-push':
        if (op.side === 'left') await client.lpush(key, op.value)
        else await client.rpush(key, op.value)
        return
      case 'list-del': {
        // LREM 按值删除有误删风险，这里用唯一哨兵值按索引精确删除
        const tombstone = `__redisviewer_del_${Date.now()}_${Math.floor(Math.random() * 1e6)}__`
        await client.multi().lset(key, op.index, tombstone).lrem(key, 1, tombstone).exec()
        return
      }
      case 'set-add':
        await client.sadd(key, op.value)
        return
      case 'set-del':
        await client.srem(key, op.value)
        return
      case 'zset-add':
        await client.zadd(key, op.score, op.member)
        return
      case 'zset-del':
        await client.zrem(key, op.member)
        return
    }
  })
}

export async function deleteKey(params: DeleteKeyParams): Promise<number> {
  const { connectionId, db, key } = params
  return withClient(connectionId, db, (client) => client.del(key))
}

export async function setTtl(params: SetTtlParams): Promise<void> {
  const { connectionId, db, key, ttl } = params
  return withClient(connectionId, db, async (client) => {
    if (ttl < 0) await client.persist(key)
    else await client.expire(key, ttl)
  })
}

/** PUBLISH 走普通命令连接（订阅连接处于订阅态，不能执行其它命令） */
export async function publishMessage(params: PubSubPublishParams): Promise<number> {
  const { connectionId, channel, message } = params
  return withClient(connectionId, 0, (client) => client.publish(channel, message))
}

/**
 * 会独占连接、使其无法再执行普通命令的命令：控制台一律拒绝，
 * 订阅类请走 Pub/Sub 面板（独立订阅连接）。
 */
const BLOCKED_COMMANDS = [
  'SUBSCRIBE',
  'PSUBSCRIBE',
  'SSUBSCRIBE',
  'UNSUBSCRIBE',
  'PUNSUBSCRIBE',
  'SUNSUBSCRIBE',
  'MONITOR',
  'SYNC',
  'PSYNC'
]

/** 把 ioredis 回复规范化为可跨 IPC 传递的纯数据（Buffer -> UTF-8 字符串） */
export function normalizeReply(value: unknown): unknown {
  if (value === undefined) return null
  if (Buffer.isBuffer(value)) return value.toString('utf8')
  if (Array.isArray(value)) return value.map(normalizeReply)
  return value
}

/** 执行原生命令：解析引号参数、按版本拦截不支持的命令、规范化回显结果 */
export async function execCommand(params: ExecCommandParams): Promise<unknown> {
  const { connectionId, db, command } = params
  const args = splitCommandArgs(command)
  if (!args.length) throw new Error('命令不能为空')

  const cmd = args[0].toUpperCase()
  if (BLOCKED_COMMANDS.includes(cmd)) {
    throw new Error(`${cmd} 会独占当前连接，请在「Pub/Sub」面板中订阅监听`)
  }
  if (cmd === 'SELECT') {
    const n = Number(args[1])
    if (!Number.isInteger(n) || n < 0) throw new Error('SELECT 参数无效')
  }

  return withClient(connectionId, db, async (client) => {
    if (cmd === 'SELECT' && isClusterClient(client)) {
      throw new Error('Redis Cluster 仅支持 db0，不支持 SELECT')
    }

    const min = COMMAND_MIN_VERSION[cmd]
    const version = metaOf(connectionId).version
    if (min && versionLt(version, min)) {
      throw new Error(`当前 Redis 版本为 ${version}，${cmd} 需要 ≥ ${min}`)
    }

    const reply = await (client.call as (...a: unknown[]) => Promise<unknown>)(...args)

    // 控制台执行 SELECT 后同步记录当前 DB，保持与界面一致
    const conn = connections.get(connectionId)
    if (cmd === 'SELECT' && conn) conn.db = Number(args[1])
    return normalizeReply(reply)
  })
}
