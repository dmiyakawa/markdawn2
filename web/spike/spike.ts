// 検証用: Crepe の往復・画像アップロード・Mermaid を確かめる。本実装には使わない。
import { Crepe } from '@milkdown/crepe'
import '@milkdown/crepe/theme/common/style.css'
import '@milkdown/crepe/theme/frame.css'
import { upload, uploadConfig, type Uploader } from '@milkdown/kit/plugin/upload'

const uploaded: string[] = []

// 検証では実際には送らず、受け取ったファイル名から URL を作る
async function fakeUpload(file: File): Promise<string> {
  uploaded.push(`${file.name}:${file.type}:${file.size}`)
  return `files/${encodeURIComponent(file.name)}`
}

const uploader: Uploader = async (files, schema) => {
  const nodes = []
  for (const file of Array.from(files)) {
    if (!file.type.startsWith('image/')) continue
    const src = await fakeUpload(file)
    const node = schema.nodes['image-block']
      ? schema.nodes['image-block'].createAndFill({ src })
      : schema.nodes.image.createAndFill({ src, alt: file.name })
    if (node) nodes.push(node)
  }
  return nodes
}

async function renderMermaid(content: string): Promise<HTMLElement> {
  const { default: mermaid } = await import('mermaid')
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' })
  const id = `m${Math.random().toString(36).slice(2)}`
  const { svg } = await mermaid.render(id, content)
  const div = document.createElement('div')
  div.innerHTML = svg
  return div
}

async function makeEditor(root: HTMLElement, markdown: string): Promise<Crepe> {
  const crepe = new Crepe({
    root,
    defaultValue: markdown,
    features: { [Crepe.Feature.Latex]: false },
    featureConfigs: {
      [Crepe.Feature.ImageBlock]: { onUpload: fakeUpload },
      [Crepe.Feature.CodeMirror]: {
        renderPreview: (language, content, applyPreview) => {
          if (language.toLowerCase() !== 'mermaid') return null
          renderMermaid(content)
            .then((el) => applyPreview(el))
            .catch((e) => applyPreview(`Mermaid error: ${e}`))
          return undefined
        },
      },
    },
  })
  crepe.editor.config((ctx) => {
    ctx.update(uploadConfig.key, (prev) => ({ ...prev, uploader }))
  }).use(upload)
  await crepe.create()
  return crepe
}

const root = document.getElementById('editor')!
const main = await makeEditor(root, '# spike\n\n本文\n')

declare global {
  interface Window {
    spike: {
      roundtrip(md: string): Promise<string>
      load(md: string): Promise<void>
      current(): string
      uploaded: string[]
    }
  }
}

let active = main
window.spike = {
  async roundtrip(md) {
    const tmp = document.createElement('div')
    document.body.appendChild(tmp)
    const c = await makeEditor(tmp, md)
    const out = c.getMarkdown()
    await c.destroy()
    tmp.remove()
    return out
  },
  async load(md) {
    await active.destroy()
    root.innerHTML = ''
    active = await makeEditor(root, md)
  },
  current: () => active.getMarkdown(),
  uploaded,
}
