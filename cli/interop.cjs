// Run after building both Rust binaries and the web app. All traffic stays local.
const { chromium, firefox } = require('../web/node_modules/@playwright/test')
const { once } = require('node:events')
const { spawn } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { readFile, writeFile, mkdtemp, rm } = require('node:fs/promises')
const { resolve, join } = require('node:path')
const { tmpdir } = require('node:os')
const { createInterface } = require('node:readline')
const assert = require('node:assert/strict')

const root = resolve(__dirname, '..')
const executableSuffix = process.platform === 'win32' ? '.exe' : ''
const clientPath = join(__dirname, 'target', 'debug', 'pockettransfer' + executableSuffix)
const serverPath = join(root, 'target', 'debug', 'pockettransfer-server' + executableSuffix)

async function firstLine(stream) {
  const lines = createInterface({ input: stream })
  try {
    const [line] = await Promise.race([
      once(lines, 'line', { signal: AbortSignal.timeout(10000) }),
      once(lines, 'close').then(() => {
        throw new Error('Process exited before startup')
      }),
    ])
    return line
  } finally {
    lines.close()
  }
}

async function main() {
  const engine = process.env.TEST_BROWSER === 'firefox' ? firefox : chromium
  const payload = randomBytes(2 * 1024 * 1024 + 17)
  const folder = await mkdtemp(join(tmpdir(), 'pockettransfer-'))
  const source = join(folder, 'café.bin')
  const dest = join(folder, 'dest.bin')
  const server = spawn(serverPath, [], {
    cwd: root,
    env: {
      ...process.env,
      BIND: '127.0.0.1:0',
      WEB_ROOT: 'web/dist',
      STUN_URLS: '',
      TURN_URLS: '',
      TURN_SECRET: '',
      PUBLIC_ORIGIN: '',
      TRUSTED_PROXY: '',
    },
  })
  let browser, client
  try {
    const address = (await firstLine(server.stderr)).match(/127\.0\.0\.1:\d+/)?.[0]
    assert.ok(address, 'Build the web app before starting the server')
    const origin = 'http://' + address
    function cli(...args) {
      client = spawn(clientPath, ['--server', origin, ...args], {
        stdio: ['pipe', 'pipe', 'inherit'],
        timeout: 60000,
      })
      return once(client, 'exit')
    }
    await writeFile(source, payload)
    browser = await engine.launch()
    const page = await browser.newPage({ acceptDownloads: true })
    page.setDefaultTimeout(35000)
    await page.addInitScript(() =>
      Object.defineProperty(window, 'showSaveFilePicker', { value: undefined }),
    )

    const sender = cli('send', source)
    const code = (await firstLine(client.stdout)).match(/^Code: (\d{8})$/)?.[1]
    assert.ok(code, 'CLI did not print the room code')
    await page.goto(origin + '/#' + code)
    await page.locator('#code').press('Enter')
    client.stdin.end('y\n')
    await page.locator('#accept').click()
    const download = page.waitForEvent('download')
    await page.locator('#download').click()
    assert.ok((await readFile(await (await download).path())).equals(payload))
    assert.equal((await sender)[0], 0)
    console.log(engine.name(), 'CLI -> web passed')

    await page.goto(origin)
    await page.locator('#file-input').setInputFiles(source)
    await page.locator('#invite-code').waitFor()
    const invite = (await page.locator('#invite-code').innerText()).replace(' ', '')
    const receiver = cli('receive', invite, dest)
    await page.locator('#approve').click()
    await page.locator('#receipt').waitFor()
    assert.equal((await receiver)[0], 0)
    assert.ok((await readFile(dest)).equals(payload))
    console.log(engine.name(), 'web -> CLI passed')
  } finally {
    client?.kill()
    server.kill()
    await browser?.close()
    await rm(folder, { force: true, recursive: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
