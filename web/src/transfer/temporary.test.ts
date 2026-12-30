import { afterEach, expect, test, vi } from 'vitest'
import { cleanupTemporaryFiles, MAX_BLOB_SIZE } from './index'
import { modeFor, Output } from './output'

const large = { name: 'report.pdf', size: MAX_BLOB_SIZE + 1 }
const until = (assertion: () => void) => vi.waitFor(assertion, { interval: 5 })

function storage() {
  const held = new Set<string>()
  const locks = {
    async request(
      name: string,
      options: LockOptions,
      work: (lock: object | null) => Promise<void>,
    ) {
      expect(options.ifAvailable).toBe(true)
      if (held.has(name)) return work(null)
      held.add(name)
      try {
        await work({})
      } finally {
        held.delete(name)
      }
    },
  }
  const stream = {
    write: vi.fn(async (_data: ArrayBuffer) => {}),
    abort: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  }
  const createWritable = vi.fn(async () => stream)
  // Lightweight stand-in. The engine must pass this very File to createObjectURL.
  const file = new File([], 'temporary')
  Object.defineProperty(file, 'size', { value: large.size })
  const read = vi.spyOn(file, 'arrayBuffer')
  class Handle {
    createWritable() {
      return createWritable()
    }
    async getFile() {
      return file
    }
  }

  const entries = new Map<string, 'file' | 'directory'>()
  const directory = {
    async *values() {
      for (const [name, kind] of entries) yield { name, kind }
    },
    async getFileHandle(name: string) {
      entries.set(name, 'file')
      return new Handle()
    },
    removeEntry: vi.fn(async (name: string) => {
      entries.delete(name)
    }),
  }
  const getDirectoryHandle = vi.fn(async () => directory)
  const estimate = vi.fn(async () => ({ usage: 42, quota: large.size + 42 }))
  const getDirectory = vi.fn(async () => ({ getDirectoryHandle }))
  vi.stubGlobal('navigator', { locks, storage: { estimate, getDirectory } })
  vi.stubGlobal('FileSystemFileHandle', Handle)
  vi.stubGlobal('showSaveFilePicker', undefined)
  return {
    held,
    entries,
    stream,
    file,
    read,
    estimate,
    createWritable,
    getDirectory,
    getDirectoryHandle,
    directory,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('small files stay in memory, large files require both writable OPFS and Web Locks', () => {
  storage()
  expect(modeFor({ ...large, size: MAX_BLOB_SIZE })).toBe('blob')
  expect(modeFor(large)).toBe('temporary')
  vi.stubGlobal('navigator', { storage: navigator.storage })
  expect(modeFor(large)).toBe('unsupported')
})

test('quota is checked before creating any file or accepting payloads', async () => {
  const { estimate, getDirectory } = storage()
  estimate.mockResolvedValueOnce({ usage: 200, quota: large.size + 100 })
  await expect(Output.open(large)).rejects.toThrow('Not enough browser storage')
  expect(getDirectory).not.toHaveBeenCalled()
})

test('active entries stay locked through download, stale cleanup ignores unrelated files and directories', async () => {
  const { entries, file, read, held, stream, getDirectoryHandle } = storage()
  const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
  const output = await Output.open(large)
  expect(getDirectoryHandle).toHaveBeenCalledWith('pockettransfer-receive-v1', { create: true })
  const [name] = entries.keys()
  expect(name).toMatch(/^pt-[0-9a-f]{32}\.part$/)
  const unrelated = 'pt-' + 'f'.repeat(32) + '.part'
  entries.set('notes.txt', 'file')
  entries.set(unrelated, 'directory')
  entries.set('pt-' + '0'.repeat(32) + '.part', 'file')
  await cleanupTemporaryFiles()
  expect([...entries.keys()]).toEqual([name, 'notes.txt', unrelated])
  await output.write(new ArrayBuffer(17))
  expect(stream.write).toHaveBeenCalledOnce()
  await expect(output.finish()).resolves.toEqual({ saved: false, url: 'blob:test' })
  expect(stream.close).toHaveBeenCalledOnce()
  expect(url.mock.calls[0][0]).toBe(file)
  expect(read).not.toHaveBeenCalled()
  await cleanupTemporaryFiles()
  expect(entries.has(name)).toBe(true)
  output.abort()
  await until(() => expect(held.size).toBe(0))
  expect([...entries.keys()]).toEqual(['notes.txt', unrelated])
})

test('cancel keeps the lock until the output is no longer being written', async () => {
  const { entries, stream, held } = storage()
  let release!: () => void
  stream.abort.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve
      }),
  )
  const output = await Output.open(large)
  output.abort()
  await cleanupTemporaryFiles()
  expect(entries.size).toBe(1)
  release()
  await until(() => expect(held.size).toBe(0))
  expect(entries.size).toBe(0)
})

test('an open failure releases the lock and a failed removal is retried on the next visit', async () => {
  const { entries, createWritable, held, directory } = storage()
  createWritable.mockRejectedValueOnce(new Error('denied'))
  directory.removeEntry.mockRejectedValueOnce(new Error('busy'))
  await expect(Output.open(large)).rejects.toThrow('Unable to create a temporary file')
  expect(held.size).toBe(0)
  expect(entries.size).toBe(1)
  await cleanupTemporaryFiles()
  expect(entries.size).toBe(0)
})
