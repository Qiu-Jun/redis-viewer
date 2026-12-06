/** 转义用户输入中的 Redis glob 通配符，用于 SCAN MATCH 模糊匹配 */
export function escapeGlob(input: string): string {
  return input.replace(/[\\*?[\]]/g, (m) => `\\${m}`)
}
