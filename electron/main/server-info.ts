/**
 * Info 监控与慢查询。
 * INFO 文本在主进程解析为分段结构，速率 / 命中率等派生指标由渲染进程基于采样序列计算。
 */
import type { InfoSection, ServerInfoResult, SlowLogEntry, SlowLogParams, SlowLogResult } from '../../shared/ipc-types'
import { isClusterClient, metaOf, nodeAddress, normalizeReply, parseKeyspace, withClient } from './redis'

/**
 * 解析 INFO 文本：`# 段名` 开头是分段标题，其余为 key:value。
 * 没有任何标题时（如 CLUSTER INFO）全部归入 fallback 段。
 */
export function parseInfo(text: string, fallback = 'info'): InfoSection[] {
  const sections: InfoSection[] = []
  let current: InfoSection | null = null
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#')) {
      current = { name: line.slice(1).trim().toLowerCase() || fallback, fields: [] }
      sections.push(current)
      continue
    }
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    if (!current) {
      current = { name: fallback, fields: [] }
      sections.push(current)
    }
    current.fields.push({ key: line.slice(0, idx), value: line.slice(idx + 1) })
  }
  return sections
}

function fulfilled<T>(results: PromiseSettledResult<T>[]): T[] {
  return results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
}

/**
 * 读取 INFO。集群模式下 keyspace 段替换为全部主节点的合计（各主节点只有 db0），
 * 其余指标取自首个可读的主节点，并额外附带 CLUSTER INFO。
 */
export async function getServerInfo(connectionId: string): Promise<ServerInfoResult> {
  return withClient(connectionId, 0, async (client) => {
    if (!isClusterClient(client)) {
      const raw = await client.info()
      return { mode: metaOf(connectionId).mode, sections: parseInfo(raw), raw }
    }

    const masters = client.nodes('master')
    const infos = await Promise.allSettled(masters.map((n) => n.info()))
    const first = fulfilled(infos)[0]
    if (first === undefined) throw new Error('无法从任何主节点读取 INFO')

    const sections = parseInfo(first)
    let keys = 0
    let expires = 0
    for (const info of fulfilled(infos)) {
      for (const stats of parseKeyspace(info).values()) {
        keys += stats.keys
        expires += stats.expires
      }
    }
    const keyspace: InfoSection = {
      name: 'keyspace',
      fields: [{ key: 'db0', value: `keys=${keys},expires=${expires}` }]
    }
    const idx = sections.findIndex((s) => s.name === 'keyspace')
    if (idx >= 0) sections[idx] = keyspace
    else sections.push(keyspace)

    const clusterInfo = parseInfo(await client.cluster('INFO').catch(() => ''), 'cluster')
    if (clusterInfo.length) sections.push(...clusterInfo)

    return { mode: 'cluster', sections, raw: first, nodeCount: fulfilled(infos).length }
  })
}

function parseSlowLogItem(raw: unknown, node?: string): SlowLogEntry | null {
  const arr = normalizeReply(raw)
  if (!Array.isArray(arr) || arr.length < 4) return null
  const [id, timestamp, duration, args, address, name] = arr as [number, number, number, unknown, unknown, unknown]
  return {
    id: Number(id),
    timestamp: Number(timestamp),
    duration: Number(duration),
    args: Array.isArray(args) ? args.map((a) => String(a)) : [],
    clientAddress: typeof address === 'string' && address ? address : undefined,
    clientName: typeof name === 'string' && name ? name : undefined,
    node
  }
}

function toInt(v: unknown): number | undefined {
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

/** 慢查询列表；集群模式下逐个主节点读取并合并（按时间倒序），length 为各主节点条数之和 */
export async function getSlowLog(params: SlowLogParams): Promise<SlowLogResult> {
  const { connectionId, count } = params
  return withClient(connectionId, 0, async (client) => {
    const nodes = isClusterClient(client) ? client.nodes('master') : [client]
    const logs = await Promise.allSettled(nodes.map((n) => n.slowlog('GET', String(count))))

    const entries: SlowLogEntry[] = []
    nodes.forEach((node, i) => {
      const res = logs[i]
      if (res.status !== 'fulfilled') return
      const address = nodes.length > 1 ? nodeAddress(node) : undefined
      for (const item of (res.value as unknown[]) ?? []) {
        const entry = parseSlowLogItem(item, address)
        if (entry) entries.push(entry)
      }
    })
    entries.sort((a, b) => b.timestamp - a.timestamp || b.id - a.id)

    const lens = await Promise.allSettled(nodes.map(async (n) => toInt(await n.slowlog('LEN')) ?? 0))
    const length = fulfilled(lens).reduce((sum, v) => sum + v, 0)

    // 阈值与容量来自 CONFIG；ACL 禁用 CONFIG 时静默忽略
    let slowerThan: number | undefined
    let maxLength: number | undefined
    try {
      const cfg = (await nodes[0].config('GET', 'slowlog-log-slower-than', 'slowlog-max-len')) as unknown as string[]
      slowerThan = toInt(cfg?.[1])
      maxLength = toInt(cfg?.[3])
    } catch {
      /* ignore */
    }
    return { entries, length, slowerThan, maxLength }
  })
}

/** 清空慢查询日志（不可恢复，渲染进程负责二次确认） */
export async function resetSlowLog(connectionId: string): Promise<void> {
  await withClient(connectionId, 0, async (client) => {
    const nodes = isClusterClient(client) ? client.nodes('master') : [client]
    await Promise.allSettled(nodes.map((n) => n.slowlog('RESET')))
  })
}
