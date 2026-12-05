<script setup lang="ts">
// ゴミ箱(F8)。元に戻す、完全に削除する。
import { onMounted, ref } from 'vue'
import { api, type TrashItem } from '../api'

const emit = defineEmits<{ changed: [restoredId?: number] }>()

const items = ref<TrashItem[] | null>(null)
const error = ref<string | null>(null)

async function load() {
  try {
    items.value = await api.listTrash()
    error.value = null
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
}

async function restore(item: TrashItem) {
  try {
    await api.restorePage(item.id)
    emit('changed', item.id)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
}

async function purge(item: TrashItem) {
  if (!confirm(`「${item.title || '無題'}」と、一緒に削除した子ページを完全に削除します。元に戻せません。よろしいですか?`)) return
  try {
    await api.purgePage(item.id)
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
}

onMounted(load)
</script>

<template>
  <section class="trash">
    <h1>ゴミ箱</h1>
    <p v-if="error" class="dialog-error">{{ error }}</p>
    <p v-if="items && items.length === 0" class="muted">ゴミ箱は空です。</p>
    <ul v-else class="trash-list">
      <li v-for="item in items ?? []" :key="item.id">
        <span class="trash-title">{{ item.title || '無題' }}</span>
        <span class="muted">{{ new Date(item.deleted_at).toLocaleString('ja-JP') }} に削除</span>
        <button type="button" @click="restore(item)">元に戻す</button>
        <button type="button" class="danger" @click="purge(item)">完全に削除</button>
      </li>
    </ul>
  </section>
</template>
