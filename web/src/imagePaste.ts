// 画像を貼り付け(ドロップ)たときの入れ方。
//
// Milkdown の upload プラグインは、画像を貼った位置にそのまま差し込む。画像ブロックは段落の中に
// 入れられないので、空の段落で貼ると、空の段落が残ってその後ろに画像が入る。空の段落で貼ったときは、
// その段落を画像と入れ替える。
//
// アップロードには時間がかかり、その間も編集できる。そこで、貼った時点の段落(ノードそのもの)を覚えておき、
// 終わったときに同じ段落が同じ形(空のまま)で1つだけ見つかれば入れ替える。見つからなければ
// プラグインの既定の入れ方に任せる。

import type { Node } from '@milkdown/kit/prose/model'
import { TextSelection, type EditorState, type Transaction } from '@milkdown/kit/prose/state'

/** pos が空の段落の中なら、その段落を返す */
export function emptyParagraphAt(doc: Node, pos: number): Node | null {
  if (pos < 0 || pos > doc.content.size) return null
  const $pos = doc.resolve(pos)
  const parent = $pos.parent
  return parent.type.name === 'paragraph' && parent.content.size === 0 ? parent : null
}

/**
 * paragraph を images と入れ替えるトランザクション。paragraph が見つからない、または
 * 1つに決まらないときは null。
 * カーソルは画像の次の段落の先頭に置く。画像が文書の末尾になるときは、続けて書けるよう空の段落を残す。
 */
export function replaceEmptyParagraph(state: EditorState, paragraph: Node, images: Node[]): Transaction | null {
  const found: number[] = []
  state.doc.descendants((node, pos) => {
    if (node === paragraph) found.push(pos)
    return found.length < 2
  })
  if (found.length !== 1) return null
  const from = found[0]
  const to = from + paragraph.nodeSize
  const $to = state.doc.resolve(to)
  const isLast = $to.depth === 0 && $to.index() === state.doc.childCount
  const nodes = isLast ? [...images, paragraph.type.create()] : images
  const tr = state.tr.replaceWith(from, to, nodes)
  const after = from + images.reduce((n, img) => n + img.nodeSize, 0)
  tr.setSelection(TextSelection.near(tr.doc.resolve(after)))
  return tr.scrollIntoView()
}
