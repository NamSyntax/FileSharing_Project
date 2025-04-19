import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'

async function invite(sender: Page, bytes: Buffer, name = 'đà-lạt.bin') {
  await sender.goto('/')
  await sender.locator('#file-input').setInputFiles({
    name,
    buffer: bytes,
    mimeType: 'application/octet-stream',
  })
  const code = sender.locator('#invite-code')
  await expect(code).toHaveText(/^\d{4} \d{4}$/)
  return (await code.innerText()).replace(' ', '')
}

async function join(receiver: Page, code: string) {
  await receiver.goto('/#' + code)
  await expect(receiver.locator('#code')).toHaveValue(code)
  expect(new URL(receiver.url()).hash).toBe('')
  await receiver.getByRole('button', { name: 'Connect' }).click()
}

async function pair(sender: Page, receiver: Page, data: Buffer) {
  const code = await invite(sender, data)
  await join(receiver, code)
  await sender.locator('#approve').click()
  await expect(receiver.locator('#offer-name')).toHaveText('đà-lạt.bin')
  await expect(receiver.locator('#download')).toBeHidden()
}

async function download(receiver: Page) {
  const next = receiver.waitForEvent('download')
  await receiver.locator('#download').click()
  const file = await next
  expect(file.suggestedFilename()).toBe('đà-lạt.bin')
  return readFile(await file.path())
}

function useBlob(receiver: Page) {
  return receiver.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true })
  })
}

test('keeps pairing accessible on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page).toHaveTitle(/PocketTransfer/)
  await expect(page.getByRole('heading', { name: 'Share a file.' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Send file' })).toBeInViewport()
  const enter = page.getByRole('button', { name: 'Enter code' })
  await expect(enter).toBeInViewport()
  await enter.click()
  const input = page.getByRole('textbox', { name: 'Enter code' })
  await expect(input).toBeFocused()
  await input.fill('0123')
  await input.press('Enter')
  await expect(input).toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByRole('alert')).toHaveText('Enter all 8 digits.')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await input.press('Escape')
  await expect(enter).toBeVisible()
})

for (const length of [0, 16385]) {
  test(
    'transfers ' + length + ' bytes with explicit acceptance and a verified receipt',
    async ({ page, context }) => {
      const receiver = await context.newPage()
      await useBlob(receiver)
      const data = randomBytes(length)
      await pair(page, receiver, data)
      await receiver.locator('#accept').click()
      await expect(page.locator('#receipt')).toHaveText('Delivery confirmed')
      await page.locator('#finish').click()
      await expect(receiver.locator('#receipt')).toHaveText('File received')
      expect((await download(receiver)).equals(data)).toBe(true)
      await receiver.locator('#finish').click()
      await expect(receiver.locator('#download')).not.toHaveAttribute('href', /.+/)
    },
  )
}

test('preserves the verified prefix across a dropped signaling socket', async ({
  page,
  context,
}) => {
  const receiver = await context.newPage()
  await useBlob(receiver)
  await receiver.addInitScript(() => {
    const offsets: number[] = []
    Object.assign(window, { offsets })
    let socket: WebSocket
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        socket = this
      }
    }
    const send = RTCDataChannel.prototype.send
    RTCDataChannel.prototype.send = function (this: RTCDataChannel, data: string) {
      Reflect.apply(send, this, [data])
      if (typeof data !== 'string') return
      const msg = JSON.parse(data)
      if (msg.kind === 'ready') offsets.push(msg.offset)
      if (msg.kind === 'ack' && offsets.length === 1 && msg.offset >= 512 * 1024) socket.close()
    } as typeof send
  })
  const payload = randomBytes(3 * 1024 * 1024 + 99)
  await pair(page, receiver, payload)
  await receiver.locator('#accept').click()
  await expect(page.locator('#receipt')).toHaveText('Delivery confirmed', { timeout: 40_000 })
  const offsets = await receiver.evaluate(() => Reflect.get(window, 'offsets') as number[])
  expect(offsets[0]).toBe(0)
  expect(offsets[1]).toBeGreaterThanOrEqual(512 * 1024)
  expect((await download(receiver)).equals(payload)).toBe(true)
})

test('uses a real file stream and closes the output before reporting saved', async ({
  page,
  context,
}) => {
  const receiver = await context.newPage()
  await receiver.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', {
      value: async () => {
        const root = await navigator.storage.getDirectory()
        return root.getFileHandle('output.bin', { create: true })
      },
    })
  })
  const payload = randomBytes(270001)
  await pair(page, receiver, payload)
  await receiver.locator('#accept').click()
  await expect(page.locator('#receipt')).toHaveText('Delivery confirmed')
  await expect(receiver.locator('#receipt')).toHaveText('File saved')
  await expect(receiver.locator('#download')).toBeHidden()
  const saved = await receiver.evaluate(async () => {
    const dir = await navigator.storage.getDirectory()
    const handle = await dir.getFileHandle('output.bin')
    return Array.from(new Uint8Array(await (await handle.getFile()).arrayBuffer()))
  })
  expect(Buffer.from(saved).equals(payload)).toBe(true)
})

test('rejects invalid codes and protects a pending receiver', async ({ page, context }) => {
  await page.goto('/')
  await page.locator('#enter').click()
  await page.locator('#code').fill('0000 0000')
  await page.locator('#code').press('Enter')
  await expect(page.locator('#code-error')).toContainText(
    'This code is invalid or has expired. Check the code on the sending device.',
  )
  const sender = await context.newPage()
  const code = await invite(sender, randomBytes(55))
  await page.locator('#code').fill(code)
  await page.locator('#code').press('Enter')
  await expect(sender.locator('#request')).toBeVisible()
  const third = await context.newPage()
  await join(third, code)
  await expect(third.locator('#code-error')).toContainText(
    'This code is invalid or has expired. Check the code on the sending device.',
  )
  await sender.locator('#request [data-reject]').click()
  await expect(page.locator('#reason')).toContainText('The other device declined the request.')
  await expect(sender.locator('#home')).toBeVisible()
})

test('finishing on the receiver does not drop a delayed receipt', async ({ page, context }) => {
  const receiver = await context.newPage()
  await useBlob(receiver)
  await receiver.addInitScript(() => {
    const send = RTCDataChannel.prototype.send
    RTCDataChannel.prototype.send = function (this: RTCDataChannel, data: string) {
      if (typeof data === 'string' && JSON.parse(data).kind === 'complete') {
        setTimeout(() => Reflect.apply(send, this, [data]), 700)
      } else Reflect.apply(send, this, [data])
    } as typeof send
  })
  await pair(page, receiver, randomBytes(4097))
  await receiver.locator('#accept').click()
  await receiver.locator('#finish').click()
  await expect(receiver.locator('#home')).toBeVisible()
  await expect(page.locator('#receipt')).toHaveText('Delivery confirmed')
})

test('both peers resume from the same negotiation after losing their sockets', async ({
  page,
  context,
}) => {
  const receiver = await context.newPage()
  await useBlob(receiver)
  await context.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        Object.assign(window, { dropSession: () => this.close() })
      }
    }
  })
  const data = randomBytes(131073)
  await pair(page, receiver, data)
  await Promise.all(
    [page, receiver].map((peer) => peer.evaluate(() => Reflect.get(window, 'dropSession')())),
  )
  await expect(receiver.locator('#accept')).toBeHidden()
  await receiver.locator('#accept').click()
  await expect(page.locator('#receipt')).toHaveText('Delivery confirmed')
  expect((await download(receiver)).equals(data)).toBe(true)
})

test('a large download survives cleanup in other tabs and is removed after Done', async ({
  page,
  context,
}, info) => {
  test.setTimeout(120_000)
  const { writeFile } = await import('node:fs/promises')
  const payload = randomBytes(32 * 1024 * 1024 + 13)
  const path = info.outputPath('đà-lạt.bin')
  await writeFile(path, payload)
  const receiver = await context.newPage()
  await useBlob(receiver)
  await page.goto('/')
  await page.locator('#file-input').setInputFiles(path)
  const code = page.locator('#invite-code')
  await expect(code).toHaveText(/^\d{4} \d{4}$/)
  await join(receiver, (await code.innerText()).replace(' ', ''))
  await page.locator('#approve').click()
  await expect(receiver.locator('#offer-info')).toContainText('temporary copy')
  await receiver.locator('#accept').click()
  await expect(page.locator('#receipt')).toHaveText('Delivery confirmed', { timeout: 90_000 })
  const count = () =>
    receiver.evaluate(async () => {
      const root = await navigator.storage.getDirectory()
      const dir = await root.getDirectoryHandle('pockettransfer-receive-v1')
      let n = 0
      for await (const file of dir.values()) if (file.kind === 'file') n++
      return n
    })
  await page.reload()
  expect(await count()).toBe(1)
  expect((await download(receiver)).equals(payload)).toBe(true)
  await receiver.locator('#finish').click()
  await expect.poll(count).toBe(0)
})
