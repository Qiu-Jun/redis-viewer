<script setup lang="ts">
import { computed, h, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { NTag, useMessage } from 'naive-ui'
import type { DataTableColumns, DataTableInst } from 'naive-ui'
import type { PubSubMessage } from '../../shared/ipc-types'
import { formatClockMs } from '../utils/format'
import { unwrap } from '../utils/ipc'
import { IconPause, IconPlay, IconRadio, IconSearch, IconSend, IconTrash } from './icons'

const props = defineProps<{ connectionId: string }>()

const message = useMessage()

// ---------- 订阅连接状态 ----------
type LinkState = 'idle' | 'connecting' | 'ready' | 'reconnecting' | 'ended'
const STATE_TEXT: Record<LinkState, string> = {
  idle: '未订阅',
  connecting: '连接中',
  ready: '监听中',
  reconnecting: '重连中',
  ended: '已断开'
}
const STATE_TYPE: Record<LinkState, 'default' | 'warning' | 'success'> = {
  idle: 'default',
  connecting: 'warning',
  ready: 'success',
  reconnecting: 'warning',
  ended: 'default'
}
const state = ref<LinkState>('idle')
const stateError = ref('')

// ---------- 订阅列表 ----------
const channels = ref<string[]>([])
const patterns = ref<string[]>([])
/** 待订阅的频道 / 模式（回车逐个添加；Naive UI 没有现成的标签输入框，用输入框 + 标签自己拼） */
const subText = ref('')
const subTags = ref<string[]>([])
const subscribing = ref(false)

/** 回车把输入内容加入待订阅列表（按空白拆分、去重、忽略空值） */
function addTags(): void {
  for (const raw of subText.value.split(/\s+/)) {
    const s = raw.trim()
    if (s && !subTags.value.includes(s)) subTags.value.push(s)
  }
  subText.value = ''
}

/** 含通配符的按模式订阅（PSUBSCRIBE），否则按频道订阅（SUBSCRIBE） */
function classify(input: string[]): { channels: string[]; patterns: string[] } {
  const out = { channels: [] as string[], patterns: [] as string[] }
  for (const raw of input) {
    const s = raw.trim()
    if (!s) continue
    if (s.includes('*') || s.includes('?') || s.includes('[')) out.patterns.push(s)
    else out.channels.push(s)
  }
  return out
}

async function subscribe(): Promise<void> {
  const { channels: c, patterns: p } = classify(subTags.value)
  if (!c.length && !p.length) {
    message.warning('请先输入要订阅的频道或模式')
    return
  }
  subscribing.value = true
  try {
    const res = await unwrap(
      window.api.pubsubSubscribe({ connectionId: props.connectionId, channels: c, patterns: p })
    )
    channels.value = res.channels
    patterns.value = res.patterns
    subTags.value = []
  } catch (err) {
    message.error(`订阅失败：${(err as Error).message}`)
  } finally {
    subscribing.value = false
  }
}

/** 退订指定频道 / 模式；不传则退订全部 */
async function unsubscribe(target?: { channel?: string; pattern?: string }): Promise<void> {
  try {
    const res = await unwrap(
      window.api.pubsubUnsubscribe({
        connectionId: props.connectionId,
        ...(target?.channel ? { channels: [target.channel] } : {}),
        ...(target?.pattern ? { patterns: [target.pattern] } : {})
      })
    )
    channels.value = res.channels
    patterns.value = res.patterns
    if (!res.channels.length && !res.patterns.length) state.value = 'idle'
  } catch (err) {
    message.error(`退订失败：${(err as Error).message}`)
  }
}

// ---------- 消息列表 ----------
/** 渲染进程最多保留的消息条数：超出丢弃最早的（高频频道下不能无限增长） */
const MAX_MESSAGES = 5000
const messages = shallowRef<PubSubMessage[]>([])
const received = ref(0)
const dropped = ref(0)
const paused = ref(false)
const autoScroll = ref(true)
const filter = ref('')
/** 暂停期间先攒在这里，恢复后一次性并入 */
let pending: PubSubMessage[] = []

function append(incoming: PubSubMessage[]): void {
  received.value += incoming.length
  if (paused.value) {
    pending.push(...incoming)
    if (pending.length > MAX_MESSAGES) {
      dropped.value += pending.length - MAX_MESSAGES
      pending = pending.slice(-MAX_MESSAGES)
    }
    return
  }
  let next = messages.value.concat(incoming)
  if (next.length > MAX_MESSAGES) {
    dropped.value += next.length - MAX_MESSAGES
    next = next.slice(-MAX_MESSAGES)
  }
  messages.value = next
  if (autoScroll.value) void scrollToEnd()
}

function togglePause(): void {
  if (!paused.value) {
    paused.value = true
    return
  }
  paused.value = false
  const buffered = pending
  pending = []
  append(buffered)
}

function clearMessages(): void {
  messages.value = []
  pending = []
  received.value = 0
  dropped.value = 0
}

const visibleMessages = computed(() => {
  const f = filter.value.trim().toLowerCase()
  if (!f) return messages.value
  return messages.value.filter(
    (m) =>
      m.channel.toLowerCase().includes(f) ||
      (m.pattern ?? '').toLowerCase().includes(f) ||
      m.payload.toLowerCase().includes(f)
  )
})

const tableRef = ref<DataTableInst | null>(null)
async function scrollToEnd(): Promise<void> {
  await nextTick()
  tableRef.value?.scrollTo({ position: 'bottom' })
}

async function copyPayload(row: PubSubMessage): Promise<void> {
  try {
    await unwrap(window.api.writeClipboard(row.payload))
    message.success('已复制消息内容')
  } catch (err) {
    message.error((err as Error).message)
  }
}

const columns: DataTableColumns<PubSubMessage> = [
  {
    title: '时间',
    key: 'time',
    width: 116,
    render: (row) => h('span', { class: 'mono muted' }, formatClockMs(row.time))
  },
  {
    title: '类型',
    key: 'type',
    width: 62,
    render: (row) =>
      h(
        NTag,
        { size: 'small', bordered: false, type: row.type === 'pmessage' ? 'info' : 'default' },
        { default: () => (row.type === 'pmessage' ? '模式' : '频道') }
      )
  },
  { title: '频道', key: 'channel', width: 180, ellipsis: { tooltip: true } },
  { title: '模式', key: 'pattern', width: 140, ellipsis: { tooltip: true }, render: (row) => row.pattern ?? '' },
  {
    title: '消息',
    key: 'payload',
    ellipsis: { tooltip: false },
    render: (row) => h('span', { class: 'mono' }, row.truncated ? `${row.payload}…（已截断）` : row.payload)
  }
]

const rowProps = (row: PubSubMessage) => ({
  class: 'clickable-row',
  title: '双击复制消息内容',
  onDblclick: () => void copyPayload(row)
})

// ---------- 发布 ----------
const pubChannel = ref('')
const pubMessage = ref('')
const publishing = ref(false)

async function publish(): Promise<void> {
  const channel = pubChannel.value.trim()
  if (!channel) {
    message.warning('请输入频道')
    return
  }
  publishing.value = true
  try {
    const n = await unwrap(
      window.api.pubsubPublish({ connectionId: props.connectionId, channel, message: pubMessage.value })
    )
    message.success(n > 0 ? `已发布，${n} 个订阅者收到` : '已发布（当前没有订阅者）')
  } catch (err) {
    message.error(`发布失败：${(err as Error).message}`)
  } finally {
    publishing.value = false
  }
}

// ---------- 主进程事件 ----------
let offMessage: (() => void) | null = null
let offState: (() => void) | null = null

onMounted(() => {
  offMessage = window.api.onPubSubMessage((batch) => {
    if (batch.connectionId !== props.connectionId) return
    if (batch.dropped) dropped.value += batch.dropped
    if (batch.messages.length) append(batch.messages)
  })
  offState = window.api.onPubSubState((s) => {
    if (s.connectionId !== props.connectionId) return
    // 退订全部后主进程会释放订阅连接并下发 ended：这是主动退订，不是断线，状态应显示「未订阅」
    const unsubscribed = s.state === 'ended' && !channels.value.length && !patterns.value.length
    state.value = unsubscribed ? 'idle' : s.state
    stateError.value = unsubscribed ? '' : (s.error ?? '')
  })
})

onUnmounted(() => {
  offMessage?.()
  offState?.()
  // 离开面板即退订：订阅连接常驻主进程，没人看的时候不该继续占着连接、攒消息
  if (channels.value.length || patterns.value.length) {
    void window.api.pubsubUnsubscribe({ connectionId: props.connectionId })
  }
})
</script>

<template>
  <div class="pubsub-panel">
    <aside class="pubsub-side">
      <div class="panel-title">订阅</div>
      <n-input
        v-model:value="subText"
        size="small"
        placeholder="频道或模式，回车添加"
        clearable
        :disabled="subscribing"
        @keydown.enter.prevent="addTags"
      >
        <template #prefix><n-icon :component="IconRadio" /></template>
      </n-input>
      <div v-if="subTags.length" class="sub-list">
        <n-tag
          v-for="(t, i) in subTags"
          :key="`${i}:${t}`"
          size="small"
          :bordered="false"
          closable
          @close="subTags.splice(i, 1)"
        >
          {{ t }}
        </n-tag>
      </div>
      <div class="sub-actions">
        <n-button size="small" type="primary" :loading="subscribing" :disabled="!subTags.length" @click="subscribe">
          订阅
        </n-button>
        <n-button
          size="small"
          quaternary
          :disabled="!channels.length && !patterns.length"
          @click="unsubscribe()"
        >
          全部退订
        </n-button>
      </div>
      <div class="sub-state">
        <n-tag size="small" :bordered="false" :type="STATE_TYPE[state]">{{ STATE_TEXT[state] }}</n-tag>
        <n-tooltip v-if="stateError">
          <template #trigger>
            <span class="state-error">{{ stateError }}</span>
          </template>
          {{ stateError }}
        </n-tooltip>
      </div>
      <div v-if="channels.length || patterns.length" class="sub-list">
        <n-tag
          v-for="c in channels"
          :key="`c:${c}`"
          size="small"
          :bordered="false"
          closable
          @close="unsubscribe({ channel: c })"
        >
          {{ c }}
        </n-tag>
        <n-tag
          v-for="p in patterns"
          :key="`p:${p}`"
          size="small"
          type="info"
          :bordered="false"
          closable
          @close="unsubscribe({ pattern: p })"
        >
          {{ p }}
        </n-tag>
      </div>
      <div v-else class="sub-hint meta">
        频道名按字面匹配；含 <code>*</code> <code>?</code> <code>[</code> 的按模式匹配（PSUBSCRIBE）。
      </div>
    </aside>

    <section class="pubsub-main">
      <div class="panel-toolbar">
        <n-input
          v-model:value="filter"
          size="small"
          clearable
          placeholder="按频道 / 模式 / 内容过滤"
          style="width: 240px"
        >
          <template #prefix><n-icon :component="IconSearch" /></template>
        </n-input>
        <span class="meta">
          共 {{ received }} 条<template v-if="dropped"> · 丢弃 {{ dropped }} 条</template> · 最多保留
          {{ MAX_MESSAGES }} 条
        </span>
        <div class="spacer" />
        <n-checkbox v-model:checked="autoScroll" size="small">自动滚动</n-checkbox>
        <n-button size="small" quaternary @click="togglePause">
          <template #icon><n-icon :component="paused ? IconPlay : IconPause" /></template>
          {{ paused ? '继续' : '暂停' }}
        </n-button>
        <n-button size="small" quaternary :disabled="!received" @click="clearMessages">
          <template #icon><n-icon :component="IconTrash" /></template>
          清空
        </n-button>
      </div>

      <n-data-table
        ref="tableRef"
        class="fill-table"
        size="small"
        virtual-scroll
        flex-height
        :row-height="28"
        :columns="columns"
        :data="visibleMessages"
        :row-key="(row: PubSubMessage) => row.id"
        :row-props="rowProps"
      />

      <div class="pubsub-publish">
        <span class="meta">发布到</span>
        <n-input v-model:value="pubChannel" size="small" placeholder="频道" style="width: 200px" />
        <n-input
          v-model:value="pubMessage"
          class="publish-message"
          size="small"
          placeholder="消息内容，回车发布"
          @keydown.enter.prevent="publish"
        />
        <n-button size="small" type="primary" :loading="publishing" @click="publish">
          <template #icon><n-icon :component="IconSend" /></template>
          发布
        </n-button>
      </div>
    </section>
  </div>
</template>
