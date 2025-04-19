import { check, type FileInfo } from './protocol'
import { openTemporaryFile, supportsTemporaryFiles, type TemporaryFile } from './temporary'

export type Result = { saved: boolean; url?: string }
export type Mode = 'disk' | 'blob' | 'temporary' | 'unsupported'
export const MAX_BLOB_SIZE = 32 * 1024 * 1024

type Picker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>
const browser = globalThis as typeof globalThis & { showSaveFilePicker?: Picker }

export function modeFor(file: FileInfo): Mode {
  if (typeof browser.showSaveFilePicker === 'function' && browser.isSecureContext !== false)
    return 'disk'
  if (file.size <= MAX_BLOB_SIZE) return 'blob'
  return supportsTemporaryFiles() ? 'temporary' : 'unsupported'
}

// Only a successfully closed file chosen by the user counts as saved. An
// OPFS file and a bounded in-memory Blob both need an explicit download.
export class Output {
  private stream?: FileSystemWritableFileStream
  private temporary?: TemporaryFile
  private closing?: Promise<void>
  private parts: ArrayBuffer[] = []

  static async open(file: FileInfo) {
    const output = new Output()
    const mode = modeFor(file)
    check(mode !== 'unsupported', 'This browser can receive files up to 32 MiB.')
    if (mode === 'disk') {
      const handle = await browser.showSaveFilePicker!({ suggestedName: file.name })
      output.stream = await handle.createWritable()
    } else if (mode === 'temporary') {
      output.temporary = await openTemporaryFile(file.size)
      output.stream = output.temporary.stream
    }
    return output
  }

  async write(data: ArrayBuffer) {
    if (this.stream) await this.stream.write(data)
    else this.parts.push(data)
  }

  async finish(): Promise<Result> {
    if (this.stream) {
      const temporary = this.temporary
      this.closing = this.stream.close()
      await this.closing
      this.stream = undefined
      if (!temporary) return { saved: true }
      const file = await temporary.handle.getFile()
      check(
        file.size === temporary.size,
        'The temporary file is incomplete. Check available storage.',
      )
      return { saved: false, url: URL.createObjectURL(file) }
    }
    const url = URL.createObjectURL(new Blob(this.parts, { type: 'application/octet-stream' }))
    this.parts = []
    return { saved: false, url }
  }

  abort() {
    this.parts = []
    const pending = this.stream?.abort()
    const temporary = this.temporary
    this.stream = undefined
    this.temporary = undefined
    // Never delete an OPFS entry while a write or close still holds it.
    void Promise.allSettled([pending, this.closing]).then(() => temporary?.release())
  }
}
