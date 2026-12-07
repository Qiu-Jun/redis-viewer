/**
 * 连接配置工具（主进程 / 渲染进程共用，不依赖 Node / DOM）。
 */
import type { ConnectionConfig, ConnectionMode, SentinelSettings, SshConfig } from './ipc-types'

export const MODE_LABEL: Readonly<Record<ConnectionMode, string>> = {
  standalone: '单机',
  sentinel: '哨兵',
  cluster: '集群'
}

/** 旧配置没有 mode 字段，一律按单机处理 */
export function getMode(cfg: Pick<ConnectionConfig, 'mode'> | null | undefined): ConnectionMode {
  return cfg?.mode === 'sentinel' || cfg?.mode === 'cluster' ? cfg.mode : 'standalone'
}

/** 地址描述：下拉框 / 导入预览用，如「哨兵 10.0.0.1:26379 · mymaster」 */
export function describeEndpoint(cfg: Pick<ConnectionConfig, 'host' | 'port' | 'mode' | 'sentinel'>): string {
  const mode = getMode(cfg)
  const addr = `${cfg.host}:${cfg.port}`
  if (mode === 'sentinel') {
    return `哨兵 ${addr}${cfg.sentinel?.name ? ` · ${cfg.sentinel.name}` : ''}`
  }
  return mode === 'cluster' ? `集群 ${addr}` : addr
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined
}

function intIn(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : fallback
}

function buildSsh(v: unknown): SshConfig | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const host = str(o.host)
  const username = str(o.username)
  if (!host || !username) return null
  return {
    host,
    port: intIn(o.port, 1, 65535, 22),
    username,
    password: str(o.password),
    privateKeyPath: str(o.privateKeyPath),
    passphrase: str(o.passphrase)
  }
}

function buildSentinel(v: unknown): SentinelSettings | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const name = str(o.name)
  if (!name) return null
  return {
    name,
    username: str(o.username),
    password: str(o.password),
    tls: o.tls === true
  }
}

/**
 * 把外部输入（导入文件）归一化为合法的 ConnectionConfig：只保留认识的字段并逐项校验类型，
 * 结构不合法（缺 host、哨兵缺 master 名称等）返回 null。id 合法时沿用，否则由调用方生成。
 */
export function normalizeConnectionConfig(input: unknown): ConnectionConfig | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const o = input as Record<string, unknown>
  const host = str(o.host)
  if (!host) return null

  const mode: ConnectionMode = o.mode === 'sentinel' || o.mode === 'cluster' ? o.mode : 'standalone'
  const sentinel = mode === 'sentinel' ? buildSentinel(o.sentinel) : null
  if (mode === 'sentinel' && !sentinel) return null

  return {
    id: str(o.id) ?? '',
    name: str(o.name) ?? '未命名',
    host,
    port: intIn(o.port, 1, 65535, 6379),
    password: str(o.password),
    // 集群只有 db0，导入文件里的 db 不保留
    db: mode === 'cluster' ? 0 : intIn(o.db, 0, 1_000_000, 0),
    tls: o.tls === true,
    remark: str(o.remark),
    // 哨兵 / 集群不支持 SSH 隧道，导入时直接丢弃，避免保存出一条无法使用的配置
    ssh: mode === 'standalone' ? buildSsh(o.ssh) : null,
    mode,
    sentinel
  }
}

/** 去掉密码类字段（导出连接配置时默认不含密码） */
export function stripSecrets(cfg: ConnectionConfig): ConnectionConfig {
  return {
    ...cfg,
    password: undefined,
    ssh: cfg.ssh ? { ...cfg.ssh, password: undefined, passphrase: undefined } : cfg.ssh,
    sentinel: cfg.sentinel ? { ...cfg.sentinel, password: undefined } : cfg.sentinel
  }
}
