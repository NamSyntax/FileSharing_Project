import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import {
  ACK_INTERVAL,
  BUFFER_LIMIT,
  FRAME,
  WINDOW,
  check,
  decode,
  encode,
  TransferError,
  validFile,
  validFrame,
  type FileInfo,
  type Signal,
} from './protocol'
import { modeFor, Output, type Mode, type Result } from './output'

export type { FileInfo, Result }
export { MAX_BLOB_SIZE } from './output'
export { cleanupTemporaryFiles } from './temporary'
export type Progress = { bytes: number; total: number }
export type TransferEvents = {
  offer: (file: FileInfo, mode: Mode) => void
  progress: (progress: Progress) => void
  verifying: () => void
  complete: (result: Result) => void
  error: (message: string) => void
}

// Channel state resets on reconnect. File, output, hash and committed bytes do not.
type Link = {
  channel: RTCDataChannel
  phase: 'initial' | 'offered' | 'active' | 'finishing' | 'verified'
  frame: number
  offset: number
  ack: number
  pumping: boolean
  cleanup: () => void
}

export class Transfer {
  private readonly file: File | null
  private readonly events: TransferEvents
  private readonly hash = sha256.create()
  private id?: string
  private info?: FileInfo
  private link?: Link
  private output?: Output
  private picking = false
  private writes = Promise.resolve()
  private committed = 0
  private hashed = 0
  private digest?: string
  private result?: Result
  private stopped = false

  constructor(file: File | null, events: TransferEvents) {
    this.file = file
    this.events = events
    if (file) {
      this.id = bytesToHex(crypto.getRandomValues(new Uint8Array(16)))
      this.info = { name: file.name, size: file.size }
    }
  }

  attach(channel: RTCDataChannel, maxMessageSize = FRAME): void {
    this.detach()
    if (this.stopped || (this.file && this.result)) return
    try {
      check(channel.readyState === 'open', 'The transfer connection is not open yet.')
      check(
        channel.ordered && channel.maxRetransmits == null && channel.maxPacketLifeTime == null,
        'Transfers require a reliable, ordered data channel.',
      )
      const frame = maxMessageSize === 0 ? FRAME : Math.min(FRAME, maxMessageSize)
      validFrame(frame)
      channel.binaryType = 'arraybuffer'
      channel.bufferedAmountLowThreshold = BUFFER_LIMIT / 2
      const receive = ({ data }: MessageEvent) => {
        if (this.link !== link) return
        try {
          if (typeof data === 'string') this.control(link, decode(data))
          else this.binary(link, data)
        } catch (error) {
          this.fail(error, 'Unable to read data from the other device.')
        }
      }
      const pump = () => void this.pump(link)
      const detach = () => {
        if (this.link === link) this.detach()
      }
      const link: Link = {
        channel,
        frame,
        phase: 'initial',
        offset: 0,
        ack: 0,
        pumping: false,
        cleanup: () => {
          channel.removeEventListener('message', receive)
          channel.removeEventListener('bufferedamountlow', pump)
          channel.removeEventListener('close', detach)
        },
      }
      this.link = link
      channel.addEventListener('message', receive)
      channel.addEventListener('bufferedamountlow', pump)
      channel.addEventListener('close', detach)
      if (this.file && this.info) {
        validFile(this.info)
        this.send(link, { kind: 'offer', ...this.info, frame })
      }
    } catch (error) {
      this.fail(error, 'Unable to open the transfer connection.')
    }
  }

  detach(): void {
    this.link?.cleanup()
    this.link = undefined
  }

  async accept(): Promise<void> {
    if (this.stopped || this.file || this.output || this.picking || !this.info) return
    this.picking = true
    try {
      // Must reach the native picker directly in the user's click handler.
      const output = await Output.open(this.info)
      if (this.stopped) return output.abort()
      this.output = output
      if (this.link?.phase === 'offered') this.ready(this.link)
    } catch (error) {
      if (this.stopped) return
      if (error instanceof DOMException && error.name === 'AbortError') {
        this.events.offer({ ...this.info }, modeFor(this.info))
      } else {
        this.fail(error, 'Unable to open the file for writing. Check your save permissions.')
      }
    } finally {
      this.picking = false
    }
  }

  cancel(): void {
    this.stop('cancel')
  }

  dispose(): void {
    this.stop()
  }

  private stop(notify?: 'cancel' | 'error') {
    if (this.stopped) return
    this.stopped = true
    if (notify && this.link && !this.result) {
      try {
        this.send(this.link, { kind: notify })
      } catch {
        /* Channel already lost. */
      }
    }
    this.detach()
    if (this.result?.url) URL.revokeObjectURL(this.result.url)
    this.output?.abort()
    this.hash.destroy()
  }

  private fail(error: unknown, fallback: string, remote = false) {
    if (this.stopped || this.result) return
    this.stop(remote ? undefined : 'error')
    this.events.error(error instanceof TransferError ? error.message : fallback)
  }

  private send(link: Link, signal: Signal) {
    if (this.link !== link || !this.id || link.channel.readyState !== 'open') return
    link.channel.send(encode(this.id, signal, link.frame))
  }

  private control(link: Link, msg: Signal & { id: string }) {
    if (msg.kind === 'offer') {
      check(!this.file && link.phase === 'initial')
      if (this.info) {
        check(
          this.id === msg.id && msg.name === this.info.name && msg.size === this.info.size,
          'The file changed while reconnecting.',
        )
      }
      this.id = msg.id
      this.info = { name: msg.name, size: msg.size }
      link.frame = msg.frame
      link.phase = 'offered'
      // A write already handed to the OS may finish after detach. Wait for it
      // before reporting the next byte; queued but unstarted writes are dropped.
      this.queue(link, async () => {
        if (this.result) this.receipts(link)
        else if (this.output) this.ready(link)
        else if (!this.picking && this.info) this.events.offer({ ...this.info }, modeFor(this.info))
      })
      return
    }
    check(msg.id === this.id)
    if (msg.kind === 'error' || msg.kind === 'cancel') {
      this.fail(
        null,
        msg.kind === 'cancel'
          ? 'The other device canceled the transfer.'
          : 'The transfer failed on the other device.',
        true,
      )
      return
    }
    if (this.file) {
      if (msg.kind === 'ready' || msg.kind === 'ack') {
        const { offset } = msg
        if (msg.kind === 'ready') {
          check(link.phase === 'initial' && offset >= this.committed && offset <= this.hashed)
          link.phase = 'active'
          link.offset = offset
        } else {
          check(
            (link.phase === 'active' || link.phase === 'finishing') &&
              offset > this.committed &&
              offset <= link.offset,
          )
        }
        this.progress(offset)
        if (offset === this.file.size) this.events.verifying()
        void this.pump(link)
      } else if (msg.kind === 'verified') {
        // A receiver that finished just before a disconnect replays both receipts.
        check(
          (link.phase === 'finishing' || link.phase === 'initial') && msg.digest === this.digest,
        )
        link.phase = 'verified'
        if (this.committed !== this.file.size) {
          this.progress(this.file.size)
          this.events.verifying()
        }
      } else {
        check(msg.kind === 'complete' && link.phase === 'verified' && !this.result)
        this.result = { saved: msg.saved }
        this.events.complete(this.result)
      }
      return
    }
    check(msg.kind === 'finish' && link.phase === 'active' && link.offset === this.info?.size)
    link.phase = 'finishing'
    this.queue(link, () => this.finish(link, msg.digest))
  }

  private progress(bytes: number) {
    this.committed = bytes
    this.events.progress({ bytes, total: this.info!.size })
  }

  // Only one read at a time. Local buffering and the receiver's unacknowledged
  // write window are independent limits. Either event can restart this pump.
  private async pump(link: Link) {
    if (!this.file || link.pumping || link.phase !== 'active') return
    link.pumping = true
    const { channel } = link
    try {
      while (this.link === link && channel.readyState === 'open') {
        const start = link.offset
        if (start === this.file.size) {
          this.digest ??= bytesToHex(this.hash.digest())
          link.phase = 'finishing'
          this.send(link, { kind: 'finish', digest: this.digest })
          return
        }
        const end = Math.min(this.file.size, start + link.frame)
        if (end - this.committed > WINDOW || channel.bufferedAmount >= BUFFER_LIMIT) return
        const data = await this.file.slice(start, end).arrayBuffer()
        if (this.link !== link || channel.readyState !== 'open') return
        check(data.byteLength === end - start, 'The original file changed during the transfer.')
        // A reconnect may replay a suffix we already hashed, even with a new
        // negotiated frame size. Only hash bytes beyond the previous high mark.
        if (end > this.hashed) {
          this.hash.update(new Uint8Array(data, this.hashed - start))
          this.hashed = end
        }
        link.offset = end
        channel.send(data)
      }
    } catch (error) {
      if (this.link === link && channel.readyState === 'open') {
        this.fail(error, 'Unable to read or send the original file.')
      }
    } finally {
      link.pumping = false
    }
  }

  private ready(link: Link) {
    // A picker resolving during reconnection can race the queued offer.
    if (link.phase !== 'offered') return
    link.phase = 'active'
    link.offset = link.ack = this.committed
    this.progress(this.committed)
    this.send(link, { kind: 'ready', offset: this.committed })
  }

  private queue(link: Link, task: () => Promise<void>) {
    this.writes = this.writes
      .then(() => {
        if (this.link === link) return task()
      })
      .catch((error) => this.fail(error, 'Unable to write the file. Check available storage.'))
  }

  private binary(link: Link, data: unknown) {
    check(
      !this.file &&
        this.info &&
        this.output &&
        link.phase === 'active' &&
        data instanceof ArrayBuffer,
    )
    const length = Math.min(link.frame, this.info.size - link.offset)
    check(length > 0 && data.byteLength === length && link.offset + length - link.ack <= WINDOW)
    link.offset += length
    const { output, info } = this
    this.queue(link, async () => {
      this.hash.update(new Uint8Array(data))
      await output.write(data)
      if (this.stopped) return
      this.progress(this.committed + length)
      if (this.committed === info.size || this.committed - link.ack >= ACK_INTERVAL) {
        link.ack = this.committed
        this.send(link, { kind: 'ack', offset: this.committed })
      }
    })
  }

  private async finish(link: Link, expected: string) {
    check(this.output && this.committed === this.info?.size)
    this.events.verifying()
    this.digest = bytesToHex(this.hash.digest())
    check(this.digest === expected, 'The SHA-256 checksums do not match. Send the file again.')
    this.send(link, { kind: 'verified', digest: this.digest })
    const result = await this.output.finish()
    if (this.stopped) {
      if (result.url) URL.revokeObjectURL(result.url)
      return
    }
    this.result = result
    // A channel can disappear after close() committed the file. The sender
    // can request the receipt again, but local success is already definitive.
    try {
      this.send(link, { kind: 'complete', saved: result.saved })
    } finally {
      this.events.complete(result)
    }
  }

  private receipts(link: Link) {
    check(this.digest && this.result)
    this.send(link, { kind: 'verified', digest: this.digest })
    this.send(link, { kind: 'complete', saved: this.result.saved })
  }
}
