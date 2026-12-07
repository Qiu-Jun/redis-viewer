/**
 * Redis 命令解析与版本兼容工具（主进程 / 渲染进程共用）。
 */

/** 破坏性命令：执行前需要用户二次确认 */
export const DANGEROUS_COMMANDS: ReadonlySet<string> = new Set([
  'FLUSHALL',
  'FLUSHDB',
  'SHUTDOWN',
  'SWAPDB',
  'RESET',
  'DEBUG'
])

/** 常见命令的最低 Redis 版本要求，用于版本兼容提示 */
export const COMMAND_MIN_VERSION: Readonly<Record<string, string>> = {
  UNLINK: '4.0.0',
  ACL: '6.0.0',
  GETDEL: '6.2.0',
  GETEX: '6.2.0',
  COPY: '6.2.0',
  FAILOVER: '6.2.0',
  LMPOP: '7.0.0',
  ZMPOP: '7.0.0',
  SINTERCARD: '7.0.0',
  FUNCTION: '7.0.0',
  WAITAOF: '7.2.0'
}

/** 比较两个 Redis 版本号：a < b 时返回 true */
export function versionLt(a: string, b: string): boolean {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x !== y) return x < y
  }
  return false
}

/**
 * 把命令参数拼成单行可读文本（慢查询展示 / 复制用）。
 * 含空白或引号的参数加双引号并转义，保证能原样贴回命令控制台执行。
 */
export function formatCommandArgs(args: string[]): string {
  return args
    .map((arg) => {
      if (/^[^\s"'\\]+$/.test(arg)) return arg
      const escaped = arg
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
        .replace(/\t/g, '\\t')
      return `"${escaped}"`
    })
    .join(' ')
}

/**
 * 解析命令行参数：按空白分隔，支持单/双引号与反斜杠转义。
 * 引号未闭合时抛出异常。
 */
export function splitCommandArgs(input: string): string[] {
  const args: string[] = []
  let cur = ''
  let started = false
  let quote: '"' | "'" | null = null

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quote) {
      if (ch === '\\' && i + 1 < input.length) {
        cur += input[i + 1]
        i++
        continue
      }
      if (ch === quote) {
        quote = null
        continue
      }
      cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      started = true
    } else if (/\s/.test(ch)) {
      if (started) {
        args.push(cur)
        cur = ''
        started = false
      }
    } else {
      cur += ch
      started = true
    }
  }

  if (quote) throw new Error('命令解析失败：引号未闭合')
  if (started) args.push(cur)
  return args
}
