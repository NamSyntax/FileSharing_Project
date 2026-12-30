// Each reliable, ordered channel starts with one offer. Binary messages are
// consecutive payloads from ready.offset. A new channel must repeat the offer.
export const FRAME = 16 * 1024
export const WINDOW = 1024 * 1024
export const ACK_INTERVAL = 128 * 1024
export const BUFFER_LIMIT = 512 * 1024
const MAX_CONTROL = 4096

export type FileInfo = { name: string; size: number }
export type Signal =
  | ({ kind: 'offer'; frame: number } & FileInfo)
  | { kind: 'ready' | 'ack'; offset: number }
  | { kind: 'finish' | 'verified'; digest: string }
  | { kind: 'complete'; saved: boolean }
  | { kind: 'cancel' | 'error' }

export class TransferError extends Error {}

export function check(
  condition: unknown,
  message = 'Dữ liệu truyền không hợp lệ.',
): asserts condition {
  if (!condition) throw new TransferError(message)
}

export function validFile({ name, size }: FileInfo) {
  check(
    typeof name === 'string' &&
      name.length <= 255 &&
      name.trim().length > 0 &&
      name !== '.' &&
      name !== '..' &&
      !/[\x00-\x1f\x7f/\\\u202a-\u202e\u2066-\u2069]/u.test(name),
    'Tên tệp không hợp lệ.',
  )
  check(Number.isSafeInteger(size) && size >= 0, 'Dung lượng tệp không hợp lệ.')
}

export function validFrame(frame: number) {
  check(
    Number.isInteger(frame) && frame >= 1024 && frame <= FRAME,
    'Kênh truyền không hỗ trợ kích thước gói dữ liệu này.',
  )
}

const encoder = new TextEncoder()

export function encode(id: string, signal: Signal, limit: number) {
  const text = JSON.stringify({ v: 1, id, ...signal })
  check(encoder.encode(text).length <= Math.min(limit, MAX_CONTROL), 'Thông tin tệp quá dài.')
  return text
}

export function decode(text: string): Signal & { id: string } {
  check(text.length <= MAX_CONTROL && encoder.encode(text).length <= MAX_CONTROL)
  let msg
  try {
    msg = JSON.parse(text)
  } catch {
    throw new TransferError('Không đọc được thông tin phiên truyền.')
  }
  check(msg?.v === 1 && typeof msg.id === 'string' && /^[0-9a-f]{32}$/.test(msg.id))
  switch (msg.kind) {
    case 'offer':
      validFile(msg)
      validFrame(msg.frame)
      break
    case 'ready':
    case 'ack':
      check(Number.isSafeInteger(msg.offset) && msg.offset >= 0)
      break
    case 'finish':
    case 'verified':
      check(typeof msg.digest === 'string' && /^[0-9a-f]{64}$/.test(msg.digest))
      break
    case 'complete':
      check(typeof msg.saved === 'boolean')
      break
    case 'cancel':
    case 'error':
      break
    default:
      throw new TransferError('Thông điệp không được hỗ trợ.')
  }
  return msg
}
