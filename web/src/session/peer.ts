import type { Role, Route } from '../model'
import type { Signal } from './protocol'

const CHANNEL_LABEL = 'pockettransfer-v1'

type Events = {
  send: (s: Signal) => void
  open: (channel: RTCDataChannel, limit?: number) => void
  route: (route: Route) => void
  lost: () => void
}

async function selectedRoute(pc: RTCPeerConnection): Promise<Route> {
  const stats = await pc.getStats()
  for (const stat of stats.values()) {
    if (stat.type !== 'transport' || !stat.selectedCandidatePairId) continue
    const pair = stats.get(stat.selectedCandidatePairId)
    if (!pair) continue
    const local = stats.get(pair.localCandidateId)
    const remote = stats.get(pair.remoteCandidateId)
    if (local?.candidateType === 'relay' || remote?.candidateType === 'relay') return 'relay'
    if (local && remote) return 'direct'
  }
  return 'unknown'
}

// One negotiation per pairing. Only the file sender makes an offer.
export class Peer {
  private readonly pc: RTCPeerConnection
  private channel?: RTCDataChannel
  private negotiation = Promise.resolve()
  private closed = false
  private timeout?: number
  private readonly candidates: RTCIceCandidateInit[] = []

  constructor(
    private readonly role: Role,
    servers: RTCIceServer[],
    private readonly events: Events,
  ) {
    this.pc = new RTCPeerConnection({
      iceServers: servers,
      iceTransportPolicy: import.meta.env.VITE_RELAY_ONLY === 'true' ? 'relay' : 'all',
    })
    const pc = this.pc
    this.arm(20_000)
    pc.onicecandidate = ({ candidate }) => {
      if (candidate && !this.closed) events.send({ candidate: candidate.toJSON() })
    }
    pc.onconnectionstatechange = () => {
      if (this.closed) return
      if (pc.connectionState === 'failed') this.lost()
      else if (pc.connectionState === 'disconnected') this.arm(4500)
      else if (pc.connectionState === 'connected' && this.channel?.readyState === 'open') {
        clearTimeout(this.timeout)
        this.route()
      }
    }
    if (role === 'sender') {
      this.bind(pc.createDataChannel(CHANNEL_LABEL, { ordered: true }))
      this.negotiation = this.describe().catch(this.lost)
    } else {
      pc.ondatachannel = (event) => this.bind(event.channel)
    }
  }

  private arm(ms: number) {
    clearTimeout(this.timeout)
    this.timeout = window.setTimeout(this.lost, ms)
  }

  private lost = () => {
    if (this.closed) return
    this.close()
    this.events.lost()
  }

  private route() {
    selectedRoute(this.pc)
      .then((route) => {
        if (!this.closed) this.events.route(route)
      })
      .catch(() => {}) // Some browsers omit candidate details.
  }

  private bind(channel: RTCDataChannel) {
    if (
      this.closed ||
      this.channel ||
      channel.label !== CHANNEL_LABEL ||
      !channel.ordered ||
      channel.maxRetransmits !== null ||
      channel.maxPacketLifeTime !== null
    ) {
      channel.close()
      return
    }
    this.channel = channel
    channel.binaryType = 'arraybuffer'
    channel.onclose = this.lost
    channel.onerror = this.lost
    const opened = () => {
      if (this.closed) return
      clearTimeout(this.timeout)
      this.events.open(channel, this.pc.sctp?.maxMessageSize)
      this.route()
    }
    if (channel.readyState === 'open') opened()
    else channel.addEventListener('open', opened, { once: true })
  }

  private async describe() {
    await this.pc.setLocalDescription()
    const local = this.pc.localDescription
    if (local && !this.closed) this.events.send({ description: local.toJSON() })
  }

  signal(data: unknown) {
    // WebSocket events arrive in order, but setRemoteDescription is asynchronous.
    this.negotiation = this.negotiation
      .then(async () => {
        if (this.closed || !data || typeof data !== 'object') return
        if ('description' in data) {
          const remote = data.description as RTCSessionDescriptionInit
          if (
            remote?.type !== (this.role === 'sender' ? 'answer' : 'offer') ||
            typeof remote.sdp !== 'string' ||
            this.pc.remoteDescription
          )
            return
          await this.pc.setRemoteDescription(remote)
          if (this.role === 'receiver') await this.describe()
          for (const candidate of this.candidates.splice(0))
            await this.pc.addIceCandidate(candidate)
        } else if ('candidate' in data) {
          const candidate = data.candidate as RTCIceCandidateInit
          if (typeof candidate?.candidate !== 'string') return
          if (this.pc.remoteDescription) await this.pc.addIceCandidate(candidate)
          else if (this.candidates.length < 64) this.candidates.push(candidate)
        }
      })
      .catch(this.lost)
  }

  close() {
    this.closed = true
    clearTimeout(this.timeout)
    this.channel?.close()
    this.pc.close()
  }
}
