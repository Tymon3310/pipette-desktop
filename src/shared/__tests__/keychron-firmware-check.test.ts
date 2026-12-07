// SPDX-License-Identifier: GPL-2.0-or-later

import { describe, it, expect } from 'vitest'
import { checkStm32Firmware } from '../keychron-firmware-check'

/** A minimal image: vector table (SP, reset) and optionally a USB device
 *  descriptor's idVendor / idProduct. */
function stm32Image(opts: { sp?: number; reset?: number; ids?: [number, number]; len?: number } = {}): Uint8Array {
  const bytes = new Uint8Array(opts.len ?? 4096)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, opts.sp ?? 0x2001_0000, true)
  view.setUint32(4, opts.reset ?? 0x0800_0201, true)
  if (opts.ids) {
    view.setUint16(0x400, opts.ids[0], true)
    view.setUint16(0x402, opts.ids[1], true)
  }
  return bytes
}

describe('checkStm32Firmware', () => {
  it('accepts an image linked at 0x08000000', () => {
    expect(checkStm32Firmware(stm32Image())).toEqual({ ok: true, matchesDevice: null })
  })

  it('refuses images whose vector table does not fit', () => {
    expect(checkStm32Firmware(stm32Image({ sp: 0 })).ok).toBe(false)
    expect(checkStm32Firmware(stm32Image({ reset: 0x0800_0200 })).ok).toBe(false) // not Thumb
    expect(checkStm32Firmware(stm32Image({ reset: 0x0000_0201 })).ok).toBe(false) // linked elsewhere
    expect(checkStm32Firmware(stm32Image({ reset: 0x0810_0001 })).ok).toBe(false) // outside the image
    expect(checkStm32Firmware(stm32Image({ len: 100 })).ok).toBe(false)
    // An application built for a bootloader offset (e.g. 0x08004000 on a
    // 16 KiB image) jumps outside the image written at 0x08000000.
    expect(checkStm32Firmware(stm32Image({ reset: 0x0800_4001 })).ok).toBe(false)
  })

  it('reports whether the image carries the keyboard USB ID', () => {
    const device = { vendorId: 0x3434, productId: 0x0b10 }
    expect(checkStm32Firmware(stm32Image({ ids: [0x3434, 0x0b10] }), device)).toEqual({ ok: true, matchesDevice: true })
    expect(checkStm32Firmware(stm32Image({ ids: [0x3434, 0x0b20] }), device)).toEqual({ ok: true, matchesDevice: false })
  })
})
