// 画面の通し確認。ビルドして scripts/stage.sh でまとめたディレクトリを php -S で配信し、
// ヘッドレス Chromium で操作する。
//
// 使い方: node tests/e2e/app.e2e.mjs <stage ディレクトリ> <スクリーンショットの出力先ディレクトリ>
// Playwright は ~/work-misc/browser-check に入っているものを使う(このリポジトリには入れない)。
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const require = createRequire(join(process.env.HOME, 'work-misc/browser-check/'))
const { chromium } = require('playwright')

const [stageDir, shotDir] = process.argv.slice(2)
if (!stageDir || !shotDir) {
  console.error('usage: node tests/e2e/app.e2e.mjs <stage> <shots>')
  process.exit(2)
}

const dataDir = mkdtempSync(join(tmpdir(), 'markdawn2-e2e-'))
const port = 8790 + Math.floor(Math.random() * 100)
const php = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', stageDir], {
  env: { ...process.env, MARKDAWN2_DATA_DIR: dataDir, MARKDAWN2_DEV_USER: 'e2e@example.com', PHP_CLI_SERVER_WORKERS: '4' },
  stdio: 'ignore',
})
const base = `http://127.0.0.1:${port}/`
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
    assert.match((await apiGet(`pages/${childId}`)).body, /切り替え直前の入力/)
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

  await step('狭い画面では一覧を開閉できる', async () => {
    await page.setViewportSize({ width: 400, height: 800 })
    await page.getByRole('button', { name: 'ページ一覧' }).click()
    await page.locator('.tree-link', { hasText: '最初のページ' }).click()
    await page.waitForURL(new RegExp(`/p/${parentId}$`))
    await page.waitForTimeout(400) // 一覧が閉じるアニメーションを待つ
    const sidebarRight = await page.locator('.sidebar').evaluate((el) => el.getBoundingClientRect().right)
    assert.ok(sidebarRight <= 0, `ページを選ぶと一覧が閉じる (right=${sidebarRight})`)
    await page.screenshot({ path: join(shotDir, 'narrow.png') })
  })

  await step('ブラウザのエラーが出ていない', async () => {
    // 衝突を起こしたときの 409 はブラウザが記録するが、想定どおりのもの
    assert.deepEqual(errors.filter((e) => !e.includes('status of 409')), [])
  })
} catch {
  // 結果は下でまとめて出す
} finally {
  await browser?.close()
  php.kill()
  rmSync(dataDir, { recursive: true, force: true })
  console.log(results.join('\n'))
  process.exitCode = results.some((r) => r.startsWith('FAIL')) ? 1 : 0
}
