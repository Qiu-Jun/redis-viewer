<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useDialog, useMessage } from 'naive-ui'
import { basicSetup } from 'codemirror'
import { EditorView, keymap } from '@codemirror/view'
import { Compartment } from '@codemirror/state'
import { oneDark } from '@codemirror/theme-one-dark'
import type { ConnectionMode } from '../../shared/ipc-types'
import { DANGEROUS_COMMANDS } from '../../shared/commands'
import { unwrap } from '../utils/ipc'
import { formatRedisReply } from '../utils/reply'
import { redisLanguage } from '../utils/redis-lang'
import { useTheme } from '../composables/useTheme'

interface ConsoleEntry {
  id: number
  command: string
  output: string
  error: boolean
  duration: number
  pending: boolean
}

const props = defineProps<{ connectionId: string; db: number; mode?: ConnectionMode }>()

const emit = defineEmits<{
  (e: 'update-db', db: number): void
}>()

const message = useMessage()
const dialog = useDialog()
const { theme } = useTheme()

// 集群只有 db0：命令按 Key 的 slot 自动路由，不跟随界面上的库选择
const isCluster = computed(() => props.mode === 'cluster')
const scopeLabel = computed(() => (isCluster.value ? 'db0' : `db${props.db}`))
const hintText = computed(() =>
  isCluster.value
    ? '集群模式：命令按 Key 的 slot 自动路由，仅支持 db0 · Enter 执行 · ↑/↓ 切换历史'
    : 'Enter 执行 · ↑/↓ 切换历史 · FLUSHALL/FLUSHDB 需二次确认'
)

const entries = ref<ConsoleEntry[]>([])
const running = ref(false)
const outputRef = ref<HTMLElement | null>(null)
const cmHost = ref<HTMLElement | null>(null)

let view: EditorView | null = null
let entrySeq = 0

const themeComp = new Compartment()
const editableComp = new Compartment()

// ---------- 命令历史（localStorage 持久化，上限 100 条） ----------
const HISTORY_KEY = 'redisviewer:console-history'
let history: string[] = safeParseHistory()
let histIdx = -1

function safeParseHistory(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]') as unknown
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function persistHistory(): void {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(-100)))
}

onMounted(() => {
  if (!cmHost.value) return
  view = new EditorView({
    parent: cmHost.value,
    extensions: [
      // 自定义 keymap 需放在 basicSetup 之前，才能拦截 Enter / ↑ ↓
      keymap.of([
        { key: 'Enter', preventDefault: true, run: () => { void submit(); return true } },
        { key: 'ArrowUp', run: () => navHistory(-1) },
        { key: 'ArrowDown', run: () => navHistory(1) }
      ]),
      basicSetup,
      redisLanguage,
      themeComp.of(theme.value === 'dark' ? oneDark : []),
      editableComp.of(EditorView.editable.of(!!props.connectionId))
    ]
  })
})

onUnmounted(() => {
  view?.destroy()
  view = null
})

watch(theme, () => {
  view?.dispatch({ effects: themeComp.reconfigure(theme.value === 'dark' ? oneDark : []) })
})

watch(
  () => props.connectionId,
  (id) => {
    view?.dispatch({ effects: editableComp.reconfigure(EditorView.editable.of(!!id)) })
  }
)

function setDoc(text: string): void {
  if (!view) return
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
    selection: { anchor: text.length }
  })
}

function navHistory(dir: -1 | 1): boolean {
  if (!history.length) return false
  if (dir === -1) {
    histIdx = histIdx === -1 ? history.length - 1 : Math.max(0, histIdx - 1)
    setDoc(history[histIdx])
    return true
  }
  if (histIdx === -1) return false
  histIdx += 1
  if (histIdx >= history.length) {
    histIdx = -1
    setDoc('')
    return true
  }
  setDoc(history[histIdx])
  return true
}

async function submit(): Promise<void> {
  const text = view?.state.doc.toString().trim() ?? ''
  if (!text || running.value || !props.connectionId) return

  // 破坏性命令禁止默认执行，必须二次确认（技术方案 十一-10）
  const first = text.split(/\s+/)[0]?.toUpperCase() ?? ''
  if (DANGEROUS_COMMANDS.has(first)) {
    setDoc('')
    dialog.warning({
      title: '危险命令二次确认',
      content: `“${first}” 属于破坏性命令，执行后不可恢复。确认继续执行？`,
      positiveText: '执行',
      negativeText: '取消',
      onPositiveClick: () => void run(text)
    })
    return
  }

  setDoc('')
  await run(text)
}

async function run(text: string): Promise<void> {
  running.value = true
  const entry: ConsoleEntry = reactive({
    id: ++entrySeq,
    command: text,
    output: '',
    error: false,
    duration: 0,
    pending: true
  })
  entries.value.push(entry)

  history = history.filter((h) => h !== text)
  history.push(text)
  history = history.slice(-100)
  histIdx = -1
  persistHistory()

  const started = performance.now()
  try {
    const res = await unwrap(
      window.api.execCommand({ connectionId: props.connectionId, db: isCluster.value ? 0 : props.db, command: text })
    )
    entry.output = formatRedisReply(res)

    // 控制台执行 SELECT 后同步顶部 DB 显示（集群不支持 SELECT，不会走到这里）
    const parts = text.trim().split(/\s+/)
    if (parts[0]?.toUpperCase() === 'SELECT' && parts[1]) {
      const n = Number(parts[1])
      if (Number.isInteger(n) && n >= 0) emit('update-db', n)
    }
  } catch (err) {
    entry.error = true
    entry.output = (err as Error).message
  } finally {
    entry.pending = false
    entry.duration = Math.round(performance.now() - started)
    running.value = false
    void scrollBottom()
  }
}

async function scrollBottom(): Promise<void> {
  await nextTick()
  const el = outputRef.value
  if (el) el.scrollTop = el.scrollHeight
}

function clearHistory(): void {
  history = []
  histIdx = -1
  persistHistory()
}

function copyOutput(entry: ConsoleEntry): void {
  void window.api
    .writeClipboard(entry.output)
    .then(() => message.success('已复制'))
    .catch((err: Error) => message.error(err.message))
}
</script>

<template>
  <div class="command-console">
    <div class="console-toolbar">
      <n-tag v-if="isCluster" size="small" type="info" :bordered="false">集群</n-tag>
      <n-tag size="small" type="success" :bordered="false">{{ scopeLabel }}</n-tag>
      <span class="meta">{{ hintText }}</span>
      <div class="spacer" />
      <n-button size="tiny" quaternary @click="clearHistory">清空历史</n-button>
      <n-button size="tiny" quaternary @click="entries = []">清空输出</n-button>
    </div>

    <div ref="outputRef" class="console-output">
      <n-empty
        v-if="!entries.length"
        size="small"
        :description="
          isCluster
            ? '输入命令并回车执行，例如：PING、CLUSTER INFO、SCAN 0 COUNT 100（SCAN 只在单个节点上执行）'
            : '输入命令并回车执行，例如：PING、INFO、SCAN 0 MATCH user:* COUNT 100'
        "
      />
      <div v-for="entry in entries" :key="entry.id" class="console-entry">
        <div class="entry-cmd">
          <span class="prompt">{{ scopeLabel }} &gt;</span>
          {{ entry.command }}
          <span class="duration">{{ entry.pending ? '执行中…' : `${entry.duration}ms` }}</span>
        </div>
        <pre
          v-if="!entry.pending && entry.output"
          :class="['entry-output', { error: entry.error }]"
          :title="'点击结果区右上角按钮可复制'"
          @dblclick="copyOutput(entry)"
        >{{ entry.output }}</pre>
      </div>
    </div>

    <div class="console-input">
      <span class="prompt">{{ scopeLabel }} &gt;</span>
      <div ref="cmHost" class="console-cm"></div>
    </div>
  </div>
</template>
