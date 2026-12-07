<script setup lang="ts">
import { computed, h, onMounted, onUnmounted, ref, watch, type Component } from 'vue'
import { useDialog, useMessage } from 'naive-ui'
import type { DropdownOption } from 'naive-ui'
import type { AppInfo, ConnectionConfig, ConnectionMode, DbInfo } from '../../shared/ipc-types'
import { MODE_LABEL, describeEndpoint, getMode } from '../../shared/connection'
import CommandConsole from '../components/CommandConsole.vue'
import ConnectionExportModal from '../components/ConnectionExportModal.vue'
import ConnectionForm from '../components/ConnectionForm.vue'
import ConnectionImportModal from '../components/ConnectionImportModal.vue'
import KeyTree from '../components/KeyTree.vue'
import PubSubPanel from '../components/PubSubPanel.vue'
import ServerInfoPanel from '../components/ServerInfoPanel.vue'
import SettingsModal from '../components/SettingsModal.vue'
import SlowLogPanel from '../components/SlowLogPanel.vue'
import UpdateModal from '../components/UpdateModal.vue'
import ValueEditor from '../components/ValueEditor.vue'
import {
  IconActivity,
  IconClock,
  IconClose,
  IconDatabase,
  IconDownload,
  IconEdit,
  IconMinus,
  IconMoon,
  IconMore,
  IconPlus,
  IconPower,
  IconRadio,
  IconRestore,
  IconSettings,
  IconSquare,
  IconSun,
  IconTerminal,
  IconTrash,
  IconUpload,
  IconZap
} from '../components/icons'
import { useTheme } from '../composables/useTheme'
import { unwrap } from '../utils/ipc'

const message = useMessage()
const dialog = useDialog()
const { theme, toggle: toggleTheme, initFromMain } = useTheme()

// ---------- 连接列表 ----------
const connections = ref<ConnectionConfig[]>([])
const selectedConnId = ref<string | null>(null)
const connId = computed(() => selectedConnId.value ?? '')

const activeConfig = computed(() => connections.value.find((c) => c.id === selectedConnId.value) ?? null)
const connMode = computed<ConnectionMode>(() => getMode(activeConfig.value))
const isCluster = computed(() => connMode.value === 'cluster')

const connOptions = computed(() =>
  connections.value.map((c) => ({
    label: `${c.name} (${describeEndpoint(c)})`,
    value: c.id
  }))
)

async function loadConnections(): Promise<void> {
  try {
    connections.value = await unwrap(window.api.listConnections())
  } catch (err) {
    message.error(`加载连接列表失败：${(err as Error).message}`)
  }
}

// ---------- 连接状态 ----------
const connected = ref(false)
const connecting = ref(false)
const version = ref('')
/** 模式摘要，如「集群 · 3 主 3 从」「哨兵 mymaster」 */
const summary = ref('')
const dbs = ref<DbInfo[]>([])
const activeDb = ref(0)
const selected = ref<{ db: number; key: string } | null>(null)

async function connect(): Promise<void> {
  if (!connId.value || connected.value) return
  connecting.value = true
  try {
    const res = await unwrap(window.api.getDbList(connId.value))
    dbs.value = res.dbs
    version.value = res.version
    summary.value = res.summary
    connected.value = true
    selected.value = null
    activeDb.value = 0
    activePanel.value = 'keys'
    message.success(`已连接：${res.summary}，Redis ${res.version}`)
  } catch (err) {
    message.error(`连接失败：${(err as Error).message}`)
  } finally {
    connecting.value = false
  }
}

async function disconnect(): Promise<void> {
  if (!connId.value) return
  try {
    await unwrap(window.api.disconnect(connId.value))
  } catch {
    /* ignore */
  }
  resetConnection()
  message.success('已断开')
}

function resetConnection(): void {
  connected.value = false
  dbs.value = []
  version.value = ''
  summary.value = ''
  selected.value = null
  activeDb.value = 0
  activePanel.value = 'keys'
}

// 切换连接时主动释放旧连接，避免泄漏（技术方案 十一-3）
let previousConnId: string | null = null
watch(connId, (id) => {
  if (previousConnId && previousConnId !== id && connected.value) {
    void window.api.disconnect(previousConnId).catch(() => {})
    resetConnection()
  }
  previousConnId = id
})

async function refreshDbList(): Promise<void> {
  if (!connected.value || !connId.value) return
  try {
    const res = await unwrap(window.api.getDbList(connId.value))
    dbs.value = res.dbs
    version.value = res.version
    summary.value = res.summary
  } catch {
    /* 刷新失败保持旧数据 */
  }
}

/** 当前作用域：单机 / 哨兵为库名，集群为当前浏览的主节点（命令按 Key 的 slot 自动路由） */
const activeNode = computed(
  () => dbs.value.find((d) => d.index === activeDb.value)?.node ?? dbs.value[0]?.node ?? ''
)
const scopeText = computed(() =>
  isCluster.value ? activeNode.value || '集群' : `db${activeDb.value}`
)

// ---------- 连接表单 ----------
const showForm = ref(false)
const editingConn = ref<ConnectionConfig | null>(null)

function openCreate(): void {
  editingConn.value = null
  showForm.value = true
}

function openEdit(): void {
  if (!selectedConnId.value) return
  editingConn.value = activeConfig.value
  showForm.value = true
}

function removeConn(): void {
  const id = selectedConnId.value
  if (!id) return
  const conn = activeConfig.value
  dialog.warning({
    title: '删除连接',
    content: `确认删除连接 “${conn?.name ?? ''}”？仅删除本地配置，不影响 Redis 服务。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await unwrap(window.api.removeConnection(id))
        if (connected.value) resetConnection()
        selectedConnId.value = null
        await loadConnections()
        message.success('已删除')
      } catch (err) {
        message.error((err as Error).message)
      }
    }
  })
}

async function onSaved(config: ConnectionConfig): Promise<void> {
  await loadConnections()
  selectedConnId.value = config.id
}

// ---------- Key 树 & 编辑器联动 ----------
const keyTreeRef = ref<InstanceType<typeof KeyTree> | null>(null)

function onKeySelected(payload: { db: number; key: string }): void {
  selected.value = payload
}

function onActiveDb(db: number): void {
  activeDb.value = db
}

function onKeyDeleted(name: string): void {
  if (selected.value?.key === name) selected.value = null
  keyTreeRef.value?.removeKeyLocally(name)
  void refreshDbList()
}

/** 批量删除成功后 Key 树已自行清理，这里只需收起被删掉的 Key 的编辑器 */
function onKeysDeleted(names: string[]): void {
  if (selected.value && names.includes(selected.value.key)) selected.value = null
}

function onConsoleDb(db: number): void {
  activeDb.value = db
}

// ---------- 功能面板（左侧活动栏切换） ----------
type Panel = 'keys' | 'pubsub' | 'info' | 'slowlog'
const PANELS: Array<{ key: Panel; label: string; icon: Component }> = [
  { key: 'keys', label: 'Key 浏览', icon: IconDatabase },
  { key: 'pubsub', label: 'Pub/Sub', icon: IconRadio },
  { key: 'info', label: 'Info 监控', icon: IconActivity },
  { key: 'slowlog', label: '慢查询', icon: IconClock }
]
const activePanel = ref<Panel>('keys')

// ---------- 控制台 ----------
const showConsole = ref(false)

// ---------- 「更多」菜单与各弹窗 ----------
const showSettings = ref(false)
const showImport = ref(false)
const showExport = ref(false)

const moreOptions: DropdownOption[] = [
  { label: '导入连接…', key: 'import', icon: () => h(IconUpload) },
  { label: '导出连接…', key: 'export', icon: () => h(IconDownload) },
  { type: 'divider', key: 'd1' },
  { label: '偏好设置…', key: 'settings', icon: () => h(IconSettings) },
  { label: '检查更新…', key: 'update' },
  { label: '关于', key: 'about' }
]

function onMoreSelect(key: string | number): void {
  if (key === 'import') showImport.value = true
  else if (key === 'export') showExport.value = true
  else if (key === 'settings') showSettings.value = true
  else if (key === 'update') showUpdate.value = true
  else if (key === 'about') void openAbout()
}

async function onImported(ids: string[]): Promise<void> {
  await loadConnections()
  if (!connected.value && ids.length) selectedConnId.value = ids[0]
}

// ---------- 自定义标题栏（无边框窗口） ----------
const platform = ref('')
const isMaximized = ref(false)
let offWindowState: (() => void) | null = null

onMounted(async () => {
  void loadConnections()
  void initFromMain()
  try {
    platform.value = await unwrap(window.api.getPlatform())
    isMaximized.value = await unwrap(window.api.isWindowMaximized())
    offWindowState = window.api.onWindowState((maximized) => {
      isMaximized.value = maximized
    })
    offShowAbout = window.api.onShowAbout(() => void openAbout())
    offShowUpdate = window.api.onShowUpdate(() => {
      showUpdate.value = true
    })
  } catch {
    /* ignore */
  }
})

onUnmounted(() => {
  offWindowState?.()
  offShowAbout?.()
  offShowUpdate?.()
})

function winMinimize(): void {
  void window.api.minimizeWindow().catch(() => {})
}

function winToggleMaximize(): void {
  void window.api.toggleMaximizeWindow().catch(() => {})
}

function winClose(): void {
  void window.api.closeWindow().catch(() => {})
}

// ---------- 关于弹窗（由托盘「关于」触发） ----------
const showAbout = ref(false)
const aboutInfo = ref<AppInfo | null>(null)
let offShowAbout: (() => void) | null = null
const aboutYear = new Date().getFullYear()

async function openAbout(): Promise<void> {
  showAbout.value = true
  if (!aboutInfo.value) {
    try {
      aboutInfo.value = await unwrap(window.api.getAppInfo())
    } catch {
      /* ignore */
    }
  }
}

// ---------- 检查更新弹窗（由托盘「检查更新」触发） ----------
const showUpdate = ref(false)
let offShowUpdate: (() => void) | null = null
</script>

<template>
  <div class="main-view">
    <header class="app-header" :class="{ mac: platform === 'darwin' }">
      <div class="brand">
        <img class="logo" src="../assets/logo.svg" alt="RedisViewer" />
        <span>RedisViewer</span>
        <n-tag v-if="connected && version" size="small" type="success" :bordered="false">
          Redis {{ version }}
        </n-tag>
        <n-tag
          v-if="connected"
          size="small"
          :type="isCluster ? 'info' : 'default'"
          :bordered="false"
          :title="summary"
        >
          {{ summary || MODE_LABEL[connMode] }}
        </n-tag>
      </div>

      <div class="conn-bar">
        <n-select
          v-model:value="selectedConnId"
          size="small"
          filterable
          placeholder="选择连接"
          :options="connOptions"
          style="width: 250px"
        />
        <n-button
          size="small"
          type="primary"
          :loading="connecting"
          :disabled="!selectedConnId || connected"
          @click="connect"
        >
          <template #icon><n-icon :component="IconZap" /></template>
          连接
        </n-button>
        <n-button size="small" :disabled="!connected" @click="disconnect">
          <template #icon><n-icon :component="IconPower" /></template>
          断开
        </n-button>
        <n-divider vertical />
        <n-button size="small" tertiary @click="openCreate">
          <template #icon><n-icon :component="IconPlus" /></template>
          新增
        </n-button>
        <n-button size="small" tertiary :disabled="!selectedConnId" @click="openEdit">
          <template #icon><n-icon :component="IconEdit" /></template>
          编辑
        </n-button>
        <n-button size="small" tertiary type="error" :disabled="!selectedConnId" @click="removeConn">
          <template #icon><n-icon :component="IconTrash" /></template>
          删除
        </n-button>
      </div>

      <div class="header-right">
        <n-tag
          v-if="connected && activePanel === 'keys'"
          size="small"
          type="success"
          :bordered="false"
          :title="isCluster ? '当前浏览的主节点（命令按 Key 的 slot 自动路由）' : '当前库'"
        >
          {{ scopeText }}
        </n-tag>
        <n-tooltip>
          <template #trigger>
            <n-button
              size="small"
              quaternary
              :type="showConsole ? 'primary' : 'default'"
              @click="showConsole = !showConsole"
            >
              <template #icon><n-icon :component="IconTerminal" /></template>
            </n-button>
          </template>
          命令控制台
        </n-tooltip>
        <n-tooltip>
          <template #trigger>
            <n-button size="small" quaternary @click="toggleTheme">
              <template #icon>
                <n-icon :component="theme === 'dark' ? IconSun : IconMoon" />
              </template>
            </n-button>
          </template>
          {{ theme === 'dark' ? '切换浅色' : '切换深色' }}
        </n-tooltip>
        <n-dropdown trigger="click" :options="moreOptions" @select="onMoreSelect">
          <n-button size="small" quaternary title="更多">
            <template #icon><n-icon :component="IconMore" /></template>
          </n-button>
        </n-dropdown>
        <!-- 窗口控制（macOS 使用原生红绿灯按钮，不渲染） -->
        <div v-if="platform && platform !== 'darwin'" class="win-controls">
          <button class="win-btn" title="最小化" @click="winMinimize">
            <n-icon :component="IconMinus" />
          </button>
          <button class="win-btn" :title="isMaximized ? '还原' : '最大化'" @click="winToggleMaximize">
            <n-icon :component="isMaximized ? IconRestore : IconSquare" />
          </button>
          <button class="win-btn win-close" title="关闭到托盘（退出请用托盘图标右键菜单）" @click="winClose">
            <n-icon :component="IconClose" />
          </button>
        </div>
      </div>
    </header>

    <div class="workspace">
      <!-- 活动栏：Key 浏览 / Pub/Sub / Info 监控 / 慢查询 -->
      <nav class="activity-bar">
        <button
          v-for="p in PANELS"
          :key="p.key"
          :class="['activity-btn', { active: activePanel === p.key }]"
          :disabled="!connected"
          :title="p.label"
          @click="activePanel = p.key"
        >
          <n-icon :component="p.icon" :size="18" />
          <span>{{ p.label }}</span>
        </button>
      </nav>

      <div class="workspace-main">
        <div v-if="!connected || !connId" class="center-empty">
          <n-empty description="尚未连接 Redis，请先在顶部选择并连接" />
        </div>

        <!-- Key 浏览用 v-show 保留：切换面板时不丢扫描结果与展开状态 -->
        <div v-else v-show="activePanel === 'keys'" class="body-row">
          <aside class="sider">
            <KeyTree
              ref="keyTreeRef"
              :connection-id="connId"
              :dbs="dbs"
              :mode="connMode"
              @select="onKeySelected"
              @active-db="onActiveDb"
              @key-deleted="onKeyDeleted"
              @keys-deleted="onKeysDeleted"
              @refresh-dbs="refreshDbList"
            />
          </aside>

          <main class="content">
            <ValueEditor
              v-if="selected"
              :connection-id="connId"
              :db="selected.db"
              :key-name="selected.key"
              :mode="connMode"
              @changed="refreshDbList"
              @deleted="onKeyDeleted"
            />
            <div v-else class="center-empty">
              <n-empty description="选择左侧 Key 查看与编辑" />
            </div>
          </main>
        </div>

        <PubSubPanel
          v-if="connected && connId && activePanel === 'pubsub'"
          :key="connId"
          class="panel-page"
          :connection-id="connId"
        />
        <ServerInfoPanel
          v-if="connected && connId && activePanel === 'info'"
          :key="connId"
          class="panel-page"
          :connection-id="connId"
        />
        <SlowLogPanel
          v-if="connected && connId && activePanel === 'slowlog'"
          :key="connId"
          class="panel-page"
          :connection-id="connId"
        />
      </div>
    </div>

    <!-- 命令控制台作为面板嵌入主窗口（内存优化 十-5，不额外开窗口） -->
    <n-drawer v-model:show="showConsole" placement="bottom" :height="400" resizable>
      <n-drawer-content title="命令控制台" closable body-content-style="padding: 0;">
        <CommandConsole
          v-if="connId"
          :connection-id="connId"
          :db="isCluster ? 0 : activeDb"
          :mode="connMode"
          @update-db="onConsoleDb"
        />
        <div v-else class="center-empty">
          <n-empty description="请先选择连接" />
        </div>
      </n-drawer-content>
    </n-drawer>

    <ConnectionForm v-model:show="showForm" :initial="editingConn" @saved="onSaved" />

    <ConnectionExportModal v-model:show="showExport" :connections="connections" />
    <ConnectionImportModal v-model:show="showImport" @imported="onImported" />
    <SettingsModal v-model:show="showSettings" :platform="platform" />

    <!-- 检查更新弹窗 -->
    <UpdateModal v-model:show="showUpdate" />

    <!-- 关于弹窗 -->
    <n-modal v-model:show="showAbout" preset="card" title="关于" style="width: 440px">
      <div class="about-body">
        <img class="about-logo" src="../assets/logo.svg" alt="RedisViewer" />
        <div class="about-name">RedisViewer</div>
        <div class="about-desc">跨平台 Redis 可视化管理客户端</div>
        <n-descriptions
          :column="1"
          size="small"
          label-placement="left"
          bordered
          style="margin-top: 16px"
        >
          <n-descriptions-item label="版本">{{ aboutInfo?.appVersion ?? '-' }}</n-descriptions-item>
          <n-descriptions-item label="Electron">{{ aboutInfo?.electron ?? '-' }}</n-descriptions-item>
          <n-descriptions-item label="Chromium">{{ aboutInfo?.chrome ?? '-' }}</n-descriptions-item>
          <n-descriptions-item label="Node.js">{{ aboutInfo?.node ?? '-' }}</n-descriptions-item>
        </n-descriptions>
      </div>
      <template #footer>
        <div class="about-footer">
          Copyright © {{ aboutYear }} RedisViewer
        </div>
      </template>
    </n-modal>
  </div>
</template>
