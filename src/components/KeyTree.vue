<script setup lang="ts">
import { computed, h, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useDialog, useMessage } from 'naive-ui'
import type { DropdownOption, TreeOption } from 'naive-ui'
import type { ConnectionMode, DbInfo, ExportFormat, KeyRef, ScanKey } from '../../shared/ipc-types'
import { unwrap } from '../utils/ipc'
import { escapeGlob } from '../utils/glob'
import { formatCount } from '../utils/format'
import {
  IconCheckSquare,
  IconDatabase,
  IconDownload,
  IconFolder,
  IconRefresh,
  IconSearch,
  IconServer,
  IconTrash,
  typeIcon
} from './icons'

const props = defineProps<{ connectionId: string; dbs: DbInfo[]; mode?: ConnectionMode }>()

const emit = defineEmits<{
  (e: 'select', payload: { db: number; key: string }): void
  (e: 'activeDb', db: number): void
  (e: 'keyDeleted', name: string): void
  (e: 'keysDeleted', names: string[]): void
  (e: 'refreshDbs'): void
}>()

const message = useMessage()
const dialog = useDialog()

/** 节点 id 内部分隔符（Redis Key 名一般不会包含 NUL） */
const KEY_MARK = '\u0000key\u0000'
const DIR_MARK = '\u0000dir\u0000'
const MORE_MARK = '\u0000more'

/** 「加载全部」超过这个数量时先确认：全量拉到渲染进程会明显吃内存 */
const LOAD_ALL_CONFIRM = 50_000
/** 单个分组最多翻多少页，防止 Key 持续写入导致 SCAN 游标一直前进、永远扫不完 */
const MAX_PAGES_PER_GROUP = 5000

// 集群下 Key 树按主节点分组，而不是按库（集群只有 db0）
const isCluster = computed(() => props.mode === 'cluster')
const scopeWord = computed(() => (isCluster.value ? '主节点' : 'DB'))

interface DbScanState {
  cursor: string
  done: boolean
  loading: boolean
  initialized: boolean
  keys: ScanKey[]
  /** 集群模式：该分组对应的主节点地址，拓扑变化时据此作废本地扫描结果 */
  node?: string
}

interface TreeNode extends TreeOption {
  db?: number
  keyName?: string
  isMore?: boolean
  isKeyLeaf?: boolean
}

interface BatchJob {
  kind: 'delete' | 'export'
  done: number
  total: number
  cancelling: boolean
}

type CheckedPayload = Array<string | number> | { keys: Array<string | number>; halfCheckedKeys: Array<string | number> }

const pattern = ref('')
const expandedKeys = ref<string[]>([])
const selectedKeys = ref<string[]>([])
/** 批量模式下勾选的叶子节点 id（不含分组 / 目录，它们由 n-tree 级联推导） */
const checkedKeys = ref<Array<string | number>>([])
/** 扫描状态放 reactive Map；Key 原始数据用完即弃，不维护全量数组（内存优化） */
const states = reactive(new Map<number, DbScanState>())
/** 集群拓扑刷新后待重新扫描的分组（等父组件拉回新的节点列表再执行） */
const pendingReload = new Set<number>()

// ---------- 批量模式 ----------
const batchMode = ref(false)
const loadingAll = ref(false)
const batchJob = ref<BatchJob | null>(null)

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

// ---------- 导出弹窗 ----------
const showExportModal = ref(false)
const exportFormat = ref<ExportFormat>('json')
/** 导出对象：null = 当前勾选的 Key；否则是右键指定的单个 Key */
const exportOne = ref<KeyRef | null>(null)

const dbId = (db: number) => `${db}`
const keyId = (db: number, name: string) => `${db}${KEY_MARK}${name}`
const dirId = (db: number, path: string) => `${db}${DIR_MARK}${path}`
const moreId = (db: number) => `${db}${MORE_MARK}`

function matchPattern(): string {
  const p = pattern.value.trim()
  return p ? `*${escapeGlob(p)}*` : '*'
}

/** 集群模式：分组序号对应的主节点地址（SCAN 需要限定在该节点上执行） */
function nodeOf(db: number): string | undefined {
  if (!isCluster.value) return undefined
  return props.dbs.find((d) => d.index === db)?.node
}

type TreeNodePropsArg = { option: TreeOption }
type NodeProps = { onClick: (e: MouseEvent) => void; onContextmenu: (e: MouseEvent) => void }

/**
 * 挂在 <n-tree :node-props> 上。Naive UI 只认组件级的这个属性：写在节点数据上的 nodeProps 会被静默忽略，
 * 右键菜单和「加载更多…」都不会生效
 */
function nodePropsOf({ option }: TreeNodePropsArg): NodeProps {
  const node = option as TreeNode
  return {
    onClick: (e: MouseEvent) => {
      if (node.isMore) {
        e.stopPropagation()
        void loadMore(node.db as number)
      }
    },
    onContextmenu: (e: MouseEvent) => {
      // 尚未初始化的分组下只有一个「加载中…」占位节点，没有可操作的对象，不出菜单
      if (node.db !== undefined) openMenu(e, node)
    }
  }
}

function rootLabel(info: DbInfo): string {
  const count = info.keys > 0 ? ` (${formatCount(info.keys)})` : ''
  if (isCluster.value && info.node) return `${info.node}${info.slots ? ` [${info.slots}]` : ''}${count}`
  return `db${info.index}${count}`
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
        db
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
        isKeyLeaf: true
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
      // 占位节点不参与勾选，否则级联勾选分组时会把它算进去
      checkboxDisabled: true,
      db
    })
  }
  return children
}

const treeData = computed<TreeNode[]>(() =>
  props.dbs.map((info) => {
    const db = info.index
    const st = states.get(db)
    const node: TreeNode = {
      key: dbId(db),
      label: rootLabel(info),
      prefix: () => h(isCluster.value ? IconServer : IconDatabase),
      db
    }
    if (st?.initialized) node.children = buildChildren(db, st)
    else {
      node.children = [
        { key: `${db}\u0000ph`, label: '加载中…', isLeaf: true, disabled: true, checkboxDisabled: true }
      ]
    }
    return node
  })
)

/** 取得分组的扫描状态；集群下若主节点已变化则丢弃旧状态（旧结果不属于新节点） */
function ensureState(db: number): DbScanState | undefined {
  const node = nodeOf(db)
  let st = states.get(db)
  if (st && node && st.node !== node) {
    states.delete(db)
    st = undefined
  }
  if (!st) {
    // 必须包 reactive：直接存原始对象时，后续赋值不会触发视图更新，树会一直停在「加载中」
    st = reactive({ cursor: '0', done: false, loading: false, initialized: false, keys: [], node })
    states.set(db, st)
  }
  return st
}

async function fetchPage(db: number, st: DbScanState, count: number): Promise<void> {
  // 基于 SCAN 的模糊匹配，禁止 KEYS（技术方案 三）
  const res = await unwrap(
    window.api.scanKeys({
      connectionId: props.connectionId,
      db,
      pattern: matchPattern(),
      cursor: st.cursor,
      count,
      ...(st.node ? { node: st.node } : {})
    })
  )
  st.keys.push(...res.keys)
  st.cursor = res.cursor
  st.done = res.done
  st.initialized = true
}

function handleScanError(err: unknown, db: number): void {
  const text = (err as Error).message
  if (isCluster.value && text.includes('未找到主节点')) {
    // 故障转移 / 扩缩容后主节点地址已变：本地扫描结果全部作废，等父组件拉回新的节点列表后再重新加载
    states.clear()
    selectedKeys.value = []
    checkedKeys.value = []
    expandedKeys.value = expandedKeys.value.filter((k) => /^\d+$/.test(k))
    for (const k of expandedKeys.value) pendingReload.add(Number(k))
    pendingReload.add(db)
    expandedKeys.value = [...new Set([...expandedKeys.value, dbId(db)])]
    message.warning('集群主节点已变化，正在刷新节点列表')
    emit('refreshDbs')
    return
  }
  message.error(`加载 Key 失败：${text}`)
}

async function loadDb(db: number, reset = false): Promise<void> {
  const st = ensureState(db)
  if (!st) return
  if (st.loading || (st.done && !reset)) return

  st.loading = true
  try {
    if (reset) {
      st.cursor = '0'
      st.done = false
      st.keys = []
    }
    await fetchPage(db, st, 200)
  } catch (err) {
    handleScanError(err, db)
  } finally {
    st.loading = false
  }
}

function loadMore(db: number): void {
  const st = states.get(db)
  if (st && !st.done && !st.loading) void loadDb(db)
}

/** 当前已加载到树上的 Key 数 / 服务端统计的 Key 总数 */
const loadedCount = computed(() => {
  let n = 0
  for (const st of states.values()) n += st.keys.length
  return n
})
const totalCount = computed(() => props.dbs.reduce((sum, d) => sum + d.keys, 0))

/** 勾选的 Key：只取当前仍在树上的节点，避免加载更多 / 删除后残留过期勾选 */
const selectedRefs = computed<KeyRef[]>(() => {
  const ids = new Set(checkedKeys.value.map(String))
  const out: KeyRef[] = []
  for (const [db, st] of states) {
    for (const k of st.keys) {
      if (ids.has(keyId(db, k.name))) out.push({ db, key: k.name })
    }
  }
  return out
})

/** 把所有分组（库 / 主节点）的游标扫到底，这样勾选分组时才会选中其中的全部 Key */
async function loadAll(): Promise<void> {
  if (loadingAll.value || batchJob.value) return
  if (totalCount.value > LOAD_ALL_CONFIRM) {
    const proceed = await new Promise<boolean>((resolve) => {
      dialog.warning({
        title: '加载全部 Key',
        content: `当前连接共约 ${formatCount(totalCount.value)} 个 Key，全部加载到界面上会占用较多内存，可能造成卡顿。仍要继续吗？`,
        positiveText: '继续加载',
        negativeText: '取消',
        onPositiveClick: () => resolve(true),
        onNegativeClick: () => resolve(false),
        onClose: () => resolve(false),
        onMaskClick: () => resolve(false),
        onEsc: () => resolve(false)
      })
    })
    if (!proceed) return
  }

  loadingAll.value = true
  try {
    // 逐组串行翻页：并发扫描会把 Redis 的 CPU 打满
    for (const d of props.dbs) {
      const st = ensureState(d.index)
      // 正在被「加载更多」占用的分组跳过，保持已加载的部分不变
      if (!st || st.loading) continue
      st.loading = true
      try {
        let pages = 0
        while (!st.done && pages++ < MAX_PAGES_PER_GROUP) {
          await fetchPage(d.index, st, 1000)
        }
      } catch (err) {
        handleScanError(err, d.index)
      } finally {
        st.loading = false
      }
    }
  } finally {
    loadingAll.value = false
  }
}

function onCheckedChange(value: CheckedPayload): void {
  checkedKeys.value = Array.isArray(value) ? value : value.keys
}

async function enterBatch(): Promise<void> {
  batchMode.value = true
  checkedKeys.value = []
  // 勾选分组需要先看到子节点：把每个分组的首页都扫出来并展开
  expandedKeys.value = props.dbs.map((d) => dbId(d.index))
  for (const d of props.dbs) {
    if (!states.get(d.index)) await loadDb(d.index)
  }
}

function exitBatch(): void {
  if (batchJob.value) return
  batchMode.value = false
  checkedKeys.value = []
}

function onExpandedChange(keys: string[]): void {
  const added = keys.filter((k) => !expandedKeys.value.includes(k))
  expandedKeys.value = keys
  for (const k of added) {
    const db = Number(k)
    if (!Number.isNaN(db) && String(db) === k) {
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
      { label: '导出此 Key…', key: 'export' },
      { label: '删除 Key', key: 'delete' },
      { type: 'divider', key: 'd1' },
      { label: `刷新该${scopeWord.value}`, key: 'refresh' }
    ]
  }
  return [{ label: `刷新该${scopeWord.value}`, key: 'refresh' }]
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
  } else if (action === 'export') {
    exportOne.value = { db, key }
    exportFormat.value = 'json'
    showExportModal.value = true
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
          removeKeysLocally([key])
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
function removeKeysLocally(names: string[]): void {
  if (!names.length) return
  const dead = new Set(names)
  for (const [db, st] of states) {
    if (!st.keys.some((k) => dead.has(k.name))) continue
    st.keys = st.keys.filter((k) => !dead.has(k.name))
    for (const name of names) {
      if (selectedKeys.value[0] === keyId(db, name)) selectedKeys.value = []
    }
  }
  checkedKeys.value = checkedKeys.value.filter((id) => {
    const s = String(id)
    const idx = s.indexOf(KEY_MARK)
    return idx < 0 || !dead.has(s.slice(idx + KEY_MARK.length))
  })
}

/** 兼容旧调用：单个 Key 的本地移除 */
function removeKeyLocally(name: string): void {
  removeKeysLocally([name])
}

// ---------- 批量删除 / 导出 ----------
let offProgress: (() => void) | null = null

function confirmDeleteSelected(): void {
  const refs = selectedRefs.value
  if (!refs.length) return
  dialog.warning({
    title: '批量删除 Key',
    content: `确认删除选中的 ${refs.length} 个 Key？该操作不可恢复。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: () => void runDelete(refs)
  })
}

async function runDelete(refs: KeyRef[]): Promise<void> {
  batchJob.value = { kind: 'delete', done: 0, total: refs.length, cancelling: false }
  try {
    const res = await unwrap(
      window.api.deleteKeys({ connectionId: props.connectionId, keys: refs })
    )
    const names = refs.map((r) => r.key)
    if (!res.error && !res.cancelled) {
      // 全部处理完：直接按选中列表清理本地，省一次重新扫描
      removeKeysLocally(names)
      emit('keysDeleted', names)
      message.success(`已删除 ${res.removed} 个 Key`)
    } else {
      // 中途失败 / 取消：无法确定具体哪些已删除，按服务端实际结果重新扫描
      reloadLoaded()
      if (res.cancelled) message.info(`已取消，共删除 ${res.removed} 个 Key`)
      else {
        message.warning(`删除了 ${res.removed} 个 Key，另有 ${res.failed} 个失败：${res.error}`, {
          duration: 6000
        })
      }
    }
    emit('refreshDbs')
  } catch (err) {
    message.error(`批量删除失败：${(err as Error).message}`)
  } finally {
    batchJob.value = null
  }
}

function openExportSelected(): void {
  if (!selectedRefs.value.length) return
  exportOne.value = null
  exportFormat.value = 'json'
  showExportModal.value = true
}

const exportCount = computed(() => (exportOne.value ? 1 : selectedRefs.value.length))

function fileStamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

async function runExport(): Promise<void> {
  // exportOne 取自 ref，是响应式代理，必须拷贝成普通对象才能跨 IPC 传递
  const refs = exportOne.value ? [{ ...exportOne.value }] : selectedRefs.value
  const format = exportFormat.value
  showExportModal.value = false

  let filePath = ''
  try {
    const picked = await unwrap(
      window.api.showSaveDialog({
        defaultPath: `redis-keys-${fileStamp()}.${format === 'commands' ? 'cmd' : 'json'}`,
        filters:
          format === 'commands'
            ? [{ name: 'Redis 命令脚本', extensions: ['cmd', 'txt'] }]
            : [{ name: 'JSON 文件', extensions: ['json'] }]
      })
    )
    if (picked.cancelled || !picked.filePath) return
    filePath = picked.filePath
  } catch (err) {
    message.error((err as Error).message)
    return
  }

  batchJob.value = { kind: 'export', done: 0, total: refs.length, cancelling: false }
  try {
    const res = await unwrap(
      window.api.exportKeys({ connectionId: props.connectionId, keys: refs, filePath, format })
    )
    if (res.cancelled) {
      message.info('已取消导出')
      return
    }
    const skipped = [
      res.missing ? `${res.missing} 个已不存在` : '',
      res.unsupported ? `${res.unsupported} 个类型不支持导出` : ''
    ].filter(Boolean)
    dialog.success({
      title: '导出完成',
      content: `已导出 ${res.count} 个 Key${skipped.length ? `（跳过 ${skipped.join('，')}）` : ''}：${res.path}`,
      positiveText: '打开所在文件夹',
      negativeText: '关闭',
      onPositiveClick: () => void window.api.showItemInFolder(res.path)
    })
  } catch (err) {
    message.error(`导出失败：${(err as Error).message}`)
  } finally {
    batchJob.value = null
  }
}

async function cancelJob(): Promise<void> {
  const job = batchJob.value
  if (!job || job.cancelling) return
  job.cancelling = true
  try {
    await unwrap(window.api.cancelBatch(props.connectionId))
  } catch (err) {
    job.cancelling = false
    message.error((err as Error).message)
  }
}

const jobPercent = computed(() => {
  const job = batchJob.value
  return job && job.total > 0 ? Math.min(100, Math.round((job.done / job.total) * 100)) : 0
})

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

/** 搜索 / 手动刷新：清掉本地扫描结果并重新加载。批量模式下所有分组都要重载，否则无法整组勾选 */
function reloadLoaded(): void {
  const targets = new Set<number>(states.keys())
  if (batchMode.value) {
    for (const d of props.dbs) targets.add(d.index)
  } else {
    for (const k of expandedKeys.value) {
      const db = Number(k)
      if (Number.isInteger(db) && String(db) === k) targets.add(db)
    }
  }
  states.clear()
  selectedKeys.value = []
  checkedKeys.value = []
  for (const db of targets) void loadDb(db)
}

// 节点列表刷新后：清理已不存在的分组；集群下主节点地址变了的分组重新扫描
watch(
  () => props.dbs,
  (dbs) => {
    const alive = new Set(dbs.map((d) => d.index))
    let topologyChanged = false
    for (const [db, st] of [...states]) {
      const gone = !alive.has(db)
      const moved = !!st.node && st.node !== nodeOf(db)
      if (!gone && !moved) continue
      if (moved) topologyChanged = true
      const selected = st.keys.some((k) => selectedKeys.value[0] === keyId(db, k.name))
      if (selected) selectedKeys.value = []
      states.delete(db)
      checkedKeys.value = []
      if (moved && expandedKeys.value.includes(dbId(db))) void loadDb(db)
    }
    if (topologyChanged) message.info('集群主节点已变化，相关分组已重新加载')
    // 之前因主节点失联而清空的分组：新的节点列表到位后重新加载
    if (pendingReload.size) {
      for (const db of [...pendingReload]) {
        pendingReload.delete(db)
        if (alive.has(db)) void loadDb(db)
      }
    }
  }
)

// 切换连接时清理全部本地状态
watch(
  () => props.connectionId,
  () => {
    states.clear()
    expandedKeys.value = []
    selectedKeys.value = []
    checkedKeys.value = []
    pattern.value = ''
    batchMode.value = false
    batchJob.value = null
    pendingReload.clear()
  }
)

onMounted(() => {
  offProgress = window.api.onBatchProgress((progress) => {
    const job = batchJob.value
    if (job && progress.connectionId === props.connectionId && progress.kind === job.kind) {
      job.done = progress.done
      job.total = progress.total
    }
  })
})

onUnmounted(() => {
  offProgress?.()
})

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
        @clear="reloadLoaded"
      >
        <template #prefix><n-icon :component="IconSearch" /></template>
      </n-input>
      <n-tooltip>
        <template #trigger>
          <n-button size="small" quaternary @click="reloadLoaded">
            <template #icon><n-icon :component="IconRefresh" /></template>
          </n-button>
        </template>
        重新扫描
      </n-tooltip>
      <n-tooltip v-if="!batchMode">
        <template #trigger>
          <n-button size="small" quaternary @click="enterBatch">
            <template #icon><n-icon :component="IconCheckSquare" /></template>
          </n-button>
        </template>
        批量选择：勾选多个 Key 后统一删除或导出
      </n-tooltip>
    </div>

    <div v-if="batchMode" class="batch-bar">
      <div class="batch-row">
        <n-tag size="small" type="primary" :bordered="false">批量模式</n-tag>
        <span class="batch-count" :title="`已加载 ${formatCount(loadedCount)} / ${formatCount(totalCount)}`">
          已选 <b>{{ formatCount(selectedRefs.length) }}</b> 个 Key
        </span>
        <div class="spacer" />
        <n-button size="tiny" quaternary :disabled="!!batchJob" @click="exitBatch">退出</n-button>
      </div>
      <div class="batch-row">
        <n-tooltip>
          <template #trigger>
            <n-button size="small" :loading="loadingAll" :disabled="!!batchJob" @click="loadAll">
              加载全部
            </n-button>
          </template>
          扫描出所有分组的全部 Key（当前已加载 {{ formatCount(loadedCount) }} /
          {{ formatCount(totalCount) }}），之后勾选{{ scopeWord }}或目录即可整组选中
        </n-tooltip>
        <n-button
          size="small"
          :disabled="!selectedRefs.length || !!batchJob"
          @click="openExportSelected"
        >
          <template #icon><n-icon :component="IconDownload" /></template>
          导出
        </n-button>
        <n-button
          size="small"
          type="error"
          :disabled="!selectedRefs.length || !!batchJob"
          @click="confirmDeleteSelected"
        >
          <template #icon><n-icon :component="IconTrash" /></template>
          删除
        </n-button>
      </div>
      <div v-if="batchJob" class="batch-progress">
        <n-progress
          type="line"
          :percentage="jobPercent"
          :show-indicator="false"
          :height="6"
          style="flex: 1"
        />
        <span class="meta">
          {{ batchJob.kind === 'delete' ? '删除中' : '导出中' }}
          {{ formatCount(batchJob.done) }} / {{ formatCount(batchJob.total) }}
        </span>
        <n-button size="tiny" quaternary :disabled="batchJob.cancelling" @click="cancelJob">
          {{ batchJob.cancelling ? '取消中…' : '取消' }}
        </n-button>
      </div>
    </div>

    <n-tree
      class="key-tree-body"
      style="height: 100%"
      :data="treeData"
      block-line
      expand-on-click
      virtual-scroll
      :item-height="28"
      :expanded-keys="expandedKeys"
      :selected-keys="selectedKeys"
      :checkable="batchMode"
      cascade
      check-strategy="child"
      :checked-keys="checkedKeys"
      :node-props="nodePropsOf"
      @update:expanded-keys="onExpandedChange"
      @update:selected-keys="onSelectChange"
      @update:checked-keys="onCheckedChange"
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

    <n-modal v-model:show="showExportModal" preset="card" title="导出 Key" style="width: 480px">
      <div class="modal-body">
        <p class="modal-hint">将导出 {{ formatCount(exportCount) }} 个 Key 及其 TTL。</p>
        <n-radio-group v-model:value="exportFormat">
          <div class="export-options">
            <n-radio value="json">
              <div>
                <div>JSON 文件</div>
                <div class="export-option-desc">便于程序读取；非 UTF-8 的二进制内容以 base64 给出</div>
              </div>
            </n-radio>
            <n-radio value="commands">
              <div>
                <div>Redis 命令</div>
                <div class="export-option-desc">
                  每行一条写入命令并保留 TTL，可用 redis-cli 导入：redis-cli &lt; 文件
                </div>
              </div>
            </n-radio>
          </div>
        </n-radio-group>
      </div>
      <template #footer>
        <div class="modal-actions">
          <n-button @click="showExportModal = false">取消</n-button>
          <n-button type="primary" @click="runExport">选择保存位置…</n-button>
        </div>
      </template>
    </n-modal>
  </div>
</template>
