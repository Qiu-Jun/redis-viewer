<script setup lang="ts">
import { computed, h, reactive, ref, watch } from 'vue'
import { useDialog, useMessage } from 'naive-ui'
import type { DropdownOption, TreeOption } from 'naive-ui'
import type { DbInfo, RedisKeyType, ScanKey } from '../../shared/ipc-types'
import { unwrap } from '../utils/ipc'
import { escapeGlob } from '../utils/glob'
import { IconDatabase, IconFolder, IconRefresh, IconSearch, typeIcon } from './icons'

const props = defineProps<{ connectionId: string; dbs: DbInfo[] }>()

const emit = defineEmits<{
  (e: 'select', payload: { db: number; key: string }): void
  (e: 'activeDb', db: number): void
  (e: 'keyDeleted', name: string): void
  (e: 'refreshDbs'): void
}>()

const message = useMessage()
const dialog = useDialog()

/** 节点 id 内部分隔符（Redis Key 名一般不会包含 NUL） */
const KEY_MARK = '\u0000key\u0000'
const DIR_MARK = '\u0000dir\u0000'
const MORE_MARK = '\u0000more'

interface DbScanState {
  cursor: string
  done: boolean
  loading: boolean
  initialized: boolean
  keys: ScanKey[]
}

interface TreeNode extends TreeOption {
  db?: number
  keyName?: string
  isMore?: boolean
  isKeyLeaf?: boolean
}

const pattern = ref('')
const expandedKeys = ref<string[]>([])
const selectedKeys = ref<string[]>([])
/** 扫描状态放 reactive Map；Key 原始数据用完即弃，不维护全量数组（内存优化） */
const states = reactive(new Map<number, DbScanState>())

// ---------- 右键菜单 ----------
const showMenu = ref(false)
const menuX = ref(0)
const menuY = ref(0)
const menuNode = ref<TreeNode | null>(null)

// ---------- TTL 弹窗 ----------
const showTtlModal = ref(false)
const ttlTarget = ref('')
const ttlDb = ref(0)
const ttlValue = ref<number | null>(3600)
const ttlPersist = ref(false)
const ttlSaving = ref(false)

const dbId = (db: number) => `${db}`
const keyId = (db: number, name: string) => `${db}${KEY_MARK}${name}`
const dirId = (db: number, path: string) => `${db}${DIR_MARK}${path}`
const moreId = (db: number) => `${db}${MORE_MARK}`

function matchPattern(): string {
  const p = pattern.value.trim()
  return p ? `*${escapeGlob(p)}*` : '*'
}

type TreeNodePropsArg = { option: TreeOption }

function nodePropsOf(node: TreeNode): Record<string, unknown> {
  return {
    onClick: (e: MouseEvent) => {
      if (node.isMore) {
        e.stopPropagation()
        void loadMore(node.db as number)
      }
    },
    onContextmenu: (e: MouseEvent) => openMenu(e, node)
  }
}

/** 由已扫描的 Key 构建 ':' 前缀目录树 */
function buildChildren(db: number, st: DbScanState): TreeNode[] {
  interface Folder {
    name: string
    path: string
    folders: Map<string, Folder>
    keys: ScanKey[]
  }
  const root: Folder = { name: '', path: '', folders: new Map(), keys: [] }

  for (const k of st.keys) {
    const segs = k.name.split(':')
    let cur = root
    for (let i = 0; i < segs.length - 1; i++) {
      const seg = segs[i]
      let next = cur.folders.get(seg)
      if (!next) {
        next = { name: seg, path: segs.slice(0, i + 1).join(':'), folders: new Map(), keys: [] }
        cur.folders.set(seg, next)
      }
      cur = next
    }
    cur.keys.push(k)
  }

  const toNodes = (folder: Folder): TreeNode[] => {
    const nodes: TreeNode[] = []
    for (const f of folder.folders.values()) {
      nodes.push({
        key: dirId(db, f.path),
        label: f.name,
        prefix: () => h(IconFolder),
        children: toNodes(f),
        db,
        nodeProps: (info: TreeNodePropsArg) => nodePropsOf(info.option as TreeNode)
      })
    }
    for (const k of folder.keys) {
      nodes.push({
        key: keyId(db, k.name),
        label: k.name.split(':').pop() ?? k.name,
        isLeaf: true,
        prefix: () => h(typeIcon(k.type)),
        keyName: k.name,
        db,
        isKeyLeaf: true,
        nodeProps: (info: TreeNodePropsArg) => nodePropsOf(info.option as TreeNode)
      })
    }
    return nodes
  }

  const children = toNodes(root)
  if (!st.done) {
    children.push({
      key: moreId(db),
      label: st.loading ? '加载中…' : '加载更多…',
      isLeaf: true,
      isMore: true,
      db,
      nodeProps: (info: TreeNodePropsArg) => nodePropsOf(info.option as TreeNode)
    })
  }
  return children
}

const treeData = computed<TreeNode[]>(() =>
  props.dbs.map((info) => {
    const db = info.index
    const st = states.get(db)
    const label = `db${db}` + (info.keys > 0 ? ` (${info.keys})` : '')
    const node: TreeNode = {
      key: dbId(db),
      label,
      prefix: () => h(IconDatabase),
      db,
      nodeProps: (info2: TreeNodePropsArg) => nodePropsOf(info2.option as TreeNode)
    }
    if (st?.initialized) node.children = buildChildren(db, st)
    else node.children = [{ key: `${db}\u0000ph`, label: '加载中…', isLeaf: true, disabled: true }]
    return node
  })
)

async function loadDb(db: number, reset = false): Promise<void> {
  let st = states.get(db)
  if (!st) {
    // 必须包 reactive：直接存原始对象时，后续赋值不会触发视图更新，树会一直停在「加载中」
    st = reactive({ cursor: '0', done: false, loading: false, initialized: false, keys: [] })
    states.set(db, st)
  }
  if (st.loading || (st.done && !reset)) return

  st.loading = true
  try {
    // 基于 SCAN 的模糊匹配，禁止 KEYS（技术方案 三）
    const res = await unwrap(
      window.api.scanKeys({
        connectionId: props.connectionId,
        db,
        pattern: matchPattern(),
        cursor: reset ? '0' : st.cursor,
        count: 200
      })
    )
    if (reset) st.keys = res.keys
    else st.keys.push(...res.keys)
    st.cursor = res.cursor
    st.done = res.done
    st.initialized = true
  } catch (err) {
    message.error(`加载 Key 失败：${(err as Error).message}`)
  } finally {
    st.loading = false
  }
}

function loadMore(db: number): void {
  const st = states.get(db)
  if (st && !st.done && !st.loading) void loadDb(db)
}

function onExpandedChange(keys: string[]): void {
  const added = keys.filter((k) => !expandedKeys.value.includes(k))
  expandedKeys.value = keys
  for (const k of added) {
    const db = Number(k)
    if (!Number.isNaN(db)) {
      emit('activeDb', db)
      const st = states.get(db)
      if (!st?.initialized) void loadDb(db)
    }
  }
}

function onSelectChange(keys: string[]): void {
  const selected = keys.find((k) => k.includes(KEY_MARK))
  if (!selected) {
    selectedKeys.value = []
    return
  }
  const idx = selected.indexOf(KEY_MARK)
  const db = Number(selected.slice(0, idx))
  const name = selected.slice(idx + KEY_MARK.length)
  selectedKeys.value = [selected]
  emit('activeDb', db)
  emit('select', { db, key: name })
}

// ---------- 右键菜单动作 ----------
const menuOptions = computed<DropdownOption[]>(() => {
  const node = menuNode.value
  if (!node) return []
  if (node.isKeyLeaf) {
    return [
      { label: '复制 Key 名称', key: 'copy' },
      { label: '修改 TTL', key: 'ttl' },
      { label: '删除 Key', key: 'delete' },
      { type: 'divider', key: 'd1' },
      { label: '刷新该 DB', key: 'refresh' }
    ]
  }
  return [{ label: '刷新该 DB', key: 'refresh' }]
})

function openMenu(e: MouseEvent, node: TreeNode): void {
  e.preventDefault()
  e.stopPropagation()
  menuNode.value = node
  menuX.value = e.clientX
  menuY.value = e.clientY
  showMenu.value = true
}

async function onMenuSelect(action: string | number): Promise<void> {
  showMenu.value = false
  const node = menuNode.value
  if (!node) return

  if (action === 'refresh' && node.db !== undefined) {
    void loadDb(node.db, true)
    emit('refreshDbs')
  }

  if (!node.isKeyLeaf || node.keyName === undefined || node.db === undefined) return
  const db = node.db
  const key = node.keyName

  if (action === 'copy') {
    try {
      await unwrap(window.api.writeClipboard(key))
      message.success('已复制')
    } catch (err) {
      message.error((err as Error).message)
    }
  } else if (action === 'ttl') {
    ttlTarget.value = key
    ttlDb.value = db
    ttlValue.value = 3600
    ttlPersist.value = false
    showTtlModal.value = true
  } else if (action === 'delete') {
    dialog.warning({
      title: '删除 Key',
      content: `确认删除 “${key}”？该操作不可恢复。`,
      positiveText: '删除',
      negativeText: '取消',
      onPositiveClick: async () => {
        try {
          await unwrap(window.api.deleteKey({ connectionId: props.connectionId, db, key }))
          message.success('已删除')
          removeKeyLocally(key)
          emit('keyDeleted', key)
          emit('refreshDbs')
        } catch (err) {
          message.error((err as Error).message)
        }
      }
    })
  }
}

/** 从本地扫描结果中移除 Key（值编辑器删除后由父组件调用） */
function removeKeyLocally(name: string): void {
  for (const [db, st] of states) {
    if (st.keys.some((k) => k.name === name)) {
      st.keys = st.keys.filter((k) => k.name !== name)
      if (selectedKeys.value[0] === keyId(db, name)) selectedKeys.value = []
    }
  }
}

async function saveTtl(): Promise<void> {
  if (!ttlPersist.value && (ttlValue.value === null || ttlValue.value < 1)) {
    message.warning('请输入有效的过期秒数')
    return
  }
  ttlSaving.value = true
  try {
    await unwrap(
      window.api.setTtl({
        connectionId: props.connectionId,
        db: ttlDb.value,
        key: ttlTarget.value,
        ttl: ttlPersist.value ? -1 : (ttlValue.value as number)
      })
    )
    message.success('TTL 已更新')
    showTtlModal.value = false
  } catch (err) {
    message.error((err as Error).message)
  } finally {
    ttlSaving.value = false
  }
}

/** 搜索 / 手动刷新：重置所有已扫描状态并重新加载当前展开的 DB */
function reloadLoaded(): void {
  const expandedDbs = [...states.keys()].filter((db) => expandedKeys.value.includes(dbId(db)))
  states.clear()
  selectedKeys.value = []
  expandedDbs.forEach((db) => void loadDb(db))
}

// 切换连接时清理全部本地状态
watch(
  () => props.connectionId,
  () => {
    states.clear()
    expandedKeys.value = []
    selectedKeys.value = []
    pattern.value = ''
  }
)

defineExpose({ removeKeyLocally })
</script>

<template>
  <div class="key-tree">
    <div class="key-tree-toolbar">
      <n-input
        v-model:value="pattern"
        size="small"
        placeholder="搜索 Key，回车扫描"
        clearable
        @keydown.enter="reloadLoaded"
      >
        <template #prefix><n-icon :component="IconSearch" /></template>
      </n-input>
      <n-button size="small" quaternary title="重新扫描" @click="reloadLoaded">
        <template #icon><n-icon :component="IconRefresh" /></template>
      </n-button>
    </div>

    <n-tree
      class="key-tree-body"
      style="height: 100%"
      :data="treeData"
      block-line
      virtual-scroll
      :item-height="28"
      :expanded-keys="expandedKeys"
      :selected-keys="selectedKeys"
      @update:expanded-keys="onExpandedChange"
      @update:selected-keys="onSelectChange"
    />

    <n-dropdown
      trigger="manual"
      placement="bottom-start"
      :show="showMenu"
      :x="menuX"
      :y="menuY"
      :options="menuOptions"
      @select="onMenuSelect"
      @clickoutside="showMenu = false"
    />

    <n-modal v-model:show="showTtlModal" preset="card" title="修改 TTL" style="width: 380px">
      <n-space vertical size="large">
        <n-input-number v-model:value="ttlValue" :min="1" style="width: 100%" :disabled="ttlPersist">
          <template #suffix>秒</template>
        </n-input-number>
        <n-checkbox v-model:checked="ttlPersist">永久有效（移除过期时间）</n-checkbox>
      </n-space>
      <template #footer>
        <n-space justify="end">
          <n-button @click="showTtlModal = false">取消</n-button>
          <n-button type="primary" :loading="ttlSaving" @click="saveTtl">保存</n-button>
        </n-space>
      </template>
    </n-modal>
  </div>
</template>
