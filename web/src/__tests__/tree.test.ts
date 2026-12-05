import { describe, expect, it } from 'vitest'
import type { PageSummary } from '../api'
import { ancestorIds, buildTree, dropDestination, homePageId } from '../tree'

const p = (id: number, parent_id: number | null, position: number): PageSummary => ({
  id, parent_id, position, title: `p${id}`, updated_at: '',
})
// 1 ─ 2 ─ 4
//   └ 3
// 5
const pages = [p(3, 1, 2), p(1, null, 1), p(2, 1, 1), p(4, 2, 1), p(5, null, 2)]

describe('buildTree', () => {
  it('親子と並び順を組み立てる', () => {
    const t = buildTree(pages)
    expect(t.map((n) => n.page.id)).toEqual([1, 5])
    expect(t[0].children.map((n) => n.page.id)).toEqual([2, 3])
    expect(t[0].children[0].children.map((n) => n.page.id)).toEqual([4])
  })

  it('親が見つからないページは一番上に出す', () => {
    expect(buildTree([p(9, 42, 1)]).map((n) => n.page.id)).toEqual([9])
  })
})

describe('ancestorIds', () => {
  it('近い順に根まで返す', () => {
    expect(ancestorIds(pages, 4)).toEqual([2, 1])
    expect(ancestorIds(pages, 5)).toEqual([])
  })
})

describe('dropDestination', () => {
  it('inside は子の末尾', () => {
    expect(dropDestination(pages, 5, 1, 'inside')).toEqual({ parent_id: 1, index: 2 })
  })

  it('before/after は兄弟の位置。自分を除いた並びで数える', () => {
    expect(dropDestination(pages, 5, 1, 'before')).toEqual({ parent_id: null, index: 0 })
    expect(dropDestination(pages, 2, 3, 'after')).toEqual({ parent_id: 1, index: 1 })
    expect(dropDestination(pages, 3, 2, 'before')).toEqual({ parent_id: 1, index: 0 })
  })

  it('自分や子孫には落とせない', () => {
    expect(dropDestination(pages, 1, 1, 'inside')).toBeNull()
    expect(dropDestination(pages, 1, 4, 'after')).toBeNull()
  })
})

describe('homePageId', () => {
  const pages = [
    { id: 1, parent_id: null, position: 2, title: 'b', updated_at: '' },
    { id: 2, parent_id: null, position: 1, title: 'a', updated_at: '' },
    { id: 3, parent_id: 2, position: 1, title: 'a-1', updated_at: '' },
  ]
  it('最後に開いていたページが残っていれば、それを開く', () => {
    expect(homePageId(pages, 3)).toBe(3)
  })
  it('なければ(初めて、または削除済み)一番上の階層の先頭のページ', () => {
    expect(homePageId(pages, null)).toBe(2)
    expect(homePageId(pages, 99)).toBe(2)
  })
  it('ページがなければ null', () => {
    expect(homePageId([], 1)).toBeNull()
  })
})
