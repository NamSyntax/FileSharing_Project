export type Command =
  | { type: 'create'; name: string }
  | { type: 'join'; name: string; code: string }
  | { type: 'approve' | 'reject' | 'leave' }
  | { type: 'resume'; token: string }
  | { type: 'signal'; generation: number; data: Signal }

export type Message =
  | { type: 'created'; token: string; code: string; expiresIn: number }
  | { type: 'request'; name: string }
  | { type: 'pending'; token: string }
  | { type: 'paired'; generation: number; name: string; iceServers: RTCIceServer[] }
  | { type: 'away' }
  | { type: 'ended'; reason: string }
  | { type: 'error'; code: string }
  | { type: 'signal'; data: unknown }

export type Signal = { description: RTCSessionDescriptionInit } | { candidate: RTCIceCandidateInit }

const messages: Record<string, string> = {
  rejected: 'Thiết bị kia đã từ chối yêu cầu.',
  left: 'Thiết bị kia đã rời phiên.',
  expired: 'Mã đã hết hạn. Hãy tạo mã mới trên máy gửi.',
  disconnected: 'Phiên đã mất kết nối. Hãy ghép lại hai thiết bị.',
  invalid_code: 'Mã không đúng hoặc đã hết hạn. Hãy kiểm tra mã trên máy gửi.',
  invalid_state: 'Phiên này không còn khả dụng. Hãy ghép lại hai thiết bị.',
  invalid_token: 'Đã quá thời gian nối lại. Hãy bắt đầu một phiên mới.',
  rate_limited: 'Quá nhiều yêu cầu. Hãy đợi một lát rồi thử lại.',
  busy: 'Phiên đã có người nhận hoặc máy chủ đang bận. Hãy thử lại sau.',
}

export function explain(code: string) {
  return Object.hasOwn(messages, code) ? messages[code] : 'Không thể tiếp tục phiên. Hãy thử lại.'
}

// Use a generic label instead of sending the user agent or a stable device ID.
export function deviceName(ua: string) {
  if (/iPad|iPhone/.test(ua)) return /iPad/.test(ua) ? 'iPad' : 'iPhone'
  if (/Android/.test(ua)) return 'Thiết bị Android'
  if (/Windows/.test(ua)) return 'Máy tính Windows'
  if (/Macintosh/.test(ua)) return 'Máy Mac'
  if (/Linux/.test(ua)) return 'Máy tính Linux'
  return 'Trình duyệt khác'
}

export function inviteCode(hash: string): string | null {
  return /^#(\d{8})$/.exec(hash)?.[1] ?? null
}
