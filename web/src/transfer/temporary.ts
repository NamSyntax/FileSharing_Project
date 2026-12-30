import { check, TransferError } from './protocol'

// Never use a remote filename as an OPFS path. Only these generated files in
// our own directory are eligible for cleanup, never a user-selected handle.
const DIRECTORY = 'toitay-receive-v1'
const generatedName = /^tt-[0-9a-f]{32}\.part$/
const lockName = (name: string) => DIRECTORY + '/' + name

export function supportsTemporaryFiles() {
  try {
    return (
      globalThis.isSecureContext !== false &&
      typeof navigator.storage?.getDirectory === 'function' &&
      typeof navigator.storage.estimate === 'function' &&
      typeof navigator.locks?.request === 'function' &&
      typeof globalThis.FileSystemFileHandle?.prototype.createWritable === 'function'
    )
  } catch {
    return false
  }
}

export type TemporaryFile = {
  handle: FileSystemFileHandle
  stream: FileSystemWritableFileStream
  size: number
  release: () => void
}

export async function openTemporaryFile(size: number): Promise<TemporaryFile> {
  try {
    const { usage, quota } = await navigator.storage.estimate()
    check(
      typeof usage === 'number' && typeof quota === 'number' && Number.isFinite(quota - usage),
      'Không xác định được dung lượng lưu tạm của trình duyệt.',
    )
    check(
      quota - usage >= size,
      'Trình duyệt không đủ chỗ lưu tạm. Hãy giải phóng dung lượng hoặc dùng thiết bị khác.',
    )

    const root = await navigator.storage.getDirectory()
    const directory = await root.getDirectoryHandle(DIRECTORY, { create: true })
    const name = 'tt-' + crypto.randomUUID().replaceAll('-', '') + '.part'
    // Acquire before creating the entry and hold through the download screen.
    // If the tab crashes, the browser releases the lock for the next visit.
    return await new Promise<TemporaryFile>((resolve, reject) => {
      void navigator.locks
        .request(lockName(name), { ifAvailable: true }, async (lock) => {
          check(lock, 'Không thể tạo tệp tạm. Hãy thử lại.')
          const handle = await directory.getFileHandle(name, { create: true })
          try {
            const stream = await handle.createWritable()
            await new Promise<void>((release) => resolve({ handle, stream, size, release }))
          } finally {
            await directory.removeEntry(name).catch(() => {}) // Retry on the next visit.
          }
        })
        .catch(reject)
    })
  } catch (error) {
    if (error instanceof TransferError) throw error
    throw new TransferError(
      'Không tạo được tệp tạm. Hãy kiểm tra quyền lưu trữ và dung lượng trống.',
    )
  }
}

export async function cleanupTemporaryFiles(): Promise<void> {
  if (!supportsTemporaryFiles()) return
  try {
    const root = await navigator.storage.getDirectory()
    const directory = await root.getDirectoryHandle(DIRECTORY)
    for await (const entry of directory.values()) {
      if (entry.kind !== 'file' || !generatedName.test(entry.name)) continue
      await navigator.locks.request(lockName(entry.name), { ifAvailable: true }, async (lock) => {
        if (lock) await directory.removeEntry(entry.name).catch(() => {})
      })
    }
  } catch {
    // First visit, unavailable browser storage, or a concurrent cleanup.
  }
}
