import { describe, expect, it } from 'vitest'
import { Schema, type Node } from '@milkdown/kit/prose/model'
import { EditorState, TextSelection } from '@milkdown/kit/prose/state'
import { applyLinkEdit, extendBareLink, findLinkRange } from '../linkEdit'

// 段落と、リンク(inclusive: false)・太字だけの小さなスキーマ
const schema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: { content: 'text*' },
    text: {},
  },
  marks: {
    link: { attrs: { href: {}, title: { default: null } }, inclusive: false },
    strong: {},
  },
})
const linkType = schema.marks.link
const link = (href: string) => linkType.create({ href })
const strong = schema.marks.strong.create()
const t = (text: string, ...marks: ReturnType<typeof link>[]) => schema.text(text, marks)
const doc = (...inline: Node[]) => schema.node('doc', null, [schema.node('paragraph', null, inline)])
const URL = 'https://example.com/a/'

/** 段落を Markdown 風の文字列にする(リンクは [文字](URL)、太字は **文字**) */
function show(d: Node): string {
  let out = ''
  let open: ReturnType<typeof link> | null = null
  let text = ''
  const flush = () => {
    if (open) out += `[${text}](${open.attrs.href})`
    open = null
    text = ''
  }
  d.firstChild!.forEach((n) => {
    const l = linkType.isInSet(n.marks) ?? null
    const s = schema.marks.strong.isInSet(n.marks) ? `**${n.text}**` : n.text!
    if (l && open && l.eq(open)) text += s
    else {
      flush()
      if (l) {
        open = l
        text = s
      } else out += s
    }
  })
  flush()
  return out
}

/** cursor の位置にカーソルを置いた状態(段落の先頭が 1) */
const stateAt = (d: Node, cursor: number) => EditorState.create({ doc: d, selection: TextSelection.create(d, cursor) })
/** 普通の入力(handleTextInput が false を返したとき)と同じく、カーソル位置の mark で文字を入れる */
const typePlain = (s: EditorState, text: string) => s.apply(s.tr.insertText(text))

describe('リンクの末尾で打った文字', () => {
  it('空白はリンクに入らない', () => {
    let s = stateAt(doc(t(URL, link(URL))), 1 + URL.length)
    expect(extendBareLink(s, s.selection.from, s.selection.to, ' ', linkType)).toBeNull()
    s = typePlain(s, ' ')
    s = typePlain(s, 'テスト')
    expect(show(s.doc)).toBe(`[${URL}](${URL}) テスト`)
  })

  it('URL に使える文字なら、表示文字列と URL の両方を伸ばす', () => {
    let s = stateAt(doc(t(URL, link(URL))), 1 + URL.length)
    for (const ch of ['?', 'q', '=', '1']) {
      const tr = extendBareLink(s, s.selection.from, s.selection.to, ch, linkType)
      expect(tr).not.toBeNull()
      s = s.apply(tr!)
    }
    expect(show(s.doc)).toBe(`[${URL}?q=1](${URL}?q=1)`)
  })

  it('日本語の文字は伸ばさない', () => {
    const s = stateAt(doc(t(URL, link(URL))), 1 + URL.length)
    expect(extendBareLink(s, s.selection.from, s.selection.to, 'あ', linkType)).toBeNull()
  })

  it('表示文字列が URL と違うリンクは伸ばさない', () => {
    const s = stateAt(doc(t('説明', link(URL))), 3)
    expect(extendBareLink(s, s.selection.from, s.selection.to, 'x', linkType)).toBeNull()
  })

  it('リンクの途中で打ったときは関わらない', () => {
    const s = stateAt(doc(t(URL, link(URL))), 5)
    expect(extendBareLink(s, s.selection.from, s.selection.to, 'x', linkType)).toBeNull()
  })
})

describe('findLinkRange', () => {
  const d = doc(t('前 '), t('ab', link(URL)), t('cd', link(URL), strong), t(' 後'))
  // 「前 」が 1..3、リンクが 3..7、「 後」が 7..9
  it('太字で分かれていても、リンク全体を返す', () => {
    expect(findLinkRange(d, 4, linkType)).toMatchObject({ from: 3, to: 7 })
    expect(findLinkRange(d, 6, linkType)).toMatchObject({ from: 3, to: 7 })
  })
  it('リンクの両端も含む', () => {
    expect(findLinkRange(d, 3, linkType)).toMatchObject({ from: 3, to: 7 })
    expect(findLinkRange(d, 7, linkType)).toMatchObject({ from: 3, to: 7 })
  })
  it('リンクの外なら null', () => {
    expect(findLinkRange(d, 1, linkType)).toBeNull()
    expect(findLinkRange(d, 8, linkType)).toBeNull()
  })
  it('隣り合う別のリンクとは分ける', () => {
    const d2 = doc(t('ab', link('https://a/')), t('cd', link('https://b/')))
    expect(findLinkRange(d2, 2, linkType)).toMatchObject({ from: 1, to: 3 })
    expect(findLinkRange(d2, 4, linkType)).toMatchObject({ from: 3, to: 5 })
  })
})

describe('applyLinkEdit', () => {
  const edit = (d: Node, at: number, text: string, href: string) => {
    const s = stateAt(d, at)
    const range = findLinkRange(d, at, linkType)!
    const tr = applyLinkEdit(s, range, text, href, linkType)
    return tr ? s.apply(tr) : null
  }

  it('表示文字列と URL の両方を書き換える', () => {
    const s = edit(doc(t('前 '), t(URL + ' テスト', link(URL)), t(' 後')), 4, 'コメリ', URL)!
    expect(show(s.doc)).toBe(`前 [コメリ](${URL}) 後`)
    expect(s.selection.from).toBe(3 + 'コメリ'.length) // リンクの直後
  })

  it('URL だけを書き換えるときは、太字などの書式を残す', () => {
    const s = edit(doc(t('ab', link(URL)), t('cd', link(URL), strong)), 2, 'abcd', 'https://new/')!
    expect(show(s.doc)).toBe('[ab**cd**](https://new/)')
  })

  it('表示文字列を空にすると URL を表示する', () => {
    const s = edit(doc(t('説明', link(URL))), 2, '', 'https://new/')!
    expect(show(s.doc)).toBe('[https://new/](https://new/)')
  })

  it('URL を空にするとリンクを外す', () => {
    const s = edit(doc(t('説明', link(URL)), t(' 後')), 2, '説明', '')!
    expect(show(s.doc)).toBe('説明 後')
  })

  it('何も変えなければ null', () => {
    expect(edit(doc(t('説明', link(URL))), 2, '説明', URL)).toBeNull()
  })

  it('選んだ文字列に新しくリンクを付ける', () => {
    const d = doc(t('ここを見る'))
    const s = stateAt(d, 1)
    const s2 = s.apply(applyLinkEdit(s, { from: 1, to: 3, mark: null }, 'ここ', URL, linkType)!)
    expect(show(s2.doc)).toBe(`[ここ](${URL})を見る`)
  })

  it('何も選ばずにリンクを入れる(表示文字列が空なら URL を入れる)', () => {
    const d = doc(t('前'))
    const s = stateAt(d, 2)
    const s2 = s.apply(applyLinkEdit(s, { from: 2, to: 2, mark: null }, '', URL, linkType)!)
    expect(show(s2.doc)).toBe(`前[${URL}](${URL})`)
  })

  it('反映した後に打った文字はリンクに入らない', () => {
    const s = edit(doc(t('説明', link(URL))), 2, '新しい説明', URL)!
    expect(show(typePlain(s, 'x').doc)).toBe(`[新しい説明](${URL})x`)
  })
})
