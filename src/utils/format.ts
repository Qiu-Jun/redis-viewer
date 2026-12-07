/**
 * 通用数值 / 时间格式化（不依赖 Vue 与 Naive UI）。
 * 入参不是有限数字时统一返回 '-'，便于直接渲染 INFO 等外部数据。
 */

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '-'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let n = bytes
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${n.toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

/** 大数缩写：1.2k / 3.4M / 5.6B，万以下原样显示 */
export function formatCount(n: number): string {
  if (!Number.isFinite(n)) return '-'
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`
  if (n >= 1e4) return `${(n / 1e3).toFixed(1)}k`
  return n.toLocaleString('en-US')
}

/** 慢查询耗时（微秒） */
export function formatDurationUs(us: number): string {
  if (!Number.isFinite(us)) return '-'
  if (us < 1000) return `${us} µs`
  if (us < 1e6) return `${(us / 1000).toFixed(us < 1e4 ? 1 : 0)} ms`
  return `${(us / 1e6).toFixed(2)} s`
}

/** INFO 的 uptime_in_seconds -> 「3 天 4 小时」 */
export function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '-'
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  if (d > 0) return `${d} 天 ${h} 小时`
  if (h > 0) return `${h} 小时 ${m} 分`
  return `${m} 分 ${s} 秒`
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0')

/** 毫秒时间戳 -> HH:mm:ss */
export function formatClock(ms: number): string {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 毫秒时间戳 -> HH:mm:ss.mmm */
export function formatClockMs(ms: number): string {
  const d = new Date(ms)
  return `${formatClock(ms)}.${pad(d.getMilliseconds(), 3)}`
}

/** 毫秒时间戳 -> YYYY-MM-DD HH:mm:ss */
export function formatDateTime(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${formatClock(ms)}`
}
