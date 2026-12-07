/**
 * 全局快捷键：在系统范围内注册一组快捷键，用于显示 / 隐藏主窗口。
 * 只有带 Ctrl / Alt / Meta 修饰键的组合才允许注册：全局快捷键会被系统拦截，
 * 注册裸按键会让其它程序收不到该按键。
 */
import { globalShortcut } from 'electron'
import { getSavedHotkey, setSavedHotkey } from './store'

export const DEFAULT_HOTKEY = 'Ctrl+Alt+R'

let current = ''
let onToggle: (() => void) | null = null

function fire(): void {
  onToggle?.()
}

function isValid(accelerator: string): boolean {
  return /\b(Ctrl|Control|Alt|Option|Meta|Super|Cmd|Command)\b/i.test(accelerator)
}

/** 应用启动时调用：恢复已保存的快捷键，从未设置过则使用默认值 */
export function initHotkey(toggle: () => void): void {
  onToggle = toggle
  // 失败时保留已保存的值，下次启动再试；全局快捷键不可用不影响应用启动
  try {
    setHotkey(getSavedHotkey() ?? DEFAULT_HOTKEY)
  } catch (err) {
    console.error('[hotkey] 初始化失败:', err instanceof Error ? err.message : err)
  }
}

/**
 * 切换全局快捷键；空字符串 = 关闭。
 * 注册失败时抛错并恢复原来的快捷键。
 */
export function setHotkey(accelerator: string): void {
  const next = accelerator.trim()
  if (next === current) return
  if (next && !isValid(next)) {
    throw new Error('全局快捷键必须包含 Ctrl / Alt / Cmd 修饰键')
  }

  const previous = current
  if (current) globalShortcut.unregister(current)

  if (!next) {
    current = ''
    setSavedHotkey('')
    return
  }
  if (!globalShortcut.register(next, fire)) {
    if (previous) globalShortcut.register(previous, fire)
    throw new Error(`快捷键「${next}」注册失败：可能格式无效，或已被其它程序占用`)
  }
  current = next
  setSavedHotkey(next)
}

/** 当前生效的全局快捷键；空字符串 = 已关闭 */
export function getHotkey(): string {
  return current
}

export function unregisterHotkey(): void {
  globalShortcut.unregisterAll()
  current = ''
}
