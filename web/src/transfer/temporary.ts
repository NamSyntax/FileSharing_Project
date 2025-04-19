import { check, TransferError } from './protocol'

// Never use a remote filename as an OPFS path. Only these generated files in
// our own directory are eligible for cleanup, never a user-selected handle.
const DIRECTORY = 'pockettransfer-receive-v1'
const generatedName = /^pt-[0-9a-f]{32}\.part$/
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
      'Unable to check available browser storage.',
    )
    check(
      quota - usage >= size,
      'Not enough browser storage for a temporary copy. Free up space or use another device.',
    )

    const root = await navigator.storage.getDirectory()
    const directory = await root.getDirectoryHandle(DIRECTORY, { create: true })
    const name = 'pt-' + crypto.randomUUID().replaceAll('-', '') + '.part'
    // Acquire before creating the entry and hold through the download screen.
    // If the tab crashes, the browser releases the lock for the next visit.
    return await new Promise<TemporaryFile>((resolve, reject) => {
      void navigator.locks
        .request(lockName(name), { ifAvailable: true }, async (lock) => {
          check(lock, 'Unable to create a temporary file. Try again.')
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
      'Unable to create a temporary file. Check storage permissions and available space.',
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
