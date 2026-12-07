// SPDX-License-Identifier: GPL-2.0-or-later
// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest'
import { getStatus } from '../tools/device'
import { getKeychron, getKeychronAnalog, getKeychronRgb } from '../tools/keychron'
import { NO_KEYBOARD } from '../tools/context'
import { MCP_TOOLS } from '../mcp-tool-registry'
import {
  installApi,
  keychronAnswers,
  keychronKeyboardState,
  testContext,
  testKeyboard,
  type ApiMock,
} from './mcp-tools-fixtures'

let api: ApiMock
beforeEach(() => {
  api = installApi(keychronAnswers())
})

const keychronContext = () => testContext(testKeyboard(keychronKeyboardState()))

describe('Keychron read tools', () => {
  it('are registered', () => {
    for (const name of ['get_keychron', 'get_keychron_rgb', 'get_keychron_analog']) expect(MCP_TOOLS[name]).toBeTypeOf('function')
  })

  it('answer supported: false on a keyboard without the Keychron protocol, and need a shown keyboard', async () => {
    expect(getKeychron({}, testContext())).toEqual({ supported: false })
    expect(getKeychronRgb({}, testContext())).toEqual({ supported: false })
    expect(await getKeychronAnalog({}, testContext())).toEqual({ supported: false })
    expect(api.keychronAnalogReload).toBeUndefined()
    expect(() => getKeychron({}, testContext(null))).toThrow(NO_KEYBOARD)
    await expect(getKeychronAnalog({}, testContext(null))).rejects.toThrow(NO_KEYBOARD)
  })

  it('get_status summarizes the Keychron features', () => {
    expect(getStatus({}, testContext())).toMatchObject({ keychron: null })
    expect(getStatus({}, keychronContext())).toMatchObject({
      keychron: { firmwareVersion: 'v1.2.3', features: ['debounce', 'nkro', 'reportRate', 'snapClick', 'wireless', 'keychronRgb', 'analog', 'defaultLayer'] },
    })
  })

  it('get_keychron gives the settings with names, offered rates and Snap Click keys as QMK ids', () => {
    const result = getKeychron({}, keychronContext()) as Record<string, unknown>
    expect(result).toMatchObject({
      supported: true,
      firmwareVersion: 'v1.2.3',
      mcu: 'STM32F401',
      debounce: { type: 0, typeName: 'Symmetric Defer (Global)', timeMs: 5 },
      nkro: { enabled: false, supported: true, adaptive: false },
      reportRate: {
        version: 2,
        usb: 3,
        usbName: '1000 Hz',
        usbOptions: [{ value: 3, name: '1000 Hz' }, { value: 4, name: '500 Hz' }, { value: 5, name: '250 Hz' }, { value: 6, name: '125 Hz' }],
        wirelessOptions: [{ value: 3, name: '1000 Hz' }, { value: 4, name: '500 Hz' }],
      },
      wireless: { backlitTimeS: 30, idleTimeS: 300, batteryPercent: 80 },
      snapClick: {
        count: 2,
        entries: [
          { index: 0, type: 1, key1: 'KC_A', key2: 'KC_D' },
          { index: 1, type: 0, typeName: 'Disabled', key1: 'KC_NO', key2: 'KC_NO' },
        ],
      },
    })
    // Nothing about the DFU flasher is offered.
    expect(JSON.stringify(result)).not.toMatch(/dfu|bootloader/i)
  })

  it('get_keychron_rgb places the LEDs on keys and lists the Mixed RGB', () => {
    const result = getKeychronRgb({}, keychronContext()) as Record<string, unknown>
    expect(result).toMatchObject({
      hasRgb: true,
      ledCount: 4,
      globalMode: { mode: 1, perKeyActive: false, mixedActive: false },
      perKeyTypeName: 'Solid',
      osIndicator: { disableMask: 0, disabled: { numLock: false, capsLock: false, scrollLock: false } },
      mixedRgb: { regionCount: 2, effectsPerRegion: 2 },
    })
    expect((result.perKeyColors as unknown[])[1]).toEqual({ led: 1, row: 0, col: 1, hue: 85, saturation: 255, value: 255 })
    const mixed = result.mixedRgb as { regions: unknown[]; effects: { slots: Record<string, unknown>[] }[] }
    expect(mixed.regions[2]).toEqual({ led: 2, row: 1, col: 0, region: 1 })
    expect(mixed.effects[0].slots[1]).toMatchObject({ effect: 0, effectName: 'Disabled' })
    const noRgb = keychronKeyboardState()
    noRgb.keychron = { ...noRgb.keychron!, hasRgb: false, rgb: null }
    expect(getKeychronRgb({}, testContext(testKeyboard(noRgb)))).toEqual({ supported: true, hasRgb: false })
  })

  it('get_keychron_analog reads the profiles from the keyboard, in mm, with calibration', async () => {
    const result = await getKeychronAnalog({}, keychronContext()) as Record<string, unknown>
    expect(api.keychronAnalogReload).toHaveBeenCalledWith(2, 2)
    expect(result).toMatchObject({
      hasAnalog: true,
      currentProfile: 0,
      profileCount: 2,
      profileNames: [{ index: 0, name: 'Profile 1' }, { index: 1, name: 'Profile 2' }],
      gameControllerMode: { value: 0, xinput: false, typing: false },
      calibration: { calibrated: 1, state: 0 },
      profile: { index: 0, name: 'Profile 1', dynamicKeystrokeSlots: 1 },
    })
    const profile = result.profile as { keys: Record<string, unknown>[]; socd: Record<string, unknown>[] }
    expect(profile.keys[0]).toEqual({
      row: 0, col: 0, keycode: 'KC_A', mode: 1, modeName: 'Regular', actuationMm: 2, pressSensitivityMm: 0.3, releaseSensitivityMm: 0.3,
    })
    expect(profile.socd[0]).toMatchObject({ type: 3, typeName: 'Last Keystroke', key1: { row: 0, col: 0, keycode: 'KC_A' }, key2: { keycode: 'KC_B' } })
    expect(await getKeychronAnalog({ profile: 1 }, keychronContext())).toMatchObject({ profile: { index: 1 } })
    await expect(getKeychronAnalog({ profile: 2 }, keychronContext())).rejects.toThrow('profile must be below 2')
  })

  it('get_keychron_analog skips the device query on a keyboard without an analog matrix', async () => {
    const state = keychronKeyboardState()
    state.keychron = { ...state.keychron!, hasAnalog: false }
    expect(await getKeychronAnalog({}, testContext(testKeyboard(state)))).toEqual({ supported: true, hasAnalog: false })
    expect(api.keychronAnalogReload).toBeUndefined()
  })
})
