<script setup lang="ts">
// リンクの表示文字列と URL を書き換えるポップアップ(F15)。置き場所と反映は CrepeEditor が受け持つ。
import { nextTick, ref, watch } from 'vue'
import { sanitizeLinkHref } from '@milkdown/kit/preset/commonmark'

const props = defineProps<{
  /** 開いた時点の表示文字列と URL。値が変わったら入力欄を合わせる(入力中の欄は除く) */
  text: string
  href: string
  /** 新しくリンクを付けるとき(URL 欄に入力を促す) */
  adding: boolean
  /** ポップアップの左上(エディタの枠に対する位置) */
  left: number
  top: number
}>()
const emit = defineEmits<{
  apply: [text: string, href: string]
  unlink: []
  close: []
}>()

const root = ref<HTMLFormElement>()
const textInput = ref<HTMLInputElement>()
const hrefInput = ref<HTMLInputElement>()
const text = ref(props.text)
const href = ref(props.href)

watch(
  () => [props.text, props.href] as const,
  ([t, h]) => {
    if (document.activeElement !== textInput.value) text.value = t
    if (document.activeElement !== hrefInput.value) href.value = h
  },
)

/** 開いた直後に URL 欄へ移る(新しく付けるとき) */
async function focusHref() {
  await nextTick()
  hrefInput.value?.focus()
  hrefInput.value?.select()
}
if (props.adding) void focusHref()

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    emit('close')
  }
}

function open() {
  const url = sanitizeLinkHref(href.value)
  if (url) window.open(url, '_blank', 'noopener,noreferrer')
}

defineExpose({ focusHref, contains: (el: Node | null) => !!el && !!root.value?.contains(el) })
</script>

<template>
  <form
    ref="root"
    class="link-edit"
    :style="{ left: `${left}px`, top: `${top}px` }"
    @submit.prevent="emit('apply', text, href.trim())"
    @keydown="onKeydown"
    @mousedown.stop
  >
    <label>
      <span>テキスト</span>
      <input ref="textInput" v-model="text" type="text" placeholder="空なら URL を表示" />
    </label>
    <label>
      <span>URL</span>
      <input ref="hrefInput" v-model="href" type="text" inputmode="url" placeholder="https://" spellcheck="false" />
    </label>
    <div class="link-edit-buttons">
      <button type="submit" class="primary">反映</button>
      <button v-if="!adding" type="button" @click="emit('unlink')">リンクを外す</button>
      <button type="button" :disabled="!href.trim()" @click="open">開く</button>
      <button type="button" @click="emit('close')">閉じる</button>
    </div>
  </form>
</template>
