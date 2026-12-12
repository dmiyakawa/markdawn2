// リンクの入力と編集(F15)。ProseMirror の文書だけを扱い、画面には触れない。
//
// - リンクの mark は inclusive: false にする(CrepeEditor.vue)。リンクの末尾で打った文字はリンクに入らない
// - ただし、URL をそのまま表示しているリンク(表示文字列 = URL)の末尾で URL に使える文字を打ったときは、
//   URL の続きとみなし、表示文字列と URL の両方を伸ばす(extendBareLink)
// - リンクの表示文字列と URL は、ポップアップから両方を書き換えられる(findLinkRange, applyLinkEdit)

import type { Mark, MarkType, Node } from '@milkdown/kit/prose/model'
import { TextSelection, type EditorState, type Transaction } from '@milkdown/kit/prose/state'

/** URL にそのまま書ける文字(RFC 3986 の unreserved / reserved と %) */
const URL_CHARS = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/

export interface LinkRange {
  from: number
  to: number
  /** 編集中のリンク。新しくリンクを付けるときは null */
  mark: Mark | null
}

/**
 * pos を含む(端を含む)リンクの範囲。同じリンクが太字などで複数のテキストに分かれていても、まとめて返す。
 * pos の後ろの文字のリンクを優先し、なければ前の文字のリンクを見る
 */
export function findLinkRange(doc: Node, pos: number, type: MarkType): LinkRange | null {
  if (pos < 0 || pos > doc.content.size) return null
  const $pos = doc.resolve(pos)
  const parent = $pos.parent
  if (!parent.inlineContent) return null
  const mark = type.isInSet($pos.nodeAfter?.marks ?? []) ?? type.isInSet($pos.nodeBefore?.marks ?? [])
  if (!mark) return null
  const start = $pos.start()
  let from = -1
  let to = -1
  let offset = 0
  for (let i = 0; i < parent.childCount; i++) {
    const child = parent.child(i)
    const childFrom = start + offset
    const childTo = childFrom + child.nodeSize
    offset += child.nodeSize
    if (mark.isInSet(child.marks)) {
      if (from < 0) from = childFrom
      to = childTo
    } else if (from >= 0) {
      if (from <= pos && pos <= to) break
      from = -1
      to = -1
    }
  }
  return from >= 0 && from <= pos && pos <= to ? { from, to, mark } : null
}

/**
 * URL をそのまま表示しているリンクの末尾で、URL に使える文字を打ったとき、表示文字列と URL を一緒に伸ばす。
 * 当てはまらなければ null(普通の入力に任せる。inclusive: false なのでリンクの外に入る)
 */
export function extendBareLink(state: EditorState, from: number, to: number, text: string, type: MarkType): Transaction | null {
  if (from !== to || !URL_CHARS.test(text)) return null
  const $from = state.doc.resolve(from)
  const mark = type.isInSet($from.nodeBefore?.marks ?? [])
  if (!mark) return null
  const range = findLinkRange(state.doc, from, type)
  if (!range || range.to !== from || !range.mark?.eq(mark)) return null
  const current = state.doc.textBetween(range.from, range.to)
  if (current !== mark.attrs.href) return null
  const end = from + text.length
  const next = type.create({ ...mark.attrs, href: current + text })
  return state.tr.insertText(text, from).removeMark(range.from, end, type).addMark(range.from, end, next)
}

/**
 * ポップアップで決めた表示文字列と URL を反映する。href は呼ぶ側で安全なものにしておく。
 * - href が空なら、リンクを外す(文字列は残す)
 * - text が空なら、URL を表示文字列にする
 * 何も変わらないときは null
 */
export function applyLinkEdit(state: EditorState, range: LinkRange, text: string, href: string, type: MarkType): Transaction | null {
  const { from, to, mark } = range
  const current = state.doc.textBetween(from, to)
  const nextText = text !== '' ? text : href !== '' ? href : current
  if (nextText === '') return null
  if (nextText === current && (href === '' ? !mark : mark?.attrs.href === href)) return null

  const tr = state.tr
  const link = href === '' ? null : type.create({ ...(mark?.attrs ?? {}), href })
  if (nextText === current) {
    tr.removeMark(from, to, type)
    if (link) tr.addMark(from, to, link)
  } else {
    // 書き換えた文字列には、元の先頭の文字の書式(太字など)を引き継ぐ
    const base = from < to ? (state.doc.nodeAt(from)?.marks ?? []) : state.doc.resolve(from).marks()
    let marks = type.removeFromSet(base)
    if (link) marks = link.addToSet(marks)
    tr.replaceWith(from, to, state.schema.text(nextText, marks))
  }
  const end = from + nextText.length
  tr.setSelection(TextSelection.create(tr.doc, end))
  // 続けて打った文字がリンクに入らないように
  if (link) tr.removeStoredMark(type)
  return tr
}
