<script setup lang="ts">
// Milkdown Crepe を包む部品。内容を外から差し替えたいときは、親が :key を変えて作り直す。
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Crepe } from '@milkdown/crepe'
import '@milkdown/crepe/theme/common/style.css'
import '@milkdown/crepe/theme/frame.css'
import { upload, uploadConfig, type Uploader } from '@milkdown/kit/plugin/upload'
import { editorViewCtx } from '@milkdown/kit/core'
import { emptyParagraphAt, replaceEmptyParagraph } from '../imagePaste'

const props = defineProps<{
  initial: string
  /** 画像を受け取り、本文に書く URL を返す */
  uploadImage: (file: File) => Promise<string>
  /** 読むだけ(履歴の表示など) */
  readonly?: boolean
}>()
const emit = defineEmits<{ change: [markdown: string]; ready: [] }>()

const root = ref<HTMLDivElement>()
let crepe: Crepe | null = null
let destroyed = false

async function renderMermaid(content: string): Promise<HTMLElement> {
  const { default: mermaid } = await import('mermaid')
  // 描いた時点の明暗に合わせる。描いた後に OS の設定を変えた図は、次に描き直すまで元の色のまま
  const dark = window.matchMedia('(prefers-color-scheme: dark)').matches
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default' })
  const { svg } = await mermaid.render(`mermaid-${crypto.randomUUID()}`, content)
  const div = document.createElement('div')
  div.className = 'mermaid-preview'
  div.innerHTML = svg
  return div
}

function errorBox(message: string): HTMLElement {
  const div = document.createElement('div')
  div.className = 'mermaid-error'
  div.textContent = message
  return div
}

onMounted(async () => {
  const uploadOne = async (file: File) => {
    try {
      return await props.uploadImage(file)
    } catch (e) {
      alert(`画像を保存できませんでした: ${e instanceof Error ? e.message : e}`)
      throw e
    }
  }
  // 貼り付けとドロップされたファイル。画像ブロックにしてカーソル位置に入れる。
  // 空の段落で貼ったときは、その段落と入れ替える(imagePaste.ts)
  const uploader: Uploader = async (files, schema, ctx, insertPos) => {
    const emptyParagraph = emptyParagraphAt(ctx.get(editorViewCtx).state.doc, insertPos)
    const nodes = await uploadAll(files, schema)
    if (nodes.length > 0 && emptyParagraph) {
      const view = ctx.get(editorViewCtx)
      const tr = replaceEmptyParagraph(view.state, emptyParagraph, nodes)
      if (tr) {
        view.dispatch(tr)
        return [] // 入れ終わったので、プラグインには何も入れさせない
      }
    }
    return nodes
  }
  const uploadAll = async (files: FileList, schema: Parameters<Uploader>[1]) => {
    const nodes = []
    for (const file of Array.from(files)) {
      if (!file.type.startsWith('image/')) continue
      try {
        const src = await uploadOne(file)
        const node = schema.nodes['image-block']?.createAndFill({ src })
        if (node) nodes.push(node)
      } catch {
        // 失敗は uploadOne で知らせ済み。残りのファイルは続ける
      }
    }
    return nodes
  }

  const c = new Crepe({
    root: root.value!,
    defaultValue: props.initial,
    featureConfigs: {
      [Crepe.Feature.Placeholder]: { text: '本文を入力。/ でブロックを挿入' },
      [Crepe.Feature.ImageBlock]: {
        onUpload: uploadOne,
        blockUploadButton: '画像を選ぶ',
        blockUploadPlaceholderText: 'または画像の URL を貼り付け',
        blockCaptionPlaceholderText: 'キャプション',
        inlineUploadButton: '画像を選ぶ',
        inlineUploadPlaceholderText: 'または画像の URL を貼り付け',
      },
      [Crepe.Feature.CodeMirror]: {
        renderPreview: (language, content, applyPreview) => {
          if (language.toLowerCase() !== 'mermaid' || content.trim() === '') return null
          renderMermaid(content)
            .then((el) => applyPreview(el))
            .catch((e) => applyPreview(errorBox(`Mermaid の図を描けません: ${e instanceof Error ? e.message : e}`)))
          return undefined
        },
      },
    },
  })
  c.editor.config((ctx) => ctx.update(uploadConfig.key, (prev) => ({ ...prev, uploader }))).use(upload)
  c.on((listener) => listener.markdownUpdated((_ctx, markdown) => emit('change', markdown)))
  await c.create()
  if (props.readonly) c.setReadonly(true)
  if (destroyed) {
    await c.destroy()
    return
  }
  crepe = c
  emit('ready')
})

onBeforeUnmount(() => {
  destroyed = true
  void crepe?.destroy()
  crepe = null
})

defineExpose({
  getMarkdown: () => crepe?.getMarkdown() ?? props.initial,
  focus: () => crepe?.editor.action((ctx) => ctx.get(editorViewCtx).focus()),
})
</script>

<template>
  <div ref="root" class="crepe-root"></div>
</template>
