import { check, type FileInfo } from './protocol'

export type Result = { saved: boolean; url?: string }
export type Mode = 'disk' | 'blob' | 'unsupported'
export const MAX_BLOB_SIZE = 32 * 1024 * 1024

type Picker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>
const browser = globalThis as typeof globalThis & { showSaveFilePicker?: Picker }

export function modeFor(file: FileInfo): Mode {
  if (typeof browser.showSaveFilePicker === 'function' && browser.isSecureContext !== false)
    return 'disk'
  return file.size <= MAX_BLOB_SIZE ? 'blob' : 'unsupported'
}

// Disk writes stay in a temporary file until the hash matches and close resolves.
// Browsers without a picker get a bounded Blob and an explicit download link.
export class Output {
  private stream?: FileSystemWritableFileStream
  private parts: ArrayBuffer[] = []

  static async open(file: FileInfo) {
    const output = new Output()
    const mode = modeFor(file)
    check(mode !== 'unsupported', 'Trình duyệt này chỉ nhận được tệp tối đa 32 MiB.')
    if (mode === 'disk') {
      const handle = await browser.showSaveFilePicker!({ suggestedName: file.name })
      output.stream = await handle.createWritable()
    }
    return output
  }

  async write(data: ArrayBuffer) {
    if (this.stream) await this.stream.write(data)
    else this.parts.push(data)
  }

  async finish(): Promise<Result> {
    if (this.stream) {
      await this.stream.close()
      this.stream = undefined
      return { saved: true }
    }
    const url = URL.createObjectURL(new Blob(this.parts, { type: 'application/octet-stream' }))
    this.parts = []
    return { saved: false, url }
  }

  abort() {
    this.parts = []
    void this.stream?.abort().catch(() => {})
    this.stream = undefined
  }
}
