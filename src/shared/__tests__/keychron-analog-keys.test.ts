// SPDX-License-Identifier: GPL-2.0-or-later

import { describe, it, expect } from 'vitest'
import {
  allKeysCalibrated,
  allocateDksSlots,
  analogKeyPositions,
  calibrationPositions,
  dksSlotOwners,
  skipCalibrationPositions,
  stickPositions,
  travelRowMask,
} from '../keychron-analog-keys'
import { parseKle } from '../kle/kle-parser'
import { AKM_DKS, AKM_TOGGLE } from '../constants/keychron'

// The profile stores AKM_DKS (3), not the ADV_MODE_OKMC (1) request code
const dks = (slot: number) => ({ advMode: AKM_DKS, advModeData: slot })
const none = { advMode: 0, advModeData: 0 }

describe('keychron analog key rules', () => {
  // 0,0 0,1, an encoder, a decal, and a stick at 1,0 with directions 2,0-2,3
  const { keys } = parseKle([
    ['0,0', '0,1', { d: true }, 'decal', '0,0\n\n\n\ne'],
    [{ stick: 1, subkey: [[2, 0], [2, 1], [2, 2], [2, 3]] }, '1,0', '1,1'],
  ])

  it('collects stick keys and their direction subkeys', () => {
    expect([...stickPositions(keys)].sort()).toEqual(['1,0', '2,0', '2,1', '2,2', '2,3'])
  })

  it('leaves stick keys, encoders and decals out of the analog keys', () => {
    expect(analogKeyPositions(keys).sort()).toEqual(['0,0', '0,1', '1,1'])
  })

  it('reads skipCalibrationKeys, ignoring malformed entries', () => {
    expect([...skipCalibrationPositions({ skipCalibrationKeys: [[0, 1], [1], 'x', [-1, 2], [3, 4]] })]).toEqual([
      '0,1',
      '3,4',
    ])
    expect(skipCalibrationPositions(null).size).toBe(0)
    expect(skipCalibrationPositions({ skipCalibrationKeys: 'nope' }).size).toBe(0)
  })

  it('completes calibration only when every real key reports calibrated', () => {
    const required = calibrationPositions(keys, new Set(['1,1']))
    expect(required.sort()).toEqual(['0,0', '0,1'])
    expect(allKeysCalibrated(required, [0b01])).toBe(false)
    // The stick (1,0) and the skipped key (1,1) never report.
    expect(allKeysCalibrated(required, [0b11, 0])).toBe(true)
    expect(allKeysCalibrated([], [0xffffff])).toBe(false)
  })

  it('builds AMC_SET_TRAVEL row masks', () => {
    expect(travelRowMask(['0,0', '0,23', '2,5', '9,0'], 3)).toEqual([0x800001, 0, 0x20])
  })
})

describe('DKS slot allocation', () => {
  it('lists the key using each slot', () => {
    const cfgs = new Map([['0,0', dks(2)], ['0,1', none], ['0,2', { advMode: AKM_TOGGLE, advModeData: 1 }], ['0,3', dks(9)]])
    expect(dksSlotOwners(cfgs, 3)).toEqual([null, null, '0,0'])
    // ADV_MODE_OKMC (1) is a request code and never appears in a profile
    expect(dksSlotOwners(new Map([['0,0', { advMode: 1, advModeData: 0 }]]), 1)).toEqual([null])
  })

  it('reuses the slot a key already has, else takes the first free one', () => {
    const cfgs = new Map([['0,0', dks(1)], ['0,1', none]])
    const slots = allocateDksSlots(['0,1', '0,0', '0,2'], cfgs, 3)
    expect(slots && [...slots]).toEqual([
      ['0,1', 0],
      ['0,0', 1],
      ['0,2', 2],
    ])
  })

  it('refuses when no slot is left (space full)', () => {
    const cfgs = new Map([['0,0', dks(0)], ['0,1', dks(1)]])
    expect(allocateDksSlots(['0,2'], cfgs, 2)).toBeNull()
    // A key that already has a slot can still be rewritten.
    expect(allocateDksSlots(['0,1'], cfgs, 2)).toEqual(new Map([['0,1', 1]]))
  })
})
