/**
 * 主进程 -> 渲染进程的推送出口。
 * 业务模块（Pub/Sub、批量进度）不直接持有 BrowserWindow，由入口在创建窗口后注入发送函数。
 */
type Sender = (channel: string, payload: unknown) => void

let sender: Sender | null = null

export function setRendererSender(next: Sender): void {
  sender = next
}

export function sendToRenderer(channel: string, payload: unknown): void {
  try {
    sender?.(channel, payload)
  } catch (err) {
    console.error(`[bridge:${channel}]`, err instanceof Error ? err.message : err)
  }
}
