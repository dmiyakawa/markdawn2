<script setup lang="ts">
// 1ページの編集画面。タイトル、本文、保存状態、衝突時の選択、
// ソース表示、履歴、書き出し、削除。
// ページごとに作り直される(親が :key に ID を使う)。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { api, ApiError, type Page, type Revision } from '../api'
import { PageSession, type SessionSnapshot } from '../autosave'
import CrepeEditor from './CrepeEditor.vue'
import { PAGE_WIDTHS, pageWidth } from '../pageWidth'
import RevisionsPanel from './RevisionsPanel.vue'

const props = defineProps<{ id: number }>()
const emit = defineEmits<{
  /** タイトルが保存されたとき。サイドバーの表示を合わせる */
  saved: [page: { id: number; title: string; updated_at: string }]
  /** サーバ側の内容が置き換わった(履歴の版に戻した)。親が作り直す */
  reload: []
  /** ゴミ箱に移した */
  deleted: [id: number]
}>()

const loadError = ref<string | null>(null)
const session = shallowRef<PageSession | null>(null)
const snap = ref<SessionSnapshot | null>(null)
/** エディタに読み込ませる本文と、作り直すための番号 */
const editorInitial = ref('')
const editorGeneration = ref(0)
const editor = ref<InstanceType<typeof CrepeEditor>>()
const titleInput = ref<HTMLInputElement>()
/** WYSIWYG か、Markdown のソースをそのまま編集するか(F10) */
const mode = ref<'wysiwyg' | 'source'>('wysiwyg')
const showRevisions = ref(false)
const busy = ref(false)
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

/** エディタを、session が今持っている本文で作り直す */
function reloadEditor() {
  loadedBody = session.value?.snapshot().body ?? ''
  baselineMarkdown = null
  editorInitial.value = loadedBody
  editorGeneration.value++
}

async function resolve(choice: 'theirs' | 'mine') {
  const s = session.value
  if (!s) return
  await s.resolveConflict(choice)
  if (choice === 'theirs' && mode.value === 'wysiwyg') reloadEditor()
}

function toggleSource() {
  if (mode.value === 'wysiwyg') {
    syncBody()
    mode.value = 'source'
  } else {
    mode.value = 'wysiwyg'
    reloadEditor()
  }
}

function onSourceInput(e: Event) {
  session.value?.edit({ body: (e.target as HTMLTextAreaElement).value })
}

/** 保存を済ませる。済ませられなければ理由を知らせて false */
async function settle(): Promise<boolean> {
  const s = session.value
  if (!s) return false
  syncBody()
  await s.flush()
  if (s.snapshot().state === 'conflict') {
    alert('先に、上に出ている衝突を解決してください')
    return false
  }
  if (s.hasUnsaved) {
    alert('保存できていない変更があるため、この操作はできません')
    return false
  }
  return true
}

async function restoreRevision(rev: Revision) {
  const s = session.value
  if (!s || busy.value) return
  busy.value = true
  try {
    if (!(await settle())) return
    const page = await api.restoreRevision(rev.id, s.baseVersion)
    emit('saved', { id: page.id, title: page.title, updated_at: page.updated_at })
    showRevisions.value = false
    emit('reload')
  } catch (e) {
    alert(`戻せませんでした: ${e instanceof Error ? e.message : e}`)
  } finally {
    busy.value = false
  }
}

async function trash() {
  const s = session.value
  if (!s || busy.value) return
  const title = s.snapshot().title || '無題'
  if (!confirm(`「${title}」と子ページをゴミ箱に移します。よろしいですか?`)) return
  busy.value = true
  try {
    if (!(await settle())) return
    await api.trashPage(s.id)
    emit('deleted', s.id)
  } catch (e) {
    alert(`削除できませんでした: ${e instanceof Error ? e.message : e}`)
  } finally {
    busy.value = false
  }
}

/** .md として書き出す(F12)。タイトルがあれば先頭に見出しとして入れる */
function exportMarkdown() {
  syncBody()
  const { title, body } = session.value!.snapshot()
  const text = title ? `# ${title}\n\n${body}` : body
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  // ファイル名に使えない文字を置き換える
  a.download = `${(title || 'untitled').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 100)}.md`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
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
  /** ログインし直した後に呼ぶ。読み込めなかったページは読み直し、保存できていない変更はすぐ送る */
  async retry(): Promise<void> {
    if (loadError.value !== null) {
      emit('reload')
      return
    }
    const s = session.value
    if (!s || s.snapshot().state !== 'error') return
    syncBody()
    await s.flush()
  },
})
</script>

<template>
  <div v-if="loadError" class="page-message">{{ loadError }}</div>
  <article v-else-if="session && snap" class="page">
    <header class="page-header">
      <span class="save-status" :data-state="snap.state" role="status">{{ statusText }}</span>
      <div class="page-actions">
        <div class="width-switch" role="group" aria-label="表示の幅">
          <button
            v-for="w in PAGE_WIDTHS"
            :key="w.value"
            type="button"
            :aria-pressed="pageWidth === w.value"
            @click="pageWidth = w.value"
          >{{ w.label }}</button>
        </div>
        <button type="button" :aria-pressed="mode === 'source'" @click="toggleSource">
          {{ mode === 'source' ? 'WYSIWYG に戻る' : 'ソース' }}
        </button>
        <button type="button" @click="showRevisions = true">履歴</button>
        <button type="button" @click="exportMarkdown">.md で書き出す</button>
        <button type="button" class="danger" :disabled="busy" @click="trash">削除</button>
      </div>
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
      v-if="mode === 'wysiwyg'"
      ref="editor"
      :key="editorGeneration"
      :initial="editorInitial"
      :upload-image="uploadImage"
      @ready="onEditorReady"
      @change="(md) => session?.edit({ body: toStored(md) })"
    />
    <textarea
      v-else
      class="source-editor"
      aria-label="Markdown のソース"
      spellcheck="false"
      :value="snap.body"
      @input="onSourceInput"
    ></textarea>
    <RevisionsPanel v-if="showRevisions" :page-id="session.id" @close="showRevisions = false" @restore="restoreRevision" />
  </article>
  <div v-else class="page-message">読み込み中…</div>
</template>
