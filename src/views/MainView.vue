<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useDialog, useMessage } from 'naive-ui'
import type { AppInfo, ConnectionConfig, DbInfo } from '../../shared/ipc-types'
import CommandConsole from '../components/CommandConsole.vue'
import ConnectionForm from '../components/ConnectionForm.vue'
import KeyTree from '../components/KeyTree.vue'
import UpdateModal from '../components/UpdateModal.vue'
import ValueEditor from '../components/ValueEditor.vue'
import {
  IconClose,
  IconEdit,
  IconMinus,
  IconMoon,
  IconPlus,
  IconPower,
  IconRestore,
  IconSquare,
  IconSun,
  IconTerminal,
  IconTrash,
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

const connOptions = computed(() =>
  connections.value.map((c) => ({
    label: `${c.name} (${c.host}:${c.port})`,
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
    connected.value = true
    selected.value = null
    activeDb.value = 0
    message.success(`已连接，Redis 版本 ${res.version}`)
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
  selected.value = null
  activeDb.value = 0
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
  } catch {
    /* 刷新失败保持旧数据 */
  }
}

// ---------- 连接表单 ----------
const showForm = ref(false)
const editingConn = ref<ConnectionConfig | null>(null)

function openCreate(): void {
  editingConn.value = null
  showForm.value = true
}

function openEdit(): void {
  if (!selectedConnId.value) return
  editingConn.value = connections.value.find((c) => c.id === selectedConnId.value) ?? null
  showForm.value = true
}

function removeConn(): void {
  const id = selectedConnId.value
  if (!id) return
  const conn = connections.value.find((c) => c.id === id)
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

function onConsoleDb(db: number): void {
  activeDb.value = db
}

// ---------- 控制台 ----------
const showConsole = ref(false)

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
      </div>

      <div class="conn-bar">
        <n-select
          v-model:value="selectedConnId"
          size="small"
          filterable
          placeholder="选择连接"
          :options="connOptions"
          style="width: 260px"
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
        <n-tag v-if="connected" size="small" :bordered="false">db{{ activeDb }}</n-tag>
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

    <div class="body-row">
      <aside class="sider">
        <KeyTree
          v-if="connected && connId"
          ref="keyTreeRef"
          :connection-id="connId"
          :dbs="dbs"
          @select="onKeySelected"
          @active-db="onActiveDb"
          @key-deleted="onKeyDeleted"
          @refresh-dbs="refreshDbList"
        />
        <div v-else class="center-empty">
          <n-empty description="尚未连接 Redis，请先在顶部选择并连接" />
        </div>
      </aside>

      <main class="content">
        <ValueEditor
          v-if="selected && connId"
          :connection-id="connId"
          :db="selected.db"
          :key-name="selected.key"
          @changed="refreshDbList"
          @deleted="onKeyDeleted"
        />
        <div v-else class="center-empty">
          <n-empty description="选择左侧 Key 查看与编辑" />
        </div>
      </main>
    </div>

    <!-- 命令控制台作为面板嵌入主窗口（内存优化 十-5，不额外开窗口） -->
    <n-drawer v-model:show="showConsole" placement="bottom" :height="400" resizable>
      <n-drawer-content title="命令控制台" closable body-content-style="padding: 0;">
        <CommandConsole v-if="connId" :connection-id="connId" :db="activeDb" @update-db="onConsoleDb" />
        <div v-else class="center-empty">
          <n-empty description="请先选择连接" />
        </div>
      </n-drawer-content>
    </n-drawer>

    <ConnectionForm v-model:show="showForm" :initial="editingConn" @saved="onSaved" />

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
