// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { parsePageWidth } from '../pageWidth'

describe('parsePageWidth', () => {
  it('知っている値はそのまま', () => {
    expect(parsePageWidth('normal')).toBe('normal')
    expect(parsePageWidth('wide')).toBe('wide')
    expect(parsePageWidth('full')).toBe('full')
  })
  it('ない・知らない値は標準', () => {
    expect(parsePageWidth(null)).toBe('normal')
    expect(parsePageWidth('huge')).toBe('normal')
  })
})
