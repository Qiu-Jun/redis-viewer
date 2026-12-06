<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'
import type { UpdateCheckResult } from '../../shared/ipc-types'
import { unwrap } from '../utils/ipc'

const props = defineProps<{ show: boolean }>()

const emit = defineEmits<{
  (e: 'update:show', v: boolean): void
}>()

const checking = ref(false)
const state = ref<'idle' | 'unavailable' | 'latest' | 'available' | 'downloading' | 'ready' | 'error'>('idle')
const result = ref<UpdateCheckResult | null>(null)
const errorMsg = ref('')
const percent = ref(0)
let offProgress: (() => void) | null = null

watch(
  () => props.show,
  (show) => {
    if (!show) return
    state.value = 'idle'
    result.value = null
    errorMsg.value = ''
    percent.value = 0
  }
)

onUnmounted(() => {
  offProgress?.()
})

async function check(): Promise<void> {
  checking.value = true
  try {
    result.value = await unwrap(window.api.checkUpdate())
    switch (result.value.status) {
      case 'available':
        state.value = 'available'
        break
      case 'latest':
        state.value = 'latest'
        break
      case 'unavailable':
        state.value = 'unavailable'
        errorMsg.value = result.value.error ?? '当前环境不可用'
        break
      default:
        state.value = 'error'
        errorMsg.value = result.value.error ?? '未知错误'
    }
  } catch (err) {
    state.value = 'error'
    errorMsg.value = (err as Error).message
  } finally {
    checking.value = false
  }
}

async function download(): Promise<void> {
  state.value = 'downloading'
  percent.value = 0
  offProgress?.()
  offProgress = window.api.onUpdateProgress((p) => {
    percent.value = Math.max(0, Math.min(100, Math.round(p)))
  })
  try {
    await unwrap(window.api.downloadUpdate())
    state.value = 'ready'
  } catch (err) {
    state.value = 'error'
    errorMsg.value = (err as Error).message
  }
}

function install(): void {
  void window.api.installUpdate().catch(() => {})
}
</script>

<template>
  <n-modal
    :show="show"
    preset="card"
    title="检查更新"
    style="width: 480px"
    @update:show="$emit('update:show', $event)"
  >
    <div class="update-status">
      <div v-if="checking" class="update-row">
        <n-spin size="small" />
        <span class="meta" style="margin-left: 8px">正在检查更新…</span>
      </div>

      <div v-else-if="state === 'idle'" class="update-row">
        <span class="meta">点击「检查更新」获取最新版本</span>
      </div>

      <n-alert v-else-if="state === 'latest'" type="success">
        已是最新版本 v{{ result?.currentVersion }}
      </n-alert>

      <n-alert v-else-if="state === 'unavailable'" type="warning" title="当前环境不支持检查更新">
        {{ errorMsg }}
      </n-alert>

      <div v-else-if="state === 'available'">
        <n-alert type="info">
          发现新版本 <b>v{{ result?.latestVersion }}</b>（当前 v{{ result?.currentVersion }}）
        </n-alert>
        <pre v-if="result?.releaseNotes" class="update-notes">{{ result.releaseNotes }}</pre>
      </div>

      <div v-else-if="state === 'downloading'">
        <n-progress type="line" :percentage="percent" indicator-placement="inside" processing />
        <div class="meta" style="margin-top: 6px">正在下载 v{{ result?.latestVersion }}，请勿关闭应用…</div>
      </div>

      <div v-else-if="state === 'ready'">
        <n-alert type="success">v{{ result?.latestVersion }} 已下载完成，重启后生效</n-alert>
      </div>

      <n-alert v-else-if="state === 'error'" type="error" title="检查更新失败">
        {{ errorMsg }}
      </n-alert>
    </div>

    <template #footer>
      <n-space justify="space-between" align="center">
        <span class="meta">当前版本 v{{ result?.currentVersion ?? '-' }}</span>
        <n-space>
          <n-button
            v-if="state === 'ready'"
            size="small"
            @click="$emit('update:show', false)"
          >
            稍后
          </n-button>
          <n-button
            v-if="state === 'ready'"
            size="small"
            type="primary"
            @click="install"
          >
            立即重启安装
          </n-button>
          <n-button
            v-else-if="state === 'available'"
            size="small"
            type="primary"
            @click="download"
          >
            下载并安装
          </n-button>
          <n-button
            v-else
            size="small"
            type="primary"
            :loading="checking"
            :disabled="state === 'downloading'"
            @click="check"
          >
            检查更新
          </n-button>
        </n-space>
      </n-space>
    </template>
  </n-modal>
</template>

<style scoped>
.update-status {
  min-height: 72px;
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.update-row {
  display: flex;
  align-items: center;
}

.update-notes {
  margin: 10px 0 0;
  padding: 8px 10px;
  border-radius: 4px;
  background: rgba(128, 128, 128, 0.12);
  white-space: pre-wrap;
  word-break: break-all;
  font-size: 12px;
  max-height: 180px;
  overflow: auto;
}
</style>
