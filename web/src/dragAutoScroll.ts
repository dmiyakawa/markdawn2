// ドラッグ中、スクロールできる領域の上端・下端の近くにカーソルがあれば、その向きにスクロールする。
//
// 段落の並べ替え(Crepe のブロックのつまみ)もサイドバーの木も、ブラウザ標準のドラッグを使う。
// 標準のドラッグでは、ブラウザ自身の端でのスクロールが反応しにくい(本文は window ではなく .main の中で
// スクロールするため)。また Chrome ではドラッグ中にホイールのイベントが届かない。そこで自分でスクロールする。
// dragover はカーソルが止まっていても繰り返し届くので、最後の位置を覚えて、毎フレーム動かす。

/** 端からこの距離(px)の中に入るとスクロールする。領域が低いときは高さの 1/4 まで */
export const EDGE_PX = 90
/** 1フレームあたりの最大のスクロール量(px)。60fps で毎秒約 1500px */
export const MAX_STEP_PX = 26

/**
 * カーソルの位置 y から、1フレームのスクロール量を決める。上向きは負。
 * 端に近いほど速い(2乗で効かせ、入り口ではゆっくり動かして狙いやすくする)。端の外側では最大
 */
export function edgeStep(y: number, top: number, bottom: number, edge = EDGE_PX, max = MAX_STEP_PX): number {
  const zone = Math.min(edge, (bottom - top) / 4)
  if (zone <= 0) return 0
  const ratio = (d: number) => Math.min(1, d / zone) ** 2
  if (y < top + zone) return -Math.max(1, Math.round(max * ratio(top + zone - y)))
  if (y > bottom - zone) return Math.max(1, Math.round(max * ratio(y - (bottom - zone))))
  return 0
}

/** el から上へたどり、縦にスクロールできる最初の要素 */
function scrollableAncestor(el: Element | null): HTMLElement | null {
  for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
    if (!(e instanceof HTMLElement)) continue
    const oy = getComputedStyle(e).overflowY
    if ((oy === 'auto' || oy === 'scroll') && e.scrollHeight > e.clientHeight) return e
  }
  return null
}

/** dragover がこの時間届かなければ、ドラッグが終わった(ウィンドウの外へ出たなど)とみなす */
const IDLE_MS = 800

/** ページ全体に取り付ける。外す関数を返す */
export function installDragAutoScroll(): () => void {
  let target: HTMLElement | null = null
  let y = 0
  let lastOver = 0
  let frame = 0

  const stop = () => {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    target = null
  }

  const tick = () => {
    frame = 0
    if (!target || performance.now() - lastOver > IDLE_MS) return stop()
    const r = target.getBoundingClientRect()
    const step = edgeStep(y, Math.max(r.top, 0), Math.min(r.bottom, window.innerHeight))
    if (step !== 0) target.scrollTop += step
    frame = requestAnimationFrame(tick)
  }

  const onDragOver = (e: DragEvent) => {
    target = scrollableAncestor(e.target as Element | null)
    y = e.clientY
    lastOver = performance.now()
    if (target && !frame) frame = requestAnimationFrame(tick)
  }

  // ProseMirror などが伝播を止めても受け取れるよう、捕捉段階で聞く。既定の動作は変えない
  window.addEventListener('dragover', onDragOver, true)
  window.addEventListener('drop', stop, true)
  window.addEventListener('dragend', stop, true)
  return () => {
    stop()
    window.removeEventListener('dragover', onDragOver, true)
    window.removeEventListener('drop', stop, true)
    window.removeEventListener('dragend', stop, true)
  }
}
