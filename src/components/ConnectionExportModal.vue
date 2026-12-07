<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import type { ConnectionConfig } from '../../shared/ipc-types'
import { MODE_LABEL, describeEndpoint, getMode } from '../../shared/connection'
import { unwrap } from '../utils/ipc'
import { IconDownload, IconFolderOpen } from './icons'

const props = defineProps<{ show: boolean; connections: ConnectionConfig[] }>()

const emit = defineEmits<{
  (e: 'update:show', v: boolean): void
}>()

const message = useMessage()

const checkedIds = ref<string[]>([])
const includePasswords = ref(false)
const exporting = ref(false)
const exportedPath = ref('')

const rows = computed(() =>
  props.connections.map((c) => ({
    id: c.id,
    name: c.name,
    endpoint: describeEndpoint(c),
    mode: MODE_LABEL[getMode(c)],
    hasSecret: !!(c.password || c.sentinel?.password || c.ssh?.password || c.ssh?.passphrase)
  }))
)

const anySecret = computed(() => rows.value.some((r) => r.hasSecret))

// 每次打开默认全选，并清掉上次的导出结果
watch(
  () => props.show,
  (show) => {
    if (show) {
      checkedIds.value = props.connections.map((c) => c.id)
      exportedPath.value = ''
    }
  }
)

async function doExport(): Promise<void> {
  if (!checkedIds.value.length) {
    message.warning('请至少选择一个连接')
    return
  }
  exporting.value = true
  try {
    // ids 必须是普通数组：响应式数组是 Proxy，跨 IPC 无法克隆（An object could not be cloned.）
    const res = await unwrap(
      window.api.exportConnections({ ids: [...checkedIds.value], includePasswords: includePasswords.value })
    )
    if (res) {
      exportedPath.value = res.path
      message.success(`已导出 ${res.count} 个连接`)
    }
  } catch (err) {
    message.error((err as Error).message)
  } finally {
    exporting.value = false
  }
}

function showInFolder(): void {
  if (exportedPath.value) void window.api.showItemInFolder(exportedPath.value)
}
</script>

<template>
  <n-modal
    :show="show"
    preset="card"
    title="导出连接配置"
    style="width: 540px"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <div class="modal-body">
      <p class="modal-hint">
        导出为 JSON 文件，用于备份或迁移到其它电脑。文件里不含密码，导入后需要重新填写。
      </p>

      <div class="list-head">
        <span class="meta">{{ rows.length }} 个连接</span>
        <div class="spacer" />
        <n-button
          v-if="rows.length"
          size="tiny"
          quaternary
          :disabled="checkedIds.length === rows.length"
          @click="checkedIds = rows.map((r) => r.id)"
        >
          全选
        </n-button>
        <n-button
          v-if="rows.length"
          size="tiny"
          quaternary
          :disabled="!checkedIds.length"
          @click="checkedIds = []"
        >
          全不选
        </n-button>
      </div>

      <div class="conn-list">
        <div v-if="!rows.length" class="center-empty" style="height: 96px">
          <n-empty size="small" description="还没有可导出的连接" />
        </div>
        <n-checkbox-group v-else v-model:value="checkedIds">
          <div v-for="r in rows" :key="r.id" class="conn-row">
            <n-checkbox :value="r.id">
              <span class="conn-name">{{ r.name }}</span>
            </n-checkbox>
            <n-tag size="tiny" :bordered="false">{{ r.mode }}</n-tag>
            <span class="conn-endpoint mono" :title="r.endpoint">{{ r.endpoint }}</span>
            <n-tag v-if="r.hasSecret" size="tiny" type="warning" :bordered="false">含密码</n-tag>
          </div>
        </n-checkbox-group>
      </div>

      <div class="list-foot">
        <n-checkbox
          v-model:checked="includePasswords"
          :disabled="!anySecret"
          title="包含 Redis / 哨兵 / SSH 密码"
        >
          包含密码
        </n-checkbox>
      </div>
      <n-alert v-if="includePasswords && anySecret" type="warning" size="small" :show-icon="false">
        密码会以明文写入文件，请妥善保管，不要把含密码的文件发给别人。
      </n-alert>

      <div v-if="exportedPath" class="export-result">
        <n-icon :component="IconFolderOpen" />
        <span class="mono export-path" :title="exportedPath">{{ exportedPath }}</span>
        <n-button size="tiny" quaternary @click="showInFolder">打开所在文件夹</n-button>
      </div>
    </div>

    <template #footer>
      <div class="modal-actions">
        <n-button @click="emit('update:show', false)">关闭</n-button>
        <n-button
          type="primary"
          :loading="exporting"
          :disabled="!checkedIds.length"
          @click="doExport"
        >
          <template #icon><n-icon :component="IconDownload" /></template>
          导出到文件…
        </n-button>
      </div>
    </template>
  </n-modal>
</template>
