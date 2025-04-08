import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

test.skip(process.env.TURN_TEST !== '1', 'Run scripts/test-turn.sh with the local coturn container')

async function selectedPair(page: Page) {
  return page.evaluate(async () => {
    const peer = (window as Window & { testPeer?: RTCPeerConnection }).testPeer
    if (!peer) return null
    const stats = await peer.getStats()
    for (const stat of stats.values()) {
      if (stat.type !== 'transport' || !stat.selectedCandidatePairId) continue
      const pair = stats.get(stat.selectedCandidatePairId)
      if (pair?.state !== 'succeeded') continue
      return [
        stats.get(pair.localCandidateId)?.candidateType,
        stats.get(pair.remoteCandidateId)?.candidateType,
      ]
    }
    return null
  })
}

test('TURN relay delivers a verified file through real coturn allocations', async ({
  context,
  page: sender,
  baseURL,
}) => {
  expect(baseURL).toBe('http://127.0.0.1:5319')
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort(),
  )
  await context.addInitScript(() => {
    // Keep production builds unchanged. Both tabs use the credentials issued
    // by the Rust server; reject any ICE server outside the local test.
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(config: RTCConfiguration = {}) {
        const servers = config.iceServers ?? []
        const urls = servers[0]?.urls
        const addresses = typeof urls === 'string' ? [urls] : urls
        if (
          servers.length !== 1 ||
          addresses?.length !== 1 ||
          addresses[0] !== 'turn:127.0.0.1:34789?transport=udp' ||
          !servers[0].username ||
          !servers[0].credential
        )
          throw new Error('Expected authenticated localhost TURN')
        super({ ...config, iceTransportPolicy: 'relay' })
        Object.assign(window, { testPeer: this })
      }
    }
    // Exercise the real download flow without opening a native save dialog.
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined })
  })

  const payload = Buffer.alloc(256 * 1024 + 37)
  for (let i = 0; i < payload.length; i++) payload[i] = (i + Math.floor(i / 4096)) % 251
  await sender.goto('/')
  await sender.locator('#file-input').setInputFiles({
    name: 'relay.bin',
    mimeType: 'application/octet-stream',
    buffer: payload,
  })
  const code = sender.locator('#invite-code')
  await expect(code).toHaveText(/^\d{4} \d{4}$/)
  const receiver = await context.newPage()
  await receiver.goto('/#' + (await code.innerText()).replace(' ', ''))
  await receiver.locator('#code').press('Enter')
  await sender.locator('#approve').click()
  await expect(receiver.locator('#accept')).toBeVisible({ timeout: 25_000 })

  // Check selected candidate pairs, independently of the policy or UI label.
  for (const page of [sender, receiver]) {
    await expect.poll(() => selectedPair(page)).toEqual(['relay', 'relay'])
  }
  await receiver.locator('#accept').click()
  await expect(sender.locator('#receipt')).toHaveText('Bên kia đã nhận đủ')
  await expect(receiver.locator('#route')).toHaveText('Qua máy chuyển tiếp')
  const [download] = await Promise.all([
    receiver.waitForEvent('download'),
    receiver.locator('#download').click(),
  ])
  const bytes = await readFile(await download.path())
  expect(bytes.equals(payload)).toBe(true)
  console.log(
    'route=relay',
    bytes.length,
    'bytes',
    createHash('sha256').update(bytes).digest('hex'),
  )
})
