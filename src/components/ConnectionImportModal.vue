<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { useMessage } from 'naive-ui'
import type { ImportPreview } from '../../shared/ipc-types'
import { MODE_LABEL, describeEndpoint, getMode } from '../../shared/connection'
import { unwrap } from '../utils/ipc'
import { IconFolderOpen, IconUpload } from './icons'

const props = defineProps<{ show: boolean }>()

const emit = defineEmits<{
  (e: 'update:show', v: boolean): void
  (e: 'imported', ids: string[]): void
}>()

const message = useMessage()

// 用 shallowRef 保存主进程返回的原始数据：深度响应式会把它变成 Proxy，回传给 IPC 时无法克隆
const preview = shallowRef<ImportPreview | null>(null)
const reading = ref(false)
const saving = ref(false)

const rows = computed(() => {
  const p = preview.value
  if (!p) return []
  return p.connections.map((config) => ({
    config,
    name: config.name,
    endpoint: describeEndpoint(config),
    mode: MODE_LABEL[getMode(config)],
    // 相同 ID 的连接已存在于本地，导入会直接覆盖它的地址、密码等配置
    exists: p.existingIds.includes(config.id)
  }))
})

async function pickFile(): Promise<void> {
  if (reading.value) return
  reading.value = true
  try {
    const res = await unwrap(window.api.readConnectionFile())
    if (res) preview.value = res
  } catch (err) {
    message.error(`读取文件失败：${(err as Error).message}`)
  } finally {
    reading.value = false
  }
}

async function doImport(): Promise<void> {
  const configs = preview.value?.connections
  if (!configs?.length) return
  saving.value = true
  try {
    await unwrap(window.api.saveConnections(configs))
    message.success(`已导入 ${configs.length} 个连接`)
    emit('imported', configs.map((c) => c.id))
    emit('update:show', false)
  } catch (err) {
    message.error((err as Error).message)
  } finally {
    saving.value = false
  }
}

// 打开弹窗即弹出文件选择框，少点一次；取消选择则停留在空状态可重试
watch(
  () => props.show,
  (show) => {
    if (!show) return
    preview.value = null
    void nextTick(() => void pickFile())
  }
)
</script>

<template>
  <n-modal
    :show="show"
    preset="card"
    title="导入连接配置"
    style="width: 620px"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <div class="modal-body">
      <div v-if="!preview" class="center-empty import-empty">
        <n-empty size="small" description="选择 RedisViewer 导出的 JSON 文件">
          <template #extra>
            <n-button size="small" :loading="reading" @click="pickFile">
              <template #icon><n-icon :component="IconFolderOpen" /></template>
              选择文件…
            </n-button>
          </template>
        </n-empty>
      </div>

      <template v-else>
        <div class="list-head">
          <span class="conn-file mono" :title="preview.fileName">{{ preview.fileName }}</span>
          <div class="spacer" />
          <n-button size="tiny" quaternary :loading="reading" @click="pickFile">换个文件</n-button>
        </div>

        <div class="conn-list">
          <div v-if="!rows.length" class="center-empty" style="height: 96px">
            <n-empty size="small" description="文件中没有可识别的连接" />
          </div>
          <div v-for="r in rows" :key="r.config.id" class="conn-row">
            <span class="conn-name" :title="r.config.remark || r.name">{{ r.name }}</span>
            <n-tag size="tiny" :bordered="false">{{ r.mode }}</n-tag>
            <span class="conn-endpoint mono" :title="r.endpoint">{{ r.endpoint }}</span>
            <div class="spacer" />
            <n-tag v-if="r.exists" size="tiny" type="warning" :bordered="false">覆盖已有</n-tag>
            <n-tag v-else size="tiny" type="success" :bordered="false">新增</n-tag>
          </div>
        </div>

        <p class="modal-hint">
          共 {{ rows.length }} 个连接<template v-if="preview.invalid">
            ，另有 {{ preview.invalid }} 条无法识别已跳过</template
          >。标注「覆盖已有」的连接会覆盖本地 ID 相同的连接。
        </p>
      </template>
    </div>

    <template #footer>
      <div class="modal-actions">
        <n-button @click="emit('update:show', false)">取消</n-button>
        <n-button
          type="primary"
          :loading="saving"
          :disabled="!rows.length"
          @click="doImport"
        >
          <template #icon><n-icon :component="IconUpload" /></template>
          导入 {{ rows.length }} 个连接
        </n-button>
      </div>
    </template>
  </n-modal>
</template>
