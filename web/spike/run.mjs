// 使い方: node run.mjs <URL> <fixture.md> <screenshot.png>
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
const require = createRequire('/home/dmiyakawa/work-misc/browser-check/')
const { chromium } = require('playwright')

const [url, fixturePath, shotPath] = process.argv.slice(2)
const fixture = readFileSync(fixturePath, 'utf8')

const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] })
const page = await browser.newPage({ viewport: { width: 1000, height: 1400 } })
const errors = []
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`))
await page.goto(url)
await page.waitForFunction(() => window.spike)

// 1) 往復: 1回目と、1回目の出力をもう一度通した2回目
const once = await page.evaluate((md) => window.spike.roundtrip(md), fixture)
const twice = await page.evaluate((md) => window.spike.roundtrip(md), once)
console.log('=== 1回目の出力 ===\n' + once)
console.log('=== 2回目が1回目と一致:', once === twice)

// 2) 画像の貼り付け: 文中にカーソルを置き、画像ファイルを含む paste を送る
await page.evaluate((md) => window.spike.load(md), '前の段落\n\n後の段落\n')
const p = page.locator('.ProseMirror p').first()
await p.click()
await page.keyboard.press('End')
await page.evaluate(async () => {
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
  const dt = new DataTransfer()
  dt.items.add(new File([png], 'pasted.png', { type: 'image/png' }))
  const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
  document.querySelector('.ProseMirror').dispatchEvent(ev)
})
await page.waitForTimeout(1000)
console.log('=== 貼り付け後 ===\n' + (await page.evaluate(() => window.spike.current())))
console.log('uploaded:', await page.evaluate(() => window.spike.uploaded))

// 3) Mermaid の表示
await page.evaluate((md) => window.spike.load(md), fixture)
await page.waitForTimeout(4000)
console.log('mermaid svg 数:', await page.locator('.ProseMirror svg[id^="m"]').count())
await page.screenshot({ path: shotPath, fullPage: true })

console.log('=== errors ===\n' + errors.join('\n'))
await browser.close()
