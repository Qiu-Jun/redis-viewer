/** 将 ioredis 回显结果格式化为类 redis-cli 的可读文本 */
export function formatRedisReply(reply: unknown): string {
  const lines: string[] = []
  formatInto(reply, 0, lines)
  return lines.join('\n')
}

function formatInto(value: unknown, depth: number, out: string[]): void {
  const pad = '  '.repeat(depth)
  if (value === null || value === undefined) {
    out.push(`${pad}(nil)`)
    return
  }
  if (typeof value === 'number') {
    out.push(`${pad}(integer) ${value}`)
    return
  }
  if (typeof value === 'string') {
    out.push(pad + (value === '' ? '""' : value))
    return
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      out.push(`${pad}(empty list or set)`)
      return
    }
    value.forEach((item, i) => {
      const inner: string[] = []
      formatInto(item, 0, inner)
      inner.forEach((line, j) => out.push(`${pad}${j === 0 ? `${i + 1}) ` : '   '}${line}`))
    })
    return
  }
  out.push(pad + JSON.stringify(value))
}
