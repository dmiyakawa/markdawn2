<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api, onAuthChange, type PageSummary, type SearchHit } from './api'
import { ancestorIds, buildTree, dropDestination, homePageId, type DropPlace } from './tree'
import { installDragAutoScroll } from './dragAutoScroll'
import PageEditor from './components/PageEditor.vue'
import TreeItem from './components/TreeItem.vue'
import TrashView from './components/TrashView.vue'

type Route = { kind: 'home' } | { kind: 'page'; id: number } | { kind: 'trash' }

const EXPANDED_KEY = 'markdawn2.expanded'
/** 最後に開いていたページ。トップページに来たときに開く(このブラウザだけで覚える) */
const LAST_PAGE_KEY = 'markdawn2.lastPage'

const pages = ref<PageSummary[]>([])
const listError = ref<string | null>(null)
const tree = computed(() => buildTree(pages.value))
const expanded = ref(new Set<number>(loadExpanded()))
const draggingId = ref<number | null>(null)
/** ログインの期限が切れて、サーバと通信できない */
const authLost = ref(false)
let authChannel: BroadcastChannel | null = null
let offAuthChange: (() => void) | null = null
let uninstallDragAutoScroll: (() => void) | null = null

/** 別のタブでログインし直す。このタブは読み直さないので、保存されていない変更は残る */
function relogin() {
  window.open('relogin.html', 'markdawn2-relogin')
}

/** ログインし直したと思われるとき(知らせが来た、このタブに戻った)に、止まっていた通信をやり直す */
async function retryAfterRelogin() {
  if (!authLost.value) return
  await reloadList()
  if (!authLost.value) await editor.value?.retry()
}

function onVisibilityChange() {
  if (document.visibilityState === 'visible') void retryAfterRelogin()
}

/** 狭い画面でサイドバーを開いているか(広い画面では常に表示) */
const sidebarOpen = ref(false)

/** サイドバーの中のリンクを押したら閉じる。今のページのリンクでは URL が変わらず hashchange が来ないので、ここで閉じる */
function onSidebarClick(e: MouseEvent) {
  if ((e.target as HTMLElement).closest('a')) sidebarOpen.value = false
}

/** 表示中の画面。URL が変わっても、編集中のページの保存が終わるまでは切り替えない */
const route = ref<Route>({ kind: 'home' })
const currentId = computed(() => (route.value.kind === 'page' ? route.value.id : null))
/** 履歴の版に戻したときなどに、編集画面を作り直すための番号 */
const editorGeneration = ref(0)
const editor = ref<InstanceType<typeof PageEditor>>()

// 検索(F7)。入力が止まってから問い合わせ、古い応答は捨てる
const query = ref('')
const hits = ref<SearchHit[] | null>(null)
const searchError = ref<string | null>(null)
let searchTimer: ReturnType<typeof setTimeout> | null = null
let searchSeq = 0

function onQueryInput(e: Event) {
  query.value = (e.target as HTMLInputElement).value
  if (searchTimer) clearTimeout(searchTimer)
  if (query.value.trim() === '') {
    hits.value = null
    searchError.value = null
    return
  }
  searchTimer = setTimeout(runSearch, 300)
}

async function runSearch() {
  const seq = ++searchSeq
  try {
    const r = await api.search(query.value)
    if (seq === searchSeq) {
      hits.value = r
      searchError.value = null
    }
  } catch (e) {
    if (seq === searchSeq) searchError.value = e instanceof Error ? e.message : String(e)
  }
}

function clearSearch() {
  query.value = ''
  hits.value = null
  searchError.value = null
}

/** snippet を、検索語の部分とそれ以外に分ける(強調表示用。v-html は使わない) */
function highlight(text: string): { text: string; hit: boolean }[] {
  const terms = query.value.split(/[\s　]+/).filter((t) => t !== '')
  if (terms.length === 0) return [{ text, hit: false }]
  const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi')
  return text
    .split(re)
    .filter((part) => part !== '')
    .map((part) => ({ text: part, hit: terms.some((t) => t.toLowerCase() === part.toLowerCase()) }))
}

function loadExpanded(): number[] {
  try {
    const v = JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x) => typeof x === 'number') : []
  } catch {
    return []
  }
}

function saveExpanded() {
  localStorage.setItem(EXPANDED_KEY, JSON.stringify([...expanded.value]))
}

function toggle(id: number) {
  const s = new Set(expanded.value)
  if (s.has(id)) s.delete(id)
  else s.add(id)
  expanded.value = s
  saveExpanded()
}

function expandTo(id: number) {
  const s = new Set(expanded.value)
  ancestorIds(pages.value, id).forEach((a) => s.add(a))
  expanded.value = s
  saveExpanded()
}

function routeFromHash(): Route {
  const m = location.hash.match(/^#\/p\/(\d+)$/)
  if (m) return { kind: 'page', id: Number(m[1]) }
  if (location.hash === '#/trash') return { kind: 'trash' }
  return { kind: 'home' }
}

function loadLastPage(): number | null {
  const v = Number(localStorage.getItem(LAST_PAGE_KEY))
  return Number.isInteger(v) && v > 0 ? v : null
}

/** トップページなら、代わりに開くページ(最後に開いていたページ、なければ先頭のページ)。ページがなければそのまま */
function homeTarget(r: Route): Route {
  if (r.kind !== 'home') return r
  const id = homePageId(pages.value, loadLastPage())
  return id === null ? r : { kind: 'page', id }
}

/** homeTarget に加えて、URL もそのページに置き換える。「戻る」でトップページへ戻って、また飛ばされることはない */
function resolveHome(r: Route): Route {
  const t = homeTarget(r)
  if (t !== r) history.replaceState(null, '', hashOf(t))
  return t
}

function sameRoute(a: Route, b: Route): boolean {
  return a.kind === b.kind && (a.kind !== 'page' || (b.kind === 'page' && a.id === b.id))
}

function hashOf(r: Route): string {
  return r.kind === 'page' ? `#/p/${r.id}` : r.kind === 'trash' ? '#/trash' : '#/'
}

async function reloadList() {
  try {
    pages.value = await api.listPages()
    listError.value = null
  } catch (e) {
    listError.value = e instanceof Error ? e.message : String(e)
  }
}

let navigating = false
async function onHashChange() {
  if (navigating) return
  const target = homeTarget(routeFromHash())
  if (sameRoute(target, route.value)) {
    // トップページ(#/)を開いたが、開くページが今のページだった。URL だけ今のページに戻す
    if (location.hash !== hashOf(target)) history.replaceState(null, '', hashOf(target))
    return
  }
  navigating = true
  try {
    const ok = (await editor.value?.flush()) ?? true
    if (!ok && !confirm('保存できていない変更があります。このまま移動すると失われます。移動しますか?')) {
      history.replaceState(null, '', hashOf(route.value))
      return
    }
    route.value = resolveHome(routeFromHash())
    sidebarOpen.value = false
    if (currentId.value !== null) expandTo(currentId.value)
  } finally {
    navigating = false
  }
  // 保存を待つ間に、さらに別の画面が選ばれていたら追いかける
  if (!sameRoute(homeTarget(routeFromHash()), route.value)) void onHashChange()
}

function onBeforeUnload(e: BeforeUnloadEvent) {
  if (editor.value?.hasUnsaved()) {
    e.preventDefault()
  }
}

async function createPage(parentId: number | null) {
  try {
    const page = await api.createPage(parentId)
    pages.value = [...pages.value, page]
    if (parentId !== null) expandTo(page.id)
    location.hash = `#/p/${page.id}`
  } catch (e) {
    alert(`ページを作れませんでした: ${e instanceof Error ? e.message : e}`)
  }
}

function onSaved(p: { id: number; title: string; updated_at: string }) {
  pages.value = pages.value.map((x) => (x.id === p.id ? { ...x, title: p.title, updated_at: p.updated_at } : x))
}

function onReload() {
  editorGeneration.value++
}

async function onDeleted() {
  await reloadList()
  // 編集画面はもう保存するものがないので、確認なしで離れる。消したページは一覧にないので、先頭のページへ
  history.replaceState(null, '', '#/')
  route.value = resolveHome({ kind: 'home' })
  if (currentId.value !== null) expandTo(currentId.value)
}

async function onTrashChanged(restoredId?: number) {
  await reloadList()
  if (restoredId !== undefined) location.hash = `#/p/${restoredId}`
}

async function moveTo(draggedId: number, dest: { parent_id: number | null; index: number }) {
  try {
    await api.movePage(draggedId, dest.parent_id, dest.index)
  } catch (e) {
    alert(`移動できませんでした: ${e instanceof Error ? e.message : e}`)
  }
  await reloadList()
  if (dest.parent_id !== null) expandTo(draggedId)
}

function onDrop(targetId: number, place: DropPlace) {
  const dragged = draggingId.value
  draggingId.value = null
  if (dragged === null) return
  const dest = dropDestination(pages.value, dragged, targetId, place)
  if (dest) void moveTo(dragged, dest)
}

/** 木の下の空いたところに落としたら、一番上の階層の末尾へ */
function onDropToRootEnd(e: DragEvent) {
  const dragged = draggingId.value
  if (dragged === null || e.target !== e.currentTarget) return
  e.preventDefault()
  draggingId.value = null
  const roots = pages.value.filter((p) => p.parent_id === null && p.id !== dragged)
  void moveTo(dragged, { parent_id: null, index: roots.length })
}

onMounted(async () => {
  window.addEventListener('hashchange', onHashChange)
  window.addEventListener('beforeunload', onBeforeUnload)
  window.addEventListener('focus', retryAfterRelogin)
  document.addEventListener('visibilitychange', onVisibilityChange)
  offAuthChange = onAuthChange((lost) => (authLost.value = lost))
  uninstallDragAutoScroll = installDragAutoScroll()
  if ('BroadcastChannel' in window) {
    authChannel = new BroadcastChannel('markdawn2-auth')
    authChannel.onmessage = () => void retryAfterRelogin()
  }
  await reloadList()
  route.value = resolveHome(routeFromHash())
  if (currentId.value !== null) expandTo(currentId.value)
})

watch(currentId, (id) => {
  if (id !== null) localStorage.setItem(LAST_PAGE_KEY, String(id))
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', onHashChange)
  window.removeEventListener('beforeunload', onBeforeUnload)
  window.removeEventListener('focus', retryAfterRelogin)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  offAuthChange?.()
  uninstallDragAutoScroll?.()
  authChannel?.close()
})
</script>

<template>
  <div class="layout" :class="{ 'sidebar-open': sidebarOpen }">
    <nav class="sidebar" aria-label="ページ一覧" @click="onSidebarClick" @keydown.esc="sidebarOpen = false">
      <div class="sidebar-header">
        <span class="app-title">
          <a class="up-link" href="../" title="restricted/ に戻る" aria-label="restricted/ に戻る">《</a>
          <a class="app-name" href="#/">markdawn2</a>
        </span>
        <button type="button" class="new-page" @click="createPage(null)">+ 新しいページ</button>
        <button type="button" class="sidebar-close" aria-label="ページ一覧を閉じる" @click="sidebarOpen = false">×</button>
      </div>
      <div class="search">
        <input
          type="search"
          class="search-input"
          placeholder="検索"
          aria-label="検索"
          :value="query"
          @input="onQueryInput"
          @keydown.esc="clearSearch"
        />
      </div>
      <p v-if="listError" class="list-error">一覧を読めません: {{ listError }}</p>
      <div v-if="query.trim() !== ''" class="search-results" aria-live="polite">
        <p v-if="searchError" class="list-error">検索できません: {{ searchError }}</p>
        <p v-else-if="hits && hits.length === 0" class="muted search-empty">見つかりませんでした</p>
        <ul v-else-if="hits">
          <li v-for="h in hits" :key="h.id">
            <a :href="`#/p/${h.id}`" class="search-hit" :class="{ current: currentId === h.id }">
              <span class="search-hit-title">
                <template v-for="(part, i) in highlight(h.title || '無題')" :key="i">
                  <mark v-if="part.hit">{{ part.text }}</mark><template v-else>{{ part.text }}</template>
                </template>
              </span>
              <span class="search-hit-snippet">
                <template v-for="(part, i) in highlight(h.snippet)" :key="i">
                  <mark v-if="part.hit">{{ part.text }}</mark><template v-else>{{ part.text }}</template>
                </template>
              </span>
            </a>
          </li>
        </ul>
      </div>
      <ul
        v-show="query.trim() === ''"
        class="tree"
        role="tree"
        @dragover="(e) => draggingId !== null && e.target === e.currentTarget && e.preventDefault()"
        @drop="onDropToRootEnd"
      >
        <TreeItem
          v-for="node in tree"
          :key="node.page.id"
          :node="node"
          :depth="0"
          :current-id="currentId"
          :expanded="expanded"
          :dragging-id="draggingId"
          @toggle="toggle"
          @add-child="createPage"
          @drag-start="(id) => (draggingId = id)"
          @drag-end="draggingId = null"
          @drop="onDrop"
        />
      </ul>
      <a class="trash-link" href="#/trash" :class="{ current: route.kind === 'trash' }">ゴミ箱</a>
    </nav>
    <!-- 狭い画面でサイドバーを開いているとき、外側を押したら閉じる -->
    <div v-if="sidebarOpen" class="sidebar-backdrop" @click="sidebarOpen = false"></div>
    <main class="main">
      <button type="button" class="sidebar-toggle" aria-label="ページ一覧を開く" @click="sidebarOpen = true">☰</button>
      <div v-if="authLost" class="auth-lost" role="alert">
        <p>
          ログインの期限が切れたため、保存できません。別のタブでログインし直すと、このタブで保存を続けます。
          このタブは閉じたり読み直したりしないでください(保存していない変更が失われます)。
        </p>
        <button type="button" class="primary" @click="relogin">ログインし直す</button>
      </div>
      <PageEditor
        v-if="currentId !== null"
        :key="`${currentId}:${editorGeneration}`"
        ref="editor"
        :id="currentId"
        @saved="onSaved"
        @reload="onReload"
        @deleted="onDeleted"
      />
      <TrashView v-else-if="route.kind === 'trash'" @changed="onTrashChanged" />
      <div v-else class="page-message">
        <p v-if="pages.length === 0">ページがまだありません。左上の「+ 新しいページ」から作ってください。</p>
        <p v-else>左の一覧からページを選んでください。</p>
      </div>
    </main>
  </div>
</template>
