// 一括取り込み(F14): tools/import-bundle.php を CLI で実行し、API から結果を確かめる
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type ApiServer } from './server'

const TOOL = resolve(import.meta.dirname, '../../tools/import-bundle.php')

let api: ApiServer
let bundleDir: string

beforeEach(async () => {
  api = await startServer()
  bundleDir = mkdtempSync(join(tmpdir(), 'markdawn2-bundle-'))
  mkdirSync(join(bundleDir, 'files'))
})
afterEach(async () => {
  await api.stop()
  rmSync(bundleDir, { recursive: true, force: true })
})

function png(seed: number): Buffer {
  return execFileSync('php', [
    '-r',
    `$i = imagecreatetruecolor(4, 3); imagefill($i, 0, 0, ${seed}); ob_start(); imagepng($i); echo ob_get_clean();`,
  ])
}

function writeBundle(pages: unknown[], title = 'Notion (2026-12-05)') {
  writeFileSync(join(bundleDir, 'pages.json'), JSON.stringify({ title, user: 'notion-import', pages }))
}

function runTool(...args: string[]) {
  const r = spawnSync('php', [TOOL, ...args, bundleDir], {
    env: { ...process.env, MARKDAWN2_DATA_DIR: api.dataDir },
    encoding: 'utf8',
  })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

describe('一括取り込み', () => {
  it('木と並び順を再現し、ページへのリンクと画像を置き換える', async () => {
    // 既にある最上位ページの後ろに入ることも確かめる
    const existing = await api.call('POST', 'pages', { title: '既存' })
    writeFileSync(join(bundleDir, 'files', 'a.png'), png(0))
    writeBundle([
      { key: 'p1', parent: null, title: '親', body: '[子へ](markdawn2-import:page/c1)\n\n![図](markdawn2-import:file/a.png)\n' },
      { key: 'c2', parent: 'p1', title: '子2', body: '' },
      { key: 'c1', parent: 'p1', title: '子1', body: '[親へ](markdawn2-import:page/p1) ![再掲](markdawn2-import:file/a.png)' },
      { key: 'p2', parent: null, title: '二つ目', body: 'x' },
    ])
    const r = runTool()
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    expect(r.out).toContain('4 ページ、画像 1 枚')

    const list = (await api.call('GET', 'pages')).json as { id: number; parent_id: number | null; title: string; position: number }[]
    const byTitle = Object.fromEntries(list.map((p) => [p.title, p]))
    const root = byTitle['Notion (2026-12-05)']
    expect(root.parent_id).toBeNull()
    expect(root.position).toBeGreaterThan(byTitle['既存'].position)
    expect(existing.status).toBe(201)
    expect(byTitle['親'].parent_id).toBe(root.id)
    expect(byTitle['二つ目'].parent_id).toBe(root.id)
    expect(byTitle['親'].position).toBeLessThan(byTitle['二つ目'].position)
    expect(byTitle['子2'].parent_id).toBe(byTitle['親'].id)
    // 並び順は pages.json の順
    expect(byTitle['子2'].position).toBeLessThan(byTitle['子1'].position)

    const parent = (await api.call('GET', `pages/${byTitle['親'].id}`)).json
    expect(parent.version).toBe(1)
    expect(parent.body).toContain(`[子へ](#/p/${byTitle['子1'].id})`)
    const url = parent.body.match(/!\[図\]\((files\/[0-9a-f]{64}\.png)\)/)?.[1]
    expect(url).toBeDefined()
    expect((await api.fetchRaw(url)).status).toBe(200)
    const child = (await api.call('GET', `pages/${byTitle['子1'].id}`)).json
    expect(child.body).toBe(`[親へ](#/p/${byTitle['親'].id}) ![再掲](${url})`)

    // 検索にも載る
    const hits = (await api.call('GET', `search?q=${encodeURIComponent('二つ目')}`)).json
    expect(JSON.stringify(hits)).toContain('二つ目')
  })

  it('同じ題の最上位ページがあれば、二重の取り込みとみなして止める', async () => {
    writeBundle([{ key: 'a', parent: null, title: 'A', body: '' }])
    expect(runTool().code).toBe(0)
    const again = runTool()
    expect(again.code).toBe(1)
    expect(again.err).toContain('既にあります')
    expect((await api.call('GET', 'pages')).json).toHaveLength(2)
  })

  it('--dry-run は検証だけして何も残さない', async () => {
    writeBundle([{ key: 'a', parent: null, title: 'A', body: '' }])
    const r = runTool('--dry-run')
    expect(r.code).toBe(0)
    expect(r.out).toContain('確認のみ')
    expect((await api.call('GET', 'pages')).json).toEqual([])
  })

  it.each([
    ['ないページへのリンク', [{ key: 'a', parent: null, title: 'A', body: '[x](markdawn2-import:page/zz)' }], 'ないページ'],
    ['ない画像', [{ key: 'a', parent: null, title: 'A', body: '![x](markdawn2-import:file/none.png)' }], '画像がありません'],
    ['画像の名前に .. を含む', [{ key: 'a', parent: null, title: 'A', body: '![x](markdawn2-import:file/../pages.json)' }], '使えない文字'],
    ['親が後ろにある', [{ key: 'c', parent: 'p', title: 'C', body: '' }, { key: 'p', parent: null, title: 'P', body: '' }], 'parent'],
    ['key の重なり', [{ key: 'a', parent: null, title: 'A', body: '' }, { key: 'a', parent: null, title: 'B', body: '' }], '重なって'],
  ])('%s があれば何も入れずに止める', async (_name, pages, message) => {
    writeBundle(pages)
    const r = runTool()
    expect(r.code).toBe(1)
    expect(r.err).toContain(message)
    expect((await api.call('GET', 'pages')).json).toEqual([])
  })

  it('画像でないファイルは受け付けない', async () => {
    writeFileSync(join(bundleDir, 'files', 'x.png'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    writeBundle([{ key: 'a', parent: null, title: 'A', body: '![x](markdawn2-import:file/x.png)' }])
    const r = runTool()
    expect(r.code).toBe(1)
    expect(r.err).toContain('files/x.png')
    expect((await api.call('GET', 'pages')).json).toEqual([])
    expect(readdirSync(api.dataDir).includes('files') ? readdirSync(join(api.dataDir, 'files')) : []).toEqual([])
  })
})
