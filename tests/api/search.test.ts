import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type ApiServer } from './server'

let api: ApiServer

beforeEach(async () => {
  api = await startServer()
})
afterEach(async () => {
  await api.stop()
})

async function page(title: string, body: string): Promise<number> {
  return (await api.call('POST', 'pages', { title, body })).json.id
}

async function search(q: string): Promise<{ id: number; title: string; snippet: string }[]> {
  const r = await api.call('GET', `search?q=${encodeURIComponent(q)}`)
  expect(r.status).toBe(200)
  return r.json
}

const titles = async (q: string) => (await search(q)).map((r) => r.title).sort()

describe('検索', () => {
  beforeEach(async () => {
    await page('議事録 12月', '来週のリリース計画について話した。担当は田中。')
    await page('買い物', '牛乳、卵、パン')
    await page('Release Notes', 'Fixed a bug in the 100% CPU loop. foo_bar を直した')
  })

  it('3文字以上の日本語で本文を検索できる', async () => {
    expect(await titles('リリース')).toEqual(['議事録 12月'])
  })

  it('2文字以下の語でも検索できる', async () => {
    expect(await titles('牛乳')).toEqual(['買い物'])
    expect(await titles('卵')).toEqual(['買い物'])
  })

  it('タイトルも検索対象で、英字の大文字小文字は区別しない', async () => {
    expect(await titles('議事録')).toEqual(['議事録 12月'])
    expect(await titles('release')).toEqual(['Release Notes'])
  })

  it('空白で区切った語はすべてを含むものだけ(長い語と短い語の組み合わせも)', async () => {
    expect(await titles('リリース 田中')).toEqual(['議事録 12月'])
    expect(await titles('リリース 牛乳')).toEqual([])
    expect(await titles('来週 担当')).toEqual(['議事録 12月'])
  })

  it('FTS や LIKE の記号は文字として扱う', async () => {
    expect(await titles('100%')).toEqual(['Release Notes'])
    expect(await titles('%')).toEqual(['Release Notes'])
    expect(await titles('_')).toEqual(['Release Notes'])
    expect(await titles('"OR"')).toEqual([])
    expect(await titles('a" OR "b')).toEqual([])
  })

  it('本文の該当箇所の前後を snippet に入れる', async () => {
    const id = await page('長文', 'あ'.repeat(200) + '目印の言葉' + 'い'.repeat(200))
    const r = (await search('目印の言葉')).find((x) => x.id === id)!
    expect(r.snippet).toMatch(/^…あ+目印の言葉い+…$/)
  })

  it('保存し直すと索引も更新され、ゴミ箱の中は出さない', async () => {
    const id = await page('一時', '古い本文')
    await api.call('PUT', `pages/${id}`, { title: '一時', body: '新しい本文', base_version: 1 })
    expect(await titles('古い本文')).toEqual([])
    expect(await titles('新しい本文')).toEqual(['一時'])
    await api.call('DELETE', `pages/${id}`)
    expect(await titles('新しい本文')).toEqual([])
  })

  it('空の検索語は空の結果', async () => {
    expect(await search('   ')).toEqual([])
  })
})
