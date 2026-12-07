// SPDX-License-Identifier: GPL-2.0-or-later

import { describe, it, expect } from 'vitest'
import { mixedQmkToVialRgb, mixedRgbEffectIds, mixedRgbEffectName, mixedVialRgbToQmk } from '../keychron-mixed-rgb'

describe('Mixed RGB effect numbers', () => {
  // A board with direct (1), solid (2), breathing (6), pixel rain (43), heatmap (29) and Keychron's 48/49
  const supported = [0, 1, 2, 6, 29, 43, 48, 49]

  it('numbers only the compiled-in effects, in QMK order', () => {
    // QMK puts pixel rain before typing heatmap and VialRGB direct last
    expect(mixedRgbEffectIds(supported)).toEqual([0, 2, 6, 43, 29, 1])
  })

  it('converts between the stored QMK number and the VialRGB ID', () => {
    expect(mixedVialRgbToQmk(6, supported)).toBe(2)
    expect(mixedQmkToVialRgb(2, supported)).toBe(6)
    expect(mixedVialRgbToQmk(48, supported)).toBeNull() // Keychron effects are not valid in a list
    expect(mixedVialRgbToQmk(7, supported)).toBeNull() // not on this board
    expect(mixedRgbEffectName(2, supported)).toBe('Breathing')
    expect(mixedRgbEffectName(0, supported)).toBe('Disabled')
    expect(mixedRgbEffectName(9, supported)).toBe('QMK effect 9')
  })
})
