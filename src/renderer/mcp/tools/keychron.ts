// SPDX-License-Identifier: GPL-2.0-or-later
// MCP read tools for the Keychron features of the keyboard whose keymap
// Pipette is showing (this fork's Keychron protocol, keychron-protocol.ts):
// the device info and settings (debounce, NKRO, report rate, wireless
// power, Snap Click) and the Keychron RGB come from useKeyboard's state
// (read at load and after each Keychron write); the analog (Hall effect)
// profiles are read from the keyboard on each call, as the HE editor does,
// since useKeyboard does not keep them.
//
// A keyboard without the Keychron protocol answers { supported: false }
// rather than an error, so a client can ask any keyboard.

import { analogKeyPositions, skipCalibrationPositions, stickPositions } from '../../../shared/keychron-analog-keys'
import { filterVisibleKeys, repositionLayoutKeys } from '../../../shared/kle/filter-keys'
import { decodeLayoutOptions } from '../../../shared/kle/layout-options'
import {
  AKM_MODE_NAMES,
  DEBOUNCE_TYPE_NAMES,
  GC_MASK_TYPING,
  GC_MASK_XINPUT,
  PER_KEY_RGB_TYPE_NAMES,
  REPORT_RATE_125HZ,
  REPORT_RATE_8000HZ,
  REPORT_RATE_NAMES,
  SNAP_CLICK_TYPE_NAMES,
  SOCD_TYPE_NAMES,
} from '../../../shared/constants/keychron'
import { mixedQmkToVialRgb, mixedRgbEffectName } from '../../../shared/keychron-mixed-rgb'
import type { AnalogProfile, KeychronAnalogState, KeychronState } from '../../../shared/types/keychron'
import type { KeyboardState } from '../../hooks/keyboard-types'
import { asArgs, optionalInt } from './args'
import { requireKeyboard, type McpToolContext } from './context'
import { qmkId } from './keycode-ids'

/** Keychron's own VialRGB effects (KeychronRGB.tsx): the per-key colors
 *  and the Mixed RGB regions. */
export const EFFECT_PER_KEY_RGB = 48
export const EFFECT_MIXED_RGB = 49

/** The Keychron state of the shown keyboard, or null when it has none. */
export function keychronOf(state: KeyboardState): KeychronState | null {
  return state.keychron ?? null
}

/** The report rates a mask allows, as { value, name }. */
export function rateOptions(mask: number): { value: number; name: string }[] {
  const options: { value: number; name: string }[] = []
  for (let rate = REPORT_RATE_8000HZ; rate <= REPORT_RATE_125HZ; rate++) {
    if (mask & (1 << rate)) options.push({ value: rate, name: REPORT_RATE_NAMES[rate] ?? String(rate) })
  }
  return options
}

/** A Snap Click key: the basic (8-bit) keycode the firmware holds. */
export function snapKeyId(code: number, protocol: number): string {
  return qmkId(code & 0xff, protocol)
}

/** One line per feature the keyboard reports. */
export function keychronFeatures(kc: KeychronState): string[] {
  const features: [boolean, string][] = [
    [kc.hasDebounce, 'debounce'],
    [kc.hasNkro, 'nkro'],
    [kc.hasReportRate, 'reportRate'],
    [kc.hasSnapClick, 'snapClick'],
    [kc.hasWireless, 'wireless'],
    [kc.hasRgb, 'keychronRgb'],
    [kc.hasAnalog, 'analog'],
    [kc.hasDefaultLayer, 'defaultLayer'],
  ]
  return features.filter(([has]) => has).map(([, name]) => name)
}

/** The short form get_status gives. */
export function keychronSummary(kc: KeychronState | null): unknown {
  if (!kc) return null
  return { firmwareVersion: kc.firmwareVersion, features: keychronFeatures(kc) }
}

export function getKeychron(_args: unknown, context: McpToolContext): unknown {
  const { state } = requireKeyboard(context)
  const kc = keychronOf(state)
  if (!kc) return { supported: false }
  const result: Record<string, unknown> = {
    supported: true,
    protocolVersion: kc.protocolVersion,
    firmwareVersion: kc.firmwareVersion,
    mcu: kc.mcuInfo,
    features: keychronFeatures(kc),
  }
  if (kc.hasDefaultLayer) result.defaultLayer = kc.defaultLayer
  if (kc.hasDebounce) {
    result.debounce = {
      type: kc.debounceType,
      typeName: DEBOUNCE_TYPE_NAMES[kc.debounceType] ?? null,
      timeMs: kc.debounceTime,
      types: Object.entries(DEBOUNCE_TYPE_NAMES).map(([value, name]) => ({ value: Number(value), name })),
    }
  }
  if (kc.hasNkro) {
    result.nkro = {
      enabled: kc.nkroEnabled,
      supported: kc.nkroSupported,
      // Adaptive NKRO is switched by the firmware, not settable.
      adaptive: kc.nkroAdaptive,
    }
  }
  if (kc.hasReportRate) {
    result.reportRate = kc.pollRateVersion === 2
      ? {
          version: 2,
          usb: kc.pollRateUsb,
          usbName: REPORT_RATE_NAMES[kc.pollRateUsb] ?? null,
          usbOptions: rateOptions(kc.pollRateUsbMask),
          wireless: kc.pollRate24g,
          wirelessName: REPORT_RATE_NAMES[kc.pollRate24g] ?? null,
          wirelessOptions: rateOptions(kc.pollRate24gMask),
        }
      : {
          version: 1,
          rate: kc.reportRate,
          name: REPORT_RATE_NAMES[kc.reportRate] ?? null,
          options: rateOptions(kc.reportRateMask),
        }
  }
  if (kc.hasWireless) {
    result.wireless = {
      backlitTimeS: kc.wirelessBacklitTime,
      idleTimeS: kc.wirelessIdleTime,
      // As last read; only meaningful while the keyboard runs on battery.
      batteryPercent: kc.batteryLevel,
    }
  }
  if (kc.hasSnapClick) {
    result.snapClick = {
      count: kc.snapClickCount,
      types: Object.entries(SNAP_CLICK_TYPE_NAMES).map(([value, name]) => ({ value: Number(value), name })),
      entries: kc.snapClickEntries.map((e, index) => ({
        index,
        type: e.type,
        typeName: SNAP_CLICK_TYPE_NAMES[e.type] ?? null,
        key1: snapKeyId(e.key1, state.vialProtocol),
        key2: snapKeyId(e.key2, state.vialProtocol),
      })),
    }
  }
  return result
}

function hsv([h, s, v]: readonly number[]): { hue: number; saturation: number; value: number } {
  return { hue: h ?? 0, saturation: s ?? 0, value: v ?? 0 }
}

/** "row,col" of each LED, by LED index. */
export function ledPositions(ledMatrix: Map<string, number>): Map<number, string> {
  const positions = new Map<number, string>()
  for (const [pos, led] of ledMatrix) positions.set(led, pos)
  return positions
}

export function getKeychronRgb(_args: unknown, context: McpToolContext): unknown {
  const { state } = requireKeyboard(context)
  const kc = keychronOf(state)
  if (!kc) return { supported: false }
  const rgb = kc.hasRgb ? kc.rgb : null
  if (!rgb) return { supported: true, hasRgb: false }
  const positions = ledPositions(rgb.ledMatrix)
  const at = (led: number) => {
    const pos = positions.get(led)
    if (!pos) return { row: null, col: null }
    const [row, col] = pos.split(',').map(Number)
    return { row, col }
  }
  const result: Record<string, unknown> = {
    supported: true,
    hasRgb: true,
    protocolVersion: rgb.protocolVersion,
    ledCount: rgb.ledCount,
    globalMode: {
      mode: state.vialRGBMode,
      perKeyActive: state.vialRGBMode === EFFECT_PER_KEY_RGB,
      mixedActive: state.vialRGBMode === EFFECT_MIXED_RGB,
      note: `VialRGB mode ${EFFECT_PER_KEY_RGB} shows the per-key colors, ${EFFECT_MIXED_RGB} the Mixed RGB regions; the other modes and brightness are in get_lighting.`,
    },
    perKeyType: rgb.perKeyRGBType,
    perKeyTypeName: PER_KEY_RGB_TYPE_NAMES[rgb.perKeyRGBType] ?? null,
    perKeyTypes: Object.entries(PER_KEY_RGB_TYPE_NAMES).map(([value, name]) => ({ value: Number(value), name })),
    perKeyColors: rgb.perKeyColors.map((color, led) => ({ led, ...at(led), ...hsv(color) })),
  }
  if (rgb.osIndicatorConfig) {
    const ind = rgb.osIndicatorConfig
    result.osIndicator = {
      disableMask: ind.disableMask,
      disabled: { numLock: (ind.disableMask & 1) !== 0, capsLock: (ind.disableMask & 2) !== 0, scrollLock: (ind.disableMask & 4) !== 0 },
      availableMask: ind.availableMask,
      hue: ind.hue,
      saturation: ind.sat,
      value: ind.val,
    }
  }
  if (rgb.mixedRGBLayers > 0) {
    result.mixedRgb = {
      regionCount: rgb.mixedRGBLayers,
      effectsPerRegion: rgb.mixedRGBEffectsPerLayer,
      regions: rgb.mixedRGBRegions.map((region, led) => ({ led, ...at(led), region })),
      effects: rgb.mixedRGBEffects.map((slots, region) => ({
        region,
        slots: slots.map((e, slot) => ({
          slot,
          // Slots store QMK effect numbers; `effect` is the VialRGB ID
          effect: mixedQmkToVialRgb(e.effect, state.vialRGBSupported),
          qmkEffect: e.effect,
          effectName: mixedRgbEffectName(e.effect, state.vialRGBSupported),
          hue: e.hue,
          saturation: e.sat,
          speed: e.speed,
          timeMs: e.time,
        })),
      })),
    }
  }
  return result
}

/** 0.1 mm firmware units as millimetres. */
export function mm(units: number): number {
  return Math.round(units) / 10
}

function profileView(profile: AnalogProfile, index: number, protocol: number, state: KeyboardState) {
  const keymap = state.keymap
  const keyAt = (row: number, col: number) => {
    const layer = state.keychron?.defaultLayer !== undefined && state.keychron.defaultLayer >= 0 ? state.keychron.defaultLayer : 0
    const code = keymap.get(`${layer},${row},${col}`)
    return code === undefined ? null : qmkId(code, protocol)
  }
  const keys = [...profile.keyConfigs].map(([pos, cfg]) => {
    const [row, col] = pos.split(',').map(Number)
    return {
      row,
      col,
      keycode: keyAt(row, col),
      mode: cfg.mode,
      modeName: AKM_MODE_NAMES[cfg.mode] ?? null,
      actuationMm: mm(cfg.actuationPoint),
      pressSensitivityMm: mm(cfg.sensitivity),
      releaseSensitivityMm: mm(cfg.releaseSensitivity),
      ...(cfg.advMode ? { advancedMode: cfg.advMode, advancedModeData: cfg.advModeData } : {}),
    }
  })
  return {
    index,
    name: profile.name,
    keys,
    socd: profile.socdPairs.map((pair, i) => ({
      index: i,
      type: pair.type,
      typeName: SOCD_TYPE_NAMES[pair.type] ?? null,
      key1: { row: pair.key1Row, col: pair.key1Col, keycode: keyAt(pair.key1Row, pair.key1Col) },
      key2: { row: pair.key2Row, col: pair.key2Col, keycode: keyAt(pair.key2Row, pair.key2Col) },
    })),
    dynamicKeystrokeSlots: profile.okmcConfigs.length,
  }
}

/** Five-way stick positions of the layout (no travel or rapid trigger). */
export function stickKeysOf(state: KeyboardState): Set<string> {
  return stickPositions(state.layout?.keys ?? [])
}

/** Every key a travel write without travel.keys sets one by one: the keys
 *  of the selected layout options, five-way stick keys left out. Keys out
 *  of the per-key mask's reach are left to the profile-wide write, which
 *  is not possible when stick keys must be left alone. */
export function allTravelKeys(state: KeyboardState, maxRows: number, maxCols: number): string[] {
  const labels = state.definition?.layouts?.labels
  const options = labels ? decodeLayoutOptions(state.layoutOptions, labels) : new Map<number, number>()
  const keys = analogKeyPositions(filterVisibleKeys(repositionLayoutKeys(state.layout?.keys ?? [], options), options))
  const inReach = (pos: string) => {
    const [r, c] = pos.split(',').map(Number)
    return r < maxRows && c < maxCols
  }
  const outside = keys.find((pos) => !inReach(pos))
  if (outside && stickKeysOf(state).size > 0) {
    throw new Error(`this layout has five-way stick keys, so every key is set one by one, but key ${outside} is outside rows 0-${maxRows - 1} / columns 0-${maxCols - 1}`)
  }
  return keys.filter(inReach)
}

/** Five-way stick positions (no travel, rapid trigger, DKS or calibration)
 *  and the definition's skipCalibrationKeys, when the layout has any. */
function analogLayoutNotes(state: KeyboardState) {
  const stick = [...stickPositions(state.layout?.keys ?? [])]
  const skip = [...skipCalibrationPositions(state.definition)]
  const toPos = (pos: string) => {
    const [row, col] = pos.split(',').map(Number)
    return { row, col }
  }
  return {
    ...(stick.length ? { stickKeys: stick.map(toPos) } : {}),
    ...(skip.length ? { skipCalibrationKeys: skip.map(toPos) } : {}),
  }
}

/** Reads the analog state from the keyboard; null when it has none. */
export async function readAnalog(state: KeyboardState): Promise<KeychronAnalogState | null> {
  const analog = await window.vialAPI.keychronAnalogReload(state.rows, state.cols)
  return (analog as KeychronAnalogState | null) ?? null
}

export async function getKeychronAnalog(args: unknown, context: McpToolContext): Promise<unknown> {
  const only = optionalInt(asArgs(args), 'profile', 0, 255)
  const { state } = requireKeyboard(context)
  const kc = keychronOf(state)
  if (!kc) return { supported: false }
  if (!kc.hasAnalog) return { supported: true, hasAnalog: false }
  const analog = await readAnalog(state)
  if (!analog) throw new Error('the keyboard did not answer the analog matrix query')
  const shown = only ?? analog.currentProfile
  if (shown >= analog.profileCount) throw new Error(`profile must be below ${analog.profileCount}`)
  const calibration = await window.vialAPI.keychronAnalogGetCalibrationState().catch(() => null)
  return {
    supported: true,
    hasAnalog: true,
    version: analog.version,
    currentProfile: analog.currentProfile,
    profileCount: analog.profileCount,
    socdPairsPerProfile: analog.socdCount,
    profileNames: analog.profiles.map((p, index) => ({ index, name: p.name })),
    curve: analog.curve,
    gameControllerMode: {
      value: analog.gameControllerMode,
      xinput: (analog.gameControllerMode & GC_MASK_XINPUT) !== 0,
      typing: (analog.gameControllerMode & GC_MASK_TYPING) !== 0,
    },
    calibration: calibration ? { calibrated: calibration.calibrated, state: calibration.state } : null,
    ...analogLayoutNotes(state),
    modes: Object.entries(AKM_MODE_NAMES).map(([value, name]) => ({ value: Number(value), name })),
    socdTypes: Object.entries(SOCD_TYPE_NAMES).map(([value, name]) => ({ value: Number(value), name })),
    profile: profileView(analog.profiles[shown], shown, state.vialProtocol, state),
  }
}
