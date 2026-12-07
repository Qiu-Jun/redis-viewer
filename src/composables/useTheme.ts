import { ref } from 'vue'
import type { ThemeMode } from '../../shared/ipc-types'

const STORAGE_KEY = 'redisviewer:theme'

/** 模块级单例：App（config-provider）与各组件共享同一份主题状态 */
const theme = ref<ThemeMode>(localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light')

export function useTheme() {
  function set(mode: ThemeMode): void {
    theme.value = mode
    localStorage.setItem(STORAGE_KEY, mode)
    // 同步一份到主进程 electron-store（启动时无本地记录则以主进程为准）
    window.api?.setTheme(mode).catch(() => {})
  }

  function toggle(): void {
    set(theme.value === 'dark' ? 'light' : 'dark')
  }

  /** 启动时与主进程持久化的偏好对齐（本地已有记录则跳过，保证无闪切） */
  async function initFromMain(): Promise<void> {
    if (localStorage.getItem(STORAGE_KEY)) return
    try {
      const res = await window.api.getTheme()
      if (res.ok && res.data) {
        theme.value = res.data
        localStorage.setItem(STORAGE_KEY, res.data)
      }
    } catch {
      /* ignore */
    }
  }

  return { theme, set, toggle, initFromMain }
}
