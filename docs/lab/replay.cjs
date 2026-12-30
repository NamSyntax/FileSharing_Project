// See docs/design.md for running this against the original 2023 checkout.
// Requires Playwright and its Chromium build, plus the original npm dependencies.
const assert = require('node:assert/strict')
const { fork } = require('node:child_process')
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')

const SIZE = 4 * 1024 * 1024
const ORDER = [
  ['legacy', 'batched', 'webrtc'],
  ['batched', 'webrtc', 'legacy'],
  ['webrtc', 'legacy', 'batched'],
]

function startRelay() {
  // Only run the original server from a87597a. Change the listener in memory.
  const filename = resolve('server.js')
  const source = readFileSync(filename, 'utf8')
  const hash = createHash('sha256').update(source.replaceAll('\r\n', '\n')).digest('hex')
  const listen = 'server.listen(5000);'
  if (hash !== '998021d5a2e9a798f48fc746aaebb5c864cc2e9a8cf0a4b2bc5d11fd0271b0c4' ||
      !source.endsWith(listen)) {
    throw new Error('Unexpected server.js. Run from the original checkout at a87597a.')
  }
  const local = "server.listen(0, '127.0.0.1', () => process.send(server.address().port));"
  const runServer = new Function('require', '__dirname', source.slice(0, -listen.length) + local)
  process.on('disconnect', () => process.exit())
  runServer(createRequire(filename), process.cwd())
}

function withTimeout(work, ms, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} exceeded ${ms} ms`)), ms)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

async function connectLegacy(sender, receiver) {
  await sender.waitForTimeout(300)
  await sender.click('#sender-start-con-btn')
  // The original relay does not acknowledge room creation. Exclude this delay.
  await sender.waitForTimeout(450)
  await receiver.fill('#join-id', await sender.innerText('#join-id span'))
  await receiver.click('#receiver-start-con-btn')
  await sender.waitForSelector('.fs-screen.active')
}

async function connectBatched(sender, receiver) {
  for (const page of [sender, receiver]) {
    await page.addScriptTag({ url: '/socket.io/socket.io.js' })
    await page.evaluate(() => new Promise((resolve, reject) => {
      const socket = window.sock = io({ forceNew: true })
      socket.once('connect', resolve)
      socket.once('connect_error', reject)
    }))
  }
  await sender.evaluate(() => {
    sock.on('init', uid => { window.destination = uid })
    sock.emit('sender-join', { uid: 'source' })
  })
  await sender.waitForTimeout(450)
  await receiver.evaluate(() => {
    const parts = []
    const progress = document.createElement('span')
    document.body.appendChild(progress)
    let received = 0
    let goal = 0
    const next = () => sock.emit('fs-start', { uid: 'source' })
    sock.on('fs-meta', meta => {
      goal = meta.total_buffer_size
      next()
    })
    sock.on('fs-share', buffer => {
      parts.push(buffer)
      received += buffer.byteLength
      progress.innerText = (100 * received / goal).toFixed(2) + '%'
      if (received === goal) window.download(new Blob(parts))
      else if (parts.length % 16 === 0) next()
    })
    sock.emit('receiver-join', { uid: 'dest', sender_uid: 'source' })
  })
  await sender.waitForFunction(() => window.destination === 'dest')
}

async function connectWebRTC(sender, receiver) {
  for (const page of [sender, receiver]) {
    await page.evaluate(() => {
      const pc = window.pc = new RTCPeerConnection({ iceServers: [] })
      window.describe = async remote => {
        if (remote) await pc.setRemoteDescription(remote)
        await pc.setLocalDescription()
        if (pc.iceGatheringState !== 'complete') {
          await new Promise(resolve => {
            pc.onicegatheringstatechange = () => {
              if (pc.iceGatheringState === 'complete') resolve()
            }
          })
        }
        return pc.localDescription.toJSON()
      }
    })
  }
  await receiver.evaluate(() => {
    pc.ondatachannel = event => {
      const channel = window.ch = event.channel
      channel.binaryType = 'arraybuffer'
      const parts = []
      let received = 0
      let goal = 0
      const progress = document.createElement('span')
      document.body.appendChild(progress)
      channel.onmessage = ({ data }) => {
        if (typeof data === 'string') {
          goal = Number(data)
          return
        }
        parts.push(data)
        received += data.byteLength
        progress.innerText = (100 * received / goal).toFixed(2) + '%'
        if (received === goal) window.download(new Blob(parts))
      }
    }
  })
  // Playwright exchanges the descriptions directly; there is no signaling service.
  const offer = await sender.evaluate(() => {
    window.ch = pc.createDataChannel('file', { ordered: true })
    ch.bufferedAmountLowThreshold = 256 * 1024
    return describe()
  })
  const answer = await receiver.evaluate(offer => describe(offer), offer)
  await sender.evaluate(answer => pc.setRemoteDescription(answer), answer)
  for (const page of [sender, receiver]) {
    await page.waitForFunction(() => window.ch?.readyState === 'open', null, { timeout: 6000 })
  }
}

// Runs inside the sender tab. Prepare the same File before starting each timer.
async function sendFile({ mode, size }) {
  const data = new Uint8Array(size)
  for (let i = 0; i < size; i++) data[i] = (i + Math.floor(i / 4096)) % 251
  const file = new File([data], 'sample.bin')
  const input = document.querySelector('#file-input')
  const transfer = new DataTransfer()
  transfer.items.add(file)
  input.files = transfer.files
  const progress = document.createElement('span')
  document.body.appendChild(progress)

  const start = performance.timeOrigin + performance.now()
  if (mode === 'legacy') {
    input.dispatchEvent(new Event('change'))
  } else if (mode === 'batched') {
    let offset = 0
    sock.on('fs-share', async () => {
      for (let j = 0; j < 16 && offset < size; j++) {
        const frame = await file.slice(offset, offset + 16384).arrayBuffer()
        sock.emit('file-raw', { uid: destination, buffer: frame })
        offset += frame.byteLength
        progress.innerText = (100 * offset / size).toFixed(2) + '%'
      }
    })
    sock.emit('file-meta', {
      uid: destination, metadata: { total_buffer_size: size, filename: file.name },
    })
  } else {
    ch.send(String(size))
    const frame = Math.min(16384, pc.sctp.maxMessageSize)
    for (let i = 0; i < size; i += frame) {
      if (ch.bufferedAmount >= 1024 * 1024) {
        await new Promise(resolve => ch.addEventListener('bufferedamountlow', resolve, { once: true }))
      }
      const buffer = await file.slice(i, i + frame).arrayBuffer()
      ch.send(buffer)
      progress.innerText = (100 * (i + buffer.byteLength) / size).toFixed(2) + '%'
    }
  }
  return start
}

async function measure(context, base, mode, expected) {
  const [sender, receiver] = await Promise.all([context.newPage(), context.newPage()])
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin === base) return route.continue()
    if (url.hostname === 'cdnjs.cloudflare.com') {
      return route.fulfill({ contentType: 'text/javascript', body: '' })
    }
    return route.abort()
  })
  await Promise.all([sender.goto(base + '/'), receiver.goto(base + '/receiver.html')])
  await receiver.evaluate(() => {
    window.download = blob => {
      window.finished = performance.timeOrigin + performance.now()
      window.got = blob
    }
  })
  const connect = { legacy: connectLegacy, batched: connectBatched, webrtc: connectWebRTC }
  await connect[mode](sender, receiver)
  const start = await sender.evaluate(sendFile, { mode, size: SIZE })
  await receiver.waitForFunction(() => window.got, null, { timeout: 30000 })
  // Hashing and saving to disk are outside the timed interval. No file is saved.
  const [end, hash] = await receiver.evaluate(async () => {
    const digest = await crypto.subtle.digest('SHA-256', await window.got.arrayBuffer())
    return [window.finished, Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')]
  })
  assert.equal(hash, expected, mode + ': SHA-256 mismatch')
  return Math.round((end - start) * 10) / 10
}

async function main() {
  const { chromium } = require('playwright')
  const bytes = Buffer.alloc(SIZE)
  for (let i = 0; i < SIZE; i++) bytes[i] = (i + Math.floor(i / 4096)) % 251
  const expected = createHash('sha256').update(bytes).digest('hex')
  const relay = fork(__filename, ['--relay'])
  let browser
  try {
    const port = await withTimeout(new Promise((resolve, reject) => {
      relay.once('message', resolve)
      relay.once('error', reject)
      relay.once('exit', code => reject(new Error('Relay exited with code ' + code)))
    }), 10000, 'Relay startup')
    const base = 'http://127.0.0.1:' + port
    browser = await chromium.launch({ timeout: 30000 })
    console.log('Browser', browser.version(), 'size', SIZE, 'hash', expected)
    const results = { legacy: [], webrtc: [], batched: [] }
    for (let i = 0; i < 6; i++) {
      for (const mode of ORDER[i % ORDER.length]) {
        const label = (i || 'warmup') + ' ' + mode
        const context = await browser.newContext()
        context.setDefaultTimeout(10000)
        try {
          const ms = await withTimeout(measure(context, base, mode, expected), 60000, label)
          if (i > 0) results[mode].push(ms)
          console.log(label, ms)
        } catch (error) {
          throw new Error(label + ' failed', { cause: error })
        } finally {
          await context.close()
        }
      }
    }
    console.log(results)
    for (const [mode, times] of Object.entries(results)) {
      const sorted = [...times].sort((a, b) => a - b)
      console.log(mode, "median (ms)", sorted[Math.floor(sorted.length / 2)])
    }
  } finally {
    relay.kill()
    await browser?.close()
  }
}

if (process.argv[2] === '--relay' && process.send) startRelay()
else main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
