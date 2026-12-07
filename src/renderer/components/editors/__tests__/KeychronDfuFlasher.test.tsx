// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { KeychronDfuFlasher } from '../KeychronDfuFlasher'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, fallback?: string) => fallback ?? k }),
}))

describe('KeychronDfuFlasher', () => {
  it('renders flasher modal with title and controls', () => {
    render(
      <KeychronDfuFlasher
        isOpen={true}
        onClose={vi.fn()}
      />,
    )

    expect(screen.getByText('Keychron Firmware Flasher')).toBeInTheDocument()
    expect(screen.getByText('Drag and drop your .bin file here')).toBeInTheDocument()
    expect(screen.getByText('Restore current layout after flashing')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Flash Firmware' })).toBeInTheDocument()
  })

  describe('flashing', () => {
    const device = { vendorId: 0x3434, productId: 0x0b10, productName: 'Q1 HE', serialNumber: 'abc', type: 'vial' }

    function image(ids: [number, number] | null, sp = 0x2001_0000): File {
      const bytes = new Uint8Array(4096)
      const view = new DataView(bytes.buffer)
      view.setUint32(0, sp, true)
      view.setUint32(4, 0x0800_0201, true)
      if (ids) {
        view.setUint16(0x400, ids[0], true)
        view.setUint16(0x402, ids[1], true)
      }
      const file = new File([bytes], 'fw.bin')
      // jsdom's File lacks arrayBuffer() in some versions.
      Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer })
      return file
    }

    let api: Record<string, ReturnType<typeof vi.fn>>
    beforeEach(() => {
      api = {
        jumpToBootloader: vi.fn().mockResolvedValue(undefined),
        keychronDfuOnOutput: vi.fn().mockReturnValue(() => {}),
        keychronDfuFlash: vi.fn().mockResolvedValue({ success: false, error: 'boom' }),
        listDevices: vi.fn().mockResolvedValue([]),
      }
      window.vialAPI = { ...window.vialAPI, ...api } as unknown as typeof window.vialAPI
    })

    function pick(file: File) {
      const input = document.querySelector('input[type="file"]') as HTMLInputElement
      fireEvent.change(input, { target: { files: [file] } })
    }

    it('refuses a file that is not an STM32 image before touching the keyboard', async () => {
      render(<KeychronDfuFlasher isOpen onClose={vi.fn()} originalDevice={device as never} />)
      pick(image([0x3434, 0x0b10], 0))
      fireEvent.click(screen.getByRole('button', { name: 'Flash Firmware' }))
      await waitFor(() => expect(screen.getByText(/not an STM32 firmware image/)).toBeInTheDocument())
      expect(api.jumpToBootloader).not.toHaveBeenCalled()
    })

    it('warns once when the image lacks the keyboard USB ID, then flashes on confirm', async () => {
      const setSuppress = vi.fn()
      render(
        <KeychronDfuFlasher isOpen onClose={vi.fn()} originalDevice={device as never} setSuppressDisconnect={setSuppress} />,
      )
      pick(image([0x3434, 0x0b20]))
      fireEvent.click(screen.getByRole('button', { name: 'Flash Firmware' }))
      await waitFor(() => expect(screen.getByRole('button', { name: 'Flash Anyway' })).toBeInTheDocument())
      expect(api.jumpToBootloader).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Flash Anyway' }))
      await waitFor(() => expect(api.keychronDfuFlash).toHaveBeenCalled())
      await waitFor(() => expect(screen.getByText(/Flash failed: boom/)).toBeInTheDocument())
      // A failed flash keeps the disconnect suppressed so the dialog and its
      // log stay up; only closing releases it.
      expect(setSuppress).toHaveBeenLastCalledWith(true)
    })

    it('does not stay busy while the flash waits for an unlock', async () => {
      const onUnlock = vi.fn()
      render(
        <KeychronDfuFlasher isOpen onClose={vi.fn()} originalDevice={device as never} unlocked={false} onUnlock={onUnlock} />,
      )
      pick(image([0x3434, 0x0b10]))
      fireEvent.click(screen.getByRole('button', { name: 'Flash Firmware' }))
      await waitFor(() => expect(onUnlock).toHaveBeenCalled())
      expect(api.jumpToBootloader).not.toHaveBeenCalled()
      expect(screen.getByRole('button', { name: 'Cancel' })).not.toBeDisabled()
    })
  })
})
