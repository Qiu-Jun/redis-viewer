import type { IpcResult } from '../../shared/ipc-types'

/** 解包 IpcResult：失败时抛出 Error，供组件统一 try/catch + 消息提示 */
export async function unwrap<T>(p: Promise<IpcResult<T>>): Promise<T> {
  const res = await p
  if (!res.ok) throw new Error(res.error || 'IPC 调用失败')
  return res.data as T
}
