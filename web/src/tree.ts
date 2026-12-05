// ページ一覧(平らな配列)から木を作る、ドロップ位置から移動先を求める、などの純粋な処理

import type { PageSummary } from './api'

export interface TreeNode {
  page: PageSummary
  children: TreeNode[]
}

export function buildTree(pages: PageSummary[]): TreeNode[] {
  const byId = new Map<number, TreeNode>()
  for (const p of pages) byId.set(p.id, { page: p, children: [] })
  const roots: TreeNode[] = []
  for (const node of byId.values()) {
    const parent = node.page.parent_id === null ? undefined : byId.get(node.page.parent_id)
    // 親が見つからないもの(本来は起きない)は一番上に出して、見失わないようにする
    ;(parent ? parent.children : roots).push(node)
  }
  const sort = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => a.page.position - b.page.position || a.page.id - b.page.id)
    nodes.forEach((n) => sort(n.children))
  }
  sort(roots)
  return roots
}

/**
 * トップページ(#/)に来たときに開くページ。最後に開いていたページ(lastId)が残っていればそれ、
 * なければ一番上の階層の先頭のページ。ページが1つもなければ null
 */
export function homePageId(pages: PageSummary[], lastId: number | null): number | null {
  if (lastId !== null && pages.some((p) => p.id === lastId)) return lastId
  return buildTree(pages)[0]?.page.id ?? null
}

/** id の祖先の ID(近い順)。サイドバーで今のページまで展開するのに使う */
export function ancestorIds(pages: PageSummary[], id: number): number[] {
  const byId = new Map(pages.map((p) => [p.id, p]))
  const out: number[] = []
  const seen = new Set<number>()
  let cur = byId.get(id)?.parent_id ?? null
  while (cur !== null && !seen.has(cur)) {
    seen.add(cur)
    out.push(cur)
    cur = byId.get(cur)?.parent_id ?? null
  }
  return out
}

export type DropPlace = 'before' | 'after' | 'inside'

/**
 * ページ dragged を、target の before/after/inside に落としたときの移動先。
 * index は移動先の兄弟から dragged を除いたときの位置(API の move と同じ意味)。
 * 移動できない(自分や子孫の中に落とした)ときは null。
 */
export function dropDestination(
  pages: PageSummary[],
  draggedId: number,
  targetId: number,
  place: DropPlace,
): { parent_id: number | null; index: number } | null {
  if (draggedId === targetId) return null
  if (ancestorIds(pages, targetId).includes(draggedId)) return null
  const target = pages.find((p) => p.id === targetId)
  if (!target) return null

  const siblingsOf = (parentId: number | null) =>
    pages
      .filter((p) => p.parent_id === parentId && p.id !== draggedId)
      .sort((a, b) => a.position - b.position || a.id - b.id)

  if (place === 'inside') {
    return { parent_id: targetId, index: siblingsOf(targetId).length }
  }
  const siblings = siblingsOf(target.parent_id)
  const i = siblings.findIndex((p) => p.id === targetId)
  return { parent_id: target.parent_id, index: place === 'before' ? i : i + 1 }
}
