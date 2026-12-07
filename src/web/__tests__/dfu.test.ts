// SPDX-License-Identifier: GPL-2.0-or-later

import { describe, it, expect, vi } from 'vitest'
import { dfuse, requestAndFlashWebDfu } from '../dfu'

const F4 = '@Internal Flash  /0x08000000/04*016Kg,01*064Kg,03*128Kg'

function device(desc: string): dfuse.Device {
  const settings = {
    configuration: { configurationValue: 1 },
    interface: { interfaceNumber: 0 },
    alternate: { alternateName: desc, alternateSetting: 0, interfaceProtocol: 2 },
    name: desc,
  }
  return new dfuse.Device({} as USBDevice, settings as never)
}

describe('DfuSe memory descriptor', () => {
  it('decodes the memory type letters as R / E / W bits', () => {
    const { segments } = dfuse.parseMemoryDescriptor('@Mixed /0x08000000/1*1Ka,1*1Kb,1*1Kc,1*1Kd,1*1Ke,1*1Kf,1*1Kg')
    expect(segments.map((s) => [s.readable, s.erasable, s.writable])).toEqual([
      [true, false, false],
      [false, true, false],
      [true, true, false],
      [false, false, true],
      [true, false, true],
      [false, true, true],
      [true, true, true],
    ])
  })

  it('knows how much flash an image may take from its start address', () => {
    const dev = device(F4)
    expect(dev.writableEnd(0x0800_0000)).toBe(0x0800_0000 + 4 * 16384 + 65536 + 3 * 131072)
    expect(device('@Internal Flash  /0x08000000/02*016Kg,01*016Ka').writableEnd(0x0800_0000)).toBe(0x0800_8000)
  })

  it('refuses an image that does not fit before erasing anything', async () => {
    const dev = device('@Internal Flash  /0x08000000/02*016Kg')
    const command = vi.spyOn(dev, 'dfuseCommand').mockResolvedValue(undefined)
    dev.logMsg = () => {}
    await expect(dev.do_download(2048, new ArrayBuffer(3 * 16384))).rejects.toThrow('does not fit')
    expect(command).not.toHaveBeenCalled()
  })
})

describe('requestAndFlashWebDfu', () => {
  it('asks only for the STM32 system bootloader', async () => {
    const requestDevice = vi.fn().mockRejectedValue(new Error('cancelled'))
    vi.stubGlobal('navigator', { usb: { requestDevice } })
    try {
      await requestAndFlashWebDfu(new ArrayBuffer(8))
      expect(requestDevice).toHaveBeenCalledWith({ filters: [{ vendorId: 0x0483, productId: 0xdf11 }] })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
