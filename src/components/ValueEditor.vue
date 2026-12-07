<script setup lang="ts">
import { computed, h, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { NButton, NIcon, useDialog, useMessage } from 'naive-ui'
import type { DataTableColumns } from 'naive-ui'
import { basicSetup } from 'codemirror'
import { EditorView } from '@codemirror/view'
import { Compartment } from '@codemirror/state'
import { json } from '@codemirror/lang-json'
import { oneDark } from '@codemirror/theme-one-dark'
import type { ConnectionMode, KeyValueEntry, KeyDetail, WriteOp, ZSetEntry } from '../../shared/ipc-types'
import { keySlot } from '../../shared/slot'
import { unwrap } from '../utils/ipc'
import { useTheme } from '../composables/useTheme'
import { IconCopy, IconEdit, IconPlus, IconRefresh, IconTrash } from './icons'

const props = defineProps<{ connectionId: string; db: number; keyName: string; mode?: ConnectionMode }>()

const emit = defineEmits<{
  (e: 'changed'): void
  (e: 'deleted', name: string): void
}>()

const message = useMessage()
const dialog = useDialog()
const { theme } = useTheme()

// 集群模式：展示 Key 所属 slot（首个 {...} hash tag 决定路由）
const slotText = computed(() => (props.mode === 'cluster' ? `slot ${keySlot(props.keyName)}` : ''))

const detail = ref<KeyDetail | null>(null)
const loading = ref(false)
const moreLoading = ref(false)
const saving = ref(false)

// ---------- 按类型收窄的计算视图（模板中可安全访问字段） ----------
const stringDetail = computed(() => (detail.value?.type === 'string' ? detail.value : null))
const hashDetail = computed(() => (detail.value?.type === 'hash' ? detail.value : null))
const listDetail = computed(() => (detail.value?.type === 'list' ? detail.value : null))
const setDetail = computed(() => (detail.value?.type === 'set' ? detail.value : null))
const zsetDetail = computed(() => (detail.value?.type === 'zset' ? detail.value : null))
const unsupported = computed(() => {
  const t = detail.value?.type
  return !!t && !['string', 'hash', 'list', 'set', 'zset'].includes(t)
})

// ---------- CodeMirror（String 编辑，单实例复用，内存优化 十-2） ----------
const cmContainer = ref<HTMLElement | null>(null)
let editor: EditorView | null = null
const langComp = new Compartment()
const themeComp = new Compartment()
const editableComp = new Compartment()
const jsonValid = ref(false)

onMounted(() => {
  if (cmContainer.value) {
    editor = new EditorView({
      parent: cmContainer.value,
      extensions: [
        basicSetup,
        EditorView.lineWrapping,
        langComp.of([]),
        themeComp.of(theme.value === 'dark' ? oneDark : []),
        editableComp.of(EditorView.editable.of(false))
      ]
    })
  }
  void load()
})

// 面板关闭 / 组件销毁时释放编辑器与大对象引用（内存优化 十-1）
onUnmounted(() => {
  editor?.destroy()
  editor = null
})

watch(theme, () => {
  editor?.dispatch({ effects: themeComp.reconfigure(theme.value === 'dark' ? oneDark : []) })
})

/** 切换 Key 只更新内容与配置，不销毁重建编辑器 */
function setStringContent(text: string, opts: { editable: boolean; isJson: boolean }): void {
  jsonValid.value = opts.isJson
  if (!editor) return
  editor.dispatch({
    changes: { from: 0, to: editor.state.doc.length, insert: text },
    effects: [
      langComp.reconfigure(opts.isJson ? json() : []),
      editableComp.reconfigure(EditorView.editable.of(opts.editable))
    ]
  })
}

function currentDoc(): string {
  return editor?.state.doc.toString() ?? ''
}

function detectJson(text: string): boolean {
  const t = text.trim()
  if (!t.startsWith('{') && !t.startsWith('[')) return false
  try {
    JSON.parse(t)
    return true
  } catch {
    return false
  }
}

function formatJson(minify: boolean): void {
  try {
    const parsed = JSON.parse(currentDoc())
    const text = minify ? JSON.stringify(parsed) : JSON.stringify(parsed, null, 2)
    setStringContent(text, { editable: !stringDetail.value?.truncated, isJson: true })
  } catch (err) {
    message.error(`JSON 处理失败：${(err as Error).message}`)
  }
}

// ---------- 数据加载 ----------
async function load(): Promise<void> {
  loading.value = true
  try {
    const d = await unwrap(
      window.api.getKeyDetail({
        connectionId: props.connectionId,
        db: props.db,
        key: props.keyName
      })
    )
    detail.value = d
    if (d.type === 'string') {
      setStringContent(d.value, { editable: !d.truncated, isJson: detectJson(d.value) })
    } else {
      setStringContent('', { editable: false, isJson: false })
    }
    ttlInput.value = d.ttl > 0 ? d.ttl : 3600
  } catch (err) {
    detail.value = null
    message.error(`加载失败：${(err as Error).message}`)
  } finally {
    loading.value = false
  }
}

/** 大集合分页懒加载 */
async function loadMore(): Promise<void> {
  const d = detail.value
  if (!d || moreLoading.value) return
  moreLoading.value = true
  try {
    let page: { cursor?: string; offset?: number } = {}
    if (d.type === 'hash' || d.type === 'set') page = { cursor: d.cursor }
    else if (d.type === 'list') page = { offset: d.offset + d.items.length }
    else if (d.type === 'zset') page = { offset: d.offset + d.entries.length }
    else return

    const next = await unwrap(
      window.api.getKeyDetail({ connectionId: props.connectionId, db: props.db, key: props.keyName, page })
    )
    if (d.type === 'hash' && next.type === 'hash') {
      d.entries.push(...next.entries)
      d.cursor = next.cursor
      d.hasMore = next.hasMore
    } else if (d.type === 'set' && next.type === 'set') {
      d.members.push(...next.members)
      d.cursor = next.cursor
      d.hasMore = next.hasMore
    } else if (d.type === 'list' && next.type === 'list') {
      d.items.push(...next.items)
      d.hasMore = next.hasMore
    } else if (d.type === 'zset' && next.type === 'zset') {
      d.entries.push(...next.entries)
      d.hasMore = next.hasMore
    }
  } catch (err) {
    message.error((err as Error).message)
  } finally {
    moreLoading.value = false
  }
}

watch(
  () => [props.connectionId, props.db, props.keyName],
  () => void load()
)

// ---------- TTL ----------
const ttlInput = ref<number | null>(3600)
const ttlText = computed(() => {
  const t = detail.value?.ttl
  if (t === undefined || t === -2) return '-'
  if (t === -1) return '永久'
  return `${t}s`
})

async function applyTtl(persist = false): Promise<void> {
  if (!persist && (ttlInput.value === null || ttlInput.value < 1)) {
    message.warning('请输入有效的秒数')
    return
  }
  try {
    await unwrap(
      window.api.setTtl({
        connectionId: props.connectionId,
        db: props.db,
        key: props.keyName,
        ttl: persist ? -1 : (ttlInput.value as number)
      })
    )
    message.success('TTL 已更新')
    await load()
    emit('changed')
  } catch (err) {
    message.error((err as Error).message)
  }
}

// ---------- 删除 Key ----------
function confirmDeleteKey(): void {
  dialog.warning({
    title: '删除 Key',
    content: `确认删除 “${props.keyName}”？该操作不可恢复。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await unwrap(
          window.api.deleteKey({ connectionId: props.connectionId, db: props.db, key: props.keyName })
        )
        message.success('已删除')
        emit('deleted', props.keyName)
      } catch (err) {
        message.error((err as Error).message)
      }
    }
  })
}

async function copyKey(): Promise<void> {
  try {
    await unwrap(window.api.writeClipboard(props.keyName))
    message.success('已复制')
  } catch (err) {
    message.error((err as Error).message)
  }
}

// ---------- 写操作 ----------
async function runOp(op: WriteOp, successText = '已保存'): Promise<void> {
  saving.value = true
  try {
    await unwrap(
      window.api.setKeyValue({ connectionId: props.connectionId, db: props.db, key: props.keyName, op })
    )
    message.success(successText)
    emit('changed')
    await load()
  } catch (err) {
    message.error((err as Error).message)
  } finally {
    saving.value = false
  }
}

function saveString(): void {
  if (stringDetail.value?.truncated) return
  void runOp({ kind: 'string', value: currentDoc() })
}

// ---------- Hash ----------
const hashModal = reactive({ show: false, mode: 'add' as 'add' | 'edit', field: '', value: '' })

function openHashAdd(): void {
  hashModal.mode = 'add'
  hashModal.field = ''
  hashModal.value = ''
  hashModal.show = true
}

function openHashEdit(row: KeyValueEntry): void {
  hashModal.mode = 'edit'
  hashModal.field = row.field
  hashModal.value = row.value
  hashModal.show = true
}

function saveHashModal(): void {
  if (!hashModal.field.trim()) {
    message.warning('Field 不能为空')
    return
  }
  hashModal.show = false
  void runOp({ kind: 'hash-set', field: hashModal.field, value: hashModal.value })
}

// ---------- List ----------
const listModal = reactive({
  show: false,
  mode: 'add' as 'add' | 'edit',
  side: 'right' as 'left' | 'right',
  index: 0,
  value: ''
})

function openListAdd(side: 'left' | 'right'): void {
  listModal.mode = 'add'
  listModal.side = side
  listModal.value = ''
  listModal.show = true
}

function openListEdit(index: number, value: string): void {
  listModal.mode = 'edit'
  listModal.index = index
  listModal.value = value
  listModal.show = true
}

function saveListModal(): void {
  listModal.show = false
  if (listModal.mode === 'add') {
    void runOp({ kind: 'list-push', side: listModal.side, value: listModal.value })
  } else {
    void runOp({ kind: 'list-set', index: listModal.index, value: listModal.value })
  }
}

// ---------- Set ----------
const setModal = reactive({ show: false, member: '' })

function saveSetModal(): void {
  if (!setModal.member.trim()) {
    message.warning('成员不能为空')
    return
  }
  setModal.show = false
  void runOp({ kind: 'set-add', value: setModal.member })
}

// ---------- ZSet ----------
const zsetModal = reactive({ show: false, mode: 'add' as 'add' | 'edit', member: '', score: 0 })

function openZsetAdd(): void {
  zsetModal.mode = 'add'
  zsetModal.member = ''
  zsetModal.score = 0
  zsetModal.show = true
}

function openZsetEdit(row: ZSetEntry): void {
  zsetModal.mode = 'edit'
  zsetModal.member = row.member
  zsetModal.score = row.score
  zsetModal.show = true
}

function saveZsetModal(): void {
  if (!zsetModal.member.trim()) {
    message.warning('成员不能为空')
    return
  }
  zsetModal.show = false
  void runOp({ kind: 'zset-add', member: zsetModal.member, score: zsetModal.score ?? 0 })
}

// ---------- 表格列定义 ----------
const rowActions = (onEdit: () => void, onDelete: () => void) =>
  h('div', { class: 'row-actions' }, [
    h(
      NButton,
      { size: 'tiny', quaternary: true, title: '编辑', onClick: onEdit },
      { icon: () => h(NIcon, { component: IconEdit }) }
    ),
    h(
      NButton,
      { size: 'tiny', quaternary: true, title: '删除', onClick: onDelete },
      { icon: () => h(NIcon, { component: IconTrash }) }
    )
  ])

const hashColumns: DataTableColumns<KeyValueEntry> = [
  { title: 'Field', key: 'field', ellipsis: { tooltip: true } },
  { title: 'Value', key: 'value', ellipsis: { tooltip: true } },
  {
    title: '操作',
    key: '__actions',
    width: 96,
    align: 'center',
    render: (row) =>
      rowActions(
        () => openHashEdit(row),
        () => void runOp({ kind: 'hash-del', field: row.field }, '已删除字段')
      )
  }
]

interface ListRow {
  seq: number
  value: string
}
interface SetRow {
  value: string
}

/** NDataTable 需要对象行，这里把 List / Set 的字符串元素包装为行对象 */
const listRows = computed<ListRow[]>(() =>
  (listDetail.value?.items ?? []).map((value, i) => ({ seq: i, value }))
)
const setRows = computed<SetRow[]>(() =>
  (setDetail.value?.members ?? []).map((value) => ({ value }))
)

const listColumns: DataTableColumns<ListRow> = [
  {
    title: '序号',
    key: 'index',
    width: 90,
    render: (row) => String((listDetail.value?.offset ?? 0) + row.seq)
  },
  { title: 'Value', key: 'value', ellipsis: { tooltip: true }, render: (row) => row.value },
  {
    title: '操作',
    key: '__actions',
    width: 96,
    align: 'center',
    render: (row) =>
      rowActions(
        () => openListEdit((listDetail.value?.offset ?? 0) + row.seq, row.value),
        () =>
          void runOp(
            { kind: 'list-del', index: (listDetail.value?.offset ?? 0) + row.seq },
            '已删除元素'
          )
      )
  }
]

const setColumns: DataTableColumns<SetRow> = [
  { title: '成员', key: 'member', ellipsis: { tooltip: true }, render: (row) => row.value },
  {
    title: '操作',
    key: '__actions',
    width: 96,
    align: 'center',
    render: (row) =>
      rowActions(
        () => {
          setModal.member = row.value
          setModal.show = true
        },
        () => void runOp({ kind: 'set-del', value: row.value }, '已删除成员')
      )
  }
]

const zsetColumns: DataTableColumns<ZSetEntry> = [
  {
    title: '排名',
    key: 'rank',
    width: 80,
    render: (_row, index) => String((zsetDetail.value?.offset ?? 0) + index)
  },
  { title: '成员', key: 'member', ellipsis: { tooltip: true }, render: (row) => row.member },
  { title: '分值', key: 'score', width: 120, render: (row) => String(row.score) },
  {
    title: '操作',
    key: '__actions',
    width: 96,
    align: 'center',
    render: (row) =>
      rowActions(
        () => openZsetEdit(row),
        () => void runOp({ kind: 'zset-del', member: row.member }, '已删除成员')
      )
  }
]

// ---------- 展示辅助 ----------
const typeTagType = computed(() => {
  switch (detail.value?.type) {
    case 'string':
      return 'info'
    case 'hash':
      return 'success'
    case 'list':
      return 'warning'
    case 'set':
      return 'error'
    case 'zset':
      return 'primary'
    default:
      return 'default'
  }
})

const sizeText = computed(() => {
  const d = detail.value
  if (!d) return ''
  switch (d.type) {
    case 'string':
      return `${d.totalBytes} 字节`
    case 'hash':
      return `${d.size} 字段`
    case 'list':
      return `${d.size} 元素`
    case 'set':
      return `${d.size} 成员`
    case 'zset':
      return `${d.size} 成员`
    case 'stream':
      return `${d.size} 条`
    default:
      return ''
  }
})
</script>

<template>
  <div class="value-editor">
    <!-- 头部：Key 信息 + TTL 管理 -->
    <div class="editor-header">
      <div class="key-line">
        <n-tag size="small" :bordered="false" :type="typeTagType">{{ detail?.type ?? '-' }}</n-tag>
        <n-tag v-if="slotText" size="small" :bordered="false" title="集群：该 Key 所在的 hash slot">{{ slotText }}</n-tag>
        <span class="key-name" :title="keyName">{{ keyName }}</span>
        <n-button size="tiny" quaternary title="复制 Key 名称" @click="copyKey">
          <template #icon><n-icon :component="IconCopy" /></template>
        </n-button>
        <span v-if="detail" class="meta">{{ sizeText }}</span>
      </div>
      <div class="ttl-line">
        <span class="meta">TTL：{{ ttlText }}</span>
        <n-input-number v-model:value="ttlInput" size="small" :min="1" style="width: 130px" />
        <n-button size="small" :loading="saving" @click="applyTtl(false)">设置 TTL</n-button>
        <n-button size="small" @click="applyTtl(true)">设为永久</n-button>
        <n-button size="small" quaternary title="刷新" @click="load">
          <template #icon><n-icon :component="IconRefresh" /></template>
        </n-button>
        <div class="spacer" />
        <n-popconfirm @positive-click="confirmDeleteKey">
          <template #trigger>
            <n-button size="small" type="error" secondary>删除 Key</n-button>
          </template>
          确认删除该 Key？不可恢复。
        </n-popconfirm>
      </div>
    </div>

    <n-spin :show="loading" content-style="height: 100%">
      <div class="editor-body">
        <!-- String：CodeMirror 编辑（v-show 保持挂载以复用编辑器实例） -->
        <div v-show="stringDetail" class="string-pane">
          <div class="pane-toolbar">
            <n-tag size="tiny" :bordered="false" :type="jsonValid ? 'success' : 'default'">
              {{ jsonValid ? 'JSON' : 'TEXT' }}
            </n-tag>
            <n-button size="tiny" :disabled="!jsonValid" @click="formatJson(false)">格式化</n-button>
            <n-button size="tiny" :disabled="!jsonValid" @click="formatJson(true)">压缩</n-button>
            <span class="meta">Enter 换行，直接点保存写回</span>
            <div class="spacer" />
            <n-button
              size="tiny"
              type="primary"
              :disabled="stringDetail?.truncated"
              :loading="saving"
              @click="saveString"
            >
              保存
            </n-button>
          </div>
          <n-alert v-if="stringDetail?.truncated" type="warning" :show-icon="false" class="truncated-alert">
            值过大（{{ stringDetail.totalBytes }} 字节），仅预览前 512 KB，已禁用编辑
          </n-alert>
          <div ref="cmContainer" class="cm-host"></div>
        </div>

        <!-- Hash -->
        <div v-if="hashDetail" class="table-pane">
          <div class="pane-toolbar">
            <span class="meta">共 {{ hashDetail.size }} 项 · 已加载 {{ hashDetail.entries.length }}</span>
            <div class="spacer" />
            <n-button size="tiny" @click="openHashAdd">
              <template #icon><n-icon :component="IconPlus" /></template>
              添加字段
            </n-button>
            <n-button size="tiny" :loading="moreLoading" :disabled="!hashDetail.hasMore" @click="loadMore">
              加载更多
            </n-button>
          </div>
          <n-data-table
            class="fill-table"
            size="small"
            virtual-scroll
            flex-height
            :row-height="36"
            :columns="hashColumns"
            :data="hashDetail.entries"
            :row-key="(row: KeyValueEntry) => row.field"
          />
        </div>

        <!-- List -->
        <div v-if="listDetail" class="table-pane">
          <div class="pane-toolbar">
            <span class="meta">共 {{ listDetail.size }} 项 · 已加载 {{ listDetail.items.length }}</span>
            <div class="spacer" />
            <n-button size="tiny" @click="openListAdd('left')">头部添加</n-button>
            <n-button size="tiny" @click="openListAdd('right')">尾部添加</n-button>
            <n-button size="tiny" :loading="moreLoading" :disabled="!listDetail.hasMore" @click="loadMore">
              加载更多
            </n-button>
          </div>
          <n-data-table
            class="fill-table"
            size="small"
            virtual-scroll
            flex-height
            :row-height="36"
            :columns="listColumns"
            :data="listRows"
            :row-key="(row: ListRow) => row.seq"
          />
        </div>

        <!-- Set -->
        <div v-if="setDetail" class="table-pane">
          <div class="pane-toolbar">
            <span class="meta">共 {{ setDetail.size }} 项 · 已加载 {{ setDetail.members.length }}</span>
            <div class="spacer" />
            <n-button size="tiny" @click="setModal.show = true">
              <template #icon><n-icon :component="IconPlus" /></template>
              添加成员
            </n-button>
            <n-button size="tiny" :loading="moreLoading" :disabled="!setDetail.hasMore" @click="loadMore">
              加载更多
            </n-button>
          </div>
          <n-data-table
            class="fill-table"
            size="small"
            virtual-scroll
            flex-height
            :row-height="36"
            :columns="setColumns"
            :data="setRows"
            :row-key="(row: SetRow) => row.value"
          />
        </div>

        <!-- ZSet -->
        <div v-if="zsetDetail" class="table-pane">
          <div class="pane-toolbar">
            <span class="meta">共 {{ zsetDetail.size }} 项 · 已加载 {{ zsetDetail.entries.length }}</span>
            <div class="spacer" />
            <n-button size="tiny" @click="openZsetAdd">
              <template #icon><n-icon :component="IconPlus" /></template>
              添加成员
            </n-button>
            <n-button size="tiny" :loading="moreLoading" :disabled="!zsetDetail.hasMore" @click="loadMore">
              加载更多
            </n-button>
          </div>
          <n-data-table
            class="fill-table"
            size="small"
            virtual-scroll
            flex-height
            :row-height="36"
            :columns="zsetColumns"
            :data="zsetDetail.entries"
            :row-key="(row: ZSetEntry) => row.member"
          />
        </div>

        <div v-if="detail?.type === 'none'" class="center-empty">
          <n-empty description="Key 不存在（可能已过期或被删除）" />
        </div>
        <div v-else-if="unsupported" class="center-empty">
          <n-empty :description="`类型 ${detail?.type} 暂不支持编辑（MVP）`" />
        </div>
        <div v-else-if="!detail && !loading" class="center-empty">
          <n-empty description="未加载到数据" />
        </div>
      </div>
    </n-spin>

    <!-- Hash 字段编辑 -->
    <n-modal
      v-model:show="hashModal.show"
      preset="card"
      :title="hashModal.mode === 'add' ? '添加字段' : '编辑字段'"
      style="width: 480px"
    >
      <n-form label-placement="left" label-width="70">
        <n-form-item label="Field">
          <n-input v-model:value="hashModal.field" :disabled="hashModal.mode === 'edit'" />
        </n-form-item>
        <n-form-item label="Value">
          <n-input v-model:value="hashModal.value" type="textarea" :autosize="{ minRows: 3, maxRows: 10 }" />
        </n-form-item>
      </n-form>
      <template #footer>
        <n-space justify="end">
          <n-button @click="hashModal.show = false">取消</n-button>
          <n-button type="primary" :loading="saving" @click="saveHashModal">保存</n-button>
        </n-space>
      </template>
    </n-modal>

    <!-- List 元素编辑 -->
    <n-modal
      v-model:show="listModal.show"
      preset="card"
      :title="listModal.mode === 'add' ? '添加元素' : '编辑元素'"
      style="width: 480px"
    >
      <n-form label-placement="left" label-width="70">
        <n-form-item v-if="listModal.mode === 'add'" label="插入位置">
          <n-radio-group v-model:value="listModal.side">
            <n-radio-button value="left">头部（LPUSH）</n-radio-button>
            <n-radio-button value="right">尾部（RPUSH）</n-radio-button>
          </n-radio-group>
        </n-form-item>
        <n-form-item v-if="listModal.mode === 'edit'" label="序号">
          <n-input-number :value="listModal.index" disabled style="width: 100%" />
        </n-form-item>
        <n-form-item label="Value">
          <n-input v-model:value="listModal.value" type="textarea" :autosize="{ minRows: 3, maxRows: 10 }" />
        </n-form-item>
      </n-form>
      <template #footer>
        <n-space justify="end">
          <n-button @click="listModal.show = false">取消</n-button>
          <n-button type="primary" :loading="saving" @click="saveListModal">保存</n-button>
        </n-space>
      </template>
    </n-modal>

    <!-- Set 成员 -->
    <n-modal v-model:show="setModal.show" preset="card" title="添加成员" style="width: 480px">
      <n-form label-placement="left" label-width="70">
        <n-form-item label="成员">
          <n-input v-model:value="setModal.member" type="textarea" :autosize="{ minRows: 3, maxRows: 10 }" />
        </n-form-item>
      </n-form>
      <template #footer>
        <n-space justify="end">
          <n-button @click="setModal.show = false">取消</n-button>
          <n-button type="primary" :loading="saving" @click="saveSetModal">保存</n-button>
        </n-space>
      </template>
    </n-modal>

    <!-- ZSet 成员 -->
    <n-modal
      v-model:show="zsetModal.show"
      preset="card"
      :title="zsetModal.mode === 'add' ? '添加成员' : '修改分值'"
      style="width: 480px"
    >
      <n-form label-placement="left" label-width="70">
        <n-form-item label="成员">
          <n-input v-model:value="zsetModal.member" :disabled="zsetModal.mode === 'edit'" />
        </n-form-item>
        <n-form-item label="分值">
          <n-input-number v-model:value="zsetModal.score" style="width: 100%" />
        </n-form-item>
      </n-form>
      <template #footer>
        <n-space justify="end">
          <n-button @click="zsetModal.show = false">取消</n-button>
          <n-button type="primary" :loading="saving" @click="saveZsetModal">保存</n-button>
        </n-space>
      </template>
    </n-modal>
  </div>
</template>
