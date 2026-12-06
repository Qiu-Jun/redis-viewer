<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import type { FormInst, FormRules } from 'naive-ui'
import type { ConnectionConfig, SshConfig } from '../../shared/ipc-types'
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

interface FormModel {
  id: string
  name: string
  host: string
  port: number | null
  password: string
  db: number
  tls: boolean
  remark: string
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
    host: '127.0.0.1',
    port: 6379,
    password: '',
    db: 0,
    tls: false,
    remark: '',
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

watch(
  () => props.show,
  (show) => {
    if (!show) return
    Object.assign(model, defaultModel())
    const init = props.initial
    if (!init) return
    Object.assign(model, {
      id: init.id,
      name: init.name,
      host: init.host,
      port: init.port,
      password: init.password ?? '',
      db: init.db ?? 0,
      tls: !!init.tls,
      remark: init.remark ?? ''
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

const rules: FormRules = {
  name: { required: true, message: '请输入连接名称', trigger: ['input', 'blur'] },
  host: { required: true, message: '请输入 Host', trigger: ['input', 'blur'] },
  port: { required: true, type: 'number', message: '请输入端口', trigger: ['blur', 'change'] },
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
    port: model.port ?? 6379,
    password: model.password || undefined,
    db: model.db ?? 0,
    tls: model.tls,
    remark: model.remark.trim() || undefined,
    ssh: null
  }
  if (model.useSsh && model.sshHost.trim()) {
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

/** 连接测试：返回连通性 + 服务端版本（技术方案 四-1） */
async function test(): Promise<void> {
  if (!(await validate())) return
  testing.value = true
  try {
    const res = await unwrap(window.api.testConnection(buildConfig()))
    message.success(`连接成功，Redis 版本：${res.version}`)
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
      label-width="90"
      require-mark-placement="right-hanging"
    >
      <n-form-item label="名称" path="name">
        <n-input v-model:value="model.name" placeholder="例如：本地开发" />
      </n-form-item>
      <n-form-item label="Host" path="host">
        <n-input v-model:value="model.host" placeholder="127.0.0.1" />
      </n-form-item>
      <n-form-item label="Port" path="port">
        <n-input-number v-model:value="model.port" :min="1" :max="65535" style="width: 100%" />
      </n-form-item>
      <n-form-item label="密码" path="password">
        <n-input
          v-model:value="model.password"
          type="password"
          show-password-on="click"
          placeholder="未设置可留空"
        />
      </n-form-item>
      <n-form-item label="默认 DB" path="db">
        <n-input-number v-model:value="model.db" :min="0" style="width: 100%" />
      </n-form-item>
      <n-form-item label="TLS" path="tls">
        <n-switch v-model:value="model.tls" />
      </n-form-item>
      <n-form-item label="备注" path="remark">
        <n-input v-model:value="model.remark" placeholder="可选" />
      </n-form-item>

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
            <n-input v-model:value="model.sshPassphrase" type="password" show-password-on="click" placeholder="可选" />
          </n-form-item>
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
