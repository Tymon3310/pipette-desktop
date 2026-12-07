// SPDX-License-Identifier: GPL-2.0-or-later
// @vitest-environment jsdom

import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { KeychronSettings } from '../KeychronSettings'
import { emptyKeychronState } from '../../../../shared/types/keychron'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback ?? _key,
  }),
}))

describe('KeychronSettings', () => {
  it('renders adaptive NKRO as checked, disabled, and visually muted', () => {
    const keychron = {
      ...emptyKeychronState(),
      hasNkro: true,
      nkroSupported: true,
      nkroAdaptive: true,
      nkroEnabled: true,
    }

    render(<KeychronSettings keychron={keychron} />)

    const checkbox = screen.getByTestId('keychron-nkro') as HTMLInputElement
    expect(checkbox.checked).toBe(true)
    expect(checkbox).toBeDisabled()
    expect(checkbox.className).toContain('disabled:opacity-50')
  })
})

describe('KeychronSettings number fields', () => {
  const base = {
    ...emptyKeychronState(),
    hasDebounce: true,
    debounceType: 1,
    debounceTime: 5,
    hasWireless: true,
    wirelessBacklitTime: 30,
    wirelessIdleTime: 300,
  }

  function setup(ok = true) {
    const api = {
      keychronSetDebounce: vi.fn().mockResolvedValue(ok),
      keychronSetWirelessLpm: vi.fn().mockResolvedValue(ok),
    }
    window.vialAPI = { ...window.vialAPI, ...api } as unknown as typeof window.vialAPI
    const onSettingChanged = vi.fn()
    render(<KeychronSettings keychron={base} onSettingChanged={onSettingChanged} />)
    return { api, onSettingChanged }
  }

  it('writes debounce once on blur, not on each keystroke, and allows up to 255', async () => {
    const { api, onSettingChanged } = setup()
    const input = screen.getByTestId('keychron-debounce-time') as HTMLInputElement
    expect(input.max).toBe('255')
    fireEvent.change(input, { target: { value: '1' } })
    fireEvent.change(input, { target: { value: '120' } })
    expect(api.keychronSetDebounce).not.toHaveBeenCalled()
    fireEvent.blur(input)
    await waitFor(() => expect(api.keychronSetDebounce).toHaveBeenCalledWith(1, 120))
    expect(api.keychronSetDebounce).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(onSettingChanged).toHaveBeenCalled())
  })

  it('clamps out-of-range values and keeps the old value for an empty field', async () => {
    const { api } = setup()
    const debounce = screen.getByTestId('keychron-debounce-time') as HTMLInputElement
    fireEvent.change(debounce, { target: { value: '' } })
    fireEvent.blur(debounce)
    expect(api.keychronSetDebounce).not.toHaveBeenCalled()
    expect(debounce.value).toBe('5')

    const idle = screen.getByTestId('keychron-idle-time') as HTMLInputElement
    fireEvent.change(idle, { target: { value: '10' } })
    fireEvent.keyDown(idle, { key: 'Enter' })
    fireEvent.blur(idle)
    await waitFor(() => expect(api.keychronSetWirelessLpm).toHaveBeenCalledWith(30, 60))
  })

  it('shows an error and restores the value when the keyboard refuses', async () => {
    const { api, onSettingChanged } = setup(false)
    const backlit = screen.getByTestId('keychron-backlit-time') as HTMLInputElement
    fireEvent.change(backlit, { target: { value: '90' } })
    fireEvent.blur(backlit)
    await waitFor(() => expect(api.keychronSetWirelessLpm).toHaveBeenCalledWith(90, 300))
    await waitFor(() => expect(screen.getByTestId('keychron-settings-error')).toBeInTheDocument())
    expect(backlit.value).toBe('30')
    expect(onSettingChanged).not.toHaveBeenCalled()
  })
})
