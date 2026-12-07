<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from 'vue'
import { useMessage } from 'naive-ui'
import type { ServerInfoResult } from '../../shared/ipc-types'
import { MODE_LABEL } from '../../shared/connection'
import { formatBytes, formatClock, formatCount, formatUptime } from '../utils/format'
import { unwrap } from '../utils/ipc'
import Sparkline from './Sparkline.vue'
import { IconCopy, IconRefresh } from './icons'

const props = defineProps<{ connectionId: string }>()

const message = useMessage()

/** 折线图保留的采样点数：配合 2~10 秒的轮询间隔足够看出趋势 */
const MAX_SAMPLES = 120
const INTERVAL_OPTIONS = [
  { label: '每 2 秒', value: 2000 },
  { label: '每 5 秒', value: 5000 },
  { label: '每 10 秒', value: 10000 },
  { label: '暂停刷新', value: 0 }
]

/** INFO 段名的中文标题；未列出的段直接显示原名 */
const SECTION_LABEL: Record<string, string> = {
  server: '服务器',
  clients: '客户端',
  memory: '内存',
  persistence: '持久化',
  replication: '复制',
  cpu: 'CPU',
  cluster: '集群',
  keyspace: '键空间',
  keyeviction: 'Key 淘汰',
  keyspacehistory: '键空间历史',
  immutablekeys: '只读键',
  commandstats: '命令统计',
  latencystats: '延迟统计',
  errorstats: '错误统计',
  modules: '模块'
}

type SeriesKey = 'ops' | 'memory' | 'clients' | 'hitRate'

interface MetricCard {
  label: string
  value: string
  sub?: string
  series?: SeriesKey
  tone?: 'warning' | 'error'
}

const intervalMs = ref(5000)
const loading = ref(false)
const error = ref('')
const info = shallowRef<ServerInfoResult | null>(null)
/** 所有段的字段按 key 平铺；同名 key（如键空间段的 dbN）只保留首个，键空间另行求和 */
const fields = shallowRef(new Map<string, string>())
const updatedAt = ref(0)
const showRaw = ref(false)
const series = reactive<Record<SeriesKey, number[]>>({ ops: [], memory: [], clients: [], hitRate: [] })
let timer: number | null = null

function num(key: string): number {
  const v = fields.value.get(key)
  if (v === undefined) return NaN
  const n = Number.parseFloat(v)
  return Number.isFinite(n) ? n : NaN
}

const text = (key: string): string => fields.value.get(key) ?? ''

const fmt = (n: number): string => (Number.isFinite(n) ? n.toLocaleString('en-US') : '-')
const fmtPct = (n: number): string => (Number.isFinite(n) ? `${n.toFixed(1)}%` : '-')

const modeLabel = computed(() => (info.value ? MODE_LABEL[info.value.mode] : ''))

const hitRate = computed(() => {
  const hits = num('keyspace_hits')
  const misses = num('keyspace_misses')
  const total = hits + misses
  return Number.isFinite(total) && total > 0 ? (hits / total) * 100 : NaN
})

/** 各 db（集群下为各主节点）的 keys / expires 求和 */
const keyspace = computed(() => {
  let keys = 0
  let expires = 0
  for (const s of info.value?.sections ?? []) {
    if (s.name !== 'keyspace') continue
    for (const f of s.fields) {
      const k = /keys=(\d+)/.exec(f.value)?.[1]
      const e = /expires=(\d+)/.exec(f.value)?.[1]
      if (k) keys += Number(k)
      if (e) expires += Number(e)
    }
  }
  return { keys, expires }
})

const cards = computed<MetricCard[]>(() => {
  const evicted = num('evicted_keys')
  const expired = num('expired_keys')
  const hits = num('keyspace_hits')
  const misses = num('keyspace_misses')
  const role = text('role')
  const clusterState = text('cluster_state')
  const linkStatus = text('master_link_status')
  const maxmemory = num('maxmemory')

  // 集群用集群状态卡代替复制卡：单个节点的从节点数在集群下没有监控意义
  let topology: MetricCard
  if (info.value?.mode === 'cluster') {
    topology = {
      label: '集群状态',
      value: clusterState || '-',
      sub: `${text('cluster_size') || '-'} 主 · ${text('cluster_known_nodes') || '-'} 个节点 · 槽 ${text('cluster_slots_ok') || '-'}/16384`,
      tone: clusterState === 'ok' || !clusterState ? undefined : 'error'
    }
  } else if (role === 'slave') {
    topology = {
      label: '复制',
      value: '从节点',
      sub: `主节点连接 ${linkStatus || '-'}`,
      tone: linkStatus === 'down' ? 'error' : undefined
    }
  } else {
    topology = { label: '复制', value: '主节点', sub: `已连接从节点 ${fmt(num('connected_slaves'))}` }
  }

  const osParts = [text('os'), text('arch_bits') ? `${text('arch_bits')} 位` : ''].filter(Boolean)
  const netIn = num('instantaneous_input_kbps')
  const netOut = num('instantaneous_output_kbps')

  return [
    {
      label: 'Redis 版本',
      value: text('redis_version') || '-',
      sub: osParts.join(' · ') || undefined
    },
    { label: '运行时间', value: formatUptime(num('uptime_in_seconds')), sub: modeLabel.value },
    {
      label: '客户端连接',
      value: fmt(num('connected_clients')),
      sub: `阻塞 ${fmt(num('blocked_clients'))} · 上限 ${fmt(num('maxclients'))}`,
      series: 'clients'
    },
    {
      label: '内存占用',
      value: formatBytes(num('used_memory')),
      sub:
        `峰值 ${text('used_memory_peak_human') || formatBytes(num('used_memory_peak'))}` +
        (maxmemory > 0 ? ` · 上限 ${formatBytes(maxmemory)}` : ' · 未设 maxmemory'),
      series: 'memory'
    },
    {
      label: '每秒命令数',
      value: fmt(num('instantaneous_ops_per_sec')),
      sub: `累计 ${formatCount(num('total_commands_processed'))} · 网络 ↓${fmt(netIn)} ↑${fmt(netOut)} KB/s`,
      series: 'ops'
    },
    {
      label: '缓存命中率',
      value: fmtPct(hitRate.value),
      sub: `命中 ${formatCount(hits)} · 未命中 ${formatCount(misses)}`,
      series: 'hitRate'
    },
    {
      label: 'Key 总数',
      value: fmt(keyspace.value.keys),
      sub: `设有过期时间 ${fmt(keyspace.value.expires)}`
    },
    {
      label: '过期 / 淘汰',
      value: `${formatCount(expired)} / ${formatCount(evicted)}`,
      sub: evicted > 0 ? '已发生淘汰：maxmemory 已触顶' : '未发生淘汰',
      tone: evicted > 0 ? 'warning' : undefined
    },
    topology
  ]
})

function sectionTitle(name: string): string {
  const label = SECTION_LABEL[name.replace(/\s+/g, '')]
  return label && label !== name ? `${label} · ${name}` : name
}

function pushSeries(key: SeriesKey, value: number): void {
  if (!Number.isFinite(value)) return
  const arr = series[key]
  arr.push(value)
  if (arr.length > MAX_SAMPLES) arr.splice(0, arr.length - MAX_SAMPLES)
}

async function load(): Promise<void> {
  if (loading.value) return
  loading.value = true
  try {
    const res = await unwrap(window.api.getServerInfo(props.connectionId))
    const map = new Map<string, string>()
    for (const s of res.sections) {
      for (const f of s.fields) {
        if (!map.has(f.key)) map.set(f.key, f.value)
      }
    }
    fields.value = map
    info.value = res
    error.value = ''
    updatedAt.value = Date.now()
    pushSeries('ops', num('instantaneous_ops_per_sec'))
    pushSeries('memory', num('used_memory'))
    pushSeries('clients', num('connected_clients'))
    pushSeries('hitRate', hitRate.value)
  } catch (err) {
    error.value = (err as Error).message
  } finally {
    loading.value = false
  }
}

function schedule(): void {
  if (timer !== null) window.clearInterval(timer)
  timer = intervalMs.value > 0 ? window.setInterval(() => void load(), intervalMs.value) : null
}

watch(intervalMs, schedule)

async function copyRaw(): Promise<void> {
  try {
    await unwrap(window.api.writeClipboard(info.value?.raw ?? ''))
    message.success('已复制 INFO 文本')
  } catch (err) {
    message.error((err as Error).message)
  }
}

onMounted(() => {
  void load()
  schedule()
})

onUnmounted(() => {
  if (timer !== null) window.clearInterval(timer)
})
</script>

<template>
  <div class="info-panel">
    <div class="panel-toolbar">
      <span class="meta">
        <template v-if="updatedAt">更新于 {{ formatClock(updatedAt) }}</template>
        <template v-else>尚未获取数据</template>
      </span>
      <div class="spacer" />
      <n-select v-model:value="intervalMs" :options="INTERVAL_OPTIONS" size="small" style="width: 108px" />
      <n-button size="small" quaternary :loading="loading" @click="load">
        <template #icon><n-icon :component="IconRefresh" /></template>
        刷新
      </n-button>
      <n-button size="small" quaternary :disabled="!info" @click="copyRaw">
        <template #icon><n-icon :component="IconCopy" /></template>
        复制 INFO
      </n-button>
      <n-button size="small" quaternary @click="showRaw = !showRaw">
        {{ showRaw ? '分组查看' : '原始文本' }}
      </n-button>
    </div>

    <n-alert v-if="error" type="error" size="small" style="margin-bottom: 10px">{{ error }}</n-alert>
    <n-alert
      v-else-if="info?.mode === 'cluster'"
      type="info"
      :show-icon="false"
      size="small"
      style="margin-bottom: 10px"
    >
      集群模式：服务器 / 内存 / 命令数等指标取自首个主节点，Key 数与过期数为全部
      {{ info.nodeCount ?? '' }} 个主节点合计。
    </n-alert>

    <div class="metric-grid">
      <div v-for="card in cards" :key="card.label" :class="['metric-card', card.tone]">
        <div class="metric-label">{{ card.label }}</div>
        <div class="metric-value">{{ card.value }}</div>
        <div class="metric-sub" :title="card.sub">{{ card.sub ?? '' }}</div>
        <Sparkline
          v-if="card.series && series[card.series].length > 1"
          :values="series[card.series]"
          :width="240"
          :height="28"
          class="metric-spark"
        />
      </div>
    </div>

    <div class="info-detail">
      <pre v-if="showRaw" class="raw-info">{{ info?.raw ?? '' }}</pre>
      <n-collapse v-else>
        <n-collapse-item
          v-for="s in info?.sections ?? []"
          :key="s.name"
          :name="s.name"
          :title="sectionTitle(s.name)"
        >
          <template #header-extra>
            <span class="meta">{{ s.fields.length }} 项</span>
          </template>
          <div class="info-grid">
            <template v-for="f in s.fields" :key="f.key">
              <span class="info-key" :title="f.key">{{ f.key }}</span>
              <span class="info-val">{{ f.value }}</span>
            </template>
          </div>
        </n-collapse-item>
      </n-collapse>
    </div>
  </div>
</template>
