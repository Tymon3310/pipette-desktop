// SPDX-License-Identifier: GPL-2.0-or-later
// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { KeyboardState } from '../../hooks/keyboard-types'
import type { VilFile } from '../../../shared/types/protocol'
import type { McpApprovalOutcome, McpApprovalRequest } from '../approval-store'
import { REJECTED, STALE } from '../run-approved-write'
import { buildRestoreRequest } from '../restore-diff'
import {
  KEYCHRON_MCP_WRITE_EVENT,
  NO_KEYCHRON,
  setKeychronAnalog,
  setKeychronRgb,
  setKeychronSettings,
  withAnalog,
} from '../tools/keychron-write'
import { restoreSnapshot } from '../tools/restore'
import { LIGHTING_SAVED_EVENT } from '../../components/editors/use-lighting-saved-snapshot'
import { MCP_TOOLS } from '../mcp-tool-registry'
import type { McpKeyboard, McpKeyboardActions, McpToolContext } from '../tools/context'
import { serializeKeychronState } from '../../../shared/keychron-serialize'
import {
  analogState,
  installApi,
  keyboardState,
  keychronAnswers,
  keychronKeyboardState,
  key,
  NOW,
  UID,
  type ApiMock,
} from './mcp-tools-fixtures'

type Actions = { [K in keyof McpKeyboardActions]: Mock<McpKeyboardActions[K]> }

interface Harness {
  context: McpToolContext
  actions: Actions
  approve: Mock<(request: McpApprovalRequest, signal: AbortSignal) => Promise<McpApprovalOutcome>>
  order: string[]
  state: () => KeyboardState
  setState: (state: KeyboardState) => void
}

function serialized(state: KeyboardState): VilFile {
  return {
    version: 2, uid: UID, keymap: {}, encoderLayout: {}, macros: [], layoutOptions: 0,
    tapDance: [], combo: [], keyOverride: [], altRepeatKey: [], qmkSettings: {}, layerNames: state.layerNames,
    definition: state.definition,
    keychron: serializeKeychronState(state.keychron, { mode: state.vialRGBMode, speed: state.vialRGBSpeed, hue: state.vialRGBHue, sat: state.vialRGBSat, val: state.vialRGBVal }),
  } as unknown as VilFile
}

function harness(initial: KeyboardState = keychronKeyboardState(), outcome: McpApprovalOutcome = 'approved'): Harness {
  let current = initial
  const order: string[] = []
  const fake: Partial<McpKeyboardActions> = {
    serialize: vi.fn(() => serialized(current)),
    setVialRGB: vi.fn(async (mode, speed, h, s, v) => {
      order.push('vialrgb')
      current = { ...current, vialRGBMode: mode, vialRGBSpeed: speed, vialRGBHue: h, vialRGBSat: s, vialRGBVal: v }
    }),
    refreshKeychron: vi.fn(async () => {
      order.push('refresh')
    }),
    applyVilFile: vi.fn(async () => ({ ok: true })) as unknown as McpKeyboardActions['applyVilFile'],
    requestUnlock: vi.fn(),
    waitForUnlock: vi.fn(async () => {}),
    rejectPendingUnlock: vi.fn(),
  }
  const actions = fake as unknown as Actions
  const approve = vi.fn(async (_request: McpApprovalRequest, _signal: AbortSignal): Promise<McpApprovalOutcome> => {
    order.push('approve')
    return outcome
  })
  const context: McpToolContext = {
    keyboard: (): McpKeyboard => ({ state: current, deviceName: 'Keychron Q1 HE' }),
    now: () => NOW,
    writer: { actions: () => actions, approve, endApproval: vi.fn(), clearKeymapHistory: vi.fn() },
  }
  return { context, actions, approve, order, state: () => current, setState: (state) => { current = state } }
}

let api: ApiMock
const keychronWrites = vi.fn()

beforeEach(() => {
  api = installApi({
    ...keychronAnswers(),
    keychronSetDebounce: true, keychronSetNkro: true, keychronSetPollRateV2: true, keychronSetReportRate: true,
    keychronSetWirelessLpm: true, keychronSetSnapClick: true, keychronSaveSnapClick: true,
    keychronAnalogSetProfileName: true, keychronAnalogSetTravel: true, keychronAnalogSetSocd: true,
    keychronAnalogSaveProfile: true, keychronAnalogSetCurve: true, keychronAnalogSetGameControllerMode: true,
    keychronAnalogSetProfile: true, keychronSaveRGB: undefined, saveLighting: undefined,
  })
  api.mcpBackupSave = vi.fn(async () => ({ success: true, entry: { id: '100', label: 'MCP', savedAt: NOW } }))
  window.addEventListener(KEYCHRON_MCP_WRITE_EVENT, keychronWrites)
})

afterEach(() => {
  window.removeEventListener(KEYCHRON_MCP_WRITE_EVENT, keychronWrites)
  keychronWrites.mockReset()
  vi.restoreAllMocks()
})

const firstRequest = (h: Harness) => h.approve.mock.calls[0][0]
const backupJson = () => JSON.parse((api.mcpBackupSave.mock.calls[0] as unknown[])[1] as string) as VilFile

it('registers the Keychron write tools', () => {
  for (const name of ['set_keychron_settings', 'set_keychron_rgb', 'set_keychron_analog']) expect(MCP_TOOLS[name]).toBeTypeOf('function')
  for (const name of Object.keys(MCP_TOOLS)) expect(name).not.toMatch(/dfu|flash|bootloader|calibrat/)
})

describe('set_keychron_settings', () => {
  it('lists each value before and after, backs up, writes, saves Snap Click and reads the state back', async () => {
    const h = harness()
    const result = await setKeychronSettings({
      debounce: { time_ms: 8 },
      nkro: true,
      report_rate: 4,
      wireless: { idle_time_s: 600 },
      snap_click: [{ index: 1, type: 4, key1: 'KC_W', key2: 'KC_S' }],
    }, h.context)
    expect(firstRequest(h)).toEqual({
      tool: 'set_keychron_settings',
      backup: true,
      sections: [
        { title: 'keychronSettings', changes: [
          { label: 'debounce.time_ms', before: '5', after: '8' },
          { label: 'nkro', before: 'false', after: 'true' },
          { label: 'report_rate (USB)', before: '1000 Hz', after: '500 Hz' },
          { label: 'wireless.idle_time_s', before: '300', after: '600' },
        ] },
        { title: 'keychronSnapClick', changes: [
          { label: '1', before: 'Disabled (0): KC_NO + KC_NO', after: 'Absolute Priority: Key 2 (4): KC_W + KC_S' },
        ] },
      ],
    })
    expect(api.mcpBackupSave).toHaveBeenCalledTimes(1)
    expect(api.keychronSetDebounce).toHaveBeenCalledWith(0, 8)
    expect(api.keychronSetNkro).toHaveBeenCalledWith(true)
    expect(api.keychronSetPollRateV2).toHaveBeenCalledWith(4, 3)
    expect(api.keychronSetWirelessLpm).toHaveBeenCalledWith(30, 600)
    expect(api.keychronSetSnapClick).toHaveBeenCalledTimes(1)
    expect(api.keychronSetSnapClick).toHaveBeenCalledWith(1, 4, 0x1a, 0x16)
    expect(api.keychronSaveSnapClick).toHaveBeenCalledTimes(1)
    expect(h.order).toEqual(['approve', 'refresh'])
    expect(keychronWrites).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ changed: true, backupId: '100' })
  })

  it('refuses rates the keyboard does not offer, out-of-range values and missing features', async () => {
    const h = harness()
    await expect(setKeychronSettings({ report_rate: 0 }, h.context)).rejects.toThrow('not one this keyboard offers')
    await expect(setKeychronSettings({ wireless_report_rate: 5 }, h.context)).rejects.toThrow('not one this keyboard offers')
    await expect(setKeychronSettings({ debounce: { time_ms: 256 } }, h.context)).rejects.toThrow('from 0 to 255')
    await expect(setKeychronSettings({ wireless: { idle_time_s: 10 } }, h.context)).rejects.toThrow('from 60 to 7200')
    await expect(setKeychronSettings({ snap_click: [{ index: 2, type: 1 }] }, h.context)).rejects.toThrow('from 0 to 1')
    await expect(setKeychronSettings({ snap_click: [{ index: 0, key1: 'LCTL(KC_A)' }] }, h.context)).rejects.toThrow('basic keycode')
    await expect(setKeychronSettings({ snap_click: [{ index: 1, type: 1, key1: 'KC_A' }] }, h.context)).rejects.toThrow('needs both keys')
    await expect(setKeychronSettings({}, h.context)).rejects.toThrow('at least one')
    const adaptive = keychronKeyboardState()
    adaptive.keychron = { ...adaptive.keychron!, nkroAdaptive: true }
    await expect(setKeychronSettings({ nkro: true }, harness(adaptive).context)).rejects.toThrow('adaptive')
    await expect(setKeychronSettings({ nkro: true }, harness(keyboardState()).context)).rejects.toThrow(NO_KEYCHRON)
    expect(h.approve).not.toHaveBeenCalled()
  })

  it('returns changed: false for the current values, and writes nothing when rejected or stale', async () => {
    expect(await setKeychronSettings({ debounce: { time_ms: 5 } }, harness().context)).toEqual({ changed: false })
    await expect(setKeychronSettings({ nkro: true }, harness(undefined, 'rejected').context)).rejects.toThrow(REJECTED)
    const h = harness()
    h.approve.mockImplementation(async () => {
      h.setState({ ...h.state(), keychron: { ...h.state().keychron!, debounceTime: 9 } })
      return 'approved'
    })
    await expect(setKeychronSettings({ nkro: true }, h.context)).rejects.toThrow(STALE)
    expect(api.keychronSetNkro).toBeUndefined()
    expect(api.mcpBackupSave).not.toHaveBeenCalled()
  })

  it('reports a write the keyboard refused and still reads the state back', async () => {
    api.keychronSetNkro = vi.fn(async () => false)
    const h = harness()
    await expect(setKeychronSettings({ nkro: true }, h.context)).rejects.toThrow('refused the NKRO setting')
    expect(h.actions.refreshKeychron).toHaveBeenCalledTimes(1)
  })
})

describe('set_keychron_rgb', () => {
  it('writes only the changed LEDs, the indicators and Mixed RGB, saves, and switches the global mode', async () => {
    const h = harness()
    const saved = vi.fn()
    window.addEventListener(LIGHTING_SAVED_EVENT, saved)
    await setKeychronRgb({
      global_mode: 'per_key',
      per_key_type: 1,
      per_key_colors: [{ row: 1, col: 1, hue: 10, saturation: 20, value: 30 }, { row: 0, col: 0, hue: 0, saturation: 255, value: 255 }],
      os_indicator: { disable_caps_lock: true },
      mixed_regions: [{ row: 0, col: 0, region: 1 }],
      mixed_effects: [{ region: 1, slot: 1, effect: 2, time_ms: 2000 }],
    }, h.context)
    window.removeEventListener(LIGHTING_SAVED_EVENT, saved)
    expect(firstRequest(h).sections).toEqual([
      { title: 'keychronRgb', changes: [
        { label: 'global mode', before: 'Direct Control', after: 'Per-Key RGB' },
        { label: 'per-key effect', before: 'Solid (0)', after: 'Breathing (1)' },
        { label: 'OS indicators', before: 'off mask 0 (num 1, caps 2, scroll 4); 0,255,255', after: 'off mask 2 (num 1, caps 2, scroll 4); 0,255,255' },
      ] },
      { title: 'keychronPerKeyColors', changes: [{ label: '1,1 (LED 3)', before: '0,0,0', after: '10,20,30' }] },
      { title: 'keychronMixedRgb', changes: [
        { label: '0,0 (LED 0) region', before: '0', after: '1' },
        { label: 'region 1 slot 1', before: 'Disabled; 0,0; speed 0; 0 ms', after: 'Solid Color; 0,0; speed 0; 2000 ms' },
      ] },
    ])
    expect(firstRequest(h).backup).toBe(true)
    expect(api.keychronSetPerKeyRGBType).toHaveBeenCalledWith(1)
    expect(api.keychronSetPerKeyColor).toHaveBeenCalledTimes(1)
    expect(api.keychronSetPerKeyColor).toHaveBeenCalledWith(3, 10, 20, 30)
    expect(api.keychronSetIndicators).toHaveBeenCalledWith(2, 0, 255, 255)
    expect(api.keychronSetMixedRGBRegions).toHaveBeenCalledWith(0, [1, 0, 1, 1])
    expect(api.keychronSetMixedRGBEffects).toHaveBeenCalledTimes(1)
    expect((api.keychronSetMixedRGBEffects.mock.calls[0] as unknown[])[0]).toBe(1)
    // Slots hold the board's QMK effect number: VialRGB 2 (Solid Color) is QMK 1
    expect(((api.keychronSetMixedRGBEffects.mock.calls[0] as unknown[])[2] as { effect: number }[])[1].effect).toBe(1)
    expect(api.keychronSaveRGB).toHaveBeenCalledTimes(1)
    expect(h.actions.setVialRGB).toHaveBeenCalledWith(48, 10, 20, 30, 40)
    expect(api.saveLighting).toHaveBeenCalledTimes(1)
    expect((saved.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ vialRGBMode: 48 })
    expect(h.order).toEqual(['approve', 'vialrgb', 'refresh'])
  })

  it('sets every key with all_keys_color and refuses keys without an LED or bad values', async () => {
    const h = harness()
    await setKeychronRgb({ all_keys_color: { hue: 0, saturation: 0, value: 0 } }, h.context)
    expect(api.keychronSetPerKeyColor).toHaveBeenCalledTimes(3)
    await expect(setKeychronRgb({ per_key_colors: [{ row: 5, col: 5, hue: 0, saturation: 0, value: 0 }] }, h.context)).rejects.toThrow('has no LED')
    await expect(setKeychronRgb({ per_key_type: 9 }, h.context)).rejects.toThrow('not a per-key effect')
    await expect(setKeychronRgb({ mixed_effects: [{ region: 0, slot: 0, effect: 250 }] }, h.context)).rejects.toThrow('not a VialRGB effect')
    await expect(setKeychronRgb({ mixed_regions: [{ row: 0, col: 0, region: 2 }] }, h.context)).rejects.toThrow('from 0 to 1')
    await expect(setKeychronRgb({ global_mode: 'rainbow' }, h.context)).rejects.toThrow('per_key or mixed')
  })
})

describe('set_keychron_analog', () => {
  it('lists the keys a per-key travel changes, backs up with the analog profiles and saves the profile', async () => {
    const h = harness()
    const result = await setKeychronAnalog({
      profile: 1,
      name: 'Games',
      travel: { mode: 'rapid', actuation_mm: 1.2, press_sensitivity_mm: 0.2, release_sensitivity_mm: 0.4, keys: [{ row: 0, col: 1 }, { row: 1, col: 0 }] },
      socd: [{ index: 1, type: 6, key1: { row: 1, col: 0 }, key2: { row: 1, col: 1 } }],
      select_profile: true,
    }, h.context)
    expect(firstRequest(h)).toEqual({
      tool: 'set_keychron_analog',
      backup: true,
      sections: [
        { title: 'keychronAnalog', changes: [
          { label: 'active profile', before: '0', after: '1' },
          { label: 'profile 1 name', before: 'Profile 2', after: 'Games' },
        ] },
        { title: 'keychronAnalogKeys', changes: [
          { label: 'profile 1 key 0,1', before: 'Regular 2', after: 'Rapid Trigger 1.2 / 0.2 / 0.4' },
          { label: 'profile 1 key 1,0', before: 'Regular 2', after: 'Rapid Trigger 1.2 / 0.2 / 0.4' },
        ] },
        { title: 'keychronAnalogSocd', changes: [
          { label: 'profile 1 pair 1', before: 'Disabled (0): 0,0 + 0,0', after: 'Neutral (6): 1,0 + 1,1' },
        ] },
      ],
    })
    expect(api.keychronAnalogSetProfileName).toHaveBeenCalledWith(1, 'Games')
    expect(api.keychronAnalogSetTravel).toHaveBeenCalledWith(1, 2, 12, 2, 4, false, [0b10, 0b01])
    expect(api.keychronAnalogSetSocd).toHaveBeenCalledWith(1, 1, 0, 1, 1, 1, 6)
    expect(api.keychronAnalogSaveProfile).toHaveBeenCalledWith(1)
    expect(api.keychronAnalogSetProfile).toHaveBeenCalledWith(1)
    const backup = backupJson()
    expect((backup.keychron?.analog as { profiles: { name: string }[] }).profiles[1].name).toBe('Profile 2')
    expect(keychronWrites).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ changed: true, profile: 1, backupId: '100' })
  })

  it('sets every key of the active profile, the curve and the game controller mode', async () => {
    const h = harness()
    await setKeychronAnalog({ travel: { mode: 'regular', actuation_mm: 0.5 }, curve: [0, 0, 80, 80, 170, 170, 255, 255], game_controller: { xinput: true } }, h.context)
    expect(firstRequest(h).sections?.find((s) => s.title === 'keychronAnalogKeys')?.changes).toHaveLength(4)
    expect(api.keychronAnalogSetTravel).toHaveBeenCalledWith(0, 1, 5, 3, 3, true)
    // Then every key, as keys with values of their own ignore the profile-wide setting
    expect(api.keychronAnalogSetTravel).toHaveBeenCalledWith(0, 1, 5, 3, 3, false, [0b11, 0b11])
    expect(api.keychronAnalogSetCurve).toHaveBeenCalledWith([0, 0, 80, 80, 170, 170, 255, 255])
    expect(api.keychronAnalogSetGameControllerMode).toHaveBeenCalledWith(1)
    expect(api.keychronAnalogSetProfile).toBeUndefined()
  })

  it('leaves five-way stick keys out of travel writes', async () => {
    const base = keychronKeyboardState()
    const withStick: KeyboardState = {
      ...base,
      layout: { keys: [key(0, 0), key(0, 1), key(1, 0), key(1, 1, { stick: true })] },
    }
    const h = harness(withStick)
    await expect(
      setKeychronAnalog({ travel: { mode: 'regular', actuation_mm: 1, keys: [{ row: 1, col: 1 }] } }, h.context),
    ).rejects.toThrow('five-way stick')
    await setKeychronAnalog({ travel: { mode: 'regular', actuation_mm: 0.5 } }, h.context)
    expect(firstRequest(h).sections?.find((s) => s.title === 'keychronAnalogKeys')?.changes).toHaveLength(3)
    expect(api.keychronAnalogSetTravel).toHaveBeenCalledWith(0, 1, 5, 3, 3, false, [0b11, 0b01])
    expect(api.keychronAnalogSetTravel).not.toHaveBeenCalledWith(0, 1, 5, 3, 3, true)
  })

  it('refuses bad travel, keys outside the matrix and a curve of the wrong length', async () => {
    const h = harness()
    await expect(setKeychronAnalog({ travel: { mode: 'rapid', actuation_mm: 1 } }, h.context)).rejects.toThrow('needs travel.press_sensitivity_mm')
    await expect(setKeychronAnalog({ travel: { mode: 'regular', actuation_mm: 4.5 } }, h.context)).rejects.toThrow('0.1 to 3.9 mm')
    await expect(setKeychronAnalog({ travel: { mode: 'regular', actuation_mm: 4 } }, h.context)).rejects.toThrow('0.1 to 3.9 mm')
    await expect(setKeychronAnalog({ travel: { mode: 'regular', actuation_mm: 1.25 } }, h.context)).rejects.toThrow('steps of 0.1')
    await expect(setKeychronAnalog({ travel: { mode: 'global', actuation_mm: 1 } }, h.context)).rejects.toThrow('give travel.keys')
    await expect(setKeychronAnalog({ travel: { mode: 'regular', actuation_mm: 1, keys: [{ row: 2, col: 0 }] } }, h.context)).rejects.toThrow('from 0 to 1')
    await expect(setKeychronAnalog({ curve: [1, 2] }, h.context)).rejects.toThrow('8 integers')
    await expect(setKeychronAnalog({ name: 'x'.repeat(29) }, h.context)).rejects.toThrow('28 bytes')
    await expect(setKeychronAnalog({ profile: 2, name: 'x' }, h.context)).rejects.toThrow('from 0 to 1')
    await expect(setKeychronAnalog({}, h.context)).rejects.toThrow('at least one')
    expect(h.approve).not.toHaveBeenCalled()
  })

  it('reads the keyboard again after the approval and refuses when the profile changed', async () => {
    const h = harness()
    h.approve.mockImplementation(async () => {
      const moved = analogState()
      moved.profiles[0].name = 'Edited'
      api.keychronAnalogReload.mockResolvedValue(moved)
      return 'approved'
    })
    await expect(setKeychronAnalog({ name: 'Mine' }, h.context)).rejects.toThrow(STALE)
    expect(api.keychronAnalogSetProfileName).toBeUndefined()
  })
})

describe('restore with Keychron data', () => {
  it('lists the Keychron values a file changes, the analog profiles read from the keyboard', async () => {
    const state = keychronKeyboardState()
    const current = serialized(state)
    const target = serialized({ ...state, keychron: { ...state.keychron!, debounceTime: 9 } })
    const kc = state.keychron!
    const changedAnalog = analogState()
    changedAnalog.profiles[0].keyConfigs.get('0,0')!.actuationPoint = 10
    const withProfiles = withAnalog(target, kc, changedAnalog)
    const request = buildRestoreRequest(withAnalog(current, kc, analogState()), withProfiles, new Set())
    expect(request.sections).toEqual([{ title: 'keychron', changes: [
      { label: 'debounce.time', before: '5', after: '9' },
      { label: 'analog.profiles.0.key_configs.0,0.actuation_point', before: '20', after: '10' },
    ] }])
  })

  it('restore_snapshot reads the analog profiles when the file holds them', async () => {
    const state = keychronKeyboardState()
    const file = withAnalog(serialized(state), state.keychron!, analogState())
    api.snapshotStoreLoad = vi.fn(async () => ({ success: true, data: JSON.stringify(file) }))
    const h = harness(state)
    expect(await restoreSnapshot({ id: 's1' }, h.context)).toEqual({ changed: false })
    expect(api.keychronAnalogReload).toHaveBeenCalledTimes(1)
  })

  it('restore_snapshot backs up the analog profiles before writing', async () => {
    const state = keychronKeyboardState()
    const changed = analogState()
    changed.profiles[0].keyConfigs.get('0,0')!.actuationPoint = 10
    const file = withAnalog(serialized(state), state.keychron!, changed)
    api.snapshotStoreLoad = vi.fn(async () => ({ success: true, data: JSON.stringify(file) }))
    const h = harness(state)
    await restoreSnapshot({ id: 's1' }, h.context)
    const backup = backupJson()
    expect((backup.keychron?.analog as { profiles: unknown[] }).profiles.length).toBeGreaterThan(0)
  })
})
