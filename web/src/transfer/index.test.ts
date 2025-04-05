import { afterEach, expect, test, vi } from 'vitest'
import { MAX_BLOB_SIZE, Transfer, type TransferEvents } from './index'
import { BUFFER_LIMIT, FRAME, WINDOW, decode } from './protocol'

// The fake delivers messages in order, like a reliable RTCDataChannel. Tests can
// interrupt delivery, block writes or simulate a high bufferedAmount.
class Channel extends EventTarget {
  readyState = 'open'
  ordered = true
  bufferedAmount = 0
  peer!: Channel
  bytes = 0
  signals: ReturnType<typeof decode>[] = []
  intercept?: (data: string | ArrayBuffer) => boolean

  send(data: string | ArrayBuffer) {
    if (typeof data === 'string') this.signals.push(decode(data))
    else this.bytes += data.byteLength
    if (this.intercept?.(data) === false) return
    queueMicrotask(() => this.peer.dispatchEvent(new MessageEvent('message', { data })))
  }
}

function events() {
  return {
    offer: vi.fn<TransferEvents['offer']>(),
    progress: vi.fn<TransferEvents['progress']>(),
    verifying: vi.fn<TransferEvents['verifying']>(),
    complete: vi.fn<TransferEvents['complete']>(),
    error: vi.fn<TransferEvents['error']>(),
  }
}

function file(size: number) {
  const data = new Uint8Array(size)
  for (let i = 0; i < size; i++) data[i] = (i + Math.floor(i / 4096)) % 251
  return new File([data], 'tài liệu.bin')
}

function disk() {
  const stream = {
    write: vi.fn(async (_data: ArrayBuffer) => {}),
    close: vi.fn(async () => {}),
    abort: vi.fn(async () => {}),
  }
  const handle = { createWritable: vi.fn(async () => stream) }
  const picker = vi.fn(async () => handle)
  vi.stubGlobal('showSaveFilePicker', picker)
  return { picker, stream }
}

function gate() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  return { wait, release }
}

const active: Transfer[] = []
afterEach(() => {
  for (const transfer of active.splice(0)) transfer.dispose()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function session(source: File) {
  const sent = events()
  const received = events()
  const sender = new Transfer(source, sent)
  const receiver = new Transfer(null, received)
  active.push(sender, receiver)
  function connect(frame = FRAME) {
    const a = new Channel()
    const b = new Channel()
    a.peer = b
    b.peer = a
    receiver.attach(b as unknown as RTCDataChannel, frame)
    sender.attach(a as unknown as RTCDataChannel, frame)
    return { a, b }
  }
  return { sender, receiver, sent, received, connect, ...connect() }
}

const until = (assertion: () => void) => vi.waitFor(assertion, { interval: 5, timeout: 3000 })

test.each([0, FRAME + 1])(
  'Blob fallback waits for consent and verifies %i bytes before offering a download',
  async (size) => {
    const source = file(size)
    const { receiver, sent, received, a, b } = session(source)
    await until(() =>
      expect(received.offer).toHaveBeenCalledWith({ name: source.name, size }, 'blob'),
    )
    expect(a.bytes).toBe(0)
    expect(b.signals).toHaveLength(0)
    await receiver.accept()
    await until(() => expect(sent.complete).toHaveBeenCalledWith({ saved: false }))
    expect(received.verifying).toHaveBeenCalledOnce()
    expect(sent.verifying).toHaveBeenCalledOnce()
    expect(sent.progress).toHaveBeenLastCalledWith({ bytes: size, total: size })
    expect(received.progress).toHaveBeenLastCalledWith({ bytes: size, total: size })
    const result = received.complete.mock.calls[0][0]
    expect(result.saved).toBe(false)
    const actual = await (await fetch(result.url!)).arrayBuffer()
    expect(actual).toEqual(await source.arrayBuffer())
    const hash = await crypto.subtle.digest('SHA-256', actual)
    expect(b.signals).toContainEqual(
      expect.objectContaining({
        kind: 'verified',
        digest: Buffer.from(hash).toString('hex'),
      }),
    )
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    receiver.dispose()
    expect(revoke).toHaveBeenCalledWith(result.url)
  },
)

test('files above the Blob limit are refused before reading any content', async () => {
  const source = file(0)
  Object.defineProperty(source, 'size', { value: MAX_BLOB_SIZE + 1 })
  const { receiver, received, a } = session(source)
  await until(() => expect(received.offer).toHaveBeenCalledWith(expect.anything(), 'unsupported'))
  await receiver.accept()
  expect(received.error).toHaveBeenCalledWith(expect.stringContaining('32 MiB'))
  expect(a.bytes).toBe(0)
})

test('sender waits for bufferedamountlow and reports committed progress', async () => {
  const { receiver, sent, received, a } = session(file(10 * FRAME))
  a.bufferedAmount = BUFFER_LIMIT
  await until(() => expect(received.offer).toHaveBeenCalled())
  await receiver.accept()
  await until(() => expect(sent.progress).toHaveBeenCalledWith({ bytes: 0, total: 10 * FRAME }))
  expect(a.bytes).toBe(0)
  a.bufferedAmount = 0
  a.dispatchEvent(new Event('bufferedamountlow'))
  await until(() => expect(sent.complete).toHaveBeenCalledOnce())
  expect(sent.progress.mock.calls.map(([p]) => p.bytes)).toEqual([0, 8 * FRAME, 10 * FRAME])
})

test.each([WINDOW * 2 + 1, FRAME * 3 + 1])(
  'resume %i bytes with one disk write pending, a new frame size and no duplicated bytes',
  async (size) => {
    const { stream } = disk()
    const blocked = gate()
    stream.write.mockImplementationOnce(() => blocked.wait)
    const source = file(size)
    const { sender, receiver, sent, received, a, connect } = session(source)
    await until(() => expect(received.offer).toHaveBeenCalledWith(expect.anything(), 'disk'))
    await receiver.accept()
    await until(() => expect(a.bytes).toBe(Math.min(size, WINDOW)))
    expect(stream.write).toHaveBeenCalledOnce()
    expect(sent.complete).not.toHaveBeenCalled()
    sender.detach()
    receiver.detach()
    const replacement = connect(8191)
    blocked.release()
    await until(() => expect(sent.complete).toHaveBeenCalledWith({ saved: true }))
    expect(replacement.b.signals[0]).toMatchObject({ kind: 'ready', offset: FRAME })
    expect(replacement.a.bytes).toBe(size - FRAME)
    expect(received.offer).toHaveBeenCalledOnce()
    expect(stream.close).toHaveBeenCalledOnce()
    const actual = new Blob(stream.write.mock.calls.map(([data]) => data))
    expect(await actual.arrayBuffer()).toEqual(await source.arrayBuffer())
  },
)

test('verification comes before disk close; replay receipts if the last one was lost', async () => {
  const { stream } = disk()
  const blocked = gate()
  stream.close.mockImplementationOnce(() => blocked.wait)
  const { receiver, sent, received, b, connect } = session(file(17))
  b.intercept = (data) => typeof data !== 'string' || decode(data).kind !== 'complete'
  await until(() => expect(received.offer).toHaveBeenCalled())
  await receiver.accept()
  await until(() => expect(stream.close).toHaveBeenCalledOnce())
  expect(b.signals.at(-1)?.kind).toBe('verified')
  expect(sent.complete).not.toHaveBeenCalled()
  expect(received.complete).not.toHaveBeenCalled()
  blocked.release()
  await until(() => expect(received.complete).toHaveBeenCalledWith({ saved: true }))
  expect(sent.complete).not.toHaveBeenCalled()
  const replacement = connect()
  await until(() => expect(sent.complete).toHaveBeenCalledWith({ saved: true }))
  expect(replacement.a.bytes).toBe(0)
  expect(received.complete).toHaveBeenCalledOnce()
  expect(stream.close).toHaveBeenCalledOnce()
})

test('corrupted payload is never committed', async () => {
  const { stream } = disk()
  const { receiver, sent, received, a } = session(file(FRAME + 1))
  a.intercept = (data) => {
    if (data instanceof ArrayBuffer) new Uint8Array(data)[0] ^= 1
    return true
  }
  await until(() => expect(received.offer).toHaveBeenCalled())
  await receiver.accept()
  await until(() => expect(sent.error).toHaveBeenCalledOnce())
  expect(received.error).toHaveBeenCalledWith(expect.stringContaining('SHA-256'))
  expect(stream.abort).toHaveBeenCalledOnce()
  expect(stream.close).not.toHaveBeenCalled()
  expect(sent.complete).not.toHaveBeenCalled()
  expect(received.complete).not.toHaveBeenCalled()
})

test('a failed close after verification does not claim success on either device', async () => {
  const { stream } = disk()
  stream.close.mockRejectedValueOnce(new Error('disk full'))
  const { receiver, sent, received } = session(file(12))
  await until(() => expect(received.offer).toHaveBeenCalled())
  await receiver.accept()
  await until(() => expect(sent.error).toHaveBeenCalledOnce())
  expect(received.error).toHaveBeenCalledOnce()
  expect(stream.abort).toHaveBeenCalledOnce()
  expect(sent.complete).not.toHaveBeenCalled()
  expect(received.complete).not.toHaveBeenCalled()
})

test('picker dismissal allows retry; cancelling while opening releases the output', async () => {
  const { picker, stream } = disk()
  picker.mockRejectedValueOnce(new DOMException('Dismissed', 'AbortError'))
  const { receiver, sent, received, a } = session(file(19))
  await until(() => expect(received.offer).toHaveBeenCalledOnce())
  await receiver.accept()
  expect(received.offer).toHaveBeenCalledTimes(2)
  const opening = receiver.accept()
  receiver.cancel()
  await opening
  await until(() => expect(sent.error).toHaveBeenCalledOnce())
  expect(received.error).not.toHaveBeenCalled()
  expect(stream.abort).toHaveBeenCalledOnce()
  expect(a.bytes).toBe(0)
})

test('unsolicited binary data before acceptance fails the transfer', async () => {
  const { received, a } = session(file(128))
  await until(() => expect(received.offer).toHaveBeenCalled())
  a.send(new ArrayBuffer(128))
  await until(() => expect(received.error).toHaveBeenCalledOnce())
  expect(received.progress).not.toHaveBeenCalled()
})
