import type { Role, Route } from '../model'
import type { Command, Message } from './protocol'
import { explain } from './protocol'
import { Peer } from './peer'

export type SessionEvents = {
  lobby: (message: Extract<Message, { type: 'created' | 'request' | 'pending' }>) => void
  paired: (name: string) => void
  open: (channel: RTCDataChannel, limit?: number) => void
  lost: () => void
  route: (route: Route) => void
  failure: (message: string, code?: string) => void
}

const wsUrl = () => {
  const url = new URL('/ws', location.href)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return url
}

// Session credentials never leave this tab. Each successful resume produces a
// new Peer on both sides, while the caller keeps the same file reader/writer.
export class Connection {
  private socket?: WebSocket
  private peer?: Peer
  private token?: string
  private paired = false
  private closed = false
  private retries = 0
  private timer?: number
  private expiry?: number

  constructor(
    private readonly role: Role,
    private readonly events: SessionEvents,
  ) {}

  connect(first: Command) {
    if (this.closed) return
    const socket = new WebSocket(wsUrl())
    this.socket = socket
    this.timer = window.setTimeout(() => this.lost(), 10_000)
    socket.onopen = () => this.send(first)
    socket.onmessage = ({ data }) => {
      if (this.socket !== socket) return
      let message: Message
      try {
        message = JSON.parse(data)
      } catch {
        this.fail('invalid_message')
        return
      }
      clearTimeout(this.timer)
      switch (message.type) {
        case 'created':
        case 'pending':
          this.token = message.token
          this.events.lobby(message)
          return
        case 'request':
          this.events.lobby(message)
          return
        case 'paired':
          this.paired = true
          this.dropPeer()
          this.events.paired(message.name)
          try {
            this.peer = new Peer(this.role, message.iceServers, {
              send: (data) => this.send({ type: 'signal', generation: message.generation, data }),
              open: (channel, limit) => {
                this.retries = 0
                clearTimeout(this.expiry)
                this.expiry = undefined
                this.events.open(channel, limit)
              },
              route: this.events.route,
              lost: () => this.lost(),
            })
          } catch {
            this.stop(
              'Trình duyệt không mở được kết nối WebRTC. Hãy kiểm tra hỗ trợ WebRTC hoặc cấu hình máy chủ.',
            )
          }
          return
        case 'signal':
          this.peer?.signal(message.data)
          return
        case 'away':
          this.waitForPeer()
          return
        case 'ended':
          this.fail(message.reason)
          return
        case 'error':
          this.fail(message.code)
          return
        default:
          this.fail('invalid_message')
      }
    }
    socket.onclose = () => {
      if (this.socket === socket) this.lost()
    }
  }

  send(command: Command) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(command))
  }

  private dropPeer() {
    this.peer?.close()
    this.peer = undefined
  }

  private dropSocket() {
    const socket = this.socket
    this.socket = undefined
    if (socket) {
      socket.onopen = socket.onclose = socket.onmessage = null
      socket.close()
    }
    clearTimeout(this.timer)
  }

  private waitForPeer() {
    this.dropPeer()
    this.events.lost()
    this.expiry ??= window.setTimeout(() => {
      this.stop('Không thể nối lại. Hãy kiểm tra mạng trên cả hai máy và thử lại.')
    }, 110_000) // 90s to reclaim the server session, then up to 20s to negotiate ICE.
  }

  private lost() {
    if (this.closed) return
    this.dropSocket()
    const token = this.token
    if (!this.paired || !token) {
      this.stop('Không kết nối được với máy chủ. Hãy kiểm tra mạng và thử lại.')
      return
    }
    this.waitForPeer()
    const delay = Math.min(500 * 2 ** this.retries++, 8000)
    this.timer = window.setTimeout(() => this.connect({ type: 'resume', token }), delay)
  }

  private fail(code: string) {
    this.stop(explain(code), code)
  }

  private stop(message: string, code?: string) {
    this.close()
    this.events.failure(message, code)
  }

  close(reason: 'leave' | 'reject' = 'leave') {
    if (this.closed) return
    this.closed = true
    this.send({ type: reason })
    this.dropSocket()
    this.dropPeer()
    clearTimeout(this.expiry)
    this.token = undefined
  }
}
