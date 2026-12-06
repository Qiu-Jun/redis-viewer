/**
 * 应用更新（electron-updater）。
 *
 * 更新源不需要用户配置：打包时由 electron-builder 的 publish 配置
 * 写入 app-update.yml（resources/ 内），electron-updater 自动读取。
 * 开发模式下没有 app-update.yml，检查更新返回 unavailable。
 */
import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import { versionLt } from '../../shared/commands'
import type { UpdateCheckResult } from '../../shared/ipc-types'

function applyOptions(): void {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
}

export async function checkForUpdates(): Promise<UpdateCheckResult> {
  const currentVersion = app.getVersion()
  if (!app.isPackaged) {
    return {
      status: 'unavailable',
      currentVersion,
      error:
        '开发模式下不可用。更新源在打包时由 electron-builder 的 publish 配置写入 app-update.yml，请使用安装包版本检查更新。'
    }
  }
  try {
    applyOptions()
    const result = await autoUpdater.checkForUpdates()
    const latestVersion = result?.updateInfo?.version ?? currentVersion
    const notes = result?.updateInfo?.releaseNotes
    if (versionLt(currentVersion, latestVersion)) {
      return {
        status: 'available',
        currentVersion,
        latestVersion,
        releaseNotes: typeof notes === 'string' ? notes : undefined
      }
    }
    return { status: 'latest', currentVersion }
  } catch (err) {
    return {
      status: 'error',
      currentVersion,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export async function downloadUpdate(onProgress?: (percent: number) => void): Promise<void> {
  applyOptions()
  const handler = (info: { percent: number }): void => onProgress?.(info.percent)
  autoUpdater.on('download-progress', handler)
  try {
    await autoUpdater.downloadUpdate()
  } finally {
    autoUpdater.removeListener('download-progress', handler)
  }
}

export function installUpdate(): void {
  // 触发 before-quit：清理托盘与 Redis 连接后退出安装
  autoUpdater.quitAndInstall(false, true)
}
