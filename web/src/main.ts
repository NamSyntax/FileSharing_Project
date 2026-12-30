import { createUI } from './ui'
import { Connection } from './session/connection'
import { deviceName, inviteCode } from './session/protocol'
import { Transfer, cleanupTemporaryFiles } from './transfer'
import { validFile, TransferError } from './transfer/protocol'
import type { Item, Role, Route, View } from './model'

type Intent = { file: File } | { code: string }
const name = deviceName(navigator.userAgent)
let current: Exchange | undefined
let last: Intent | undefined

const ui = createUI({
  send: (file) => start({ file }),
  join: (code) => start({ code }),
  approve: () => current?.approve(),
  reject: () => reset(true),
  accept: () => current?.accept(),
  cancel: () => reset(),
  retry: () => {
    if (last && 'file' in last) start(last)
    else reset(false, { screen: 'join' })
  },
})

function reset(reject = false, view: View = { screen: 'home' }) {
  current?.close(reject)
  current = undefined
  last = undefined
  ui.render(view)
}

function start(intent: Intent) {
  current?.close()
  current = undefined
  last = intent
  try {
    if ('file' in intent) validFile(intent.file)
    if (typeof RTCPeerConnection !== 'function') {
      throw new TransferError('This browser does not support WebRTC. Try another browser.')
    }
    current = new Exchange(intent)
    current.begin()
  } catch (e) {
    current?.close()
    ui.render({
      screen: 'error',
      message: e instanceof TransferError ? e.message : 'Could not start the transfer. Try again.',
    })
  }
}

// One file per exchange. Keep the same transfer alive across network changes.
class Exchange {
  private readonly connection: Connection
  private readonly transfer: Transfer
  private readonly role: Role
  private file?: Item
  private peerName = ''
  private route: Route = 'unknown'
  private bytes = 0
  private lastBytes = 0
  private lastUpdate = 0
  private speed = 0
  private watchdog?: number
  private done = false
  private stopped = false
  private connected = false
  private transferring = false

  constructor(private readonly intent: Intent) {
    const source = 'file' in intent ? intent.file : null
    this.role = source ? 'sender' : 'receiver'
    if (source) this.file = { name: source.name, size: source.size }

    this.connection = new Connection(this.role, {
      lobby: (message) => {
        if (message.type === 'created' && this.file) {
          const url = new URL('/', location.href)
          url.hash = message.code
          this.render({
            screen: 'invite',
            code: message.code,
            file: this.file,
            url: url.href,
            expiresAt: Date.now() + message.expiresIn * 1000,
          })
        } else if (message.type === 'request' && this.file) {
          this.render({ screen: 'request', file: this.file, name: message.name })
        } else if (message.type === 'pending') {
          this.busy('Waiting for sender approval…')
        }
      },
      paired: (peer) => {
        this.peerName = peer
        this.route = 'unknown'
        this.transfer.detach()
        this.connected = false
        if (!this.transferring) this.busy('Connecting devices…')
      },
      open: (channel, limit) => {
        this.connected = true
        this.lastUpdate = 0
        this.lastBytes = this.bytes
        this.speed = 0
        if (!this.transferring)
          this.busy(
            this.role === 'sender'
              ? 'Waiting for the recipient to accept…'
              : 'Waiting for file details…',
          )
        this.transfer.attach(channel, limit)
      },
      route: (route) => {
        this.route = route
      },
      lost: () => {
        clearTimeout(this.watchdog)
        this.connected = false
        this.transfer.detach()
        this.render({ screen: 'reconnecting', file: this.file, bytes: this.bytes })
      },
      failure: (message, code) => {
        if (this.done) return
        if (code === 'invalid_code' && 'code' in intent) {
          reset(false, { screen: 'join', code: intent.code, error: message })
        } else this.fail(message)
      },
    })

    this.transfer = new Transfer(source, {
      offer: (file, mode) => {
        this.file = file
        if (this.connected) this.render({ screen: 'offer', file, name: this.peerName, mode })
      },
      progress: ({ bytes, total }) => {
        this.transferring = true
        this.bytes = bytes
        if (!this.connected || !this.file) return
        const now = performance.now()
        const elapsed = now - this.lastUpdate
        if (this.lastUpdate && elapsed < 160 && bytes !== total) return
        if (this.lastUpdate) {
          const rate = (1000 * (bytes - this.lastBytes)) / elapsed
          this.speed = this.speed ? this.speed * 0.65 + rate * 0.35 : rate
        }
        this.watchProgress()
        this.lastBytes = bytes
        this.lastUpdate = now
        this.render({
          screen: 'transfer',
          file: this.file,
          role: this.role,
          name: this.peerName,
          route: this.route,
          bytes,
          speed: this.speed,
        })
      },
      verifying: () => {
        this.watchProgress()
        if (this.file) this.render({ screen: 'verifying', file: this.file })
      },
      complete: (result) => {
        if (!this.file || this.stopped || this.done) return
        this.render({ screen: 'complete', file: this.file, role: this.role, ...result })
        this.done = true
        clearTimeout(this.watchdog)
        last = undefined
        // The sender has the final receipt. Keep the receiver's Blob URL alive
        // until the user finishes with it, even if the sender exits first.
        if (this.role === 'sender') this.connection.close()
      },
      error: (message) => this.fail(message),
    })
  }

  private watchProgress() {
    clearTimeout(this.watchdog)
    this.watchdog = window.setTimeout(() => {
      this.fail(
        'No response for 90 seconds. Check the connection and free space on the receiving device.',
      )
    }, 90_000)
  }

  private render(view: View) {
    if (!this.stopped && !this.done) ui.render(view)
  }

  private busy(message: string) {
    this.render({ screen: 'busy', message })
  }

  begin() {
    this.busy('Connecting to the server…')
    this.connection.connect(
      'file' in this.intent
        ? { type: 'create', name }
        : { type: 'join', code: this.intent.code, name },
    )
  }

  approve() {
    this.busy('Connecting devices…')
    this.connection.send({ type: 'approve' })
  }

  accept() {
    this.busy('Preparing to receive…')
    void this.transfer.accept()
  }

  private fail(message: string) {
    if (this.done || this.stopped) return
    this.render({ screen: 'error', message })
    this.close()
  }

  close(reject = false) {
    if (this.stopped) return
    this.stopped = true
    clearTimeout(this.watchdog)
    if (!reject && !this.done) this.transfer.cancel()
    // Don't let the faster signaling path overtake the final RTC receipt.
    if (this.done && this.role === 'receiver')
      window.setTimeout(() => this.connection.close(), 2500)
    else this.connection.close(reject && this.role === 'sender' ? 'reject' : 'leave')
    this.transfer.dispose()
  }
}

function enter() {
  const code = inviteCode(location.hash)
  if (location.hash) history.replaceState(null, '', location.pathname)
  reset(false, code ? { screen: 'join', code } : { screen: 'home' })
}
window.addEventListener('hashchange', () => {
  if (!current) enter()
})
window.addEventListener('pagehide', () => current?.close())
window.addEventListener('pageshow', (e) => {
  if (e.persisted) enter()
})
enter()
void cleanupTemporaryFiles()
