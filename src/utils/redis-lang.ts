import { StreamLanguage } from '@codemirror/language'
import type { StreamParser } from '@codemirror/language'

/**
 * 极简 Redis 命令语法高亮：
 * 行首单词 -> 命令关键字；引号字符串 / 数字 -> 对应 token。
 * （官方无 @codemirror/lang-redis 包，这里用 StreamLanguage 自实现，避免引入不存在的依赖）
 */
const redisParser: StreamParser<Record<string, never>> = {
  name: 'redis',
  startState: () => ({}),
  token(stream): string | null {
    const atLineStart = stream.sol()
    if (stream.eatSpace()) return null
    if (stream.match(/^"[^"]*"?/) || stream.match(/^'[^']*'?/)) return 'string'
    if (stream.match(/^-?\d+(\.\d+)?/)) return 'number'
    if (stream.match(/[^\s"']+/)) {
      if (atLineStart) return 'keyword'
      return null
    }
    stream.next()
    return null
  }
}

export const redisLanguage = StreamLanguage.define(redisParser)
