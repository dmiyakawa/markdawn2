import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, type Page } from '../api'
import { PageSession, type Saver } from '../autosave'

const page = (over: Partial<Page> = {}): Page => ({
  id: 1, parent_id: null, position: 1, title: 't', body: 'b', version: 1,
  created_at: '', updated_at: '', created_by: '', updated_by: '', ...over,
})

/** 呼ばれた内容を記録し、応答はテスト側から返すサーバの代わり */
class FakeSaver implements Saver {
  calls: { title: string; body: string; base_version: number; force?: boolean }[] = []
  private pending: { resolve: (p: Page) => void; reject: (e: unknown) => void }[] = []
  savePage(_id: number, data: FakeSaver['calls'][number]) {
    this.calls.push(data)
    return new Promise<Page>((resolve, reject) => this.pending.push({ resolve, reject }))
  }
  async ok(version: number) {
    const c = this.calls.at(-1)!
    this.pending.shift()!.resolve(page({ title: c.title, body: c.body, version }))
    await vi.runAllTimersAsync().catch(() => {})
    await flushMicrotasks()
  }
  async fail(e: unknown) {
    this.pending.shift()!.reject(e)
    await flushMicrotasks()
  }
}

async function flushMicrotasks() {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

let saver: FakeSaver
let s: PageSession

beforeEach(() => {
  vi.useFakeTimers()
  saver = new FakeSaver()
  s = new PageSession(page(), saver, { delayMs: 2000, retryMs: [1000, 5000] })
})
afterEach(() => {
  s.dispose()
  vi.useRealTimers()
})

describe('PageSession', () => {
  it('入力が止まってから delayMs 後に1回だけ保存する', async () => {
    s.edit({ body: 'b1' })
    await vi.advanceTimersByTimeAsync(1500)
    s.edit({ body: 'b12' })
    await vi.advanceTimersByTimeAsync(1999)
    expect(saver.calls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(saver.calls).toEqual([{ title: 't', body: 'b12', base_version: 1, force: false }])
    expect(s.snapshot().state).toBe('saving')
    await saver.ok(2)
    expect(s.snapshot().state).toBe('saved')
    expect(s.hasUnsaved).toBe(false)
  })

  it('元の内容に戻したら保存しない', async () => {
    s.edit({ body: 'x' })
    s.edit({ body: 'b' })
    await vi.advanceTimersByTimeAsync(5000)
    expect(saver.calls).toHaveLength(0)
    expect(s.snapshot().state).toBe('saved')
  })

  it('送信中の入力は、終わった後に新しい版を基準にして送る', async () => {
    s.edit({ body: 'b1' })
    await vi.advanceTimersByTimeAsync(2000)
    s.edit({ body: 'b2' })
    await vi.advanceTimersByTimeAsync(5000)
    expect(saver.calls).toHaveLength(1) // 送信中は2つ目を送らない
    await saver.ok(2)
    expect(s.snapshot().state).toBe('saving')
    expect(saver.calls[1]).toMatchObject({ body: 'b2', base_version: 2 })
    await saver.ok(3)
    expect(s.snapshot().state).toBe('saved')
  })

  it('409 なら自動保存を止め、theirs でサーバの内容を採る', async () => {
    s.edit({ body: 'mine' })
    await vi.advanceTimersByTimeAsync(2000)
    await saver.fail(new ApiError(409, 'conflict', 'c', page({ body: 'theirs', version: 5 })))
    expect(s.snapshot()).toMatchObject({ state: 'conflict', conflict: { body: 'theirs' } })
    s.edit({ body: 'mine2' })
    await vi.advanceTimersByTimeAsync(10000)
    expect(saver.calls).toHaveLength(1)
    await s.resolveConflict('theirs')
    expect(s.snapshot()).toMatchObject({ state: 'saved', body: 'theirs' })
    // 以降はサーバの版を基準に保存する
    s.edit({ body: 'next' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(saver.calls[1]).toMatchObject({ body: 'next', base_version: 5, force: false })
  })

  it('mine ならこちらの内容を force で送る', async () => {
    s.edit({ body: 'mine' })
    await vi.advanceTimersByTimeAsync(2000)
    await saver.fail(new ApiError(409, 'conflict', 'c', page({ body: 'theirs', version: 5 })))
    const done = s.resolveConflict('mine')
    expect(saver.calls[1]).toMatchObject({ body: 'mine', base_version: 5, force: true })
    await saver.ok(6)
    await done
    expect(s.snapshot().state).toBe('saved')
  })

  it('通信の失敗は間隔を空けて再試行する。404 は再試行しない', async () => {
    s.edit({ body: 'x' })
    await vi.advanceTimersByTimeAsync(2000)
    await saver.fail(new ApiError(0, 'network', '接続できません'))
    expect(s.snapshot()).toMatchObject({ state: 'error', error: '接続できません' })
    expect(s.hasUnsaved).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(saver.calls).toHaveLength(2)
    await saver.fail(new ApiError(404, 'not_found', 'ページがありません'))
    await vi.advanceTimersByTimeAsync(60000)
    expect(saver.calls).toHaveLength(2)
  })

  it('ログインの期限切れ(401)は再試行し、ログインし直した後の flush ですぐ保存できる', async () => {
    s.edit({ body: 'x' })
    await vi.advanceTimersByTimeAsync(2000)
    await saver.fail(new ApiError(401, 'unauthenticated', 'ログインの期限が切れています'))
    expect(s.snapshot()).toMatchObject({ state: 'error', error: 'ログインの期限が切れています' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(saver.calls).toHaveLength(2)
    await saver.fail(new ApiError(401, 'unauthenticated', 'ログインの期限が切れています'))
    // 次の再試行(5秒後)を待たずに、ログインし直したところで送る
    const done = s.flush()
    expect(saver.calls).toHaveLength(3)
    await saver.ok(2)
    await done
    expect(s.snapshot().state).toBe('saved')
    expect(s.hasUnsaved).toBe(false)
  })

  it('flush は待たずに送り、保存が終わるまで待つ', async () => {
    s.edit({ title: 't2' })
    const done = s.flush()
    expect(saver.calls).toEqual([{ title: 't2', body: 'b', base_version: 1, force: false }])
    let finished = false
    void done.then(() => (finished = true))
    await flushMicrotasks()
    expect(finished).toBe(false)
    await saver.ok(2)
    await done
    expect(s.hasUnsaved).toBe(false)
  })
})
