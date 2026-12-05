import { describe, expect, it } from 'vitest'
import { Schema, type Node } from '@milkdown/kit/prose/model'
import { EditorState } from '@milkdown/kit/prose/state'
import { emptyParagraphAt, replaceEmptyParagraph } from '../imagePaste'

// 段落と、画像ブロック(中身を持たないブロック)だけの小さなスキーマ
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*' },
    image: { group: 'block', atom: true, attrs: { src: { default: '' } } },
    text: {},
  },
})
const p = (text = '') => schema.node('paragraph', null, text ? [schema.text(text)] : [])
const img = (src: string) => schema.node('image', { src })
const doc = (...blocks: Node[]) => schema.node('doc', null, blocks)
/** 文書を「a|(空)|img:x」のような文字列にする */
const show = (d: Node) =>
  d.content.content.map((n) => (n.type.name === 'image' ? `img:${n.attrs.src}` : n.textContent || '(空)')).join('|')

/** blocks の index 番目の段落の中の位置 */
function posIn(d: Node, index: number): number {
  let pos = 0
  for (let i = 0; i < index; i++) pos += d.child(i).nodeSize
  return pos + 1
}

describe('emptyParagraphAt', () => {
  it('空の段落の中なら、その段落を返す', () => {
    const d = doc(p('a'), p(), p('b'))
    expect(emptyParagraphAt(d, posIn(d, 1))).toBe(d.child(1))
  })
  it('文字のある段落や、範囲外では null', () => {
    const d = doc(p('a'), p())
    expect(emptyParagraphAt(d, posIn(d, 0))).toBeNull()
    expect(emptyParagraphAt(d, -1)).toBeNull()
    expect(emptyParagraphAt(d, d.content.size + 1)).toBeNull()
  })
})

describe('replaceEmptyParagraph', () => {
  it('空の段落を画像と入れ替え、カーソルを次の段落の先頭に置く', () => {
    const d = doc(p('a'), p(), p('b'))
    const state = EditorState.create({ doc: d })
    const tr = replaceEmptyParagraph(state, d.child(1), [img('x')])!
    expect(show(tr.doc)).toBe('a|img:x|b')
    expect(tr.selection.$from.parent.textContent).toBe('b')
    expect(tr.selection.$from.parentOffset).toBe(0)
  })

  it('複数の画像も、その位置に順に入る', () => {
    const d = doc(p('a'), p(), p('b'))
    const tr = replaceEmptyParagraph(EditorState.create({ doc: d }), d.child(1), [img('x'), img('y')])!
    expect(show(tr.doc)).toBe('a|img:x|img:y|b')
  })

  it('文書の末尾なら、続けて書けるよう空の段落を残し、そこにカーソルを置く', () => {
    const d = doc(p('a'), p())
    const tr = replaceEmptyParagraph(EditorState.create({ doc: d }), d.child(1), [img('x')])!
    expect(show(tr.doc)).toBe('a|img:x|(空)')
    expect(tr.selection.$from.index(0)).toBe(2)
  })

  it('アップロード中に前で編集されても、同じ段落を入れ替える', () => {
    const d = doc(p('a'), p(), p('b'))
    const target = d.child(1)
    const edited = EditorState.create({ doc: d }).apply(EditorState.create({ doc: d }).tr.insertText('前に追記', 1))
    const tr = replaceEmptyParagraph(edited, target, [img('x')])!
    expect(show(tr.doc)).toBe('前に追記a|img:x|b')
  })

  it('その段落に書き込まれていたら、入れ替えない', () => {
    const d = doc(p('a'), p(), p('b'))
    const target = d.child(1)
    const state = EditorState.create({ doc: d })
    const edited = state.apply(state.tr.insertText('書いた', posIn(d, 1)))
    expect(replaceEmptyParagraph(edited, target, [img('x')])).toBeNull()
  })

  it('同じ段落が2か所にあって決まらなければ、入れ替えない', () => {
    const shared = p()
    const d = doc(p('a'), shared, shared)
    expect(replaceEmptyParagraph(EditorState.create({ doc: d }), shared, [img('x')])).toBeNull()
  })
})
