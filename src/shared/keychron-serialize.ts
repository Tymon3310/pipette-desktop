/**
 * Keychron settings serialisation / deserialisation.
 *
 * Output format is 100 % compatible with vial-gui's layout files so `.vil`
 * files are interchangeable between Pipette and vial-gui.
 *
 * All keys use snake_case to match vial-gui's Python naming convention.
 */

import type { KeychronState, MixedRGBEffect } from '../shared/types/keychron'
import { AKM_DKS, AKM_GAMEPAD, AKM_GLOBAL, AKM_TOGGLE } from './constants/keychron'
import { MAX_ACTUATION } from './keychron-analog-limits'
import { okmcActionsFromFile, okmcActionsToFile, packOkmcActions } from './keychron-okmc'

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

/** Read a value with fallback key (legacy camelCase → new snake_case) */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function pick(obj: any, snakeKey: string, camelKey: string): unknown {
  return obj[snakeKey] ?? obj[camelKey]
}

/** A Mixed RGB effect slot from a .vil file, in either shape. */
function mixedEffectFromFile(e: unknown): MixedRGBEffect {
  const n = (v: unknown, d = 0) => (typeof v === 'number' ? v : d)
  if (Array.isArray(e)) return { effect: n(e[0]), hue: n(e[1]), sat: n(e[2]), speed: n(e[3]), time: n(e[4]) }
  const o = (e ?? {}) as Record<string, unknown>
  return { effect: n(o.effect), hue: n(o.hue), sat: n(o.sat), speed: n(o.speed, 128), time: n(o.time) }
}

/** Logs a write the keyboard refused; restore carries on with the rest. */
async function checked(result: Promise<boolean | void>, what: string): Promise<void> {
  if ((await result) === false) console.warn(`[KC-Restore] the keyboard refused ${what}`)
}

/* ------------------------------------------------------------------ */
/* Serialise (save)                                                   */
/* ------------------------------------------------------------------ */

export interface VialRGBSnapshot {
  mode: number
  speed: number
  hue: number
  sat: number
  val: number
}

export function serializeKeychronState(
  state: KeychronState | null,
  vialRgb?: VialRGBSnapshot | null,
): Record<string, unknown> | undefined {
  if (!state) return undefined
  const data: Record<string, unknown> = {}

  if (state.hasDebounce) {
    data.debounce = { type: state.debounceType, time: state.debounceTime }
  }
  if (state.hasNkro && !state.nkroAdaptive) {
    data.nkro = { enabled: state.nkroEnabled }
  }
  if (state.hasReportRate) {
    if (state.pollRateVersion === 2) {
      data.report_rate_v2 = { usb: state.pollRateUsb, fr: state.pollRate24g }
    } else {
      data.report_rate = state.reportRate
    }
  }
  if (state.hasWireless) {
    data.wireless_lpm = {
      backlit_time: state.wirelessBacklitTime,
      idle_time: state.wirelessIdleTime,
    }
  }
  if (state.hasSnapClick && state.snapClickCount > 0) {
    data.snap_click = state.snapClickEntries.map((e) => ({
      type: e.type,
      key1: e.key1,
      key2: e.key2,
    }))
  }

  if (state.hasRgb && state.rgb) {
    const rgb = state.rgb
    const rgbData: Record<string, unknown> = {}

    // VialRGB global effect — same keys as vial-gui
    if (vialRgb) {
      rgbData.vialrgb_mode = vialRgb.mode
      rgbData.vialrgb_speed = vialRgb.speed
      rgbData.vialrgb_hsv = [vialRgb.hue, vialRgb.sat, vialRgb.val]
    }

    rgbData.per_key_rgb_type = rgb.perKeyRGBType
    rgbData.per_key_colors = rgb.perKeyColors

    if (rgb.osIndicatorConfig) {
      rgbData.os_indicator = {
        disable_mask: rgb.osIndicatorConfig.disableMask,
        hue: rgb.osIndicatorConfig.hue,
        sat: rgb.osIndicatorConfig.sat,
        val: rgb.osIndicatorConfig.val,
      }
    }
    if (rgb.mixedRGBLayers > 0) {
      rgbData.mixed_rgb_regions = rgb.mixedRGBRegions
      // vial-gui's shape: {effect, hue, sat, speed, time} per slot
      rgbData.mixed_rgb_effects = rgb.mixedRGBEffects.map((layer) =>
        layer.map((e) => ({ effect: e.effect, hue: e.hue, sat: e.sat, speed: e.speed, time: e.time })),
      )
    }
    data.rgb = rgbData
  }

  if (state.hasAnalog && state.analog && state.analog.profileCount > 0) {
    const analog = state.analog
    const analogData: Record<string, unknown> = {
      current_profile: analog.currentProfile,
      // vial-gui's shape: 4 [x, y] points
      curve: [0, 2, 4, 6].map((i) => [analog.curve[i] ?? 0, analog.curve[i + 1] ?? 0]),
      game_controller_mode: analog.gameControllerMode,
      profiles: analog.profiles.map((p) => {
        // Key configs — vial-gui uses "r,c" keys and snake_case values
        const key_configs: Record<string, unknown> = {}
        p.keyConfigs.forEach((cfg, key) => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const raw = cfg as any
          key_configs[key] = {
            mode: cfg.mode,
            actuation_point: cfg.actuationPoint,
            sensitivity: cfg.sensitivity,
            release_sensitivity: cfg.releaseSensitivity,
            adv_mode: raw.advMode ?? 0,
            adv_mode_data: raw.advModeData ?? 0,
          }
        })
        return {
          name: p.name,
          key_configs,
          // SOCD pairs — vial-gui uses row1/col1/row2/col2
          socd_pairs: p.socdPairs.map((s) => ({
            type: s.type,
            row1: s.key1Row,
            col1: s.key1Col,
            row2: s.key2Row,
            col2: s.key2Col,
          })),
          // OKMC/DKS configs — vial-gui uses snake_case
          okmc_configs: p.okmcConfigs.map((o) => ({
            shallow_act: o.shallowAct,
            shallow_deact: o.shallowDeact,
            deep_act: o.deepAct,
            deep_deact: o.deepDeact,
            keycodes: o.keycodes,
            // vial-gui's shape: one {shallow_act, ...} dict per keycode
            actions: okmcActionsToFile(o.events),
          })),
        }
      }),
    }
    data.analog = analogData
  }
  return Object.keys(data).length > 0 ? data : undefined
}

/* ------------------------------------------------------------------ */
/* Deserialise (restore)                                              */
/* ------------------------------------------------------------------ */

/** Subset of the vialAPI needed for Keychron settings restore. */
export interface KeychronRestoreAPI {
  keychronSetDebounce(type: number, time: number): Promise<boolean>
  keychronSetNkro(enabled: boolean): Promise<boolean>
  keychronSetReportRate(rate: number): Promise<boolean>
  keychronSetPollRateV2(usbRate: number, frRate: number): Promise<boolean>
  keychronSetWirelessLpm(backlitTime: number, idleTime: number): Promise<boolean>
  keychronSetSnapClick(
    index: number,
    snapType: number,
    key1: number,
    key2: number,
  ): Promise<boolean>
  keychronSaveSnapClick(): Promise<boolean>
  keychronSetPerKeyRGBType(effectType: number): Promise<void>
  keychronSetPerKeyColor(ledIndex: number, h: number, s: number, v: number): Promise<void>
  keychronSetIndicators(disableMask: number, hue: number, sat: number, val: number): Promise<void>
  keychronSetMixedRGBRegions(startIndex: number, regions: number[]): Promise<void>
  keychronSetMixedRGBEffects(
    regionIndex: number,
    startIndex: number,
    effects: import('./types/keychron').MixedRGBEffect[],
  ): Promise<void>
  keychronSaveRGB(): Promise<void>
  setVialRGBMode(mode: number, speed: number, h: number, s: number, v: number): Promise<void>
  /** Stores the VialRGB mode (setVialRGBMode does not) */
  saveLighting?(): Promise<void>
  keychronAnalogSetProfileName(profile: number, name: string): Promise<boolean>
  keychronAnalogSetTravel(
    profile: number,
    mode: number,
    actPt: number,
    sens: number,
    rlsSens: number,
    entire: boolean,
    rowMask?: number[],
  ): Promise<boolean>
  keychronAnalogSetAdvanceModeToggle(profile: number, row: number, col: number): Promise<boolean>
  keychronAnalogSetAdvanceModeGamepad?(profile: number, row: number, col: number, index: number): Promise<boolean>
  keychronAnalogSetAdvanceModeClear?(profile: number, row: number, col: number): Promise<boolean>
  keychronAnalogSetAdvanceModeDks(
    profile: number,
    row: number,
    col: number,
    okmcIndex: number,
    shallowAct: number,
    shallowDeact: number,
    deepAct: number,
    deepDeact: number,
    keycodes: number[],
    actions: number[],
  ): Promise<boolean>
  keychronAnalogSetSocd(
    profile: number,
    row1: number,
    col1: number,
    row2: number,
    col2: number,
    index: number,
    socdType: number,
  ): Promise<boolean>
  keychronAnalogSaveProfile(profile: number): Promise<boolean>
  keychronAnalogSetCurve(curvePoints: number[]): Promise<boolean>
  keychronAnalogSetGameControllerMode(mode: number): Promise<boolean>
  keychronAnalogSetProfile(profileIndex: number): Promise<boolean>
  /** Reads the profile and SOCD counts when `state.analog` was never
   *  loaded (useKeyboard does not load it; the HE editor does). */
  keychronAnalogGetProfilesInfo?(): Promise<{ profileCount: number; socdCount: number }>
}

export async function restoreKeychronSettings(
  data: Record<string, unknown>,
  state: KeychronState,
  api: KeychronRestoreAPI,
  rows: number,
  cols: number,
  /** "row,col" positions that take no analog settings (five-way stick keys
   *  and their direction subkeys): skipped like the Keychron Launcher's
   *  profile import does. */
  analogSkip: ReadonlySet<string> = new Set(),
): Promise<void> {
  if (!data) return

  console.log('[KC-Restore] Starting restore with data keys:', Object.keys(data))
  console.log('[KC-Restore] State flags:', {
    hasDebounce: state.hasDebounce,
    hasNkro: state.hasNkro,
    nkroAdaptive: state.nkroAdaptive,
    hasReportRate: state.hasReportRate,
    hasWireless: state.hasWireless,
    hasSnapClick: state.hasSnapClick,
    snapClickCount: state.snapClickCount,
    hasRgb: state.hasRgb,
    rgb: state.rgb != null,
    hasAnalog: state.hasAnalog,
    analog: state.analog != null,
  })

  // --- Debounce ---
  if (data.debounce && state.hasDebounce) {
    const d = data.debounce as Record<string, number>
    console.log('[KC-Restore] Restoring debounce:', d)
    await api.keychronSetDebounce(d.type ?? state.debounceType, d.time ?? state.debounceTime)
  }

  // --- NKRO ---
  if (data.nkro && state.hasNkro && !state.nkroAdaptive) {
    const n = data.nkro as Record<string, boolean>
    await api.keychronSetNkro(n.enabled ?? false)
  }

  // --- Report rate ---
  if (data.report_rate !== undefined && state.hasReportRate) {
    await api.keychronSetReportRate(data.report_rate as number)
  }
  if (data.report_rate_v2 && state.hasReportRate) {
    const rv2 = data.report_rate_v2 as Record<string, number>
    if (state.pollRateVersion === 2) {
      await api.keychronSetPollRateV2(rv2.usb ?? state.pollRateUsb, rv2.fr ?? state.pollRate24g)
    } else {
      // Fallback: apply USB rate as single rate
      await api.keychronSetReportRate(rv2.usb ?? state.reportRate)
    }
  }

  // --- Wireless LPM ---
  if (data.wireless_lpm && state.hasWireless) {
    const w = data.wireless_lpm as Record<string, number>
    await api.keychronSetWirelessLpm(
      w.backlit_time ?? state.wirelessBacklitTime,
      w.idle_time ?? state.wirelessIdleTime,
    )
  }

  // --- Snap Click ---
  if (data.snap_click && state.hasSnapClick) {
    const entries = data.snap_click as Array<Record<string, number>>
    for (let i = 0; i < entries.length && i < state.snapClickCount; i++) {
      const e = entries[i]
      await api.keychronSetSnapClick(i, e.type ?? 0, e.key1 ?? 0, e.key2 ?? 0)
    }
    if (state.snapClickCount > 0) {
      await api.keychronSaveSnapClick()
    }
  }

  // --- RGB ---
  if (data.rgb && state.hasRgb) {
    const rgb = data.rgb as Record<string, unknown>

    // Per-key RGB type
    if (rgb.per_key_rgb_type !== undefined) {
      await api.keychronSetPerKeyRGBType(rgb.per_key_rgb_type as number)
    }

    // Per-key colors
    const colors = rgb.per_key_colors as number[][] | undefined
    if (colors) {
      const ledCount = state.rgb?.ledCount ?? 0
      for (let i = 0; i < colors.length && i < ledCount; i++) {
        const [h, s, v] = colors[i]
        await api.keychronSetPerKeyColor(i, h, s, v)
      }
    }

    // OS indicator config
    if (rgb.os_indicator && state.rgb?.osIndicatorConfig) {
      const ind = rgb.os_indicator as Record<string, number>
      await api.keychronSetIndicators(
        ind.disable_mask ?? 0,
        ind.hue ?? 0,
        ind.sat ?? 255,
        ind.val ?? 255,
      )
    }

    // Mixed RGB regions
    if (rgb.mixed_rgb_regions && state.rgb && state.rgb.mixedRGBLayers > 0) {
      // The firmware refuses a whole batch holding a region it does not have
      const layers = state.rgb.mixedRGBLayers
      const regions = (rgb.mixed_rgb_regions as number[])
        .slice(0, state.rgb.ledCount)
        .map((r) => (Number.isInteger(r) && r >= 0 && r < layers ? r : 0))
      await api.keychronSetMixedRGBRegions(0, regions)
    }

    // Mixed RGB effects
    if (rgb.mixed_rgb_effects && state.rgb && state.rgb.mixedRGBLayers > 0) {
      const layerEffects = rgb.mixed_rgb_effects as unknown[][]
      for (
        let region = 0;
        region < layerEffects.length && region < state.rgb.mixedRGBLayers;
        region++
      ) {
        // vial-gui's {effect, hue, sat, speed, time} dicts, or older
        // Pipette [effect, hue, sat, speed, time] arrays; the firmware
        // refuses writes past EFFECTS_PER_LAYER
        const effects = (layerEffects[region] ?? [])
          .slice(0, state.rgb.mixedRGBEffectsPerLayer)
          .map((e) => mixedEffectFromFile(e))
        await api.keychronSetMixedRGBEffects(region, 0, effects)
      }
    }

    // Flush RGB to EEPROM
    await api.keychronSaveRGB()

    // VialRGB global effect (mode/speed/HSV)
    // Must happen AFTER saveRGB so per-key data is written first
    if (rgb.vialrgb_mode !== undefined) {
      const mode = rgb.vialrgb_mode as number
      const speed = (rgb.vialrgb_speed as number) ?? 128
      const hsv = (rgb.vialrgb_hsv as number[]) ?? [0, 255, 255]
      await api.setVialRGBMode(mode, speed, hsv[0], hsv[1], hsv[2])
      // VialRGB mode writes are not stored by themselves
      await api.saveLighting?.()
    }
  }

  // --- Analog ---
  if (data.analog && state.hasAnalog) {
    const analog = data.analog as Record<string, unknown>
    // useKeyboard's Keychron state does not hold the analog profiles: ask
    // the keyboard how many it has, so a file's profiles are restored.
    const info = state.analog ?? (await api.keychronAnalogGetProfilesInfo?.()) ?? null
    const profileCount = info?.profileCount ?? 0
    const socdCount = info?.socdCount ?? 0
    const profiles = (analog.profiles as Array<Record<string, unknown>>) ?? []

    for (let p = 0; p < profiles.length && p < profileCount; p++) {
      const prof = profiles[p]

      // Profile name
      const name = prof.name as string | undefined
      if (name) {
        await api.keychronAnalogSetProfileName(p, name)
      }

      // Key configs — find most common travel combo and apply globally first
      const keyConfigs = prof.key_configs as Record<string, Record<string, number>> | undefined
      if (keyConfigs && rows > 0 && cols > 0) {
        // Parse configs
        const parsed: Array<{ r: number; c: number; cfg: Record<string, number> }> = []
        for (const [keyStr, cfg] of Object.entries(keyConfigs)) {
          const parts = keyStr.split(',').map(Number)
          if (
            parts.length === 2 &&
            parts[0] < rows &&
            parts[1] < cols &&
            !analogSkip.has(`${parts[0]},${parts[1]}`)
          ) {
            parsed.push({ r: parts[0], c: parts[1], cfg })
          }
        }

        if (parsed.length > 0) {
          // Travel values as stored: mode 0 = follow the profile's global
          // mode, a 0 value = the profile's global value (update_key_config).
          const travelKey = (cfg: Record<string, number>): string => {
            const mode = cfg.mode ?? 1
            const act = Math.min(MAX_ACTUATION, (pick(cfg, 'actuation_point', 'actuationPoint') as number) ?? 20)
            const sens = cfg.sensitivity ?? 3
            const rls = (pick(cfg, 'release_sensitivity', 'releaseSensitivity') as number) ?? 3
            return `${mode},${act},${sens},${rls}`
          }
          const groups = new Map<string, Array<{ r: number; c: number }>>()
          for (const { r, c, cfg } of parsed) {
            const k = travelKey(cfg)
            groups.set(k, [...(groups.get(k) ?? []), { r, c }])
          }
          const mostCommonKey = [...groups].sort((x, y) => y[1].length - x[1].length)[0][0]
          const [modeG, actPtG, sensG, rlsG] = mostCommonKey.split(',').map(Number)

          // The profile-wide setting: the file does not store it, so use the
          // most common combo. The firmware refuses a global mode for it,
          // and it would also reach keys that must be left alone.
          if (analogSkip.size === 0 && modeG !== AKM_GLOBAL && actPtG > 0) {
            await checked(api.keychronAnalogSetTravel(p, modeG, actPtG, sensG, rlsG, true), `profile ${p} global travel`)
          }

          // Then every key, as the profile-wide write leaves keys with
          // values of their own unchanged.
          for (const [key, keys] of groups) {
            const [modeO, actPtO, sensO, rlsO] = key.split(',').map(Number)
            const rowMask = new Array(rows).fill(0)
            for (const { r, c } of keys) {
              rowMask[r] |= 1 << c
            }
            await checked(api.keychronAnalogSetTravel(p, modeO, actPtO, sensO, rlsO, false, rowMask), `profile ${p} key travel`)
          }

          // Advance modes. The profile stores them as AKM_DKS / AKM_GAMEPAD
          // / AKM_TOGGLE (3/4/5); the set command takes ADV_MODE_* codes.
          const okmcList = (prof.okmc_configs as Array<Record<string, unknown>>) ?? []
          for (const { r, c, cfg } of parsed) {
            const adv = (pick(cfg, 'adv_mode', 'advMode') as number) ?? 0
            const advData = (pick(cfg, 'adv_mode_data', 'advModeData') as number) ?? 0
            const where = `profile ${p} key ${r},${c} advance mode`
            if (adv === AKM_TOGGLE) {
              await checked(api.keychronAnalogSetAdvanceModeToggle(p, r, c), where)
            } else if (adv === AKM_GAMEPAD) {
              if (api.keychronAnalogSetAdvanceModeGamepad) {
                await checked(api.keychronAnalogSetAdvanceModeGamepad(p, r, c, advData), where)
              }
            } else if (adv === AKM_DKS) {
              const slot = okmcList[advData]
              if (slot) {
                await checked(
                  api.keychronAnalogSetAdvanceModeDks(
                    p,
                    r,
                    c,
                    advData,
                    (pick(slot, 'shallow_act', 'shallowAct') as number) ?? 0,
                    (pick(slot, 'shallow_deact', 'shallowDeact') as number) ?? 0,
                    (pick(slot, 'deep_act', 'deepAct') as number) ?? 0,
                    (pick(slot, 'deep_deact', 'deepDeact') as number) ?? 0,
                    (slot.keycodes as number[]) ?? [0, 0, 0, 0],
                    packOkmcActions(okmcActionsFromFile(pick(slot, 'actions', 'events'))),
                  ),
                  where,
                )
              }
            } else if (adv === 0 && api.keychronAnalogSetAdvanceModeClear) {
              await checked(api.keychronAnalogSetAdvanceModeClear(p, r, c), where)
            }
          }
        }
      }

      // Restore SOCD pairs
      const socdPairs = prof.socd_pairs as Array<Record<string, number>> | undefined
      if (socdPairs) {
        for (let i = 0; i < socdPairs.length && i < socdCount; i++) {
          const pair = socdPairs[i]
          await api.keychronAnalogSetSocd(
            p,
            (pick(pair, 'row1', 'key1Row') as number) ?? 0,
            (pick(pair, 'col1', 'key1Col') as number) ?? 0,
            (pick(pair, 'row2', 'key2Row') as number) ?? 0,
            (pick(pair, 'col2', 'key2Col') as number) ?? 0,
            i,
            pair.type ?? 0,
          )
        }
      }

      // Flush profile to EEPROM
      await api.keychronAnalogSaveProfile(p)
    }

    // Global analog settings
    // 4 [x, y] points (vial-gui) or 8 flat numbers (older Pipette files)
    const rawCurve = analog.curve as unknown
    const curve = Array.isArray(rawCurve) ? (rawCurve.flat() as unknown[]).slice(0, 8) : []
    if (curve.length === 8 && curve.every((v) => typeof v === 'number')) {
      await checked(api.keychronAnalogSetCurve(curve as number[]), 'the curve')
    }
    if (analog.game_controller_mode !== undefined) {
      await api.keychronAnalogSetGameControllerMode(analog.game_controller_mode as number)
    }
    // Re-select current profile last
    if (analog.current_profile !== undefined) {
      const cp = analog.current_profile as number
      if (cp < profileCount) {
        await api.keychronAnalogSetProfile(cp)
      }
    }
  }
}
