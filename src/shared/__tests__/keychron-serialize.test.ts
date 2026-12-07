import { emptyKeychronState, type KeychronRGBState } from '../types/keychron'
import { restoreKeychronSettings, serializeKeychronState } from '../keychron-serialize'
import { describe, it, expect, vi } from 'vitest'

describe('serializeKeychronState', () => {
  it('correctly serializes a full KeychronState object to vial-gui JSON format', () => {
    const state = emptyKeychronState()
    state.hasRgb = true
    state.rgb = {
      perKeyRGBType: 1,
      perKeyColors: [
        [0, 0, 0],
        [255, 0, 0],
        [0, 255, 0],
      ],
      osIndicatorConfig: null as unknown as KeychronRGBState['osIndicatorConfig'],
      mixedRGBLayers: 1,
      mixedRGBRegions: [
        [
          [0, 0],
          [0, 1],
        ],
      ] as unknown as KeychronRGBState['mixedRGBRegions'],
      mixedRGBEffects: [
        [{ effect: 0, hue: 255, sat: 255, speed: 5, time: 0 }],
      ] as unknown as KeychronRGBState['mixedRGBEffects'],
      ledMatrix: null as unknown as KeychronRGBState['ledMatrix'],
    } as unknown as KeychronRGBState
    state.hasAnalog = true
    state.analog = {
      version: 1,
      currentProfile: 0,
      profileCount: 1,
      profileSize: 200,
      okmcCount: 1,
      socdCount: 1,
      curve: [0, 10, 20, 30],
      gameControllerMode: 1,
      profiles: [
        {
          name: 'FPS',
          keyConfigs: new Map([
            ['0,0', { mode: 1, actuationPoint: 10, sensitivity: 5, releaseSensitivity: 5, advMode: 0, advModeData: 0 }],
          ]),
          socdPairs: [{ type: 1, key1Row: 0, key1Col: 0, key2Row: 0, key2Col: 1 }],
          okmcConfigs: [
            {
              shallowAct: 5,
              shallowDeact: 4,
              deepAct: 20,
              deepDeact: 19,
              keycodes: [1, 0, 2, 0],
              events: [1, 2, 3, 4],
            },
          ],
        },
      ],
    }

    const result = serializeKeychronState(state)
    expect(result).toBeDefined()
    expect(result?.rgb).toBeDefined()
    // vial-gui's shape
    expect((result?.rgb as Record<string, unknown>).mixed_rgb_effects).toEqual([
      [{ effect: 0, hue: 255, sat: 255, speed: 5, time: 0 }],
    ])
    expect(result?.analog).toBeDefined()
    expect((result?.analog as { profiles: { name: string }[] }).profiles[0].name).toEqual('FPS')
    expect(
      (result?.analog as { profiles: { key_configs: Record<string, unknown> }[] }).profiles[0]
        .key_configs['0,0'],
    ).toBeDefined()
  })

  it('serializes non-adaptive NKRO and VialRGB global effect data', () => {
    const state = emptyKeychronState()
    state.hasNkro = true
    state.nkroAdaptive = false
    state.nkroEnabled = true
    state.hasRgb = true
    state.rgb = {
      perKeyRGBType: 0,
      perKeyColors: [],
      osIndicatorConfig: null as unknown as KeychronRGBState['osIndicatorConfig'],
      mixedRGBLayers: 0,
      mixedRGBRegions: [],
      mixedRGBEffects: [],
      ledMatrix: null as unknown as KeychronRGBState['ledMatrix'],
    } as unknown as KeychronRGBState

    const result = serializeKeychronState(state, {
      mode: 7,
      speed: 9,
      hue: 10,
      sat: 20,
      val: 30,
    })

    expect(result?.nkro).toEqual({ enabled: true })
    expect((result?.rgb as Record<string, unknown>).vialrgb_mode).toBe(7)
    expect((result?.rgb as Record<string, unknown>).vialrgb_speed).toBe(9)
    expect((result?.rgb as Record<string, unknown>).vialrgb_hsv).toEqual([10, 20, 30])
  })
})

describe('restoreKeychronSettings', () => {
  it('restores NKRO and VialRGB effect when supported', async () => {
    const state = emptyKeychronState()
    state.hasNkro = true
    state.nkroAdaptive = false
    state.hasRgb = true
    state.rgb = {
      ledCount: 0,
      perKeyRGBType: 0,
      perKeyColors: [],
      osIndicatorConfig: null as unknown as KeychronRGBState['osIndicatorConfig'],
      mixedRGBLayers: 0,
      mixedRGBRegions: [],
      mixedRGBEffects: [],
      ledMatrix: null as unknown as KeychronRGBState['ledMatrix'],
    } as unknown as KeychronRGBState

    const api = {
      keychronSetDebounce: vi.fn(async () => true),
      keychronSetNkro: vi.fn(async () => true),
      keychronSetReportRate: vi.fn(async () => true),
      keychronSetPollRateV2: vi.fn(async () => true),
      keychronSetWirelessLpm: vi.fn(async () => true),
      keychronSetSnapClick: vi.fn(async () => true),
      keychronSaveSnapClick: vi.fn(async () => true),
      keychronSetPerKeyRGBType: vi.fn(async () => {}),
      keychronSetPerKeyColor: vi.fn(async () => {}),
      keychronSetIndicators: vi.fn(async () => {}),
      keychronSetMixedRGBRegions: vi.fn(async () => {}),
      keychronSetMixedRGBEffects: vi.fn(async () => {}),
      keychronSaveRGB: vi.fn(async () => {}),
      setVialRGBMode: vi.fn(async () => {}),
      keychronAnalogSetProfileName: vi.fn(async () => true),
      keychronAnalogSetTravel: vi.fn(async () => true),
      keychronAnalogSetAdvanceModeToggle: vi.fn(async () => true),
      keychronAnalogSetAdvanceModeDks: vi.fn(async () => true),
      keychronAnalogSetSocd: vi.fn(async () => true),
      keychronAnalogSaveProfile: vi.fn(async () => true),
      keychronAnalogSetCurve: vi.fn(async () => true),
      keychronAnalogSetGameControllerMode: vi.fn(async () => true),
      keychronAnalogSetProfile: vi.fn(async () => true),
    }

    await restoreKeychronSettings(
      {
        nkro: { enabled: true },
        rgb: {
          vialrgb_mode: 4,
          vialrgb_speed: 5,
          vialrgb_hsv: [6, 7, 8],
        },
      },
      state,
      api,
      6,
      16,
    )

    expect(api.keychronSetNkro).toHaveBeenCalledWith(true)
    expect(api.keychronSaveRGB).toHaveBeenCalled()
    expect(api.setVialRGBMode).toHaveBeenCalledWith(4, 5, 6, 7, 8)
  })

  it('asks the keyboard for its profile count when the analog state was never loaded', async () => {
    const state = emptyKeychronState()
    state.hasAnalog = true
    const ok = () => vi.fn(async () => true)
    const api = {
      keychronSetDebounce: ok(), keychronSetNkro: ok(), keychronSetReportRate: ok(), keychronSetPollRateV2: ok(),
      keychronSetWirelessLpm: ok(), keychronSetSnapClick: ok(), keychronSaveSnapClick: ok(),
      keychronSetPerKeyRGBType: vi.fn(async () => {}), keychronSetPerKeyColor: vi.fn(async () => {}),
      keychronSetIndicators: vi.fn(async () => {}), keychronSetMixedRGBRegions: vi.fn(async () => {}),
      keychronSetMixedRGBEffects: vi.fn(async () => {}), keychronSaveRGB: vi.fn(async () => {}), setVialRGBMode: vi.fn(async () => {}),
      keychronAnalogSetProfileName: ok(), keychronAnalogSetTravel: ok(), keychronAnalogSetAdvanceModeToggle: ok(),
      keychronAnalogSetAdvanceModeDks: ok(), keychronAnalogSetSocd: ok(), keychronAnalogSaveProfile: ok(),
      keychronAnalogSetCurve: ok(), keychronAnalogSetGameControllerMode: ok(), keychronAnalogSetProfile: ok(),
      keychronAnalogGetProfilesInfo: vi.fn(async () => ({ profileCount: 2, socdCount: 1 })),
    }
    const profile = (name: string) => ({
      name,
      key_configs: { '0,0': { mode: 2, actuation_point: 12, sensitivity: 2, release_sensitivity: 2 } },
      socd_pairs: [{ type: 3, row1: 0, col1: 0, row2: 0, col2: 1 }, { type: 1, row1: 0, col1: 0, row2: 0, col2: 1 }],
    })
    await restoreKeychronSettings(
      { analog: { current_profile: 1, profiles: [profile('A'), profile('B'), profile('C')] } },
      state,
      api,
      2,
      2,
    )
    expect(api.keychronAnalogGetProfilesInfo).toHaveBeenCalledTimes(1)
    expect(api.keychronAnalogSetProfileName.mock.calls).toEqual([[0, 'A'], [1, 'B']])
    expect(api.keychronAnalogSetTravel).toHaveBeenCalledWith(0, 2, 12, 2, 2, true)
    // One SOCD pair per profile, as the keyboard reports.
    expect(api.keychronAnalogSetSocd).toHaveBeenCalledTimes(2)
    expect(api.keychronAnalogSaveProfile).toHaveBeenCalledTimes(2)
    expect(api.keychronAnalogSetProfile).toHaveBeenCalledWith(1)
  })
  it('leaves five-way stick positions out of a profile import and writes the rest per key', async () => {
    const state = emptyKeychronState()
    state.hasAnalog = true
    const ok = () => vi.fn(async () => true)
    const api = {
      keychronSetDebounce: ok(), keychronSetNkro: ok(), keychronSetReportRate: ok(), keychronSetPollRateV2: ok(),
      keychronSetWirelessLpm: ok(), keychronSetSnapClick: ok(), keychronSaveSnapClick: ok(),
      keychronSetPerKeyRGBType: vi.fn(async () => {}), keychronSetPerKeyColor: vi.fn(async () => {}),
      keychronSetIndicators: vi.fn(async () => {}), keychronSetMixedRGBRegions: vi.fn(async () => {}),
      keychronSetMixedRGBEffects: vi.fn(async () => {}), keychronSaveRGB: vi.fn(async () => {}), setVialRGBMode: vi.fn(async () => {}),
      keychronAnalogSetProfileName: ok(), keychronAnalogSetTravel: ok(), keychronAnalogSetAdvanceModeToggle: ok(),
      keychronAnalogSetAdvanceModeDks: ok(), keychronAnalogSetSocd: ok(), keychronAnalogSaveProfile: ok(),
      keychronAnalogSetCurve: ok(), keychronAnalogSetGameControllerMode: ok(), keychronAnalogSetProfile: ok(),
      keychronAnalogGetProfilesInfo: vi.fn(async () => ({ profileCount: 1, socdCount: 0 })),
    }
    const travel = { mode: 1, actuation_point: 20, sensitivity: 3, release_sensitivity: 3 }
    await restoreKeychronSettings(
      {
        analog: {
          profiles: [
            {
              name: 'A',
              key_configs: {
                '0,0': travel,
                '0,1': travel,
                '1,0': { ...travel, adv_mode: 3 },
                '1,1': { ...travel, actuation_point: 10 },
              },
            },
          ],
        },
      },
      state,
      api,
      2,
      2,
      new Set(['1,0']),
    )
    // No profile-wide write (it would reach the stick): one write per group.
    expect(api.keychronAnalogSetTravel).not.toHaveBeenCalledWith(0, 1, 20, 3, 3, true)
    expect(api.keychronAnalogSetTravel).toHaveBeenCalledWith(0, 1, 20, 3, 3, false, [0b11, 0])
    expect(api.keychronAnalogSetTravel).toHaveBeenCalledWith(0, 1, 10, 3, 3, false, [0, 0b10])
    expect(api.keychronAnalogSetAdvanceModeToggle).not.toHaveBeenCalled()
  })
  it('restores advance modes from the AKM values a profile stores and writes every key', async () => {
    const state = emptyKeychronState()
    state.hasAnalog = true
    const ok = () => vi.fn(async () => true)
    const api = {
      keychronSetDebounce: ok(), keychronSetNkro: ok(), keychronSetReportRate: ok(), keychronSetPollRateV2: ok(),
      keychronSetWirelessLpm: ok(), keychronSetSnapClick: ok(), keychronSaveSnapClick: ok(),
      keychronSetPerKeyRGBType: vi.fn(async () => {}), keychronSetPerKeyColor: vi.fn(async () => {}),
      keychronSetIndicators: vi.fn(async () => {}), keychronSetMixedRGBRegions: vi.fn(async () => {}),
      keychronSetMixedRGBEffects: vi.fn(async () => {}), keychronSaveRGB: vi.fn(async () => {}), setVialRGBMode: vi.fn(async () => {}),
      keychronAnalogSetProfileName: ok(), keychronAnalogSetTravel: ok(), keychronAnalogSetAdvanceModeToggle: ok(),
      keychronAnalogSetAdvanceModeDks: ok(), keychronAnalogSetAdvanceModeGamepad: ok(), keychronAnalogSetAdvanceModeClear: ok(),
      keychronAnalogSetSocd: ok(), keychronAnalogSaveProfile: ok(),
      keychronAnalogSetCurve: ok(), keychronAnalogSetGameControllerMode: ok(), keychronAnalogSetProfile: ok(),
      keychronAnalogGetProfilesInfo: vi.fn(async () => ({ profileCount: 1, socdCount: 0 })),
    }
    const travel = { mode: 1, actuation_point: 20, sensitivity: 3, release_sensitivity: 3 }
    await restoreKeychronSettings(
      {
        analog: {
          profiles: [
            {
              key_configs: {
                '0,0': { ...travel, adv_mode: 3, adv_mode_data: 1 }, // AKM_DKS, slot 1
                '0,1': { ...travel, adv_mode: 4, adv_mode_data: 7 }, // AKM_GAMEPAD
                '1,0': { ...travel, adv_mode: 5 }, // AKM_TOGGLE
                '1,1': { ...travel, adv_mode: 0 },
              },
              okmc_configs: [
                {},
                {
                  shallow_act: 10, shallow_deact: 8, deep_act: 30, deep_deact: 28, keycodes: [4, 5, 0, 0],
                  actions: [
                    { shallow_act: 1, shallow_deact: 2, deep_act: 3, deep_deact: 4 },
                    { shallow_act: 0, shallow_deact: 0, deep_act: 0, deep_deact: 0 },
                    { shallow_act: 0, shallow_deact: 0, deep_act: 0, deep_deact: 0 },
                    { shallow_act: 0, shallow_deact: 0, deep_act: 0, deep_deact: 15 },
                  ],
                },
              ],
            },
          ],
        },
      },
      state,
      api,
      2,
      2,
    )
    // Profile-wide setting, then every key (a key holding values of its own
    // would keep them after a profile-wide write only)
    expect(api.keychronAnalogSetTravel).toHaveBeenCalledWith(0, 1, 20, 3, 3, true)
    expect(api.keychronAnalogSetTravel).toHaveBeenCalledWith(0, 1, 20, 3, 3, false, [0b11, 0b11])
    expect(api.keychronAnalogSetAdvanceModeDks).toHaveBeenCalledWith(
      0, 0, 0, 1, 10, 8, 30, 28, [4, 5, 0, 0], [0x21, 0x43, 0, 0, 0, 0, 0, 0xf0],
    )
    expect(api.keychronAnalogSetAdvanceModeGamepad).toHaveBeenCalledWith(0, 0, 1, 7)
    expect(api.keychronAnalogSetAdvanceModeToggle).toHaveBeenCalledTimes(1)
    expect(api.keychronAnalogSetAdvanceModeToggle).toHaveBeenCalledWith(0, 1, 0)
    expect(api.keychronAnalogSetAdvanceModeClear).toHaveBeenCalledWith(0, 1, 1)
  })

  it('reads the curve as vial-gui [x, y] points or 8 flat numbers', async () => {
    const state = emptyKeychronState()
    state.hasAnalog = true
    const setCurve = vi.fn(async () => true)
    const api = {
      keychronAnalogSetCurve: setCurve,
      keychronAnalogGetProfilesInfo: vi.fn(async () => ({ profileCount: 0, socdCount: 0 })),
    } as unknown as Parameters<typeof restoreKeychronSettings>[2]
    await restoreKeychronSettings({ analog: { curve: [[0, 0], [85, 90], [170, 160], [255, 255]] } }, state, api, 1, 1)
    await restoreKeychronSettings({ analog: { curve: [0, 0, 85, 90, 170, 160, 255, 255] } }, state, api, 1, 1)
    expect(setCurve.mock.calls).toEqual([[[0, 0, 85, 90, 170, 160, 255, 255]], [[0, 0, 85, 90, 170, 160, 255, 255]]])
  })

  it('never sends a profile-wide write with the global mode (the firmware refuses it)', async () => {
    const state = emptyKeychronState()
    state.hasAnalog = true
    const ok = () => vi.fn(async () => true)
    const api = {
      keychronSetDebounce: ok(), keychronSetNkro: ok(), keychronSetReportRate: ok(), keychronSetPollRateV2: ok(),
      keychronSetWirelessLpm: ok(), keychronSetSnapClick: ok(), keychronSaveSnapClick: ok(),
      keychronSetPerKeyRGBType: vi.fn(async () => {}), keychronSetPerKeyColor: vi.fn(async () => {}),
      keychronSetIndicators: vi.fn(async () => {}), keychronSetMixedRGBRegions: vi.fn(async () => {}),
      keychronSetMixedRGBEffects: vi.fn(async () => {}), keychronSaveRGB: vi.fn(async () => {}), setVialRGBMode: vi.fn(async () => {}),
      keychronAnalogSetProfileName: ok(), keychronAnalogSetTravel: ok(), keychronAnalogSetAdvanceModeToggle: ok(),
      keychronAnalogSetAdvanceModeDks: ok(), keychronAnalogSetSocd: ok(), keychronAnalogSaveProfile: ok(),
      keychronAnalogSetCurve: ok(), keychronAnalogSetGameControllerMode: ok(), keychronAnalogSetProfile: ok(),
      keychronAnalogGetProfilesInfo: vi.fn(async () => ({ profileCount: 1, socdCount: 0 })),
    }
    const follow = { mode: 0, actuation_point: 0, sensitivity: 0, release_sensitivity: 0 }
    await restoreKeychronSettings(
      { analog: { profiles: [{ key_configs: { '0,0': follow, '0,1': follow } }] } },
      state,
      api,
      1,
      2,
    )
    expect(api.keychronAnalogSetTravel).toHaveBeenCalledTimes(1)
    expect(api.keychronAnalogSetTravel).toHaveBeenCalledWith(0, 0, 0, 0, 0, false, [0b11])
  })
  it('clamps Mixed RGB to the board, reads both effect shapes and stores the VialRGB mode', async () => {
    const state = emptyKeychronState()
    state.hasRgb = true
    state.rgb = {
      protocolVersion: 1, ledCount: 3, perKeyRGBType: 0, perKeyColors: [], osIndicatorConfig: null,
      ledMatrix: new Map(), mixedRGBLayers: 2, mixedRGBEffectsPerLayer: 1, mixedRGBRegions: [], mixedRGBEffects: [],
    }
    const api = {
      keychronSetMixedRGBRegions: vi.fn(async () => {}),
      keychronSetMixedRGBEffects: vi.fn(async () => {}),
      keychronSaveRGB: vi.fn(async () => {}),
      setVialRGBMode: vi.fn(async () => {}),
      saveLighting: vi.fn(async () => {}),
    } as unknown as Parameters<typeof restoreKeychronSettings>[2]
    await restoreKeychronSettings(
      {
        rgb: {
          mixed_rgb_regions: [1, 5, 0, 1],
          mixed_rgb_effects: [
            [{ effect: 3, hue: 1, sat: 2, speed: 4, time: 500 }, { effect: 9, hue: 0, sat: 0, speed: 0, time: 0 }],
            [[2, 10, 20, 30, 40]],
          ],
          vialrgb_mode: 49,
        },
      },
      state,
      api,
      1,
      3,
    )
    // Region 5 does not exist (the firmware would refuse the whole batch); LED 3 neither
    expect(api.keychronSetMixedRGBRegions).toHaveBeenCalledWith(0, [1, 0, 0])
    // One effect slot per region on this board
    expect(api.keychronSetMixedRGBEffects).toHaveBeenCalledWith(0, 0, [{ effect: 3, hue: 1, sat: 2, speed: 4, time: 500 }])
    expect(api.keychronSetMixedRGBEffects).toHaveBeenCalledWith(1, 0, [{ effect: 2, hue: 10, sat: 20, speed: 30, time: 40 }])
    expect(api.saveLighting).toHaveBeenCalled()
  })
})
