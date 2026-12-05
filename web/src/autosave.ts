// 1ページ分の編集内容と、サーバへの自動保存を管理する。Vue には依存しない。
//
// 決まりごと(docs/design.md「保存の流れ」)
// - 入力が delayMs 止まったら保存する
// - 送信は同時に1つまで。送信中に入力があれば、終わった後にもう一度送る
// - 409(他の場所で更新された)なら自動保存を止め、どちらを残すか選ばせる
// - 通信の失敗は、間隔を空けて再試行する

import { ApiError, type Page } from './api'

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict'

export interface Saver {
  savePage(id: number, data: { title: string; body: string; base_version: number; force?: boolean }): Promise<Page>
}

export interface SessionSnapshot {
  state: SaveState
  title: string
  body: string
  /** state が error のときの説明 */
  error: string | null
  /** state が conflict のときのサーバ側の内容 */
  conflict: Page | null
}

export interface SessionOptions {
  delayMs?: number
  /** 通信に失敗したときの再試行の間隔(回数ごと)。最後の値を繰り返す */
  retryMs?: number[]
}

export class PageSession {
  readonly id: number
  private title: string
  private body: string
  private version: number
  /** サーバに保存済みとわかっている内容 */
  private savedTitle: string
  private savedBody: string
  private state: SaveState = 'saved'
  private error: string | null = null
  private conflict: Page | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private inFlight: Promise<void> | null = null
  private failures = 0
  private disposed = false
  private listeners = new Set<(s: SessionSnapshot) => void>()
  private readonly delayMs: number
  private readonly retryMs: number[]

  constructor(
    page: Page,
    private readonly saver: Saver,
    opts: SessionOptions = {},
  ) {
    this.id = page.id
    this.title = this.savedTitle = page.title
    this.body = this.savedBody = page.body
    this.version = page.version
    this.delayMs = opts.delayMs ?? 2000
    this.retryMs = opts.retryMs ?? [3000, 10000, 30000]
  }

  snapshot(): SessionSnapshot {
    return { state: this.state, title: this.title, body: this.body, error: this.error, conflict: this.conflict }
  }

  subscribe(fn: (s: SessionSnapshot) => void): () => void {
    this.listeners.add(fn)
    fn(this.snapshot())
    return () => this.listeners.delete(fn)
  }

  /** サーバで確認済みの版。履歴の版に戻すときの base_version に使う */
  get baseVersion(): number {
    return this.version
  }

  /** 保存されていない変更があるか(画面を離れるときの警告に使う) */
  get hasUnsaved(): boolean {
    return this.title !== this.savedTitle || this.body !== this.savedBody
  }

  edit(change: { title?: string; body?: string }): void {
    if (this.disposed) return
    if (change.title !== undefined) this.title = change.title
    if (change.body !== undefined) this.body = change.body
    if (this.state === 'conflict') {
      // 衝突の解決を待つ間も編集内容は持っておくが、送らない
      this.emit()
      return
    }
    if (!this.hasUnsaved) {
      this.clearTimer()
      if (!this.inFlight) this.setState('saved')
      return
    }
    if (!this.inFlight) this.setState('dirty')
    this.schedule(this.delayMs)
  }

  /** 待たずに今すぐ保存し、終わるまで待つ。ページを切り替える前に呼ぶ */
  async flush(): Promise<void> {
    this.clearTimer()
    while (!this.disposed) {
      if (this.inFlight) {
        await this.inFlight
        continue
      }
      if (this.state === 'conflict' || !this.hasUnsaved) return
      await this.send(false)
      if (this.state === 'error') return
    }
  }

  /** 衝突の解決。theirs ならサーバの内容を採り、mine ならこちらの内容で上書きする */
  async resolveConflict(choice: 'theirs' | 'mine'): Promise<void> {
    const server = this.conflict
    if (this.state !== 'conflict' || !server) return
    this.conflict = null
    this.version = server.version
    this.savedTitle = server.title
    this.savedBody = server.body
    if (choice === 'theirs') {
      this.title = server.title
      this.body = server.body
      this.setState('saved')
      return
    }
    this.setState('dirty')
    await this.send(true)
  }

  dispose(): void {
    this.disposed = true
    this.clearTimer()
    this.listeners.clear()
  }

  private schedule(ms: number): void {
    this.clearTimer()
    this.timer = setTimeout(() => {
      this.timer = null
      void this.send(false)
    }, ms)
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }

  private send(force: boolean): Promise<void> {
    if (this.inFlight || this.disposed) return this.inFlight ?? Promise.resolve()
    const sent = { title: this.title, body: this.body }
    this.setState('saving')
    this.inFlight = (async () => {
      try {
        const page = await this.saver.savePage(this.id, { ...sent, base_version: this.version, force })
        this.version = page.version
        this.savedTitle = sent.title
        this.savedBody = sent.body
        this.failures = 0
        this.error = null
      } catch (e) {
        this.onSendError(e)
      } finally {
        this.inFlight = null
      }
      if (this.disposed || this.state === 'conflict' || this.state === 'error') return
      if (this.hasUnsaved) {
        // 送信中に入力があった
        this.setState('dirty')
        this.schedule(this.delayMs)
      } else {
        this.setState('saved')
      }
    })()
    return this.inFlight
  }

  private onSendError(e: unknown): void {
    if (e instanceof ApiError && e.status === 409 && e.current) {
      this.clearTimer()
      this.conflict = e.current
      this.setState('conflict')
      return
    }
    const message = e instanceof Error ? e.message : String(e)
    this.error = message
    this.setState('error')
    // ページが消えた、入力が不正などは再試行しても直らない。
    // ログインの期限切れ(401)は、別のタブでログインし直せば通るので再試行する
    const retryable = !(e instanceof ApiError) || e.status === 0 || e.status === 401 || e.status >= 500
    if (retryable && !this.disposed) {
      const wait = this.retryMs[Math.min(this.failures, this.retryMs.length - 1)]
      this.failures++
      this.schedule(wait)
    }
  }

  private setState(state: SaveState): void {
    this.state = state
    this.emit()
  }

  private emit(): void {
    const s = this.snapshot()
    for (const fn of this.listeners) fn(s)
  }
}
