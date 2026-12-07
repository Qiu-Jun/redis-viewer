<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import type { FormInst, FormRules } from 'naive-ui'
import type { ConnectionConfig, ConnectionMode, SshConfig } from '../../shared/ipc-types'
import { unwrap } from '../utils/ipc'

const props = defineProps<{ show: boolean; initial: ConnectionConfig | null }>()

const emit = defineEmits<{
  (e: 'update:show', v: boolean): void
  (e: 'saved', config: ConnectionConfig): void
}>()

const message = useMessage()
const formRef = ref<FormInst | null>(null)
const testing = ref(false)
const saving = ref(false)

/** 各模式的常用端口：切换模式且端口仍是上一个模式的默认值时，跟着切换 */
const DEFAULT_PORTS: Record<ConnectionMode, number> = { standalone: 6379, sentinel: 26379, cluster: 7001 }
const HOST_LABELS: Record<ConnectionMode, string> = {
  standalone: 'Host',
  sentinel: '哨兵地址',
  cluster: '集群入口'
}

interface FormModel {
  id: string
  name: string
  mode: ConnectionMode
  host: string
  port: number | null
  password: string
  db: number
  tls: boolean
  remark: string
  sentinelName: string
  sentinelUsername: string
  sentinelPassword: string
  sentinelTls: boolean
  useSsh: boolean
  sshHost: string
  sshPort: number | null
  sshUsername: string
  sshAuthType: 'password' | 'privateKey'
  sshPassword: string
  sshPrivateKeyPath: string
  sshPassphrase: string
}

function defaultModel(): FormModel {
  return {
    id: '',
    name: '',
    mode: 'standalone',
    host: '127.0.0.1',
    port: 6379,
    password: '',
    db: 0,
    tls: false,
    remark: '',
    sentinelName: '',
    sentinelUsername: '',
    sentinelPassword: '',
    sentinelTls: false,
    useSsh: false,
    sshHost: '',
    sshPort: 22,
    sshUsername: 'root',
    sshAuthType: 'password',
    sshPassword: '',
    sshPrivateKeyPath: '',
    sshPassphrase: ''
  }
}

const model = reactive<FormModel>(defaultModel())
// 旧配置没有 mode 字段，一律按单机处理
const getMode = (cfg: Pick<ConnectionConfig, 'mode'>): ConnectionMode =>
  cfg.mode === 'sentinel' || cfg.mode === 'cluster' ? cfg.mode : 'standalone'

watch(
  () => props.show,
  (show) => {
    if (!show) return
    Object.assign(model, defaultModel())
    const init = props.initial
    if (!init) return
    const mode = getMode(init)
    Object.assign(model, {
      id: init.id,
      name: init.name,
      mode,
      host: init.host,
      port: init.port,
      password: init.password ?? '',
      db: init.db ?? 0,
      tls: !!init.tls,
      remark: init.remark ?? '',
      sentinelName: init.sentinel?.name ?? '',
      sentinelUsername: init.sentinel?.username ?? '',
      sentinelPassword: init.sentinel?.password ?? '',
      sentinelTls: !!init.sentinel?.tls
    })
    if (init.ssh?.host) {
      model.useSsh = true
      model.sshHost = init.ssh.host
      model.sshPort = init.ssh.port
      model.sshUsername = init.ssh.username
      model.sshAuthType = init.ssh.privateKeyPath ? 'privateKey' : 'password'
      model.sshPassword = init.ssh.password ?? ''
      model.sshPrivateKeyPath = init.ssh.privateKeyPath ?? ''
      model.sshPassphrase = init.ssh.passphrase ?? ''
    }
  }
)

watch(
  () => model.mode,
  (mode, prev) => {
    if (model.port === DEFAULT_PORTS[prev]) model.port = DEFAULT_PORTS[mode]
  }
)

const isCluster = computed(() => model.mode === 'cluster')
const isSentinel = computed(() => model.mode === 'sentinel')
const hostLabel = computed(() => HOST_LABELS[model.mode])
const passwordLabel = computed(() => (isSentinel.value ? '数据节点密码' : '密码'))

const rules: FormRules = {
  name: { required: true, message: '请输入连接名称', trigger: ['input', 'blur'] },
  host: { required: true, message: '请输入地址', trigger: ['input', 'blur'] },
  port: { required: true, type: 'number', message: '请输入端口', trigger: ['blur', 'change'] },
  sentinelName: {
    trigger: ['input', 'blur'],
    validator: () => (!isSentinel.value || !!model.sentinelName.trim()) || new Error('请输入 master group 名称')
  },
  sshHost: {
    trigger: ['input', 'blur'],
    validator: () => (!model.useSsh || !!model.sshHost.trim()) || new Error('请输入 SSH 主机')
  },
  sshUsername: {
    trigger: ['input', 'blur'],
    validator: () => (!model.useSsh || !!model.sshUsername.trim()) || new Error('请输入 SSH 用户名')
  }
}

function buildConfig(): ConnectionConfig {
  const cfg: ConnectionConfig = {
    id: model.id,
    name: model.name.trim(),
    host: model.host.trim(),
    port: model.port ?? DEFAULT_PORTS[model.mode],
    password: model.password || undefined,
    // 集群只有 db0
    db: isCluster.value ? 0 : (model.db ?? 0),
    tls: model.tls,
    remark: model.remark.trim() || undefined,
    ssh: null,
    mode: model.mode,
    sentinel: null
  }
  if (isSentinel.value) {
    cfg.sentinel = {
      name: model.sentinelName.trim(),
      username: model.sentinelUsername.trim() || undefined,
      password: model.sentinelPassword || undefined,
      tls: model.sentinelTls
    }
  }
  // SSH 隧道只对单机有效：哨兵 / 集群会下发内网节点地址，单端口转发覆盖不了
  if (model.mode === 'standalone' && model.useSsh && model.sshHost.trim()) {
    const ssh: SshConfig = {
      host: model.sshHost.trim(),
      port: model.sshPort ?? 22,
      username: model.sshUsername.trim()
    }
    if (model.sshAuthType === 'privateKey') {
      ssh.privateKeyPath = model.sshPrivateKeyPath.trim() || undefined
      ssh.passphrase = model.sshPassphrase || undefined
    } else {
      ssh.password = model.sshPassword || undefined
    }
    cfg.ssh = ssh
  }
  return cfg
}

async function validate(): Promise<boolean> {
  try {
    await formRef.value?.validate()
    return true
  } catch {
    return false
  }
}

/** 连接测试：返回连通性 + 服务端版本 + 拓扑摘要（技术方案 四-1） */
async function test(): Promise<void> {
  if (!(await validate())) return
  testing.value = true
  try {
    const res = await unwrap(window.api.testConnection(buildConfig()))
    message.success(`连接成功，Redis ${res.version}${res.detail ? `（${res.detail}）` : ''}`)
  } catch (err) {
    message.error(`连接失败：${(err as Error).message}`)
  } finally {
    testing.value = false
  }
}

async function save(): Promise<void> {
  if (!(await validate())) return
  saving.value = true
  try {
    const saved = await unwrap(window.api.saveConnection(buildConfig()))
    message.success('已保存')
    emit('saved', saved)
    emit('update:show', false)
  } catch (err) {
    message.error((err as Error).message)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <n-modal
    :show="show"
    preset="card"
    title="连接配置"
    style="width: 580px"
    @update:show="$emit('update:show', $event)"
  >
    <n-form
      ref="formRef"
      :model="model"
      :rules="rules"
      label-placement="left"
      label-width="100"
      require-mark-placement="right-hanging"
    >
      <n-form-item label="名称" path="name">
        <n-input v-model:value="model.name" placeholder="例如：本地开发 / 测试集群" />
      </n-form-item>
      <n-form-item label="连接模式" path="mode">
        <n-radio-group v-model:value="model.mode">
          <n-radio-button value="standalone">单机</n-radio-button>
          <n-radio-button value="sentinel">哨兵</n-radio-button>
          <n-radio-button value="cluster">集群</n-radio-button>
        </n-radio-group>
      </n-form-item>
      <n-form-item :label="hostLabel" path="host">
        <n-input v-model:value="model.host" :placeholder="isCluster ? '任意一个节点即可，其余自动发现' : '127.0.0.1'" />
      </n-form-item>
      <n-form-item label="Port" path="port">
        <n-input-number v-model:value="model.port" :min="1" :max="65535" style="width: 100%" />
      </n-form-item>

      <template v-if="isSentinel">
        <n-form-item label="Master 名称" path="sentinelName">
          <n-input v-model:value="model.sentinelName" placeholder="例如 mymaster（sentinel monitor <name>）" />
        </n-form-item>
        <n-form-item label="哨兵用户名" path="sentinelUsername">
          <n-input v-model:value="model.sentinelUsername" placeholder="可选，哨兵节点未启用 ACL 时留空" />
        </n-form-item>
        <n-form-item label="哨兵密码" path="sentinelPassword">
          <n-input
            v-model:value="model.sentinelPassword"
            type="password"
            show-password-on="click"
            placeholder="可选"
          />
        </n-form-item>
        <n-form-item label="哨兵 TLS" path="sentinelTls">
          <n-switch v-model:value="model.sentinelTls" />
          <span class="meta" style="margin-left: 10px">数据节点是否走 TLS 由下方「TLS」开关控制</span>
        </n-form-item>
      </template>

      <n-form-item :label="passwordLabel" path="password">
        <n-input
          v-model:value="model.password"
          type="password"
          show-password-on="click"
          :placeholder="isCluster ? '各节点共用的密码，未设置可留空' : '未设置可留空'"
        />
      </n-form-item>
      <n-form-item label="默认 DB" path="db">
        <n-input-number v-model:value="model.db" :min="0" :disabled="isCluster" style="width: 100%" />
        <span v-if="isCluster" class="meta" style="margin-left: 10px">集群只有 db0</span>
      </n-form-item>
      <n-form-item label="TLS" path="tls">
        <n-switch v-model:value="model.tls" />
        <span v-if="isCluster" class="meta" style="margin-left: 10px">作用于全部节点</span>
      </n-form-item>
      <n-form-item label="备注" path="remark">
        <n-input v-model:value="model.remark" placeholder="可选" />
      </n-form-item>

      <template v-if="!isCluster && !isSentinel">
        <n-divider title-placement="left">SSH 隧道（可选，访问内网实例）</n-divider>
        <n-form-item label="启用 SSH" path="useSsh">
          <n-switch v-model:value="model.useSsh" />
        </n-form-item>
        <template v-if="model.useSsh">
          <n-form-item label="SSH 主机" path="sshHost">
            <n-input v-model:value="model.sshHost" placeholder="跳板机地址" />
          </n-form-item>
          <n-form-item label="SSH 端口" path="sshPort">
            <n-input-number v-model:value="model.sshPort" :min="1" :max="65535" style="width: 100%" />
          </n-form-item>
          <n-form-item label="用户名" path="sshUsername">
            <n-input v-model:value="model.sshUsername" />
          </n-form-item>
          <n-form-item label="认证方式">
            <n-radio-group v-model:value="model.sshAuthType">
              <n-radio-button value="password">密码</n-radio-button>
              <n-radio-button value="privateKey">私钥文件</n-radio-button>
            </n-radio-group>
          </n-form-item>
          <n-form-item v-if="model.sshAuthType === 'password'" label="SSH 密码">
            <n-input v-model:value="model.sshPassword" type="password" show-password-on="click" />
          </n-form-item>
          <template v-else>
            <n-form-item label="私钥路径">
              <n-input v-model:value="model.sshPrivateKeyPath" placeholder="C:\Users\me\.ssh\id_rsa" />
            </n-form-item>
            <n-form-item label="私钥口令">
              <n-input
                v-model:value="model.sshPassphrase"
                type="password"
                show-password-on="click"
                placeholder="可选"
              />
            </n-form-item>
          </template>
        </template>
      </template>
    </n-form>

    <template #footer>
      <n-space justify="space-between">
        <n-button :loading="testing" @click="test">测试连接</n-button>
        <n-space>
          <n-button @click="$emit('update:show', false)">取消</n-button>
          <n-button type="primary" :loading="saving" @click="save">保存</n-button>
        </n-space>
      </n-space>
    </template>
  </n-modal>
</template>
