import QRCode from 'qrcode'
import type { Actions, UI, View } from './model'
import { inviteCode } from './session/protocol'
import { MAX_BLOB_SIZE } from './transfer'
import './style.css'

function element<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById(id) as T
}

const decimal = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 })
function size(bytes: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let unit = 0
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024
    unit++
  }
  return `${decimal.format(bytes)} ${units[unit]}`
}

function duration(seconds: number) {
  if (seconds < 60) return `${Math.max(1, Math.ceil(seconds))} giây`
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} phút`
  return `${decimal.format(seconds / 3600)} giờ`
}

function parseCode(text: string) {
  const value = text.trim()
  if (value.startsWith(location.origin + '/#')) return inviteCode(value.slice(value.indexOf('#')))
  const digits = value.replace(/[\s-]/g, '')
  return /^\d{8}$/.test(digits) ? digits : null
}

export function createUI(actions: Actions): UI {
  let current: View | undefined
  let countdown: number | undefined
  const picker = element<HTMLInputElement>('file-input')
  const code = element<HTMLInputElement>('code')
  const dropHint = element('drop-hint')
  const download = element<HTMLAnchorElement>('download')
  const manualCopy = element<HTMLInputElement>('manual-copy')
  const qr = element<HTMLCanvasElement>('qr')
  const meter = element<HTMLProgressElement>('meter')
  const connection = element<HTMLDetailsElement>('connection')

  function send(files: FileList) {
    if (files.length !== 1) {
      element('file-error').textContent = 'Vui lòng chọn một tệp mỗi lần.'
      return
    }
    dropHint.hidden = true
    actions.send(files[0])
  }

  element('send').onclick = () => picker.click()
  picker.onchange = () => {
    if (picker.files?.length) send(picker.files)
    picker.value = ''
  }

  // Prevent a dropped file from navigating away during an active transfer.
  document.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    dropHint.hidden = current?.screen !== 'home'
    event.dataTransfer.dropEffect = dropHint.hidden ? 'none' : 'copy'
  })
  document.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) dropHint.hidden = true
  })
  document.addEventListener('drop', (event) => {
    dropHint.hidden = true
    const data = event.dataTransfer
    if (!data?.types.includes('Files')) return
    event.preventDefault()
    if (current?.screen !== 'home') return
    if (data.items[0]?.webkitGetAsEntry?.()?.isDirectory) {
      element('file-error').textContent = 'Hãy chọn một tệp trong thư mục.'
      return
    }
    send(data.files)
  })
  document.addEventListener('paste', (event) => {
    const data = event.clipboardData
    if (!data) return
    if (current?.screen === 'home' && data.files.length) {
      event.preventDefault()
      send(data.files)
    } else if (current?.screen === 'home' || event.target === code) {
      const value = parseCode(data.getData('text/plain'))
      if (value) {
        event.preventDefault()
        render({ screen: 'join', code: value })
      }
    }
  })

  function codeError(message = '') {
    element('code-error').textContent = message
    if (message) {
      code.setAttribute('aria-invalid', 'true')
      code.focus()
      code.select()
    } else code.removeAttribute('aria-invalid')
  }

  element('enter').onclick = () => render({ screen: 'join' })
  element('back').onclick = () => render({ screen: 'home' })
  code.oninput = () => codeError()
  code.form!.onsubmit = (event) => {
    event.preventDefault()
    const value = parseCode(code.value)
    if (!value) {
      codeError('Mã nhận cần có đúng 8 chữ số.')
      return
    }
    actions.join(value)
  }
  code.onkeydown = (event) => {
    if (event.key === 'Escape') render({ screen: 'home' })
  }

  async function copy(kind: 'code' | 'url') {
    const invite = current
    if (invite?.screen !== 'invite') return
    const value = invite[kind]
    manualCopy.hidden = true
    try {
      await navigator.clipboard.writeText(value)
      if (current === invite) {
        element('copy-result').textContent =
          kind === 'code' ? 'Đã sao chép mã.' : 'Đã sao chép liên kết.'
      }
    } catch {
      if (current !== invite) return
      element('copy-result').textContent = 'Hãy sao chép phần đã chọn.'
      manualCopy.value = value
      manualCopy.hidden = false
      manualCopy.focus()
      manualCopy.select()
    }
  }

  element('copy-link').onclick = () => copy('url')
  element('copy-code').onclick = () => copy('code')
  element('approve').onclick = () => actions.approve()
  element('accept').onclick = () => actions.accept()
  element('retry').onclick = () => actions.retry()
  document.querySelectorAll<HTMLButtonElement>('[data-reject]').forEach((button) => {
    button.onclick = () => actions.reject()
  })
  document.querySelectorAll<HTMLButtonElement>('[data-cancel]').forEach((button) => {
    button.onclick = () => actions.cancel()
  })

  function invite(view: Extract<View, { screen: 'invite' }>) {
    element('invite-code').textContent = view.code.slice(0, 4) + ' ' + view.code.slice(4)
    const isLocal = ['localhost', '127.0.0.1', '[::1]', '0.0.0.0'].includes(location.hostname)
    element('invite-hint').textContent = isLocal
      ? 'Liên kết và mã QR chỉ dùng được trên máy này. Để nhận trên máy khác, hãy mở Tới Tay bằng địa chỉ mạng rồi nhập mã.'
      : 'Trên thiết bị nhận, quét mã QR hoặc nhập mã trên.'
    qr.hidden = false
    QRCode.toCanvas(qr, view.url, { scale: 10 }, (error) => {
      // qrcode sets the canvas display dimensions inline. Keep our responsive size.
      qr.removeAttribute('style')
      if (error) {
        qr.hidden = true
        element('invite-hint').textContent = 'Trên thiết bị nhận, nhập mã trên hoặc mở liên kết.'
      }
    })

    function tick() {
      const secs = Math.max(0, Math.ceil((view.expiresAt - Date.now()) / 1000))
      element('countdown').textContent =
        `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`
    }
    tick()
    countdown = window.setInterval(tick, 1000)
  }

  function progress(bytes: number, total: number) {
    const percent = total > 0 ? Math.min(100, Math.floor((bytes / total) * 100)) : 0
    meter.value = percent
    element('percent').textContent = percent + '%'
  }

  function transfer(view: Extract<View, { screen: 'transfer' }>) {
    progress(view.bytes, view.file.size)
    const stats = [size(view.bytes) + ' / ' + size(view.file.size)]
    if (view.speed > 0 && view.file.size > view.bytes) {
      stats.push(
        size(view.speed) + '/s',
        'còn khoảng ' + duration((view.file.size - view.bytes) / view.speed),
      )
    }
    element('stats').textContent = stats.join(' · ')
    element('route').textContent = {
      direct: 'Trực tiếp',
      relay: 'Qua máy chuyển tiếp',
      unknown: 'Đang xác định đường truyền',
    }[view.route]
  }

  function footer(status: string, note = 'Giữ cả hai tab mở đến khi nhận đủ tệp.') {
    element('status').textContent = status
    element('note').textContent = note
  }

  function render(view: View) {
    const previous = current
    current = view
    if (view.screen === 'transfer' && previous?.screen === 'transfer') {
      transfer(view)
      return
    }
    if (previous?.screen === 'invite') {
      clearInterval(countdown)
      manualCopy.value = ''
      manualCopy.hidden = true
      element('copy-result').textContent = ''
      element('invite-code').textContent = ''
      qr.width = 0
    }
    if (previous?.screen === 'complete') {
      download.removeAttribute('href')
      download.download = ''
    }
    if (previous?.screen === 'join') code.value = ''
    if (previous?.screen === 'offer') element('offer-name').textContent = ''

    const file = 'file' in view && view.screen !== 'offer' ? view.file : undefined
    element('file').hidden = !file
    element('filename').textContent = file?.name ?? ''
    element('filesize').textContent = file ? size(file.size) : ''
    dropHint.hidden = true
    const stage = element('stage')
    const stats = element('stats')
    meter.hidden = view.screen === 'busy' || (view.screen === 'reconnecting' && !view.file)
    element('percent').hidden = meter.hidden
    connection.hidden = view.screen !== 'transfer'
    let panel: string = view.screen

    switch (view.screen) {
      case 'home':
        element('file-error').textContent = ''
        connection.open = false
        footer(
          'Không cần tài khoản',
          matchMedia('(pointer: fine)').matches
            ? 'Kéo và thả tệp vào trang để gửi'
            : 'Một tệp mỗi lượt',
        )
        break
      case 'join':
        code.value = view.code ?? ''
        footer('Nhận tệp', 'Chỉ dùng mã từ người bạn tin cậy.')
        break
      case 'invite':
        invite(view)
        footer('Đang chờ người nhận', 'Chỉ chia sẻ mã với người nhận.')
        break
      case 'request':
        element('receiver').textContent = view.name
        footer('Yêu cầu nhận tệp', 'Tên thiết bị do bên nhận cung cấp.')
        break
      case 'offer': {
        const info = {
          disk: 'Chọn nơi lưu khi bấm nhận tệp.',
          blob: 'Bạn có thể lưu tệp sau khi nhận đủ.',
          temporary: 'Trình duyệt sẽ giữ một bản tạm trên máy này. Hãy lưu tệp trước khi bấm Xong.',
          unsupported: `Trình duyệt này chỉ nhận được tệp tối đa ${size(MAX_BLOB_SIZE)}. Hãy thử trên máy tính có hỗ trợ lưu trực tiếp.`,
        }
        element('sender').textContent = view.name
        element('offer-name').textContent = view.file.name
        element('offer-info').textContent = size(view.file.size) + ' · ' + info[view.mode]
        element('accept').hidden = view.mode === 'unsupported'
        footer('Yêu cầu gửi tệp', 'Chỉ nhận tệp từ người bạn tin cậy.')
        break
      }
      case 'busy':
        panel = 'progress'
        stage.textContent = view.message
        stats.textContent = ''
        footer('Phiên chia sẻ')
        break
      case 'transfer':
        panel = 'progress'
        stage.textContent = view.role === 'sender' ? 'Đang gửi' : 'Đang nhận'
        element('peer').textContent = view.name
        transfer(view)
        footer('Đã kết nối')
        break
      case 'reconnecting':
        panel = 'progress'
        stage.textContent = 'Mất kết nối'
        if (view.file) progress(view.bytes, view.file.size)
        stats.textContent = view.file
          ? `Đã nhận ${size(view.bytes)}. Đang thử kết nối lại.`
          : 'Đang thử kết nối lại.'
        footer('Đang thử lại')
        break
      case 'verifying':
        panel = 'progress'
        stage.textContent = 'Đang kiểm tra'
        progress(1, 1)
        stats.textContent = 'Đang đối chiếu nội dung tệp ở hai thiết bị.'
        footer('Chờ xác nhận')
        break
      case 'complete': {
        const sender = view.role === 'sender'
        element('receipt').textContent = sender
          ? 'Bên kia đã nhận đủ'
          : view.saved
            ? 'Đã lưu'
            : 'Đã nhận đủ'
        element('result').textContent = sender
          ? 'Thiết bị nhận đã kiểm tra tệp. Bạn có thể đóng tab.'
          : view.saved
            ? 'Tệp đã được lưu ở nơi bạn chọn.'
            : 'Hãy bấm Lưu tệp và đợi tải xong trước khi đóng tab hoặc bấm Xong.'
        download.hidden = !view.url
        if (view.url) {
          download.href = view.url
          download.download = view.file.name
        }
        element('finish').classList.toggle('primary', !view.url)
        footer('Đã kiểm tra tệp', 'Phiên chia sẻ đã kết thúc.')
        break
      }
      case 'error':
        element('reason').textContent = view.message
        footer('Phiên đã dừng', 'Bạn có thể bắt đầu lại.')
        break
    }

    document.querySelectorAll<HTMLElement>('main > section').forEach((section) => {
      section.hidden = section.id !== panel
    })
    if (view.screen === 'join') {
      code.focus()
      codeError(view.error)
    } else if (previous && previous.screen !== view.screen) {
      const heading = element(panel).querySelector('h1')!
      heading.tabIndex = -1
      heading.focus()
    }
  }

  return { render }
}
