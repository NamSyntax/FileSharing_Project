import { expect, test } from '@playwright/test'
import { open } from 'node:fs/promises'

test.skip(process.env.LARGE_FILE_TEST !== '1', 'Optional 1 GiB stream test')

test('streams 1 GiB into a browser file without a full-size Blob', async ({
  page,
  context,
}, info) => {
  test.setTimeout(1_200_000)
  const size = 1024 ** 3
  const path = info.outputPath('large.dat')
  const handle = await open(path, 'w')
  await handle.truncate(size)
  await handle.write(Buffer.from('end'), 0, 3, size - 3)
  await handle.close()
  const receiver = await context.newPage()
  await receiver.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', {
      value: async () => {
        const root = await navigator.storage.getDirectory()
        return root.getFileHandle('large-output.dat', { create: true })
      },
    })
  })
  await page.goto('/')
  await page.locator('#file-input').setInputFiles(path)
  await expect(page.locator('#invite-code')).toHaveText(/^\d{4} \d{4}$/)
  const code = (await page.locator('#invite-code').innerText()).replace(' ', '')
  await receiver.goto('/#' + code)
  await receiver.locator('#code').press('Enter')
  await page.locator('#approve').click()
  await receiver.locator('#accept').click()
  const start = Date.now()
  const timer = setInterval(async () => {
    const status = await receiver
      .locator('#stats')
      .textContent()
      .catch(() => null)
    if (status) console.log(status)
  }, 15000)
  try {
    await expect(page.locator('#receipt')).toHaveText('Delivery confirmed', { timeout: 1_150_000 })
    await expect(receiver.locator('#receipt')).toHaveText('File saved')
    const saved = await receiver.evaluate(async () => {
      const root = await navigator.storage.getDirectory()
      const handle = await root.getFileHandle('large-output.dat')
      const file = await handle.getFile()
      const suffix = await file.slice(-3).text()
      await root.removeEntry('large-output.dat')
      return { size: file.size, suffix }
    })
    expect(saved).toEqual({ size, suffix: 'end' })
    console.log('1 GiB verified in', (Date.now() - start) / 1000, 's')
  } finally {
    clearInterval(timer)
  }
})
