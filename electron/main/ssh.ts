/**
 * SSH 隧道封装（可选能力, 目录结构 electron/main/ssh.ts）。
 *
 * ssh2 是含原生模块的可选依赖：未安装时此处返回友好错误，安装后无需改代码：
 *   npm install ssh2
 */
import fs from 'node:fs'
import net from 'node:net'
import type { SshConfig } from '../../shared/ipc-types'

/* ssh2 未安装时 require 会抛错，这里做动态探测（构建期不解析该包） */
function loadSsh2(): unknown | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('ssh2')
  } catch {
    return null
  }
}

export interface SshTunnel {
  /** 本地回环端口，ioredis 连 127.0.0.1:port */
  port: number
  close(): Promise<void>
}

/**
 * 建立本地端口转发隧道：127.0.0.1:随机端口 -> (SSH) -> target.host:target.port
 * 断线时（三端行为不一致，需监听）回调 onDisconnect，由调用方销毁关联的 Redis 连接，
 * 下次操作按需重建。
 */
export function createSshTunnel(
  cfg: SshConfig,
  target: { host: string; port: number },
  onDisconnect?: () => void
): Promise<SshTunnel> {
  const mod = loadSsh2() as { Client: new () => any } | null
  if (!mod) {
    return Promise.reject(new Error('SSH 隧道功能需要 ssh2 依赖，请先执行：npm install ssh2'))
  }

  return new Promise<SshTunnel>((resolve, reject) => {
    const conn = new mod.Client()
    const connectOpts: Record<string, unknown> = {
      host: cfg.host,
      port: cfg.port || 22,
      username: cfg.username,
      readyTimeout: 15000,
      keepaliveInterval: 15000
    }

    if (cfg.privateKeyPath) {
      try {
        connectOpts.privateKey = fs.readFileSync(cfg.privateKeyPath)
      } catch (err) {
        reject(new Error(`读取私钥失败：${err instanceof Error ? err.message : String(err)}`))
        return
      }
      if (cfg.passphrase) connectOpts.passphrase = cfg.passphrase
    } else if (cfg.password) {
      connectOpts.password = cfg.password
    }

    let settled = false
    const sockets = new Set<net.Socket>()

    conn.once('ready', () => {
      const server = net.createServer((sock) => {
        sockets.add(sock)
        sock.once('close', () => sockets.delete(sock))
        conn.forwardOut('127.0.0.1', 0, target.host, target.port, (err: Error | undefined, stream: any) => {
          if (err || !stream) {
            sock.destroy()
            return
          }
          sock.pipe(stream)
          stream.pipe(sock)
          stream.once('close', () => sock.destroy())
        })
      })

      server.once('error', (err: Error) => {
        console.error('[ssh] 本地转发服务异常:', err.message)
        if (!settled) reject(new Error(`SSH 隧道建立失败：${err.message}`))
        onDisconnect?.()
      })

      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as net.AddressInfo
        settled = true
        resolve({
          port: addr.port,
          close: async () => {
            for (const s of sockets) s.destroy()
            await new Promise<void>((res) => server.close(() => res()))
            conn.end()
          }
        })
      })
    })

    conn.once('error', (err: Error) => {
      if (!settled) reject(new Error(`SSH 连接失败：${err.message}`))
      onDisconnect?.()
    })

    conn.once('close', () => {
      if (!settled) reject(new Error('SSH 连接已关闭'))
      onDisconnect?.()
    })

    conn.connect(connectOpts)
  })
}
