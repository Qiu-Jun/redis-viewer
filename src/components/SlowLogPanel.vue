<script setup lang="ts">
import { computed, h, onMounted, ref } from 'vue'
import { NTag, useDialog, useMessage } from 'naive-ui'
import type { DataTableColumns } from 'naive-ui'
import type { SlowLogEntry, SlowLogResult } from '../../shared/ipc-types'
import { formatCommandArgs } from '../../shared/commands'
import { unwrap } from '../utils/ipc'
import { formatClock, formatDateTime, formatDurationUs } from '../utils/format'
import { IconCopy, IconRefresh, IconTrash } from './icons'

const props = defineProps<{ connectionId: string }>()

const message = useMessage()
const dialog = useDialog()

const COUNT_OPTIONS = [10, 25, 50, 128, 256, 512].map((n) => ({
  label: `最近 ${n} 条`,
  value: n
}))

/** 耗时着色阈值：≥10ms 偏慢，≥100ms 慢 */
const WARN_US = 10_000
const SLOW_US = 100_000

const count = ref(50)
const loading = ref(false)
const error = ref('')
const result = ref<SlowLogResult | null>(null)
const detail = ref<SlowLogEntry | null>(null)

const isCluster = computed(() => (result.value?.entries.length ?? 0) > 0 && !!result.value?.entries[0].node)

/** slowlog-log-slower-than：负数 = 关闭，0 = 记录全部 */
const thresholdText = computed(() => {
  const v = result.value?.slowerThan
  if (v === undefined) return '未知（无权限读取 CONFIG）'
  if (v < 0) return '已关闭'
  if (v === 0) return '记录全部命令'
  return `超过 ${formatDurationUs(v)}`
})

function durationClass(us: number): string {
  if (us >= SLOW_US) return 'dur-slow'
  if (us >= WARN_US) return 'dur-warn'
  return 'dur-ok'
}

function clientText(row: SlowLogEntry): string {
  const addr = row.clientAddress ?? '-'
  return row.clientName ? `${addr}（${row.clientName}）` : addr
}

const columns = computed<DataTableColumns<SlowLogEntry>>(() => [
  { title: 'ID', key: 'id', width: 96, render: (row) => h('span', { class: 'mono muted' }, String(row.id)) },
  {
    title: '时间',
    key: 'timestamp',
    width: 108,
    render: (row) => h('span', { class: 'mono' }, formatClock(row.timestamp * 1000))
  },
  {
    title: '耗时',
    key: 'duration',
    width: 108,
    render: (row) => h('span', { class: ['mono', 'dur', durationClass(row.duration)] }, formatDurationUs(row.duration))
  },
  {
    title: '命令',
    key: 'args',
    ellipsis: { tooltip: false },
    render: (row) =>
      h(
        'span',
        { class: 'mono slow-cmd', title: '点击查看完整命令', onClick: () => (detail.value = row) },
        formatCommandArgs(row.args)
      )
  },
  {
    title: '客户端',
    key: 'client',
    width: 190,
    ellipsis: { tooltip: true },
    render: (row) => clientText(row)
  },
  ...(isCluster.value
    ? [
        {
          title: '节点',
          key: 'node',
          width: 132,
          ellipsis: { tooltip: true } as const,
          render: (row: SlowLogEntry) => row.node ?? ''
        }
      ]
    : [])
])

const rowProps = (row: SlowLogEntry) => ({
  class: 'clickable-row',
  onDblclick: () => (detail.value = row)
})

async function load(): Promise<void> {
  if (loading.value) return
  loading.value = true
  try {
    result.value = await unwrap(window.api.getSlowLog({ connectionId: props.connectionId, count: count.value }))
    error.value = ''
  } catch (err) {
    error.value = (err as Error).message
  } finally {
    loading.value = false
  }
}

async function reset(): Promise<void> {
  dialog.warning({
    title: '清空慢查询日志',
    content: '将执行 SLOWLOG RESET，清空该连接上已有的全部慢查询记录（集群下为所有主节点）。此操作不可恢复。',
    positiveText: '清空',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await unwrap(window.api.resetSlowLog(props.connectionId))
        message.success('慢查询日志已清空')
        await load()
      } catch (err) {
        message.error((err as Error).message)
      }
    }
  })
}

async function copyCommand(entry: SlowLogEntry): Promise<void> {
  try {
    await unwrap(window.api.writeClipboard(formatCommandArgs(entry.args)))
    message.success('已复制命令')
  } catch (err) {
    message.error((err as Error).message)
  }
}

onMounted(() => void load())
</script>

<template>
  <div class="slowlog-panel">
    <div class="panel-toolbar">
      <n-select v-model:value="count" size="small" :options="COUNT_OPTIONS" style="width: 108px" @update:value="load" />
      <n-button size="small" quaternary :loading="loading" @click="load">
        <template #icon><n-icon :component="IconRefresh" /></template>
        刷新
      </n-button>
      <n-button size="small" quaternary :disabled="!result?.length" @click="reset">
        <template #icon><n-icon :component="IconTrash" /></template>
        清空
      </n-button>
      <div class="spacer" />
      <span v-if="result" class="meta">
        当前 {{ result.length }} 条 · 记录阈值：{{ thresholdText }} · 容量 {{ result.maxLength ?? '-' }} 条
      </span>
    </div>

    <n-alert v-if="error" type="error" size="small" style="margin-bottom: 10px">{{ error }}</n-alert>

    <n-data-table
      class="fill-table"
      size="small"
      flex-height
      :columns="columns"
      :data="result?.entries ?? []"
      :row-key="(row: SlowLogEntry) => `${row.node ?? ''}:${row.id}`"
      :row-props="rowProps"
      :loading="loading"
    >
      <template #empty>
        <n-empty size="small" description="暂无慢查询记录">
          Redis 只记录执行时间超过 slowlog-log-slower-than（默认 10ms）的命令，
          可在控制台执行 CONFIG SET slowlog-log-slower-than 10000 调整。
        </n-empty>
      </template>
    </n-data-table>

    <n-modal
      :show="!!detail"
      preset="card"
      :bordered="false"
      class="detail-modal"
      title="慢查询详情"
      @close="detail = null"
    >
      <template v-if="detail">
        <div class="detail-rows">
          <span class="detail-label">ID</span>
          <span class="mono">{{ detail.id }}</span>
          <span class="detail-label">时间</span>
          <span class="mono">{{ formatDateTime(detail.timestamp * 1000) }}</span>
          <span class="detail-label">耗时</span>
          <span :class="['mono', 'dur', durationClass(detail.duration)]">{{ formatDurationUs(detail.duration) }}</span>
          <span class="detail-label">客户端</span>
          <span class="mono">{{ clientText(detail) }}</span>
          <template v-if="detail.node">
            <span class="detail-label">节点</span>
            <span class="mono">{{ detail.node }}</span>
          </template>
          <template v-if="detail.args.length">
            <span class="detail-label">参数数</span>
            <span class="mono">{{ detail.args.length }}</span>
          </template>
        </div>
        <div class="detail-section-title">
          命令
          <n-button size="tiny" quaternary @click="copyCommand(detail)">
            <template #icon><n-icon :component="IconCopy" /></template>
            复制
          </n-button>
        </div>
        <pre class="detail-pre mono">{{ formatCommandArgs(detail.args) }}</pre>
        <div v-if="isCluster" class="meta" style="margin-top: 8px">
          <n-tag size="tiny" type="info" :bordered="false">集群</n-tag>
          记录来自各主节点，ID 仅在单个节点内唯一。
        </div>
      </template>
    </n-modal>
  </div>
</template>
