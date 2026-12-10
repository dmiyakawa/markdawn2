// 本文の表示幅(標準・広め・いっぱい)。ブラウザの localStorage に覚え、端末ごとに別々になる。
// <html data-page-width="..."> に付け、幅そのものは style.css の --page-width で決める。
import { ref, watch } from 'vue'

export type PageWidth = 'normal' | 'wide' | 'full'

export const PAGE_WIDTHS: readonly { value: PageWidth; label: string }[] = [
  { value: 'normal', label: '標準' },
  { value: 'wide', label: '広め' },
  { value: 'full', label: 'いっぱい' },
]

export const PAGE_WIDTH_KEY = 'markdawn2.pageWidth'

/** 覚えていた値を読む。知らない値やないときは標準 */
export function parsePageWidth(v: string | null): PageWidth {
  return PAGE_WIDTHS.some((w) => w.value === v) ? (v as PageWidth) : 'normal'
}

function read(): PageWidth {
  try {
    return parsePageWidth(localStorage.getItem(PAGE_WIDTH_KEY))
  } catch {
    return 'normal'
  }
}

export const pageWidth = ref<PageWidth>(read())

watch(
  pageWidth,
  (w) => {
    document.documentElement.dataset.pageWidth = w
    try {
      localStorage.setItem(PAGE_WIDTH_KEY, w)
    } catch {
      // 保存できなくても、このタブでは切り替わる
    }
  },
  { immediate: true },
)

// 別のタブで変えたら、こちらも合わせる
window.addEventListener('storage', (e) => {
  if (e.key === PAGE_WIDTH_KEY) pageWidth.value = parsePageWidth(e.newValue)
})
