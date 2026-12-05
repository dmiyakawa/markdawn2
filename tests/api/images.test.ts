import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type ApiServer } from './server'

let api: ApiServer

beforeEach(async () => {
  api = await startServer()
})
afterEach(async () => {
  await api.stop()
})

/** PHP の GD で、指定した種類の画像を作る */
function makeImage(kind: 'png' | 'jpeg' | 'gif' | 'webp', w = 3, h = 2, seed = 0): Uint8Array {
  const out = execFileSync('php', [
    '-r',
    `$i = imagecreatetruecolor(${w}, ${h}); imagefill($i, 0, 0, ${seed}); ob_start(); image${kind}($i); echo ob_get_clean();`,
  ])
  return new Uint8Array(out)
}

describe('画像のアップロード', () => {
  it.each([
    ['png', 'image/png', 'png'],
    ['jpeg', 'image/jpeg', 'jpg'],
    ['gif', 'image/gif', 'gif'],
    ['webp', 'image/webp', 'webp'],
  ] as const)('%s を受け付け、中身のハッシュの名前で保存する', async (kind, mime, ext) => {
    const r = await api.upload(makeImage(kind), `x.${ext}`, mime)
    expect(r.status).toBe(201)
    expect(r.json).toMatchObject({ mime, width: 3, height: 2 })
    expect(r.json.url).toMatch(new RegExp(`^files/[0-9a-f]{64}\\.${ext}$`))
    expect(existsSync(`${api.dataDir}/${r.json.url}`)).toBe(true)
  })

  it('保存した画像を files/ から取得できる。種類と nosniff が付く', async () => {
    const bytes = makeImage('png')
    const r = await api.upload(bytes, 'a.png', 'image/png')
    const res = await api.fetchRaw(r.json.url)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes)
  })

  it('種類はファイル名や Content-Type ではなく中身で決める', async () => {
    const r = await api.upload(makeImage('jpeg'), 'fake.png', 'image/png')
    expect(r.status).toBe(201)
    expect(r.json.url).toMatch(/\.jpg$/)
  })

  it('同じ画像は1つにまとまる', async () => {
    const bytes = makeImage('png', 5, 5, 123)
    const a = await api.upload(bytes, 'a.png', 'image/png')
    const b = await api.upload(bytes, 'b.png', 'image/png')
    expect(b.status).toBe(201)
    expect(b.json.url).toBe(a.json.url)
  })

  it('SVG や画像でないものは 415', async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    expect((await api.upload(svg, 'x.svg', 'image/svg+xml')).status).toBe(415)
    const php = new TextEncoder().encode('<?php echo 1;')
    expect((await api.upload(php, 'x.png', 'image/png')).status).toBe(415)
  })

  it('画像の前に PHP を仕込んだファイルも、保存されるのは .php ではない', async () => {
    // GIF の頭に続けて PHP を書いた「画像としても読める」ファイル
    const gif = makeImage('gif')
    const payload = new Uint8Array([...gif, ...new TextEncoder().encode('<?php echo "pwned"; ?>')])
    const r = await api.upload(payload, 'x.php', 'application/x-php')
    expect(r.status).toBe(201)
    expect(r.json.url).toMatch(/\.gif$/)
  })

  it('上限を超える画像は 413 で、ファイルは残らない', async () => {
    // 20MB を超える PNG(中身はほぼ同じ値なので速く作れる)
    const big = makeImage('png', 1, 1)
    const padded = new Uint8Array(20 * 1024 * 1024 + 10)
    padded.set(big)
    const r = await api.upload(padded, 'big.png', 'image/png')
    expect(r.status).toBe(413)
    const dir = `${api.dataDir}/files`
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([])
  }, 30_000) // 20MB を送るので、他のテストと並行すると既定の 5 秒では足りないことがある

  it('CSRF ヘッダーがなければ 403、ファイルがなければ 400', async () => {
    expect((await api.upload(makeImage('png'), 'a.png', 'image/png', { 'X-Requested-With': '' })).status).toBe(403)
    const r = await api.call('POST', 'images', {})
    expect(r.status).toBe(400)
  })

  it('files/ 以外のパスや、ハッシュの形でない名前は返さない', async () => {
    expect((await api.fetchRaw('files/../markdawn2.sqlite')).status).toBe(404)
    expect((await api.fetchRaw('files/abc.png')).status).toBe(404)
  })
})
