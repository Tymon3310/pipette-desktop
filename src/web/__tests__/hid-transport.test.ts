// SPDX-License-Identifier: GPL-2.0-or-later

import { describe, it, expect } from 'vitest'
import { answersCommand } from '../hid-transport'

describe('answersCommand', () => {
  it('takes only an echo of the command (or unhandled) for VIA / Keychron requests', () => {
    expect(answersCommand(0xa9, 0xa9)).toBe(true)
    expect(answersCommand(0xa9, 0xff)).toBe(true)
    expect(answersCommand(0xa9, 0xa7)).toBe(false)
    expect(answersCommand(0x04, 0x05)).toBe(false)
  })

  it('takes any answer for Vial requests, whose replies overwrite the command', () => {
    expect(answersCommand(0xfe, 0x12)).toBe(true)
    expect(answersCommand(null, 0x12)).toBe(true)
  })
})
