// SPDX-License-Identifier: GPL-2.0-or-later

import { describe, it, expect } from 'vitest'
import {
  okmcActionsFromFile,
  okmcActionsToFile,
  packOkmcActions,
  parseOkmcSlot,
  unpackOkmcActions,
} from '../keychron-okmc'

describe('keychron OKMC (DKS) slot encoding', () => {
  // travel shallow_act 10, shallow_deact 8, deep_act 30, deep_deact 28 packed in 6-bit fields
  const travel = (sa: number, sd: number, da: number, dd: number) => {
    const bits = sa | (sd << 6) | (da << 12) | (dd << 18)
    return [bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff]
  }
  const slot = [
    ...travel(10, 8, 30, 28),
    0x04, 0x00, 0x05, 0x00, 0x2c, 0x41, 0x00, 0x00, // keycodes A, B, LT(1,SPC), none
    0x21, 0x43, 0x65, 0x87, 0x01, 0x00, 0x00, 0x0f, // actions
  ]

  it('parses travel (3 packed bytes), keycodes at +3 and actions at +11', () => {
    const cfg = parseOkmcSlot([0xee, ...slot], 1)
    expect(cfg).toMatchObject({ shallowAct: 10, shallowDeact: 8, deepAct: 30, deepDeact: 28 })
    expect(cfg.keycodes).toEqual([0x04, 0x05, 0x412c, 0])
    // keycode 0: shallow press 1, shallow release 2, deep press 3, deep release 4
    expect([cfg.events[0], cfg.events[1], cfg.events[8], cfg.events[9]]).toEqual([1, 2, 3, 4])
    // keycode 3 (last byte 0x0f): deep press 15, deep release 0
    expect([cfg.events[14], cfg.events[15]]).toEqual([15, 0])
  })

  it('packs the events back into the same 8 action bytes', () => {
    const bytes = slot.slice(11)
    expect(packOkmcActions(unpackOkmcActions(bytes))).toEqual(bytes)
  })

  it('reads every .vil action shape and writes vial-gui dicts', () => {
    const events = unpackOkmcActions(slot.slice(11))
    const file = okmcActionsToFile(events)
    expect(file[0]).toEqual({ shallow_act: 1, shallow_deact: 2, deep_act: 3, deep_deact: 4 })
    expect(okmcActionsFromFile(file)).toEqual(events)
    expect(okmcActionsFromFile(events)).toEqual(events)
    expect(okmcActionsFromFile(slot.slice(11))).toEqual(events)
    expect(okmcActionsFromFile(undefined)).toEqual(new Array(16).fill(0))
  })
})
