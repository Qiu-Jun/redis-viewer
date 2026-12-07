/**
 * 连接配置导入 / 导出。
 * 导出默认去掉密码（Redis / 哨兵 / SSH），需要时由用户显式勾选；
 * 导入时逐条校验并归一化，只保留认识的字段。
 */
import { app, dialog } from 'electron'
import type { BrowserWindow } from 'electron'
import { promises as fs } from 'node:fs'
import { basename, join } from 'node:path'
import type { ConnectionConfig, ConnectionExportFile, ExportConnectionsParams, ImportPreview } from '../../shared/ipc-types'
import { normalizeConnectionConfig, stripSecrets } from '../../shared/connection'
import { listConnections, newConnectionId } from './store'

/** 导入文件大小上限：连接配置是很小的 JSON，超过说明选错了文件 */
const MAX_FILE_BYTES = 1024 * 1024

const JSON_FILTER = { name: 'JSON', extensions: ['json'] }

function timeStamp(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

function downloadsDir(): string {
  try {
    return app.getPath('downloads')
  } catch {
    return app.getPath('home')
  }
}

export async function exportConnections(
  params: ExportConnectionsParams,
  parent?: BrowserWindow
): Promise<{ path: string; count: number } | null> {
  const selected = listConnections().filter((c) => params.ids.includes(c.id))
  if (!selected.length) throw new Error('请至少选择一个连接')
  const connections = selected.map((c) => (params.includePasswords ? c : stripSecrets(c)))

  const options = {
    title: '导出连接配置',
    defaultPath: join(downloadsDir(), `redisviewer-connections-${timeStamp()}.json`),
    filters: [JSON_FILTER]
  }
  const { canceled, filePath } = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options)
  if (canceled || !filePath) return null

  const file: ConnectionExportFile = {
    app: 'RedisViewer',
    type: 'connection-export',
    version: 1,
    exportedAt: new Date().toISOString(),
    connections
  }
  await fs.writeFile(filePath, `${JSON.stringify(file, null, 2)}\n`, 'utf8')
  return { path: filePath, count: connections.length }
}

/** 弹出打开对话框并解析文件；用户取消返回 null，格式不合法抛错 */
export async function readConnectionFile(parent?: BrowserWindow): Promise<ImportPreview | null> {
  const options = { title: '导入连接配置', properties: ['openFile' as const], filters: [JSON_FILTER] }
  const { canceled, filePaths } = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)
  const filePath = filePaths[0]
  if (canceled || !filePath) return null

  const stat = await fs.stat(filePath)
  if (stat.size > MAX_FILE_BYTES) throw new Error('文件过大，不是有效的连接配置文件')

  let parsed: unknown
  try {
    parsed = JSON.parse(await fs.readFile(filePath, 'utf8'))
  } catch {
    throw new Error('文件不是合法的 JSON')
  }
  const root = parsed as { connections?: unknown } | null
  const rawList = Array.isArray(parsed) ? parsed : Array.isArray(root?.connections) ? root?.connections : null
  if (!rawList) throw new Error('未识别的文件格式：需要 RedisViewer 导出的连接配置文件')

  const connections: ConnectionConfig[] = []
  const seen = new Set<string>()
  let invalid = 0
  for (const item of rawList as unknown[]) {
    const cfg = normalizeConnectionConfig(item)
    if (!cfg) {
      invalid++
      continue
    }
    // 没有 id、或同一文件内 id 重复时生成新 id，避免导入后互相覆盖
    if (!cfg.id || seen.has(cfg.id)) cfg.id = newConnectionId()
    seen.add(cfg.id)
    connections.push(cfg)
  }

  const existing = new Set(listConnections().map((c) => c.id))
  return {
    fileName: basename(filePath),
    connections,
    invalid,
    existingIds: connections.filter((c) => existing.has(c.id)).map((c) => c.id)
  }
}
