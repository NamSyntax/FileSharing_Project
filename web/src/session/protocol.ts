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
  rejected: 'The other device declined the request.',
  left: 'The other device left the session.',
  expired: 'This code has expired. Create a new code on the sending device.',
  disconnected: 'Connection lost. Pair the devices again.',
  invalid_code: 'This code is invalid or has expired. Check the code on the sending device.',
  invalid_state: 'This session has ended. Pair the devices again.',
  invalid_token: 'The session timed out. Start a new transfer.',
  rate_limited: 'Too many requests. Wait a moment and try again.',
  busy: 'The server is busy. Try again later.',
}

export function explain(code: string) {
  return Object.hasOwn(messages, code)
    ? messages[code]
    : 'Unable to continue this session. Try again.'
}

// Use a generic label instead of sending the user agent or a stable device ID.
export function deviceName(ua: string) {
  if (/iPad|iPhone/.test(ua)) return /iPad/.test(ua) ? 'iPad' : 'iPhone'
  if (/Android/.test(ua)) return 'Android device'
  if (/Windows/.test(ua)) return 'Windows PC'
  if (/Macintosh/.test(ua)) return 'Mac'
  if (/Linux/.test(ua)) return 'Linux computer'
  return 'Web browser'
}

export function inviteCode(hash: string): string | null {
  return /^#(\d{8})$/.exec(hash)?.[1] ?? null
}
