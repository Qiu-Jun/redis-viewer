/**
 * 由 src/assets/logo.svg 生成全平台图标：
 *   build/icon.png            1024x1024 主图标
 *   build/icon.ico            Windows（16/32/48/64/256，PNG-in-ICO）
 *   build/icon.icns           macOS（32~1024，PNG chunk）
 *   build/icons/NxN.png       Linux（electron-builder 目录约定）
 *
 * 用法：npm run icons
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const svgPath = path.join(root, 'src/assets/logo.svg')
const svg = fs.readFileSync(svgPath)

const PNG_SIZES = [1024, 512, 256, 128, 64, 48, 32, 16]

async function renderPng(size) {
  // SVG 画布为 1024，按目标尺寸换算渲染密度，避免缩放发虚
  const density = Math.max(1, Math.round((72 * size) / 1024))
  return sharp(svg, { density })
    .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer()
}

/** 组装 PNG-in-ICO（Vista+ 支持，Electron/NSIS 均接受） */
function buildIco(entries) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(entries.length, 4)

  const dir = Buffer.alloc(16 * entries.length)
  let offset = header.length + dir.length
  entries.forEach(({ size, png }, i) => {
    const base = i * 16
    dir.writeUInt8(size >= 256 ? 0 : size, base) // 宽（256 用 0 表示）
    dir.writeUInt8(size >= 256 ? 0 : size, base + 1) // 高
    dir.writeUInt8(0, base + 2) // palette
    dir.writeUInt8(0, base + 3) // reserved
    dir.writeUInt16LE(1, base + 4) // planes
    dir.writeUInt16LE(32, base + 6) // bpp
    dir.writeUInt32LE(png.length, base + 8) // 数据长度
    dir.writeUInt32LE(offset, base + 12) // 数据偏移
    offset += png.length
  })

  return Buffer.concat([header, dir, ...entries.map((e) => e.png)])
}

/** 组装 ICNS（各尺寸直接嵌 PNG） */
function buildIcns(chunks) {
  const parts = []
  let total = 8
  for (const { type, png } of chunks) {
    const head = Buffer.alloc(8)
    head.write(type, 0, 'ascii')
    head.writeUInt32BE(8 + png.length, 4)
    parts.push(head, png)
    total += 8 + png.length
  }
  const header = Buffer.alloc(8)
  header.write('icns', 0, 'ascii')
  header.writeUInt32BE(total, 4)
  return Buffer.concat([header, ...parts])
}

async function main() {
  const buildDir = path.join(root, 'build')
  const linuxDir = path.join(buildDir, 'icons')
  fs.mkdirSync(linuxDir, { recursive: true })

  const pngs = new Map()
  for (const size of PNG_SIZES) {
    pngs.set(size, await renderPng(size))
  }

  // 主图标 + Linux 目录
  fs.writeFileSync(path.join(buildDir, 'icon.png'), pngs.get(1024))
  for (const size of [512, 256, 128, 64, 32]) {
    fs.writeFileSync(path.join(linuxDir, `${size}x${size}.png`), pngs.get(size))
  }

  // Windows ICO
  const ico = buildIco([16, 32, 48, 64, 256].map((size) => ({ size, png: pngs.get(size) })))
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico)

  // macOS ICNS（ic11=32, ic12=64, ic07=128, ic08=256, ic09=512, ic10=1024）
  const icns = buildIcns([
    { type: 'ic11', png: pngs.get(32) },
    { type: 'ic12', png: pngs.get(64) },
    { type: 'ic07', png: pngs.get(128) },
    { type: 'ic08', png: pngs.get(256) },
    { type: 'ic09', png: pngs.get(512) },
    { type: 'ic10', png: pngs.get(1024) }
  ])
  fs.writeFileSync(path.join(buildDir, 'icon.icns'), icns)

  console.log('图标已生成到 build/：')
  console.log('  icon.png / icon.ico / icon.icns / icons/NxN.png')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
