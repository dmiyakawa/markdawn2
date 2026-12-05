<script setup lang="ts">
// 1ページの編集画面。タイトル、本文、保存状態、衝突時の選択。
// ページごとに作り直される(親が :key に ID を使う)。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { api, ApiError, type Page } from '../api'
import { PageSession, type SessionSnapshot } from '../autosave'
import CrepeEditor from './CrepeEditor.vue'

const props = defineProps<{ id: number }>()
const emit = defineEmits<{
  /** タイトルが保存されたとき。サイドバーの表示を合わせる */
  saved: [page: { id: number; title: string; updated_at: string }]
}>()

const loadError = ref<string | null>(null)
const session = shallowRef<PageSession | null>(null)
const snap = ref<SessionSnapshot | null>(null)
/** エディタに読み込ませる本文と、作り直すための番号 */
const editorInitial = ref('')
const editorGeneration = ref(0)
const editor = ref<InstanceType<typeof CrepeEditor>>()
const titleInput = ref<HTMLInputElement>()
let unsubscribe: (() => void) | null = null

// Crepe は読み込んだ Markdown の表記を揃える(例: & を \& に)。そのため、エディタから読んだ本文は
// 編集していなくても読み込んだ本文と一致しない。読み込み直後にエディタが返す本文を基準として覚え、
// それと同じなら読み込んだ本文のまま(変更なし)と扱う。開いて閉じるだけで保存が走らないようにするため。
let loadedBody = ''
let baselineMarkdown: string | null = null

function toStored(markdown: string): string {
  return baselineMarkdown !== null && markdown === baselineMarkdown ? loadedBody : markdown
}

function onEditorReady() {
  baselineMarkdown = editor.value?.getMarkdown() ?? null
}

/**
 * エディタの今の本文を session に渡す。Milkdown の変更通知は 200ms まとめてから届き、
 * エディタを閉じると保留分は捨てられるので、保存の前には通知を待たずに直接読む。
 */
function syncBody() {
  if (editor.value && baselineMarkdown !== null) {
    session.value?.edit({ body: toStored(editor.value.getMarkdown()) })
  }
}

onMounted(async () => {
  let page: Page
  try {
    page = await api.getPage(props.id)
  } catch (e) {
    loadError.value = e instanceof ApiError && e.status === 404 ? 'このページはありません(削除された可能性があります)' : String(e instanceof Error ? e.message : e)
    return
  }
  const s = new PageSession(page, {
    savePage: async (id, data) => {
      const saved = await api.savePage(id, data)
      emit('saved', { id: saved.id, title: saved.title, updated_at: saved.updated_at })
      return saved
    },
  })
  session.value = s
  loadedBody = page.body
  editorInitial.value = page.body
  unsubscribe = s.subscribe((v) => (snap.value = v))
  if (page.title === '' && page.body === '') {
    await nextTick()
    titleInput.value?.focus()
  }
})

onBeforeUnmount(() => {
  unsubscribe?.()
  session.value?.dispose()
})

function onTitleInput(e: Event) {
  session.value?.edit({ title: (e.target as HTMLInputElement).value })
}

function onTitleKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault()
    editor.value?.focus()
  }
}

async function resolve(choice: 'theirs' | 'mine') {
  const s = session.value
  if (!s) return
  await s.resolveConflict(choice)
  if (choice === 'theirs') {
    loadedBody = s.snapshot().body
    baselineMarkdown = null
    editorInitial.value = loadedBody
    editorGeneration.value++
  }
}

async function uploadImage(file: File): Promise<string> {
  return (await api.uploadImage(file)).url
}

const statusText = computed(() => {
  switch (snap.value?.state) {
    case 'saved':
      return '保存済み'
    case 'dirty':
      return '未保存'
    case 'saving':
      return '保存中…'
    case 'error':
      return `保存できません: ${snap.value.error}`
    case 'conflict':
      return '他の場所で更新されています'
    default:
      return ''
  }
})

defineExpose({
  /** ページを離れる前に呼ぶ。保存しきれなかったら false */
  async flush(): Promise<boolean> {
    const s = session.value
    if (!s) return true
    syncBody()
    await s.flush()
    return !s.hasUnsaved
  },
  hasUnsaved: () => {
    syncBody()
    return session.value?.hasUnsaved ?? false
  },
})
</script>

<template>
  <div v-if="loadError" class="page-message">{{ loadError }}</div>
  <article v-else-if="session && snap" class="page">
    <header class="page-header">
      <span class="save-status" :data-state="snap.state" role="status">{{ statusText }}</span>
    </header>
    <div v-if="snap.state === 'conflict'" class="conflict" role="alert">
      <p>
        このページは、別のタブか端末で更新されています。どちらの内容を残すか選んでください。
        上書きした場合も、サーバ側の内容は履歴に残ります。
      </p>
      <div class="conflict-actions">
        <button type="button" @click="resolve('theirs')">サーバの内容を読み込む(ここでの変更は捨てる)</button>
        <button type="button" @click="resolve('mine')">ここでの内容で上書きする</button>
      </div>
    </div>
    <input
      ref="titleInput"
      class="page-title"
      :value="snap.title"
      placeholder="無題"
      aria-label="タイトル"
      @input="onTitleInput"
      @keydown="onTitleKeydown"
    />
    <CrepeEditor
      ref="editor"
      :key="editorGeneration"
      :initial="editorInitial"
      :upload-image="uploadImage"
      @ready="onEditorReady"
      @change="(md) => session?.edit({ body: toStored(md) })"
    />
  </article>
  <div v-else class="page-message">読み込み中…</div>
</template>
