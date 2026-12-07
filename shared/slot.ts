/**
 * Redis Cluster slot 计算（CRC16/XMODEM，key 取首个 `{...}` hash tag）。
 * 主进程按 slot 分组后才能对集群批量 UNLINK；渲染进程用它展示 Key 所属 slot。
 */
const TABLE = (() => {
  const t = new Uint16Array(256)
  for (let i = 0; i < 256; i++) {
    let crc = i << 8
    for (let j = 0; j < 8; j++) {
      crc = crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1
    }
    t[i] = crc & 0xffff
  }
  return t
})()

export function crc16(input: Uint8Array): number {
  let crc = 0
  for (let i = 0; i < input.length; i++) {
    crc = ((crc << 8) & 0xffff) ^ TABLE[((crc >> 8) ^ input[i]) & 0xff]
  }
  return crc
}

/** 与 Redis 的 CLUSTER KEYSLOT 结果一致：仅按首个 `{tag}` 内的内容计算 */
export function keySlot(key: string): number {
  const s = key.indexOf('{')
  if (s >= 0) {
    const e = key.indexOf('}', s + 1)
    if (e > s + 1) key = key.slice(s + 1, e)
  }
  return crc16(new TextEncoder().encode(key)) % 16384
}
