export type Item = { name: string; size: number }
export type Role = 'sender' | 'receiver'
export type Route = 'direct' | 'relay' | 'unknown'
export type Mode = 'disk' | 'blob' | 'temporary' | 'unsupported'

export type View =
  | { screen: 'home' }
  | { screen: 'join'; code?: string; error?: string }
  | { screen: 'busy'; message: string }
  | { screen: 'invite'; file: Item; code: string; url: string; expiresAt: number }
  | { screen: 'request'; file: Item; name: string }
  | { screen: 'offer'; file: Item; name: string; mode: Mode }
  | {
      screen: 'transfer'
      file: Item
      role: Role
      name: string
      route: Route
      bytes: number
      speed: number
    }
  | { screen: 'reconnecting'; file?: Item; bytes: number }
  | { screen: 'verifying'; file: Item }
  | { screen: 'complete'; file: Item; role: Role; saved: boolean; url?: string }
  | { screen: 'error'; message: string }

export type Actions = {
  send: (file: File) => void
  join: (code: string) => void
  approve: () => void
  reject: () => void
  accept: () => void
  cancel: () => void
  retry: () => void
}
export type UI = { render: (view: View) => void }
