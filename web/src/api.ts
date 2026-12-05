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

export interface TrashItem {
  id: number
  parent_id: number | null
  title: string
  deleted_at: string
}

export interface RevisionSummary {
  id: number
  page_id: number
  version: number
  title: string
  created_at: string
  created_by: string
}

export interface Revision extends RevisionSummary {
  body: string
}

export interface SearchHit {
  id: number
  parent_id: number | null
  title: string
  snippet: string
  updated_at: string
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

// ログインの期限切れ。mod_auth_openidc は、画面の遷移でない(fetch の)リクエストには
// ログイン画面へ転送せずに 401 を返す。そのときと、通じるようになったときを知らせる
let authLost = false
const authListeners = new Set<(lost: boolean) => void>()

/** ログインが切れた(true)/通じるようになった(false)ときに呼ばれる。解除する関数を返す */
export function onAuthChange(fn: (lost: boolean) => void): () => void {
  authListeners.add(fn)
  return () => authListeners.delete(fn)
}

function setAuthLost(lost: boolean) {
  if (lost === authLost) return
  authLost = lost
  for (const fn of authListeners) fn(lost)
}

const AUTH_MESSAGE = 'ログインの期限が切れています'

export interface UploadedImage {
  url: string
  sha256: string
  mime: string
  size: number
  width: number
  height: number
}

/** body が FormData ならそのまま(multipart)、それ以外は JSON で送る */
async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'X-Requested-With': 'markdawn2' }
  let payload: BodyInit | undefined
  if (body instanceof FormData) {
    payload = body
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  let res: Response
  try {
    res = await fetch(`${API}/${path}`, { method, headers, body: payload, credentials: 'same-origin' })
  } catch {
    throw new ApiError(0, 'network', 'サーバに接続できません')
  }
  if (res.status === 401) {
    setAuthLost(true)
    throw new ApiError(401, 'unauthenticated', AUTH_MESSAGE)
  }
  if (res.status === 204) {
    setAuthLost(false)
    return undefined as T
  }
  const text = await res.text()
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    // JSON でないのは、OIDC のログイン画面(HTML)が返ってきたとき。401 と同じに扱う
    setAuthLost(true)
    throw new ApiError(401, 'unauthenticated', AUTH_MESSAGE)
  }
  setAuthLost(false)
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
  trashPage: (id: number) => request<void>('DELETE', `pages/${id}`),
  listTrash: () => request<TrashItem[]>('GET', 'trash'),
  restorePage: (id: number) => request<Page>('POST', `pages/${id}/restore`),
  purgePage: (id: number) => request<void>('DELETE', `trash/${id}`),
  listRevisions: (pageId: number) => request<RevisionSummary[]>('GET', `pages/${pageId}/revisions`),
  getRevision: (id: number) => request<Revision>('GET', `revisions/${id}`),
  restoreRevision: (id: number, base_version: number) =>
    request<Page>('POST', `revisions/${id}/restore`, { base_version }),
  search: (q: string) => request<SearchHit[]>('GET', `search?q=${encodeURIComponent(q)}`),
  uploadImage: (file: File) => {
    const form = new FormData()
    form.append('file', file, file.name || 'image')
    return request<UploadedImage>('POST', 'images', form)
  },
}

export type Api = typeof api
