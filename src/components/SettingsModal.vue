<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import type { ThemeMode } from '../../shared/ipc-types'
import { unwrap } from '../utils/ipc'
import { useTheme } from '../composables/useTheme'
import { IconKeyboard } from './icons'

const props = defineProps<{ show: boolean; platform: string }>()

const emit = defineEmits<{
  (e: 'update:show', v: boolean): void
}>()

const message = useMessage()
const { theme, set: setTheme } = useTheme()

// ---------- 外观 ----------
const themeValue = computed<ThemeMode>({
  get: () => theme.value,
  set: (v) => setTheme(v)
})

// ---------- 全局快捷键 ----------
/** 与主进程 hotkey.ts 的默认值保持一致 */
const DEFAULT_HOTKEY = 'Ctrl+Alt+R'
const isMac = computed(() => props.platform === 'darwin')

/** 当前已生效的全局快捷键；空字符串 = 已关闭 */
const hotkey = ref('')
/** 录制得到、尚未保存的组合键 */
const draft = ref('')
const recording = ref(false)
const saving = ref(false)

/** KeyboardEvent.code -> Electron 加速键（Accelerator）的键名 */
const KEY_NAMES: Record<string, string> = {
  Space: 'Space',
  Enter: 'Return',
  NumpadEnter: 'Return',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv',
  NumpadDecimal: 'numdec'
}

function keyName(e: KeyboardEvent): string {
  const code = e.code
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit\d$/.test(code)) return code.slice(5)
  if (/^Numpad\d$/.test(code)) return `num${code.slice(6)}`
  if (/^F(\d|1\d|2[0-4])$/.test(code)) return code
  return KEY_NAMES[code] ?? ''
}

/** 全局快捷键至少要带一个 Ctrl / Alt / Cmd（Super），否则会抢占其它程序的普通按键 */
function hasRequiredModifier(accelerator: string): boolean {
  return /\b(Ctrl|Alt|Option|Super|Cmd|Meta|Command)\b/.test(accelerator)
}

function onKeyDown(e: KeyboardEvent): void {
  if (!recording.value) return
  e.preventDefault()
  e.stopPropagation()
  if (e.key === 'Escape') {
    stopRecording()
    return
  }
  const main = keyName(e)
  // 只按了修饰键：先不结束录制，等主键按下
  if (!main) return
  const mods: string[] = []
  if (e.ctrlKey) mods.push('Ctrl')
  if (e.altKey) mods.push(isMac.value ? 'Option' : 'Alt')
  if (e.shiftKey) mods.push('Shift')
  if (e.metaKey) mods.push(isMac.value ? 'Cmd' : 'Super')
  draft.value = [...mods, main].join('+')
  stopRecording()
}

function startRecording(): void {
  if (recording.value || saving.value) return
  recording.value = true
  window.addEventListener('keydown', onKeyDown, true)
}

function stopRecording(): void {
  recording.value = false
  window.removeEventListener('keydown', onKeyDown, true)
}

async function apply(accelerator: string): Promise<void> {
  if (accelerator && !hasRequiredModifier(accelerator)) {
    message.warning('全局快捷键必须包含 Ctrl / Alt / Cmd 修饰键')
    return
  }
  saving.value = true
  try {
    await unwrap(window.api.setHotkey(accelerator))
    hotkey.value = accelerator
    draft.value = accelerator
    message.success(accelerator ? `全局快捷键已设置为 ${accelerator}` : '已关闭全局快捷键')
  } catch (err) {
    // 注册失败时主进程已恢复原快捷键，界面保持原值
    message.error((err as Error).message)
  } finally {
    saving.value = false
  }
}

const canSave = computed(() => !!draft.value && draft.value !== hotkey.value)

const recorderText = computed(() => {
  if (recording.value) return '请按下组合键…（Esc 取消）'
  return draft.value || '未启用'
})

watch(
  () => props.show,
  async (show) => {
    stopRecording()
    if (!show) return
    try {
      hotkey.value = await unwrap(window.api.getHotkey())
    } catch {
      /* 读取失败时按未启用展示 */
    }
    draft.value = hotkey.value
  }
)

onUnmounted(stopRecording)
</script>

<template>
  <n-modal
    :show="show"
    preset="card"
    title="偏好设置"
    style="width: 480px"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <div class="modal-body">
      <section class="setting-section">
        <div class="setting-title">外观</div>
        <div class="setting-row">
          <span class="setting-label">主题</span>
          <n-radio-group v-model:value="themeValue" size="small">
            <n-radio-button value="light" label="浅色" />
            <n-radio-button value="dark" label="深色" />
          </n-radio-group>
        </div>
      </section>

      <section class="setting-section">
        <div class="setting-title">全局快捷键</div>
        <div class="setting-row">
          <span class="setting-label">显示 / 隐藏窗口</span>
          <div
            :class="['hotkey-recorder', { recording, dirty: canSave }]"
            role="button"
            tabindex="0"
            title="点击后按下新的组合键"
            @click="startRecording"
            @keydown.enter.prevent="startRecording"
            @keydown.space.prevent="startRecording"
          >
            <n-icon :component="IconKeyboard" />
            <span :class="['mono', 'hotkey-value', { placeholder: !draft && !recording }]">
              {{ recorderText }}
            </span>
          </div>
          <n-button size="small" type="primary" :loading="saving" :disabled="!canSave" @click="apply(draft)">
            保存
          </n-button>
        </div>
        <div class="setting-actions">
          <n-button
            size="tiny"
            quaternary
            :disabled="saving || hotkey === DEFAULT_HOTKEY"
            @click="apply(DEFAULT_HOTKEY)"
          >
            恢复默认（{{ DEFAULT_HOTKEY }}）
          </n-button>
          <n-button size="tiny" quaternary :disabled="saving || !hotkey" @click="apply('')">
            关闭快捷键
          </n-button>
        </div>
        <p class="modal-hint">
          在任何应用中按下该组合键即可呼出或隐藏 RedisViewer。组合键必须包含 Ctrl / Alt / Cmd；被其它程序占用时会提示注册失败。
        </p>
      </section>
    </div>

    <template #footer>
      <div class="modal-actions">
        <n-button @click="emit('update:show', false)">关闭</n-button>
      </div>
    </template>
  </n-modal>
</template>
