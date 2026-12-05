import { describe, expect, it } from 'vitest'
import { edgeStep, MAX_STEP_PX } from '../dragAutoScroll'

describe('edgeStep', () => {
  // 高さ 800px の領域(端から 90px で反応)
  const step = (y: number) => edgeStep(y, 0, 800)

  it('中ほどでは動かさない', () => {
    expect(step(400)).toBe(0)
    expect(step(91)).toBe(0)
    expect(step(709)).toBe(0)
  })

  it('上端の近くでは上へ、下端の近くでは下へ。端に近いほど速い', () => {
    expect(step(80)).toBeLessThan(0)
    expect(step(10)).toBeLessThan(step(80))
    expect(step(720)).toBeGreaterThan(0)
    expect(step(790)).toBeGreaterThan(step(720))
  })

  it('端に入ったばかりでも少しは動き、端や外側では最大', () => {
    expect(step(89)).toBe(-1)
    expect(step(711)).toBe(1)
    expect(step(0)).toBe(-MAX_STEP_PX)
    expect(step(800)).toBe(MAX_STEP_PX)
    expect(step(-50)).toBe(-MAX_STEP_PX)
    expect(step(900)).toBe(MAX_STEP_PX)
  })

  it('低い領域では、反応する幅を高さの 1/4 までに狭める', () => {
    expect(edgeStep(50, 0, 200)).toBe(0)
    expect(edgeStep(40, 0, 200)).toBeLessThan(0)
  })
})
