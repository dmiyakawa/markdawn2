<script setup lang="ts">
// ページの履歴(F9)。版の一覧、選んだ版の表示(読むだけ)、その版に戻す。
import { onMounted, ref } from 'vue'
import { api, type Revision, type RevisionSummary } from '../api'
import CrepeEditor from './CrepeEditor.vue'

const props = defineProps<{ pageId: number }>()
const emit = defineEmits<{
  close: []
  /** 戻す操作を親に任せる(保存を済ませてから、最新の版を基準に戻すため) */
  restore: [revision: Revision]
}>()

const list = ref<RevisionSummary[] | null>(null)
const error = ref<string | null>(null)
const selected = ref<Revision | null>(null)

onMounted(async () => {
  try {
    list.value = await api.listRevisions(props.pageId)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
})

async function select(id: number) {
  try {
    selected.value = await api.getRevision(id)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString('ja-JP')
}

async function noUpload(): Promise<string> {
  throw new Error('履歴の表示では画像を追加できません')
}
</script>

<template>
  <div class="overlay" @click.self="emit('close')">
    <section class="dialog revisions" role="dialog" aria-label="履歴">
      <header class="dialog-header">
        <h2>履歴</h2>
        <button type="button" class="dialog-close" aria-label="閉じる" @click="emit('close')">×</button>
      </header>
      <p v-if="error" class="dialog-error">{{ error }}</p>
      <div class="revisions-body">
        <ul class="revision-list">
          <li v-if="list && list.length === 0" class="muted">
            まだ履歴はありません。最後の記録から10分以上たってから保存すると、その前の内容が記録されます。
          </li>
          <li v-for="r in list ?? []" :key="r.id">
            <button type="button" :class="{ current: selected?.id === r.id }" @click="select(r.id)">
              <span class="revision-time">{{ formatTime(r.created_at) }}</span>
              <span class="revision-title">{{ r.title || '無題' }}</span>
            </button>
          </li>
        </ul>
        <div class="revision-preview">
          <template v-if="selected">
            <div class="revision-actions">
              <button type="button" class="primary" @click="emit('restore', selected)">この版に戻す</button>
              <span class="muted">今の内容は履歴に残ります</span>
            </div>
            <h1 class="revision-preview-title">{{ selected.title || '無題' }}</h1>
            <CrepeEditor :key="selected.id" :initial="selected.body" :upload-image="noUpload" readonly />
          </template>
          <p v-else class="muted">左の一覧から版を選ぶと、内容を表示します。</p>
        </div>
      </div>
    </section>
  </div>
</template>
