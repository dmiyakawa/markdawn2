<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { api, type PageSummary } from './api'
import { ancestorIds, buildTree, dropDestination, type DropPlace } from './tree'
import PageEditor from './components/PageEditor.vue'
import TreeItem from './components/TreeItem.vue'

const EXPANDED_KEY = 'markdawn2.expanded'

const pages = ref<PageSummary[]>([])
const listError = ref<string | null>(null)
const tree = computed(() => buildTree(pages.value))
const expanded = ref(new Set<number>(loadExpanded()))
const draggingId = ref<number | null>(null)
const sidebarOpen = ref(false)

/** 表示中のページ。URL(#/p/<id>)が変わっても、保存が終わるまでは切り替えない */
const currentId = ref<number | null>(null)
const editor = ref<InstanceType<typeof PageEditor>>()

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

function idFromHash(): number | null {
  const m = location.hash.match(/^#\/p\/(\d+)$/)
  return m ? Number(m[1]) : null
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
  const next = idFromHash()
  if (next === currentId.value || navigating) return
  navigating = true
  try {
    const ok = (await editor.value?.flush()) ?? true
    if (!ok && !confirm('保存できていない変更があります。このまま移動すると失われます。移動しますか?')) {
      history.replaceState(null, '', currentId.value === null ? '#/' : `#/p/${currentId.value}`)
      return
    }
    currentId.value = idFromHash()
    sidebarOpen.value = false
    if (currentId.value !== null) expandTo(currentId.value)
  } finally {
    navigating = false
  }
  // 保存を待つ間に、さらに別のページが選ばれていたら追いかける
  if (idFromHash() !== currentId.value) void onHashChange()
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
  await reloadList()
  currentId.value = idFromHash()
  if (currentId.value !== null) expandTo(currentId.value)
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', onHashChange)
  window.removeEventListener('beforeunload', onBeforeUnload)
})
</script>

<template>
  <div class="layout" :class="{ 'sidebar-open': sidebarOpen }">
    <nav class="sidebar" aria-label="ページ一覧">
      <div class="sidebar-header">
        <a class="app-name" href="#/">markdawn2</a>
        <button type="button" class="new-page" @click="createPage(null)">+ 新しいページ</button>
      </div>
      <p v-if="listError" class="list-error">一覧を読めません: {{ listError }}</p>
      <ul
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
    </nav>
    <main class="main">
      <button type="button" class="sidebar-toggle" aria-label="ページ一覧" @click="sidebarOpen = !sidebarOpen">☰</button>
      <PageEditor v-if="currentId !== null" :key="currentId" ref="editor" :id="currentId" @saved="onSaved" />
      <div v-else class="page-message">
        <p v-if="pages.length === 0">ページがまだありません。左上の「+ 新しいページ」から作ってください。</p>
        <p v-else>左の一覧からページを選んでください。</p>
      </div>
    </main>
  </div>
</template>
