// API のテスト用に、一時ディレクトリの DB で PHP の組み込みサーバを起動する
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const API_DIR = resolve(import.meta.dirname, '../../api')
const ROUTER = resolve(import.meta.dirname, '../../scripts/dev-router.php')
export const TEST_USER = 'tester@example.com'

export interface ApiServer {
  dataDir: string
  /** api.php を基準にしたパスで呼ぶ。body を渡すと JSON で送る */
  call(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<ApiResponse>
  /** multipart の file 欄でファイルを送る */
  upload(bytes: Uint8Array, filename: string, type: string, headers?: Record<string, string>): Promise<ApiResponse>
  /** api.php と同じ階層からの相対パスで GET する(files/... の確認用) */
  fetchRaw(path: string): Promise<Response>
  stop(): Promise<void>
}

export interface ApiResponse {
  status: number
  // テストでは中身を自由に調べたいので any にする
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any
  headers: Headers
}

function freePort(): Promise<number> {
  return new Promise((ok, ng) => {
    const s = createServer()
    s.once('error', ng)
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address()
      s.close(() => (typeof addr === 'object' && addr ? ok(addr.port) : ng(new Error('no port'))))
    })
  })
}

async function waitUntilUp(base: string, proc: ChildProcess): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) throw new Error(`php -S が終了しました (code ${proc.exitCode})`)
    try {
      await fetch(`${base}/api.php/pages`)
      return
    } catch {
      await new Promise((r) => setTimeout(r, 50))
    }
  }
  throw new Error('php -S が起動しません')
}

export async function startServer(opts: { user?: string } = {}): Promise<ApiServer> {
  const dataDir = mkdtempSync(join(tmpdir(), 'markdawn2-test-'))
  const port = await freePort()
  const proc = spawn(
    'php',
    // 本番の Apache 設定と同じく、アップロードの上限を画像の上限(20MB)より大きくする
    ['-d', 'upload_max_filesize=21M', '-d', 'post_max_size=22M', '-S', `127.0.0.1:${port}`, '-t', API_DIR, ROUTER],
    {
    env: {
      ...process.env,
      MARKDAWN2_DATA_DIR: dataDir,
      MARKDAWN2_DEV_USER: opts.user ?? TEST_USER,
      // 同時実行のテストのため、複数のワーカーで処理させる
      PHP_CLI_SERVER_WORKERS: '4',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
    },
  )
  let stderr = ''
  proc.stderr?.on('data', (d) => (stderr += String(d)))
  const base = `http://127.0.0.1:${port}`
  await waitUntilUp(base, proc)

  return {
    dataDir,
    async call(method, path, body, headers = {}) {
      const h: Record<string, string> = { 'X-Requested-With': 'markdawn2', ...headers }
      let payload: string | undefined
      if (body !== undefined) {
        h['Content-Type'] ??= 'application/json'
        payload = typeof body === 'string' ? body : JSON.stringify(body)
      }
      return toApiResponse(await fetch(`${base}/api.php/${path}`, { method, headers: h, body: payload }))
    },
    async upload(bytes, filename, type, headers = {}) {
      const form = new FormData()
      form.append('file', new Blob([bytes], { type }), filename)
      const h = { 'X-Requested-With': 'markdawn2', ...headers }
      return toApiResponse(await fetch(`${base}/api.php/images`, { method: 'POST', headers: h, body: form }))
    },
    fetchRaw(path) {
      return fetch(`${base}/${path}`)
    },
    async stop() {
      proc.kill()
      await new Promise((r) => proc.once('exit', r))
      rmSync(dataDir, { recursive: true, force: true })
    },
  }

  async function toApiResponse(res: Response): Promise<ApiResponse> {
      const text = await res.text()
      let json: unknown = null
      if (text !== '') {
        try {
          json = JSON.parse(text)
        } catch {
          throw new Error(`JSON ではない応答 (${res.status}): ${text}\n--- php stderr ---\n${stderr}`)
        }
      }
      return { status: res.status, json, headers: res.headers }
  }
}
