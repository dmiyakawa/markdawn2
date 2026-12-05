// サーバ API の呼び出し。パスは index.html からの相対(api.php/...)で、置き場所に依存しない。

export interface PageSummary {
  id: number
  parent_id: number | null
  position: number
  title: string
  updated_at: string
}

export interface Page extends PageSummary {
  body: string
  version: number
  created_at: string
  created_by: string
  updated_by: string
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** 409 のときのサーバ側の最新内容 */
    readonly current?: Page,
  ) {
    super(message)
  }
}

const API = 'api.php'

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'X-Requested-With': 'markdawn2' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  let res: Response
  try {
    res = await fetch(`${API}/${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    })
  } catch {
    throw new ApiError(0, 'network', 'サーバに接続できません')
  }
  if (res.status === 204) return undefined as T
  const text = await res.text()
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    // ログインの期限切れで OIDC のログイン画面(HTML)が返ってきた場合など
    throw new ApiError(res.status, 'not_json', `サーバの応答を読めません (HTTP ${res.status})。ログインし直してください`)
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string; current?: Page } }).error ?? {}
    throw new ApiError(res.status, err.code ?? 'unknown', err.message ?? `HTTP ${res.status}`, err.current)
  }
  return data as T
}

export const api = {
  listPages: () => request<PageSummary[]>('GET', 'pages'),
  getPage: (id: number) => request<Page>('GET', `pages/${id}`),
  createPage: (parent_id: number | null, title = '') => request<Page>('POST', 'pages', { parent_id, title }),
  savePage: (id: number, data: { title: string; body: string; base_version: number; force?: boolean }) =>
    request<Page>('PUT', `pages/${id}`, data),
  movePage: (id: number, parent_id: number | null, index: number) =>
    request<Page>('POST', `pages/${id}/move`, { parent_id, index }),
}

export type Api = typeof api
