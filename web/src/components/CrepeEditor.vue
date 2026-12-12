<script setup lang="ts">
// Milkdown Crepe を包む部品。内容を外から差し替えたいときは、親が :key を変えて作り直す。
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Crepe } from '@milkdown/crepe'
import '@milkdown/crepe/theme/common/style.css'
import '@milkdown/crepe/theme/frame.css'
import { upload, uploadConfig, type Uploader } from '@milkdown/kit/plugin/upload'
import { editorViewCtx } from '@milkdown/kit/core'
import { linkSchema, sanitizeLinkHref } from '@milkdown/kit/preset/commonmark'
import { linkTooltipAPI, toggleLinkCommand } from '@milkdown/kit/component/link-tooltip'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import { emptyParagraphAt, replaceEmptyParagraph } from '../imagePaste'
import { applyLinkEdit, extendBareLink, findLinkRange, type LinkRange } from '../linkEdit'
import LinkEditPopup from './LinkEditPopup.vue'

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

// ---- リンクの編集(F15, linkEdit.ts) ----
// Crepe のリンクのツールチップ(URL だけを書き換える)は使わず、表示文字列と URL を両方書き換えられる
// ポップアップを出す。リンクをクリックしたとき、ツールバーのリンクのボタンを押したときに開く
interface LinkEditState {
  range: LinkRange
  text: string
  href: string
  adding: boolean
  left: number
  top: number
}
const wrap = ref<HTMLDivElement>()
const popup = ref<InstanceType<typeof LinkEditPopup>>()
const linkEdit = ref<LinkEditState | null>(null)
let editorView: EditorView | null = null
const POPUP_WIDTH = 360

function openLinkEdit(view: EditorView, range: LinkRange, adding: boolean) {
  const box = wrap.value!.getBoundingClientRect()
  const start = view.coordsAtPos(range.from)
  const end = view.coordsAtPos(range.to, -1)
  const left = Math.max(0, Math.min(start.left - box.left, box.width - POPUP_WIDTH))
  linkEdit.value = {
    range,
    text: view.state.doc.textBetween(range.from, range.to),
    href: (range.mark?.attrs.href as string | undefined) ?? '',
    adding,
    left,
    top: end.bottom - box.top + 6,
  }
}

function closeLinkEdit(refocus: boolean) {
  if (!linkEdit.value) return
  linkEdit.value = null
  if (refocus) editorView?.focus()
}

function applyLink(text: string, href: string) {
  const view = editorView
  const current = linkEdit.value
  if (!view || !current || !crepe) return
  const safe = href === '' ? '' : sanitizeLinkHref(href)
  if (href !== '' && !safe) {
    alert('この URL は使えません')
    return
  }
  const type = crepe.editor.action((ctx) => linkSchema.type(ctx))
  const tr = applyLinkEdit(view.state, current.range, text, safe, type)
  if (tr) view.dispatch(tr)
  closeLinkEdit(true)
}

function unlink() {
  const current = linkEdit.value
  if (!editorView || !current) return
  applyLink(editorView.state.doc.textBetween(current.range.from, current.range.to), '')
}

/** エディタとポップアップの外を押したら閉じる */
function onDocumentPointerDown(e: PointerEvent) {
  const target = e.target as Node | null
  if (!linkEdit.value || popup.value?.contains(target) || (target && editorView?.dom.contains(target))) return
  closeLinkEdit(false)
}
document.addEventListener('pointerdown', onDocumentPointerDown, true)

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
    // リンクの編集は自前のポップアップで行う(上の「リンクの編集」)
    features: { [Crepe.Feature.LinkTooltip]: false },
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

  // リンクの末尾で打った文字はリンクに入れない(URL の続きの文字だけは linkEditPlugin で伸ばす)
  c.editor.config((ctx) =>
    ctx.update(linkSchema.key, (prev) => (innerCtx) => ({ ...prev(innerCtx), inclusive: false })),
  )
  const linkEditPlugin = $prose((ctx) => {
    const type = () => linkSchema.type(ctx)
    const onLinkClick = (view: EditorView, pos: number, event: MouseEvent) => {
      if (props.readonly || event.button !== 0) return false
      // クリックした所にリンクの文字があるか。カーソルの表示(Crepe の virtual cursor)が上に重なることがあるので、
      // event.target ではなく、その点にある要素をすべて見る
      const onLink = document
        .elementsFromPoint(event.clientX, event.clientY)
        .some((el) => view.dom.contains(el) && el.closest('a') !== null)
      const range = onLink ? findLinkRange(view.state.doc, pos, type()) : null
      if (range) openLinkEdit(view, range, false)
      else closeLinkEdit(false)
      return false // カーソルは普通どおりクリックした位置に置く
    }
    return new Plugin({
      key: new PluginKey('markdawn2-link-edit'),
      props: {
        handleTextInput: (view, from, to, text) => {
          const tr = extendBareLink(view.state, from, to, text, type())
          if (!tr) return false
          view.dispatch(tr)
          return true
        },
        handleClick: (view, pos, event) => onLinkClick(view, pos, event),
        // 続けて2回押すと handleClick ではなくこちらが呼ばれる(閉じた直後に押し直したときなど)
        handleDoubleClick: (view, pos, event) => onLinkClick(view, pos, event),
        handleKeyDown: (_view, event) => {
          if (event.key !== 'Escape' || !linkEdit.value) return false
          closeLinkEdit(false)
          return true
        },
      },
      view: (view) => {
        editorView = view
        return {
          // カーソルがリンクの外に出たら閉じる。リンクの中で文字を直したら、ポップアップの表示も合わせる
          update: (view) => {
            const current = linkEdit.value
            if (!current || popup.value?.contains(document.activeElement)) return
            const { selection, doc } = view.state
            if (current.adding) {
              if (selection.from !== current.range.from || selection.to !== current.range.to) closeLinkEdit(false)
              return
            }
            const range = findLinkRange(doc, selection.from, type())
            if (!range || selection.to > range.to) closeLinkEdit(false)
            else openLinkEdit(view, range, false)
          },
          destroy: () => {
            editorView = null
          },
        }
      },
    })
  })
  // ツールバーのリンクのボタン(toggleLinkCommand)は linkTooltipAPI を呼ぶ。その中身を自前のものにする
  c.editor
    .use(linkTooltipAPI)
    .use(toggleLinkCommand)
    .use(linkEditPlugin)
    .config((ctx) =>
      ctx.set(linkTooltipAPI.key, {
        addLink: (from, to) => {
          const view = ctx.get(editorViewCtx)
          openLinkEdit(view, { from, to, mark: null }, true)
        },
        editLink: (mark, from, to) => openLinkEdit(ctx.get(editorViewCtx), { from, to, mark }, false),
        removeLink: (from, to) => {
          const view = ctx.get(editorViewCtx)
          view.dispatch(view.state.tr.removeMark(from, to, linkSchema.type(ctx)))
        },
      }),
    )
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
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
  void crepe?.destroy()
  crepe = null
})

defineExpose({
  getMarkdown: () => crepe?.getMarkdown() ?? props.initial,
  focus: () => crepe?.editor.action((ctx) => ctx.get(editorViewCtx).focus()),
})
</script>

<template>
  <div ref="wrap" class="crepe-wrap">
    <div ref="root" class="crepe-root"></div>
    <LinkEditPopup
      v-if="linkEdit"
      ref="popup"
      :key="`${linkEdit.range.from}-${linkEdit.adding}`"
      :text="linkEdit.text"
      :href="linkEdit.href"
      :adding="linkEdit.adding"
      :left="linkEdit.left"
      :top="linkEdit.top"
      @apply="applyLink"
      @unlink="unlink"
      @close="closeLinkEdit(true)"
    />
  </div>
</template>
