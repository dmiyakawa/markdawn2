// 画面の通し確認。ビルドして scripts/stage.sh でまとめたディレクトリを php -S で配信し、
// ヘッドレス Chromium で操作する。
//
// 使い方: node tests/e2e/app.e2e.mjs <stage ディレクトリ> <スクリーンショットの出力先ディレクトリ>
// Playwright は ~/work-misc/browser-check に入っているものを使う(このリポジトリには入れない)。
// 別の場所のものを使うときは、node_modules を含むディレクトリを PLAYWRIGHT_DIR で渡す。
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const require = createRequire(join(process.env.PLAYWRIGHT_DIR ?? join(process.env.HOME, 'work-misc/browser-check'), '/'))
const { chromium } = require('playwright')

const [stageDir, shotDir] = process.argv.slice(2)
if (!stageDir || !shotDir) {
  console.error('usage: node tests/e2e/app.e2e.mjs <stage> <shots>')
  process.exit(2)
}

const dataDir = mkdtempSync(join(tmpdir(), 'markdawn2-e2e-'))
const port = 8790 + Math.floor(Math.random() * 100)
const router = new URL('../../scripts/dev-router.php', import.meta.url).pathname
const php = spawn('php', ['-d', 'upload_max_filesize=21M', '-d', 'post_max_size=22M', '-S', `127.0.0.1:${port}`, '-t', stageDir, router], {
  env: { ...process.env, MARKDAWN2_DATA_DIR: dataDir, MARKDAWN2_DEV_USER: 'e2e@example.com', PHP_CLI_SERVER_WORKERS: '4' },
  stdio: 'ignore',
})
const base = `http://127.0.0.1:${port}/`
// 8x8 の赤い PNG と、1x1 の GIF
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Hm8OYnAAAAAElFTkSuQmCC'
// 1x1 の WebP
const WEBP_B64 = 'UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=='
const GIF_B64 = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
const apiGet = async (path) => (await fetch(`${base}api.php/${path}`)).json()

/** サーバ上の本文が pattern に合うまで待つ(画面の「保存済み」は入力前から出ているので当てにしない) */
async function waitForSavedBody(id, pattern, timeoutMs = 10000) {
  const until = Date.now() + timeoutMs
  let body = ''
  while (Date.now() < until) {
    body = (await apiGet(`pages/${id}`)).body
    if (pattern.test(body)) return body
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`本文が ${pattern} になりません: ${JSON.stringify(body)}`)
}

let browser
let mainPage = null
const results = []
async function step(name, fn) {
  try {
    await fn()
    results.push(`ok   ${name}`)
  } catch (e) {
    let detail = ''
    if (mainPage) {
      await mainPage.screenshot({ path: join(shotDir, 'failure.png') }).catch(() => {})
      detail = `\n     保存状態の表示: ${await mainPage.locator('.save-status').innerText().catch(() => '(なし)')}`
    }
    results.push(`FAIL ${name}\n     ${String(e.message).split('\n').join('\n     ')}${detail}`)
    throw e
  }
}

try {
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(base)
      break
    } catch {
      await new Promise((r) => setTimeout(r, 100))
    }
  }
  browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] })
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 } })
  const errors = []
  const page = await context.newPage()
  mainPage = page
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`))
  const status = page.locator('.save-status')

  await step('ページがないときの案内が出る', async () => {
    await page.goto(base)
    await page.getByText('ページがまだありません').waitFor()
  })

  let parentId
  await step('新しいページを作り、タイトルと本文を入れると自動保存される', async () => {
    await page.getByRole('button', { name: '+ 新しいページ' }).click()
    await page.waitForURL(/#\/p\/\d+$/)
    parentId = Number(page.url().match(/(\d+)$/)[1])
    const title = page.getByLabel('タイトル')
    await assert.doesNotReject(title.waitFor())
    assert.equal(await title.evaluate((el) => el === document.activeElement), true, 'タイトル欄にフォーカスがある')
    await page.keyboard.type('最初のページ')
    await page.keyboard.press('Enter')
    await page.keyboard.type('本文です。')
    await status.filter({ hasText: '未保存' }).waitFor()
    await status.filter({ hasText: '保存済み' }).waitFor({ timeout: 10000 })
    const saved = await apiGet(`pages/${parentId}`)
    assert.equal(saved.title, '最初のページ')
    assert.match(saved.body, /本文です。/)
    await page.locator('.tree-link', { hasText: '最初のページ' }).waitFor()
  })

  let childId
  await step('子ページを作れる', async () => {
    const row = page.locator('.tree-row', { hasText: '最初のページ' })
    await row.hover()
    await row.getByRole('button', { name: '子ページを作る' }).click()
    await page.waitForURL((u) => !u.href.endsWith(`/p/${parentId}`))
    childId = Number(page.url().match(/(\d+)$/)[1])
    await page.getByLabel('タイトル').waitFor()
    await page.keyboard.type('子ページ')
    await status.filter({ hasText: '保存済み' }).waitFor({ timeout: 10000 })
    assert.equal((await apiGet(`pages/${childId}`)).parent_id, parentId)
  })

  await step('入力直後にページを切り替えても、保存してから移る', async () => {
    await page.locator('.ProseMirror').click()
    await page.keyboard.type('切り替え直前の入力')
    // 自動保存(2秒)を待たずに別のページへ
    await page.locator('.tree-link', { hasText: '最初のページ' }).click()
    await page.waitForURL(new RegExp(`/p/${parentId}$`))
    await page.getByLabel('タイトル').waitFor()
    const child = await apiGet(`pages/${childId}`)
    assert.match(child.body, /切り替え直前の入力/, `子ページ: ${JSON.stringify({ title: child.title, body: child.body, version: child.version })}`)
  })

  await step('再読み込みしても木と本文が残る', async () => {
    await page.reload()
    await page.locator('.tree-link', { hasText: '子ページ' }).waitFor()
    await page.locator('.ProseMirror', { hasText: '本文です。' }).waitFor()
    assert.equal(await page.getByLabel('タイトル').inputValue(), '最初のページ')
  })

  await step('別のタブの更新と衝突したら知らせ、サーバの内容を読み込める', async () => {
    const other = await context.newPage()
    await other.goto(`${base}#/p/${parentId}`)
    await other.locator('.ProseMirror', { hasText: '本文です。' }).waitFor()
    await other.locator('.ProseMirror').click()
    await other.keyboard.press('End')
    await other.keyboard.type('(別タブで追記)')
    await waitForSavedBody(parentId, /別タブで追記/)
    await other.close()

    await page.locator('.ProseMirror').click()
    await page.keyboard.press('End')
    await page.keyboard.type('(こちらで追記)')
    await page.getByRole('alert').filter({ hasText: '別のタブか端末で更新されています' }).waitFor({ timeout: 10000 })
    await page.screenshot({ path: join(shotDir, 'conflict.png') })
    await page.getByRole('button', { name: /サーバの内容を読み込む/ }).click()
    await page.locator('.ProseMirror', { hasText: '(別タブで追記)' }).waitFor()
    assert.equal(await page.locator('.ProseMirror', { hasText: '(こちらで追記)' }).count(), 0)
    await status.filter({ hasText: '保存済み' }).waitFor()
  })

  await step('上書きを選ぶと、こちらの内容が保存される', async () => {
    const other = await context.newPage()
    await other.goto(`${base}#/p/${parentId}`)
    await other.locator('.ProseMirror').click()
    await other.keyboard.press('End')
    await other.keyboard.type('[他]')
    await waitForSavedBody(parentId, /\[他\]/)
    await other.close()

    await page.locator('.ProseMirror').click()
    await page.keyboard.press('End')
    await page.keyboard.type('[私]')
    await page.getByRole('button', { name: /ここでの内容で上書き/ }).click({ timeout: 10000 })
    await status.filter({ hasText: '保存済み' }).waitFor({ timeout: 10000 })
    const body = (await apiGet(`pages/${parentId}`)).body
    assert.match(body, /\[私\]/)
    assert.doesNotMatch(body, /\[他\]/)
  })

  await step('画像を貼り付けると、サーバに保存され、カーソルの位置に入り、自動保存される', async () => {
    await page.locator('.tree-link', { hasText: '最初のページ' }).click()
    await page.waitForURL(new RegExp(`/p/${parentId}$`))
    await page.locator('.ProseMirror').click()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('画像の前')
    await page.keyboard.press('Enter')
    await page.keyboard.type('画像の後')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('End')
    await page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' }))
      document.querySelector('.ProseMirror').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    }, PNG_B64)
    const body = await waitForSavedBody(parentId, /files\/[0-9a-f]{64}\.png/)
    assert.match(body, /画像の前\n\n!\[[^\]]*\]\(files\/[0-9a-f]{64}\.png\)\n\n画像の後/)
    const img = page.locator('.ProseMirror img[src^="files/"]')
    await img.waitFor()
    assert.ok(await img.evaluate((el) => el.complete && el.naturalWidth > 0), '画像が表示される')
  })

  await step('画像ファイルをドロップしても入る', async () => {
    const dataTransfer = await page.evaluateHandle((b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], 'drop.gif', { type: 'image/gif' }))
      return dt
    }, GIF_B64)
    const target = page.locator('.ProseMirror p', { hasText: '画像の後' })
    // エディタは座標から挿入位置を決めるので、段落の中の座標を付ける
    const box = await target.boundingBox()
    const at = { dataTransfer, clientX: box.x + 5, clientY: box.y + box.height / 2 }
    await target.dispatchEvent('dragover', at)
    await target.dispatchEvent('drop', at)
    await waitForSavedBody(parentId, /files\/[0-9a-f]{64}\.gif/)
  })

  await step('/ メニューから画像ブロックを入れ、ファイルを選んで載せられる', async () => {
    await page.locator('.ProseMirror p', { hasText: '画像の後' }).click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('/')
    await page.getByText('Image', { exact: true }).first().click()
    const input = page.locator('.milkdown-image-block input[type="file"]').last()
    await input.setInputFiles({ name: 'chosen.webp', mimeType: 'image/webp', buffer: Buffer.from(WEBP_B64, 'base64') })
    await waitForSavedBody(parentId, /files\/[0-9a-f]{64}\.webp/)
  })

  await step('画像でないファイルや SVG を貼っても本文は変わらない', async () => {
    const before = (await apiGet(`pages/${parentId}`)).body
    page.once('dialog', (d) => d.dismiss())
    await page.evaluate(() => {
      const dt = new DataTransfer()
      dt.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], 'x.svg', { type: 'image/svg+xml' }))
      document.querySelector('.ProseMirror').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(3000)
    assert.equal((await apiGet(`pages/${parentId}`)).body, before)
    await page.screenshot({ path: join(shotDir, 'images.png') })
  })

  await step('空の段落で画像を貼ると、その段落と入れ替わり、カーソルは次の段落に移る', async () => {
    await page.locator('.ProseMirror').click()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('空段落の前')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('空段落の後')
    // 空の段落へ。矢印キーは描画の具合で効かないことがあるので、段落を直接押し、カーソルが入ったのを確かめる
    await page.locator('.ProseMirror p', { hasText: '空段落の前' }).locator('xpath=following-sibling::*[1]').click()
    await page.waitForFunction(() => {
      const p = window.getSelection()?.anchorNode
      const el = p instanceof Element ? p : p?.parentElement
      const block = el?.closest('.ProseMirror > *')
      return block?.tagName === 'P' && block.textContent === '' && block.previousElementSibling?.textContent === '空段落の前'
    }, null, { timeout: 5000 })
    const before = (await apiGet(`pages/${parentId}`)).body
    await page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], 'empty.png', { type: 'image/png' }))
      document.querySelector('.ProseMirror').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    }, PNG_B64)
    await page.waitForFunction(() => {
      const ps = [...document.querySelectorAll('.ProseMirror > *')]
      const i = ps.findIndex((el) => el.textContent === '空段落の前')
      return i >= 0 && ps[i + 1]?.querySelector('img[src^="files/"]')
    })
    await page.keyboard.type('続き:')
    const body = await waitForSavedBody(parentId, /続き:空段落の後/)
    assert.notEqual(body, before)
    assert.match(body, /空段落の前\n\n!\[[^\]]*\]\(files\/[0-9a-f]{64}\.png\)\n\n続き:空段落の後/)
  })

  await step('ドラッグで子ページを一番上の階層の、親の前へ動かせる', async () => {
    await page.locator('.tree-link', { hasText: '子ページ' }).waitFor()
    const src = page.locator('.tree-row', { hasText: '子ページ' })
    const dst = page.locator('.tree-row', { hasText: '最初のページ' })
    const box = await dst.boundingBox()
    await src.dragTo(dst, { targetPosition: { x: box.width / 2, y: 3 } })
    await page.waitForFunction(() => document.querySelectorAll('.tree > .tree-item').length === 2)
    const roots = await page.locator('.tree > .tree-item > .tree-row .tree-link').allInnerTexts()
    assert.deepEqual(roots, ['子ページ', '最初のページ'])
    assert.equal((await apiGet(`pages/${childId}`)).parent_id, null)
  })

  await step('Mermaid のコードブロックが図になる', async () => {
    await page.locator('.tree-link', { hasText: '子ページ' }).click()
    await page.locator('.ProseMirror').click()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('```mermaid ')
    await page.keyboard.type('graph LR\nA-->B', { delay: 10 })
    await page.locator('.mermaid-preview svg').waitFor({ timeout: 15000 })
    await status.filter({ hasText: '保存済み' }).waitFor({ timeout: 10000 })
    assert.match((await apiGet(`pages/${childId}`)).body, /```mermaid\ngraph LR\nA-->B\n```/)
    await page.screenshot({ path: join(shotDir, 'editor.png') })
  })

  await step('検索で本文やタイトルから探せる(3文字以上・2文字・Esc で戻る)', async () => {
    const box = page.getByLabel('検索')
    await box.fill('切り替え直前')
    const hit = page.locator('.search-hit', { hasText: '子ページ' })
    await hit.waitFor()
    assert.ok((await hit.locator('mark').count()) > 0, '検索語が強調される')
    await page.screenshot({ path: join(shotDir, 'search.png') })
    await box.fill('画像')
    await page.locator('.search-hit', { hasText: '最初のページ' }).waitFor()
    await page.locator('.search-hit', { hasText: '最初のページ' }).click()
    await page.waitForURL(new RegExp(`/p/${parentId}$`))
    await box.press('Escape')
    await page.locator('.tree-link', { hasText: '子ページ' }).waitFor()
  })

  await step('ソース表示で Markdown を直接直し、WYSIWYG に戻ると反映されている', async () => {
    await page.locator('.tree-link', { hasText: '子ページ' }).click()
    await page.waitForURL(new RegExp(`/p/${childId}$`))
    await page.getByRole('button', { name: 'ソース' }).click()
    const src = page.getByLabel('Markdown のソース')
    assert.match(await src.inputValue(), /```mermaid/)
    await src.press('Control+End')
    await src.pressSequentially('\n\n**ソースで追記**')
    await waitForSavedBody(childId, /\*\*ソースで追記\*\*/)
    await page.getByRole('button', { name: 'WYSIWYG に戻る' }).click()
    await page.locator('.ProseMirror strong', { hasText: 'ソースで追記' }).waitFor()
    // 戻しただけでは保存は走らない(版が変わらない)
    const v = (await apiGet(`pages/${childId}`)).version
    await page.waitForTimeout(2500)
    assert.equal((await apiGet(`pages/${childId}`)).version, v)
  })

  await step('履歴の版を表示し、その版に戻せる', async () => {
    await page.locator('.tree-link', { hasText: '最初のページ' }).click()
    await page.waitForURL(new RegExp(`/p/${parentId}$`))
    const revsBefore = await apiGet(`pages/${parentId}/revisions`)
    assert.ok(revsBefore.length > 0, '上書きしたときの履歴がある')
    const target = await apiGet(`revisions/${revsBefore[0].id}`)
    await page.getByRole('button', { name: '履歴' }).click()
    const dialog = page.getByRole('dialog', { name: '履歴' })
    await dialog.locator('.revision-list button').first().click()
    await dialog.locator('.revision-preview .ProseMirror').waitFor()
    await page.screenshot({ path: join(shotDir, 'revisions.png') })
    await dialog.getByRole('button', { name: 'この版に戻す' }).click()
    await dialog.waitFor({ state: 'detached' })
    await waitForSavedBody(parentId, new RegExp(`^${target.body.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`))
    assert.equal((await apiGet(`pages/${parentId}/revisions`)).length, revsBefore.length + 1, '戻す前の内容も履歴に残る')
    // 画面も戻した内容で作り直されている
    await page.getByLabel('タイトル').waitFor()
    const shown = await page.locator('.ProseMirror').innerText()
    assert.ok(shown.includes('[他]'), `戻した版が表示される: ${shown}`)
  })

  await step('.md で書き出せる(先頭にタイトルの見出し)', async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '.md で書き出す' }).click(),
    ])
    assert.equal(download.suggestedFilename(), '最初のページ.md')
    const text = readFileSync(await download.path(), 'utf8')
    assert.match(text, /^# 最初のページ\n\n本文です。/)
  })

  await step('削除するとゴミ箱に入り、元に戻せ、完全に削除もできる', async () => {
    await page.locator('.tree-link', { hasText: '子ページ' }).click()
    await page.waitForURL(new RegExp(`/p/${childId}$`))
    page.once('dialog', (d) => d.accept())
    await page.getByRole('button', { name: '削除' }).click()
    // 消したページは開けないので、一番上の階層の先頭のページへ移る
    await page.waitForURL((u) => /#\/p\/\d+$/.test(u.hash) && !u.hash.endsWith(`/${childId}`))
    await page.waitForFunction(() => ![...document.querySelectorAll('.tree-link')].some((a) => a.textContent === '子ページ'))
    await page.getByRole('link', { name: 'ゴミ箱' }).click()
    const row = page.locator('.trash-list li', { hasText: '子ページ' })
    await row.getByRole('button', { name: '元に戻す' }).click()
    await page.waitForURL(new RegExp(`/p/${childId}$`))
    await page.locator('.tree-link', { hasText: '子ページ' }).waitFor()

    page.once('dialog', (d) => d.accept())
    await page.getByRole('button', { name: '削除' }).click()
    await page.waitForURL((u) => /#\/p\/\d+$/.test(u.hash) && !u.hash.endsWith(`/${childId}`))
    await page.getByRole('link', { name: 'ゴミ箱' }).click()
    page.once('dialog', (d) => d.accept())
    await page.locator('.trash-list li', { hasText: '子ページ' }).getByRole('button', { name: '完全に削除' }).click()
    await page.getByText('ゴミ箱は空です。').waitFor()
    assert.deepEqual(await apiGet('trash'), [])
    assert.equal((await fetch(`${base}api.php/pages/${childId}`)).status, 404)
  })

  await step('トップページを開くと、最後に開いていたページが出る', async () => {
    await page.goto(`${base}#/p/${parentId}`)
    await page.getByLabel('タイトル').waitFor()
    await page.getByRole('link', { name: 'ゴミ箱' }).click()
    await page.waitForURL(/#\/trash$/)
    // 左上のアプリ名(#/)から
    await page.getByRole('link', { name: 'markdawn2' }).click()
    await page.waitForURL(new RegExp(`/p/${parentId}$`))
    await page.getByLabel('タイトル').waitFor()
    // 開き直しても
    await page.goto(base)
    await page.waitForURL(new RegExp(`/p/${parentId}$`))
    await page.getByLabel('タイトル').waitFor()
  })

  await step('表示の幅を標準・広め・いっぱいに切り替えられ、開き直しても残る', async () => {
    await page.setViewportSize({ width: 1800, height: 900 })
    const widthOf = () => page.locator('.page').evaluate((el) => el.getBoundingClientRect().width)
    const choose = (label) => page.getByRole('group', { name: '表示の幅' }).getByRole('button', { name: label }).click()
    assert.equal(await widthOf(), 900, '標準は 900px')
    await choose('広め')
    assert.equal(await widthOf(), 1280, '広めは 1280px')
    await choose('いっぱい')
    const mainWidth = await page.locator('.main').evaluate((el) => el.clientWidth)
    assert.equal(await widthOf(), mainWidth, 'いっぱいは本文の領域の幅')
    await page.screenshot({ path: join(shotDir, 'width-full.png') })
    await page.reload()
    await page.getByLabel('タイトル').waitFor()
    assert.equal(await widthOf(), mainWidth, '開き直しても残る')
    await page.getByRole('link', { name: 'ゴミ箱' }).click()
    await page.locator('.trash').waitFor()
    assert.ok((await page.locator('.trash').evaluate((el) => el.getBoundingClientRect().width)) > 1280, 'ゴミ箱にも効く')
    await page.goBack()
    await page.getByLabel('タイトル').waitFor()
    await choose('標準')
    assert.equal(await widthOf(), 900, '標準に戻せる')
  })

  await step('狭い画面では一覧を開閉できる(外側・×・リンクのどれでも閉じる)', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    const sidebar = page.locator('.sidebar')
    const open = async () => {
      await page.getByRole('button', { name: 'ページ一覧を開く' }).click()
      await page.waitForTimeout(300) // 開くアニメーションを待つ
      const left = await sidebar.evaluate((el) => el.getBoundingClientRect().left)
      assert.ok(left >= 0, `一覧が開く (left=${left})`)
    }
    const assertClosed = async (how) => {
      await page.waitForTimeout(300) // 閉じるアニメーションを待つ
      const right = await sidebar.evaluate((el) => el.getBoundingClientRect().right)
      assert.ok(right <= 0, `${how}で一覧が閉じる (right=${right})`)
      // 本文側が操作できる(☰ が押せる)
      await page.getByRole('button', { name: 'ページ一覧を開く' }).click({ trial: true })
    }

    await open()
    await page.screenshot({ path: join(shotDir, 'narrow-open.png') })
    await page.mouse.click(370, 400) // 一覧の外側(暗くした部分)
    await assertClosed('外側を押すこと')

    await open()
    await page.getByRole('button', { name: 'ページ一覧を閉じる' }).click()
    await assertClosed('×')

    await open()
    await page.locator('.tree-link', { hasText: '最初のページ' }).click()
    await page.waitForURL(new RegExp(`/p/${parentId}$`))
    await assertClosed('別の画面へのリンク')

    await open()
    await page.locator('.tree-link', { hasText: '最初のページ' }).click() // 今のページ(URL は変わらない)
    await assertClosed('今のページのリンク')
    await page.screenshot({ path: join(shotDir, 'narrow.png') })
  })

  await step('ログインが切れたら知らせ、別のタブでログインし直すと保存を続ける', async () => {
    await page.setViewportSize({ width: 1280, height: 800 })
    // mod_auth_openidc の期限切れの代わりに、API への通信に 401 を返す
    await page.route('**/api.php/**', (r) => r.fulfill({ status: 401, contentType: 'text/html', body: '<p>Unauthorized</p>' }))
    await page.locator('.ProseMirror').click()
    await page.keyboard.press('End')
    await page.keyboard.type('ログイン切れの間の入力')
    const banner = page.locator('.auth-lost')
    await banner.waitFor({ timeout: 10000 })
    assert.doesNotMatch((await apiGet(`pages/${parentId}`)).body, /ログイン切れの間の入力/)
    await page.screenshot({ path: join(shotDir, 'auth-lost.png') })

    await page.unroute('**/api.php/**')
    const [popup] = await Promise.all([page.waitForEvent('popup'), banner.getByRole('button', { name: 'ログインし直す' }).click()])
    await waitForSavedBody(parentId, /ログイン切れの間の入力/)
    await banner.waitFor({ state: 'detached' })
    await popup.waitForEvent('close', { timeout: 5000 })
    assert.equal(await page.locator('.save-status').textContent(), '保存済み')
  })

  await step('段落をドラッグ中に下端へ寄せると本文がスクロールし、画面外の位置へ移せる', async () => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const headers = { 'X-Requested-With': 'markdawn2', 'Content-Type': 'application/json' }
    const created = await (await fetch(`${base}api.php/pages`, { method: 'POST', headers, body: JSON.stringify({ parent_id: null, title: '長いページ' }) })).json()
    const lines = Array.from({ length: 80 }, (_, i) => `段落${String(i + 1).padStart(2, '0')}`)
    await fetch(`${base}api.php/pages/${created.id}`, { method: 'PUT', headers, body: JSON.stringify({ title: '長いページ', body: lines.join('\n\n'), base_version: created.version }) })
    await page.goto(`${base}#/p/${created.id}`)
    const first = page.locator('.ProseMirror p', { hasText: '段落01' })
    await first.waitFor()

    // つまみを出して掴む
    await first.hover()
    const handle = page.locator('.milkdown-block-handle .operation-item').last()
    await handle.waitFor({ state: 'visible' })
    const hb = await handle.boundingBox()
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
    await page.mouse.down()
    // 下端から 50px のところで少しずつ動かしながら待つ。ブラウザ自身のスクロールは端のごく近く
    // (10px ほど)でしか効かないので、この位置で動くのはアプリのスクロールによるもの
    const main = page.locator('.main')
    const before = await main.evaluate((el) => el.scrollTop)
    for (let i = 0; i < 30; i++) {
      await page.mouse.move(640 + (i % 2), 750, { steps: 1 })
      await page.waitForTimeout(50)
    }
    const after = await main.evaluate((el) => el.scrollTop)
    assert.ok(after > before + 300, `スクロールした (${before} → ${after})`)

    // 中ほどに戻ると止まる
    // Playwright のドラッグは、カーソルを動かしたときにしか dragover を送らない(実際のブラウザは止まっていても送る)。
    // そこで中ほどで小さく動かし続ける
    const jiggle = async (ms) => {
      for (let t = 0; t < ms; t += 50) {
        await page.mouse.move(640 + ((t / 50) % 2), 400)
        await page.waitForTimeout(50)
      }
    }
    await page.mouse.move(640, 400, { steps: 3 })
    await jiggle(300)
    const stopped = await main.evaluate((el) => el.scrollTop)
    await jiggle(300)
    assert.ok(Math.abs((await main.evaluate((el) => el.scrollTop)) - stopped) < 5, '中ほどでは止まる')
    const dropBefore = await page.evaluate(() => {
      const y = 400
      return [...document.querySelectorAll('.ProseMirror p')].find((p) => {
        const r = p.getBoundingClientRect()
        return r.top <= y && r.bottom >= y
      })?.textContent
    })
    await page.mouse.up()
    const body = await waitForSavedBody(created.id, /^段落02/)
    const order = body.split(/\n+/).filter((l) => l !== '')
    const moved = order.indexOf('段落01')
    assert.ok(moved > 20, `段落01 が画面外だった位置へ移った (${moved} 番目、落とした先の近く: ${dropBefore})`)
    assert.equal(order.length, 80)
  })

  await step('ブラウザのエラーが出ていない', async () => {
    // 衝突を起こしたときの 409、SVG を断ったときの 415、ログイン切れを模した 401 は
    // ブラウザが記録するが、想定どおりのもの
    assert.deepEqual(errors.filter((e) => !/status of (401|409|415)/.test(e)), [])
  })
} catch (e) {
  // 結果は下でまとめて出す。step の外(ブラウザを起動できないなど)で失敗したときは、ここで記録する
  if (!results.some((r) => r.startsWith('FAIL'))) results.push(`FAIL 準備\n     ${String(e?.message ?? e).split('\n')[0]}`)
} finally {
  await browser?.close()
  php.kill()
  rmSync(dataDir, { recursive: true, force: true })
  console.log(results.join('\n'))
  process.exitCode = results.some((r) => r.startsWith('FAIL')) ? 1 : 0
}
