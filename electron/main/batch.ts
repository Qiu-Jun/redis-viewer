/**
 * 批量删除与导出。
 * 约束：
 *  - 删除分批执行；集群下一条命令里的多个 Key 必须同一 slot，先按 slot 分组再 UNLINK；
 *  - 导出以 Buffer 读取，非 UTF-8 数据在 JSON 中以 base64 原样保留，保证无损；
 *  - 逐 Key 流式写文件，不把全部导出数据堆在内存里；取消或失败时删除半成品文件。
 */
import { createWriteStream, promises as fs } from 'node:fs'
import type { Writable } from 'node:stream'
import type {
  BatchProgress,
  ConnectionConfig,
  DeleteKeysParams,
  DeleteKeysResult,
  ExportFormat,
  ExportKeysParams,
  ExportKeysResult,
  KeyRef,
  RedisKeyType
} from '../../shared/ipc-types'
import { versionLt } from '../../shared/commands'
import { getMode } from '../../shared/connection'
import { keySlot } from '../../shared/slot'
import { isClusterClient, metaOf, withClient, type AnyRedis } from './redis'
import { findConnection } from './store'

/** 删除：每批命令携带的 Key 数 */
const DELETE_CHUNK = 500
/** 导出：集合类每次读取的元素数 */
const EXPORT_PAGE = 1000
/** 导出命令文件：每行命令携带的元素数 */
const COMMAND_CHUNK = 100

type ProgressSink = (progress: BatchProgress) => void

interface BatchContext {
  report(done: number, total: number): void
  cancelled(): boolean
}

const runningJobs = new Set<string>()
const cancelledJobs = new Set<string>()

/** 请求取消该连接正在执行的批量任务（没有在跑的任务时不留标记，避免误伤下一次） */
export function cancelBatch(connectionId: string): void {
  if (runningJobs.has(connectionId)) cancelledJobs.add(connectionId)
}

async function runBatch<T>(
  connectionId: string,
  kind: BatchProgress['kind'],
  onProgress: ProgressSink,
  job: (ctx: BatchContext) => Promise<T>
): Promise<T> {
  runningJobs.add(connectionId)
  cancelledJobs.delete(connectionId)
  try {
    return await job({
      cancelled: () => cancelledJobs.has(connectionId),
      report: (done, total) => onProgress({ connectionId, kind, done, total })
    })
  } finally {
    runningJobs.delete(connectionId)
    cancelledJobs.delete(connectionId)
  }
}

function dedupe(refs: KeyRef[]): KeyRef[] {
  const seen = new Set<string>()
  const out: KeyRef[] = []
  for (const ref of refs) {
    const id = `${ref.db}\u0000${ref.key}`
    if (seen.has(id)) continue
    seen.add(id)
    out.push(ref)
  }
  return out
}

function groupByDb(refs: KeyRef[]): Map<number, string[]> {
  const groups = new Map<number, string[]>()
  for (const ref of refs) {
    const list = groups.get(ref.db)
    if (list) list.push(ref.key)
    else groups.set(ref.db, [ref.key])
  }
  return groups
}

// ---------- 批量删除 ----------

async function unlinkChunk(client: AnyRedis, version: string, keys: string[]): Promise<number> {
  // UNLINK 在后台线程回收内存，不阻塞 Redis 主线程（4.0 以下退回 DEL）
  if (versionLt(version, '4.0.0')) return client.del(keys)
  if (!isClusterClient(client)) return client.unlink(keys)

  const bySlot = new Map<number, string[]>()
  for (const key of keys) {
    const slot = keySlot(key)
    const group = bySlot.get(slot)
    if (group) group.push(key)
    else bySlot.set(slot, [key])
  }
  let removed = 0
  for (const group of bySlot.values()) removed += await client.unlink(group)
  return removed
}

export function deleteKeys(params: DeleteKeysParams, onProgress: ProgressSink): Promise<DeleteKeysResult> {
  const { connectionId } = params
  const refs = dedupe(params.keys)
  if (!refs.length) return Promise.reject(new Error('未选择任何 Key'))

  return runBatch(connectionId, 'delete', onProgress, async (ctx) => {
    const result: DeleteKeysResult = { removed: 0, failed: 0, cancelled: false }
    const { version } = metaOf(connectionId)
    let done = 0
    for (const [db, keys] of groupByDb(refs)) {
      for (let i = 0; i < keys.length; i += DELETE_CHUNK) {
        if (ctx.cancelled()) {
          result.cancelled = true
          return result
        }
        const chunk = keys.slice(i, i + DELETE_CHUNK)
        try {
          result.removed += await withClient(connectionId, db, (client) => unlinkChunk(client, version, chunk))
        } catch (err) {
          // 一批失败通常意味着连接已不可用，继续跑剩下的批次只会逐批超时，这里直接中止
          const message = err instanceof Error ? err.message : String(err)
          console.error('[redis:deleteKeys]', message)
          result.failed = chunk.length
          result.error = message
          done += chunk.length
          break
        }
        done += chunk.length
        ctx.report(done, refs.length)
      }
      if (result.error) break
    }
    return result
  })
}

// ---------- 导出 ----------

/** 一条导出记录的内存形态：值保持 Buffer，序列化时再决定文本 / base64 */
interface RawRecord {
  db: number
  key: string
  type: RedisKeyType
  /** 秒；-1 = 永久 */
  ttl: number
  /** string / list / set：扁平元素；hash / zset：成对元素（field,value / member,score） */
  values: Buffer[]
  /** stream 类型的条目 */
  streams?: { id: string; flat: Buffer[] }[]
}

type ReadOutcome =
  | { kind: 'ok'; record: RawRecord }
  | { kind: 'missing' }
  | { kind: 'unsupported' }

type Pair = [Buffer, Buffer]

function bufferArray(value: unknown): Buffer[] {
  return (value as Buffer[]) ?? []
}

/** SSCAN 全量遍历；迭代期间集合被修改时同一成员可能重复出现，按成员去重 */
async function collectSet(client: AnyRedis, key: string): Promise<Buffer[]> {
  const seen = new Map<string, Buffer>()
  let cursor = '0'
  do {
    const res = (await client.callBuffer('SSCAN', key, cursor, 'COUNT', String(EXPORT_PAGE))) as unknown as [
      Buffer,
      Buffer[]
    ]
    cursor = res[0].toString()
    for (const member of res[1]) seen.set(member.toString('hex'), member)
  } while (cursor !== '0')
  return [...seen.values()]
}

async function collectHash(client: AnyRedis, key: string): Promise<Pair[]> {
  const seen = new Map<string, Pair>()
  let cursor = '0'
  do {
    const res = (await client.callBuffer('HSCAN', key, cursor, 'COUNT', String(EXPORT_PAGE))) as unknown as [
      Buffer,
      Buffer[]
    ]
    cursor = res[0].toString()
    const flat = res[1]
    for (let i = 0; i + 1 < flat.length; i += 2) seen.set(flat[i].toString('hex'), [flat[i], flat[i + 1]])
  } while (cursor !== '0')
  return [...seen.values()]
}

async function collectZSet(client: AnyRedis, key: string): Promise<Pair[]> {
  const seen = new Map<string, Pair>()
  const size = await client.zcard(key)
  for (let start = 0; start < size; start += EXPORT_PAGE) {
    const flat = bufferArray(
      await client.callBuffer('ZRANGE', key, String(start), String(start + EXPORT_PAGE - 1), 'WITHSCORES')
    )
    for (let i = 0; i + 1 < flat.length; i += 2) seen.set(flat[i].toString('hex'), [flat[i], flat[i + 1]])
  }
  return [...seen.values()]
}

async function collectList(client: AnyRedis, key: string): Promise<Buffer[]> {
  const size = await client.llen(key)
  const out: Buffer[] = []
  for (let start = 0; start < size; start += EXPORT_PAGE) {
    out.push(
      ...bufferArray(await client.callBuffer('LRANGE', key, String(start), String(start + EXPORT_PAGE - 1)))
    )
  }
  return out
}

async function collectStream(client: AnyRedis, key: string): Promise<NonNullable<RawRecord['streams']>> {
  const out: NonNullable<RawRecord['streams']> = []
  let start = '-'
  for (;;) {
    const page = (await client.callBuffer('XRANGE', key, start, '+', 'COUNT', String(EXPORT_PAGE))) as unknown as [
      Buffer,
      Buffer[]
    ][]
    for (const [id, flat] of page) out.push({ id: id.toString(), flat })
    if (page.length < EXPORT_PAGE) break
    start = `(${out[out.length - 1].id}`
  }
  return out
}

async function readRecord(client: AnyRedis, ref: KeyRef): Promise<ReadOutcome> {
  const { key } = ref
  const type = (await client.type(key)) as RedisKeyType
  const pttl = await client.pttl(key)
  if (type === 'none' || pttl === -2) return { kind: 'missing' }
  // 集群只有 db0：ref.db 只是 Key 树的主节点分组序号，不能写进导出文件
  const base = { db: isClusterClient(client) ? 0 : ref.db, key, type, ttl: pttl > 0 ? Math.ceil(pttl / 1000) : -1 }

  switch (type) {
    case 'string': {
      const value = (await client.callBuffer('GET', key)) as Buffer | null
      return value ? { kind: 'ok', record: { ...base, values: [value] } } : { kind: 'missing' }
    }
    case 'hash':
      return { kind: 'ok', record: { ...base, values: (await collectHash(client, key)).flat() } }
    case 'set':
      return { kind: 'ok', record: { ...base, values: await collectSet(client, key) } }
    case 'list':
      return { kind: 'ok', record: { ...base, values: await collectList(client, key) } }
    case 'zset':
      return { kind: 'ok', record: { ...base, values: (await collectZSet(client, key)).flat() } }
    case 'stream':
      return { kind: 'ok', record: { ...base, values: [], streams: await collectStream(client, key) } }
    default:
      // 模块自定义类型（ReJSON / TimeSeries 等）没有通用的导出方式
      return { kind: 'unsupported' }
  }
}

/** 非法 UTF-8 字节会被解码成 U+FFFD，无法还原时改用 base64 原样保留 */
function decode(buf: Buffer): string | { $binary: string } {
  const text = buf.toString('utf8')
  return Buffer.from(text, 'utf8').equals(buf) ? text : { $binary: buf.toString('base64') }
}

function toScore(buf: Buffer): number | string {
  const n = Number(buf.toString())
  return Number.isFinite(n) ? n : buf.toString()
}

function pairsOf(values: Buffer[]): Pair[] {
  const pairs: Pair[] = []
  for (let i = 0; i + 1 < values.length; i += 2) pairs.push([values[i], values[i + 1]])
  return pairs
}

function toJsonRecord(rec: RawRecord): string {
  let value: unknown
  switch (rec.type) {
    case 'hash':
      value = pairsOf(rec.values).map(([f, v]) => [decode(f), decode(v)])
      break
    case 'zset':
      value = pairsOf(rec.values).map(([m, s]) => [decode(m), toScore(s)])
      break
    case 'stream':
      value = (rec.streams ?? []).map((entry) => ({
        id: entry.id,
        fields: pairsOf(entry.flat).map(([f, v]) => [decode(f), decode(v)])
      }))
      break
    // String 导出为标量（文本，或非 UTF-8 时的 { $binary }），而不是单元素数组
    case 'string':
      value = decode(rec.values[0])
      break
    default:
      value = rec.values.map(decode)
  }
  return JSON.stringify({ db: rec.db, key: rec.key, type: rec.type, ttl: rec.ttl, value })
}

/** 单个 ASCII 字节在双引号内的转义形式；>= 0x80 的字节只在非 UTF-8 数据里出现 */
function escapeByte(byte: number): string {
  switch (byte) {
    case 0x22:
      return '\\"'
    case 0x5c:
      return '\\\\'
    case 0x0a:
      return '\\n'
    case 0x0d:
      return '\\r'
    case 0x09:
      return '\\t'
    default:
      return byte < 0x20 || byte === 0x7f || byte >= 0x80
        ? `\\x${byte.toString(16).padStart(2, '0')}`
        : String.fromCharCode(byte)
  }
}

/**
 * 按 redis-cli 的输入解析规则（sdssplitargs）转义参数，生成的文本可用 `redis-cli < 文件` 回放。
 * 含空白 / 引号 / 控制字符的参数加双引号；二进制字节写成 \xHH。
 * UTF-8 文本按码点写出（中文、emoji 原样保留），不能按字节拆，否则会被当成 Latin-1 变成乱码。
 */
function quoteArg(buf: Buffer): string {
  const text = buf.toString('utf8')
  const isUtf8 = Buffer.from(text, 'utf8').equals(buf)
  if (isUtf8 && /^[^\s"'\\\x00-\x1f\x7f]+$/.test(text)) return text

  const parts: string[] = ['"']
  if (isUtf8) {
    for (const ch of text) {
      const code = ch.codePointAt(0) ?? 0
      parts.push(code < 0x80 ? escapeByte(code) : ch)
    }
  } else {
    for (const byte of buf) parts.push(escapeByte(byte))
  }
  parts.push('"')
  return parts.join('')
}

function toCommandText(rec: RawRecord): string {
  const key = quoteArg(Buffer.from(rec.key, 'utf8'))
  const lines: string[] = []

  switch (rec.type) {
    case 'string':
      lines.push(`SET ${key} ${quoteArg(rec.values[0])}`)
      break
    case 'list':
    case 'set': {
      const verb = rec.type === 'list' ? 'RPUSH' : 'SADD'
      for (let i = 0; i < rec.values.length; i += COMMAND_CHUNK) {
        lines.push(`${verb} ${key} ${rec.values.slice(i, i + COMMAND_CHUNK).map(quoteArg).join(' ')}`)
      }
      break
    }
    case 'hash':
    case 'zset': {
      const pairs = pairsOf(rec.values)
      for (let i = 0; i < pairs.length; i += COMMAND_CHUNK) {
        const args = pairs
          .slice(i, i + COMMAND_CHUNK)
          .map(([a, b]) => (rec.type === 'hash' ? `${quoteArg(a)} ${quoteArg(b)}` : `${b.toString()} ${quoteArg(a)}`))
          .join(' ')
        lines.push(`${rec.type === 'hash' ? 'HSET' : 'ZADD'} ${key} ${args}`)
      }
      break
    }
    case 'stream':
      for (const entry of rec.streams ?? []) {
        const fields = pairsOf(entry.flat)
          .map(([f, v]) => `${quoteArg(f)} ${quoteArg(v)}`)
          .join(' ')
        lines.push(fields ? `XADD ${key} ${entry.id} ${fields}` : `XADD ${key} ${entry.id}`)
      }
      break
  }

  if (rec.ttl > 0) lines.push(`EXPIRE ${key} ${rec.ttl}`)
  return lines.length ? `${lines.join('\n')}\n` : ''
}

function fileHeader(format: ExportFormat, cfg: ConnectionConfig | null | undefined): string {
  if (format === 'commands') return ''
  const meta = {
    app: 'RedisViewer',
    type: 'redis-key-export',
    version: 1,
    exportedAt: new Date().toISOString(),
    connection: { name: cfg?.name ?? '', mode: cfg ? getMode(cfg) : 'standalone' }
  }
  return `${JSON.stringify(meta, null, 2).slice(0, -2)},\n  "keys": [\n`
}

/** 文件尾：把 keys 数组和外层对象依次闭合 */
function fileFooter(format: ExportFormat): string {
  return format === 'commands' ? '' : '\n  ]\n}\n'
}

/** 逐段写文件并处理背压；任何写入错误都通过返回的 Promise 抛出 */
function openWriter(filePath: string): { write(text: string): Promise<void>; end(): Promise<void>; abort(): Promise<void> } {
  const ws: Writable = createWriteStream(filePath, { encoding: 'utf8' })
  // 错误经 write / end 的 Promise 抛出；这里只防止没有监听器的 error 事件变成未捕获异常
  ws.on('error', () => {})

  return {
    write: (text) =>
      new Promise<void>((resolve, reject) => {
        if (!text) {
          resolve()
          return
        }
        if (ws.write(text, (err?: Error | null) => err && reject(err))) {
          resolve()
          return
        }
        ws.once('drain', () => resolve())
        ws.once('error', reject)
      }),
    end: () =>
      new Promise<void>((resolve, reject) => ws.end((err?: Error | null) => (err ? reject(err) : resolve()))),
    // 放弃时要等句柄真正关闭：Windows 上句柄未释放前删除文件会失败
    abort: () =>
      new Promise<void>((resolve) => {
        if (ws.closed) {
          resolve()
          return
        }
        const timer = setTimeout(resolve, 3000)
        ws.once('close', () => {
          clearTimeout(timer)
          resolve()
        })
        ws.destroy()
      })
  }
}

async function discard(filePath: string): Promise<void> {
  // 句柄释放可能略有延迟，重试几次；实在删不掉也只是一个半成品文件，不向上抛错
  for (let i = 0; i < 5; i++) {
    try {
      await fs.unlink(filePath)
      return
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
}

export function exportKeys(params: ExportKeysParams, onProgress: ProgressSink): Promise<ExportKeysResult> {
  const { connectionId, filePath, format } = params
  const refs = dedupe(params.keys)
  if (!refs.length) return Promise.reject(new Error('未选择任何 Key'))

  return runBatch(connectionId, 'export', onProgress, async (ctx) => {
    const result: ExportKeysResult = { path: filePath, count: 0, missing: 0, unsupported: 0, cancelled: false }
    const writer = openWriter(filePath)
    // 命令格式：记录跨库时先写 SELECT，保证回放到原来的库
    let selectedDb = -1
    try {
      await writer.write(fileHeader(format, findConnection(connectionId)))
      for (let i = 0; i < refs.length; i++) {
        if (ctx.cancelled()) {
          result.cancelled = true
          break
        }
        const ref = refs[i]
        const outcome = await withClient(connectionId, ref.db, (client) => readRecord(client, ref))
        if (outcome.kind === 'missing') {
          result.missing++
        } else if (outcome.kind === 'unsupported') {
          result.unsupported++
        } else {
          if (format === 'commands' && outcome.record.db !== selectedDb) {
            await writer.write(`SELECT ${outcome.record.db}\n`)
            selectedDb = outcome.record.db
          }
          const text = format === 'json' ? toJsonRecord(outcome.record) : toCommandText(outcome.record)
          // JSON 是数组字面量，记录之间用逗号分隔
          await writer.write(format === 'json' ? `${result.count ? ',\n' : ''}    ${text}` : text)
          result.count++
        }
        ctx.report(i + 1, refs.length)
      }
      if (!result.cancelled) {
        await writer.write(fileFooter(format))
        await writer.end()
      }
    } catch (err) {
      await writer.abort()
      await discard(filePath)
      throw err
    }

    if (result.cancelled) {
      await writer.abort()
      await discard(filePath)
    }
    return result
  })
}
