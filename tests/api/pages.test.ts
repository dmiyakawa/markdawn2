import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, TEST_USER, type ApiServer } from './server'

let api: ApiServer

beforeEach(async () => {
  api = await startServer()
})
afterEach(async () => {
  await api.stop()
})

async function create(title: string, parent_id: number | null = null): Promise<number> {
  const r = await api.call('POST', 'pages', { title, parent_id })
  expect(r.status).toBe(201)
  return r.json.id
}

/** 木の一覧を「親ID: 子のタイトル...」の形にする。並び順の確認用 */
async function tree(): Promise<Record<string, string[]>> {
  const r = await api.call('GET', 'pages')
  const out: Record<string, string[]> = {}
  for (const p of r.json) (out[String(p.parent_id)] ??= []).push(p.title)
  return out
}

describe('認証と CSRF', () => {
  it('ログインしていなければ 401', async () => {
    const anon = await startServer({ user: '' })
    try {
      expect((await anon.call('GET', 'pages')).status).toBe(401)
    } finally {
      await anon.stop()
    }
  })

  it('状態を変えるリクエストは X-Requested-With がなければ 403', async () => {
    const r = await api.call('POST', 'pages', { title: 'x' }, { 'X-Requested-With': '' })
    expect(r.status).toBe(403)
    expect((await api.call('GET', 'pages')).json).toEqual([])
  })

  it('JSON 以外の Content-Type は 415(フォームからの送信を受け付けない)', async () => {
    const r = await api.call('POST', 'pages', 'title=x', { 'Content-Type': 'application/x-www-form-urlencoded' })
    expect(r.status).toBe(415)
  })

  it('知らないパスは 404、メソッド違いは 405', async () => {
    expect((await api.call('GET', 'nope')).status).toBe(404)
    expect((await api.call('PATCH', 'pages')).status).toBe(405)
  })
})

describe('作成・取得・保存', () => {
  it('作成すると版 1 で、作成者が記録される', async () => {
    const r = await api.call('POST', 'pages', { title: 'はじめ' })
    expect(r.json).toMatchObject({ title: 'はじめ', body: '', version: 1, parent_id: null, created_by: TEST_USER })
    expect((await api.call('GET', `pages/${r.json.id}`)).json.title).toBe('はじめ')
  })

  it('保存すると版が上がり、本文がそのまま返る', async () => {
    const id = await create('a')
    const body = '# 見出し\n\n| a | b |\n| - | - |\n| & | < |\n'
    const r = await api.call('PUT', `pages/${id}`, { title: 'a2', body, base_version: 1 })
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ title: 'a2', body, version: 2 })
  })

  it('base_version が古ければ 409 で、今の内容が添えられ、上書きされない', async () => {
    const id = await create('a')
    await api.call('PUT', `pages/${id}`, { title: 'a', body: 'タブ1', base_version: 1 })
    const r = await api.call('PUT', `pages/${id}`, { title: 'a', body: 'タブ2', base_version: 1 })
    expect(r.status).toBe(409)
    expect(r.json.error.current).toMatchObject({ body: 'タブ1', version: 2 })
    expect((await api.call('GET', `pages/${id}`)).json.body).toBe('タブ1')
  })

  it('force なら版が古くても上書きでき、上書き前の内容は履歴に残る', async () => {
    const id = await create('a')
    await api.call('PUT', `pages/${id}`, { title: 'a', body: 'タブ1', base_version: 1 })
    const r = await api.call('PUT', `pages/${id}`, { title: 'a', body: 'タブ2', base_version: 1, force: true })
    expect(r.json).toMatchObject({ body: 'タブ2', version: 3 })
    const revs = (await api.call('GET', `pages/${id}/revisions`)).json
    const bodies = await Promise.all(revs.map(async (x: { id: number }) => (await api.call('GET', `revisions/${x.id}`)).json.body))
    expect(bodies).toContain('タブ1')
  })

  it('内容が変わらない保存では版を上げない', async () => {
    const id = await create('a')
    const r = await api.call('PUT', `pages/${id}`, { title: 'a', body: '', base_version: 1 })
    expect(r.json.version).toBe(1)
  })

  it('同じ版から同時に保存しても、通るのは1つだけ', async () => {
    const id = await create('a')
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => api.call('PUT', `pages/${id}`, { title: 'a', body: `同時${n}`, base_version: 1 })),
    )
    expect(results.filter((r) => r.status === 200)).toHaveLength(1)
    expect(results.filter((r) => r.status === 409)).toHaveLength(4)
  })

  it('不正な入力は 400', async () => {
    const id = await create('a')
    expect((await api.call('PUT', `pages/${id}`, { title: 'a', body: 1, base_version: 1 })).status).toBe(400)
    expect((await api.call('PUT', `pages/${id}`, { title: 'a', body: '' })).status).toBe(400)
    expect((await api.call('POST', 'pages', { parent_id: 'x' })).status).toBe(400)
    expect((await api.call('POST', 'pages', '{broken')).status).toBe(400)
  })

  it('存在しない親の下には作れない', async () => {
    expect((await api.call('POST', 'pages', { title: 'x', parent_id: 999 })).status).toBe(404)
  })
})

describe('履歴', () => {
  it('最初の保存では、保存前の内容(中身があれば)を履歴に積む。10分以内の続く保存では積まない', async () => {
    const r = await api.call('POST', 'pages', { title: 'a', body: '初版' })
    const id = r.json.id
    await api.call('PUT', `pages/${id}`, { title: 'a', body: '二版', base_version: 1 })
    await api.call('PUT', `pages/${id}`, { title: 'a', body: '三版', base_version: 2 })
    const revs = (await api.call('GET', `pages/${id}/revisions`)).json
    expect(revs).toHaveLength(1)
    expect(revs[0]).toMatchObject({ version: 1, title: 'a' })
    expect(revs[0].body).toBeUndefined()
    expect((await api.call('GET', `revisions/${revs[0].id}`)).json.body).toBe('初版')
  })

  it('空のページの最初の保存では履歴を積まない', async () => {
    const id = await create('')
    await api.call('PUT', `pages/${id}`, { title: 't', body: 'b', base_version: 1 })
    expect((await api.call('GET', `pages/${id}/revisions`)).json).toEqual([])
  })
})

describe('履歴の版に戻す', () => {
  it('戻すと版が上がり、戻す前の内容も履歴に残る', async () => {
    const id = (await api.call('POST', 'pages', { title: 'a', body: '初版' })).json.id
    await api.call('PUT', `pages/${id}`, { title: 'a2', body: '二版', base_version: 1 })
    const [rev] = (await api.call('GET', `pages/${id}/revisions`)).json
    const r = await api.call('POST', `revisions/${rev.id}/restore`, { base_version: 2 })
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ title: 'a', body: '初版', version: 3 })
    const revs = (await api.call('GET', `pages/${id}/revisions`)).json
    const bodies = await Promise.all(revs.map(async (x: { id: number }) => (await api.call('GET', `revisions/${x.id}`)).json.body))
    expect(bodies).toEqual(['二版', '初版'])
  })

  it('画面が古い版を見ていたら 409', async () => {
    const id = (await api.call('POST', 'pages', { title: 'a', body: '初版' })).json.id
    await api.call('PUT', `pages/${id}`, { title: 'a', body: '二版', base_version: 1 })
    const [rev] = (await api.call('GET', `pages/${id}/revisions`)).json
    expect((await api.call('POST', `revisions/${rev.id}/restore`, { base_version: 1 })).status).toBe(409)
  })
})

describe('木の移動', () => {
  it('作成は兄弟の末尾に入る', async () => {
    const root = await create('root')
    await create('c1', root)
    await create('c2', root)
    await create('r2')
    expect(await tree()).toEqual({ null: ['root', 'r2'], [root]: ['c1', 'c2'] })
  })

  it('index で兄弟の中の位置を指定できる(先頭・中間・末尾)', async () => {
    const a = await create('a')
    await create('b')
    const c = await create('c')
    await api.call('POST', `pages/${c}/move`, { parent_id: null, index: 0 })
    expect((await tree()).null).toEqual(['c', 'a', 'b'])
    await api.call('POST', `pages/${c}/move`, { parent_id: null, index: 1 })
    expect((await tree()).null).toEqual(['a', 'c', 'b'])
    await api.call('POST', `pages/${a}/move`, { parent_id: null, index: 99 })
    expect((await tree()).null).toEqual(['c', 'b', 'a'])
  })

  it('同じ隙間に何度挿入しても順序が崩れない(位置の振り直し)', async () => {
    const first = await create('first')
    await create('last')
    let prev = first
    for (let i = 0; i < 70; i++) {
      const id = await create(`x${i}`)
      // first の直後(index 1)に入れ続けると、隙間が半分ずつ狭くなる
      const r = await api.call('POST', `pages/${id}/move`, { parent_id: null, index: 1 })
      expect(r.status).toBe(200)
      prev = id
    }
    const titles = (await tree()).null
    expect(titles[0]).toBe('first')
    expect(titles[1]).toBe('x69')
    expect(titles.at(-1)).toBe('last')
    expect(new Set(titles).size).toBe(72)
    expect(prev).toBeGreaterThan(0)
  })

  it('別の親の下へ移せる。移動しても本文の版は変わらない', async () => {
    const a = await create('a')
    const b = await create('b')
    const r = await api.call('POST', `pages/${b}/move`, { parent_id: a, index: 0 })
    expect(r.json).toMatchObject({ parent_id: a, version: 1 })
  })

  it('自分自身や子孫の下へは移せない', async () => {
    const a = await create('a')
    const b = await create('b', a)
    const c = await create('c', b)
    expect((await api.call('POST', `pages/${a}/move`, { parent_id: a, index: 0 })).status).toBe(400)
    expect((await api.call('POST', `pages/${a}/move`, { parent_id: c, index: 0 })).status).toBe(400)
    expect(await tree()).toEqual({ null: ['a'], [a]: ['b'], [b]: ['c'] })
  })
})

describe('ゴミ箱', () => {
  it('削除すると子孫も一覧から消え、ゴミ箱には起点だけが出る', async () => {
    const a = await create('a')
    const b = await create('b', a)
    await create('c', b)
    await create('keep')
    expect((await api.call('DELETE', `pages/${a}`)).status).toBe(204)
    expect(await tree()).toEqual({ null: ['keep'] })
    expect((await api.call('GET', `pages/${b}`)).status).toBe(404)
    const trash = (await api.call('GET', 'trash')).json
    expect(trash.map((t: { title: string }) => t.title)).toEqual(['a'])
  })

  it('戻すと子孫も一緒に戻る', async () => {
    const a = await create('a')
    const b = await create('b', a)
    await api.call('DELETE', `pages/${a}`)
    expect((await api.call('POST', `pages/${a}/restore`)).status).toBe(200)
    expect(await tree()).toEqual({ null: ['a'], [a]: ['b'] })
    expect((await api.call('GET', `pages/${b}`)).status).toBe(200)
  })

  it('先に個別に削除した子は、親を戻しても戻らない', async () => {
    const a = await create('a')
    const b = await create('b', a)
    await api.call('DELETE', `pages/${b}`)
    await new Promise((r) => setTimeout(r, 1100)) // deleted_at を別の時刻にする
    await api.call('DELETE', `pages/${a}`)
    await api.call('POST', `pages/${a}/restore`)
    expect(await tree()).toEqual({ null: ['a'] })
    expect((await api.call('GET', 'trash')).json.map((t: { title: string }) => t.title)).toEqual(['b'])
  })

  it('親がゴミ箱の中なら、一番上の階層に戻す', async () => {
    const a = await create('a')
    const b = await create('b', a)
    await api.call('DELETE', `pages/${b}`)
    await new Promise((r) => setTimeout(r, 1100))
    await api.call('DELETE', `pages/${a}`)
    const r = await api.call('POST', `pages/${b}/restore`)
    expect(r.json.parent_id).toBeNull()
  })

  it('完全に削除すると、子孫と履歴も消える。ゴミ箱にないページは消せない', async () => {
    const r = await api.call('POST', 'pages', { title: 'a', body: 'v1' })
    const a = r.json.id
    await api.call('PUT', `pages/${a}`, { title: 'a', body: 'v2', base_version: 1 })
    const b = await create('b', a)
    expect((await api.call('DELETE', `trash/${a}`)).status).toBe(404)
    await api.call('DELETE', `pages/${a}`)
    expect((await api.call('DELETE', `trash/${a}`)).status).toBe(204)
    expect((await api.call('GET', 'trash')).json).toEqual([])
    expect((await api.call('POST', `pages/${b}/restore`)).status).toBe(404)
  })

  it('ゴミ箱の中のページは保存も移動もできない', async () => {
    const a = await create('a')
    await api.call('DELETE', `pages/${a}`)
    expect((await api.call('PUT', `pages/${a}`, { title: 'a', body: 'x', base_version: 1 })).status).toBe(404)
    expect((await api.call('POST', `pages/${a}/move`, { parent_id: null, index: 0 })).status).toBe(404)
    expect((await api.call('POST', 'pages', { title: 'x', parent_id: a })).status).toBe(404)
  })
})
