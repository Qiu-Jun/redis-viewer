/**
 * ioredis 客户端工厂与连接级公共工具。
 * 单机 / 哨兵 / 集群三种模式在这里分派，上层只面对 AnyRedis（命令面一致，差异按 mode 处理）。
 */
import { Cluster, Redis } from 'ioredis'
import type { RedisOptions } from 'ioredis'
import type { ConnectionConfig, ConnectionMode } from '../../shared/ipc-types'
import { getMode } from '../../shared/connection'

export type AnyRedis = Redis | Cluster

/** 建连总超时：覆盖哨兵 / 集群的拓扑发现（connectTimeout 只管 TCP 握手） */
const CONNECT_TIMEOUT_MS = 15000

export function isClusterClient(client: AnyRedis): client is Cluster {
  return client instanceof Cluster
}

function retryStrategy(times: number): number {
  return Math.min(times * 200, 2000)
}

/**
 * 按连接模式创建客户端（lazyConnect，此时不建连；由调用方 connect 与释放）。
 * 集群的 TLS 作用于全部节点；哨兵模式下 TLS 开关只作用于数据节点，
 * 哨兵节点是否走 TLS 由 sentinel.tls 单独控制。
 */
export function createClient(
  mode: ConnectionMode,
  endpoint: { host: string; port: number },
  cfg: ConnectionConfig,
  db = cfg.db ?? 0
): AnyRedis {
  const tls = cfg.tls ? {} : undefined

  if (mode === 'cluster') {
    return new Cluster([{ host: endpoint.host, port: endpoint.port }], {
      lazyConnect: true,
      redisOptions: {
        password: cfg.password || undefined,
        tls,
        connectTimeout: 10000,
        maxRetriesPerRequest: 2
      }
    })
  }

  const base: RedisOptions = {
    password: cfg.password || undefined,
    db,
    tls,
    lazyConnect: true,
    connectTimeout: 10000,
    maxRetriesPerRequest: 2,
    retryStrategy
  }
  if (mode === 'sentinel' && cfg.sentinel?.name) {
    return new Redis({
      ...base,
      sentinels: [{ host: endpoint.host, port: endpoint.port }],
      name: cfg.sentinel.name,
      sentinelUsername: cfg.sentinel.username || undefined,
      sentinelPassword: cfg.sentinel.password || undefined,
      sentinelTLS: cfg.sentinel.tls ? {} : undefined
    })
  }
  return new Redis({ ...base, host: endpoint.host, port: endpoint.port })
}

/** 挂错误日志：ioredis 的 error 事件没有监听器时会作为未捕获异常抛出 */
export function watchClientErrors(client: AnyRedis, label: string, onError?: (err: Error) => void): void {
  client.on('error', (e: Error) => {
    console.error(`[redis:${label}]`, e.message)
    onError?.(e)
  })
  if (isClusterClient(client)) {
    client.on('node-error', (e: Error) => console.error(`[redis:${label}:node]`, e.message))
  }
}

/** 建连；超时或失败都由调用方负责 disconnect，避免半开连接泄漏 */
export async function connectClient(client: AnyRedis, timeout = CONNECT_TIMEOUT_MS): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`连接超时（${timeout / 1000} 秒），请检查地址与网络；哨兵 / 集群还需确认拓扑可用`)),
      timeout
    )
    client.connect().then(
      () => {
        clearTimeout(timer)
        resolve()
      },
      (err: Error) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

/** 读取服务端版本（INFO server），失败返回 unknown，不阻断连接 */
export async function fetchVersion(client: AnyRedis): Promise<string> {
  const info = await client.info('server')
  const m = /redis_version:([0-9.]+)/.exec(info)
  return m ? m[1] : 'unknown'
}

/** 集群主节点地址标识（与 Key 树分组、SCAN 定位使用同一套 host:port） */
export function nodeAddress(node: Redis): string {
  return `${node.options.host}:${node.options.port}`
}

/** 在集群中按地址找主节点；拓扑变化后找不到则报错提示刷新 */
export function findMasterNode(client: AnyRedis, address: string): AnyRedis {
  if (!isClusterClient(client)) return client
  const found = client.nodes('master').find((n) => nodeAddress(n) === address)
  if (!found) throw new Error(`未找到主节点 ${address}，集群拓扑可能已变化，请刷新后重试`)
  return found
}

function slotOwner(entry: unknown): string | null {
  if (entry == null || typeof entry !== 'object') return typeof entry === 'string' ? entry : null
  const first = (entry as unknown[])[0]
  return typeof first === 'string' ? first : null
}

/** 由 ioredis 的 slot 缓存推导每个主节点负责的 slot 区间摘要，如 "0-5460" */
export function masterSlotRanges(cluster: Cluster): Map<string, string> {
  const ranges = new Map<string, string>()
  const slots = cluster.slots
  if (!Array.isArray(slots) || slots.length !== 16384) return ranges

  const byOwner = new Map<string, [number, number][]>()
  let owner: string | null = null
  let start = 0
  const close = (end: number): void => {
    if (owner && end >= start) {
      const list = byOwner.get(owner) ?? []
      list.push([start, end])
      byOwner.set(owner, list)
    }
  }
  for (let s = 0; s <= 16384; s++) {
    const current = s < 16384 ? slotOwner(slots[s]) : null
    if (current === owner) continue
    close(s - 1)
    owner = current
    start = s
  }

  const fmt = ([a, b]: [number, number]): string => (a === b ? `${a}` : `${a}-${b}`)
  for (const [addr, list] of byOwner) {
    ranges.set(
      addr,
      list.length <= 3 ? list.map(fmt).join(', ') : `${fmt(list[0])} …（共 ${list.length} 段）`
    )
  }
  return ranges
}
