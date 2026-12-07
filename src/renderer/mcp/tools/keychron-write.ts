// SPDX-License-Identifier: GPL-2.0-or-later
// MCP write tools for the Keychron features of the keyboard whose keymap
// Pipette is showing: set_keychron_settings (debounce, NKRO, report rate,
// wireless power, Snap Click), set_keychron_rgb (per-key colors and effect,
// OS indicators, Mixed RGB) and set_keychron_analog (Hall effect profiles:
// actuation, rapid trigger, SOCD, curve, game controller mode). Each goes
// through runApprovedWrite (run-approved-write.ts): the approval modal lists
// every value before and after, a backup is saved first, and the write is
// refused when the values moved while it waited.
//
// Each writes with the same Keychron protocol calls as the Keychron editors
// (KeychronSettings.tsx, KeychronSocd.tsx, KeychronRGB.tsx,
// KeychronAnalog.tsx), saves on the keyboard as they do, and then reads the
// Keychron state back into useKeyboard (refreshKeychron). Nothing here
// flashes firmware, jumps to the bootloader, starts a calibration or resets
// the keyboard: those stay in Pipette's own editors.

import {
  AKM_GLOBAL,
  AKM_MODE_NAMES,
  AKM_RAPID,
  AKM_REGULAR,
  DEBOUNCE_TYPE_NAMES,
  GC_MASK_TYPING,
  GC_MASK_XINPUT,
  PER_KEY_RGB_TYPE_NAMES,
  REPORT_RATE_NAMES,
  SNAP_CLICK_TYPE_NAMES,
  SOCD_TYPE_NAMES,
} from '../../../shared/constants/keychron'
import { VIALRGB_EFFECTS } from '../../../shared/constants/lighting'
import { isCurveOrdered, MAX_ACTUATION, PROFILE_NAME_MAX_BYTES } from '../../../shared/keychron-analog-limits'
import { travelRowMask } from '../../../shared/keychron-analog-keys'
import { mixedRgbEffectName, mixedVialRgbToQmk } from '../../../shared/keychron-mixed-rgb'
import { serializeKeychronState } from '../../../shared/keychron-serialize'
import type {
  AnalogKeyConfig,
  KeychronAnalogState,
  KeychronState,
  MixedRGBEffect,
  SOCDPair,
} from '../../../shared/types/keychron'
import type { VilFile } from '../../../shared/types/protocol'
import { lightingSavedEvent } from '../../components/editors/use-lighting-saved-snapshot'
import type { KeyboardState } from '../../hooks/keyboard-types'
import type { McpSectionTitle, McpValueChange } from '../approval-store'
import { runApprovedWrite } from '../run-approved-write'
import { asArgs, optionalBool, optionalInt, optionalString, type Args } from './args'
import { requireWriter, type McpKeyboardActions, type McpToolContext } from './context'
import { parseKeycode } from './keycode-ids'
import { EFFECT_MIXED_RGB, EFFECT_PER_KEY_RGB, ledPositions, mm, rateOptions, readAnalog, snapKeyId, allTravelKeys, stickKeysOf } from './keychron'
import { LIGHTING_KEYS } from './lighting-write'

/** Tells App that an MCP write changed Keychron values an open Keychron
 *  editor holds a copy of: App closes those editors (their local copies
 *  would write the old values back). */
export const KEYCHRON_MCP_WRITE_EVENT = 'pipette:keychron-mcp-write'

export const NO_KEYCHRON = 'this keyboard does not speak the Keychron protocol (see get_keychron)'

/** Debounce time in ms, as the settings editor offers it. */
export const MAX_DEBOUNCE_MS = 255 // uint8 in the firmware
/** Wireless power saving, in seconds, as the settings editor offers it. */
export const BACKLIT_TIME_RANGE = [5, 3600] as const
export const IDLE_TIME_RANGE = [60, 7200] as const
/** Mixed RGB effect duration in ms. */
export const MAX_MIXED_TIME_MS = 60000
/** The longest analog profile name the firmware stores, in bytes. */
export const MAX_PROFILE_NAME_BYTES = PROFILE_NAME_MAX_BYTES
const TRAVEL_RANGE = [1, 40] as const // 0.1 mm units; actuation stops at MAX_ACTUATION
/** A per-key travel write packs 3 bytes of column mask per row after an
 *  8-byte header into a 32-byte report: rows 0 to 7, columns 0 to 23. */
const [TRAVEL_MASK_ROWS, TRAVEL_MASK_COLS] = [8, 24]

type Section = { title: McpSectionTitle; changes: McpValueChange[] }

function requireKeychron(state: KeyboardState): KeychronState {
  if (!state.keychron) throw new Error(NO_KEYCHRON)
  return state.keychron
}

function group(args: Args, name: string): Args | undefined {
  const value = args[name]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be an object`)
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [`${name}.${k}`, v]))
}

function list(args: Args, name: string, max: number): Args[] | undefined {
  const value = args[name]
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value) || value.length === 0 || value.length > max) throw new Error(`${name} must be a list of 1 to ${max} objects`)
  return value.map((item, i) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error(`${name}[${i}] must be an object`)
    return Object.fromEntries(Object.entries(item).map(([k, v]) => [`${name}[${i}].${k}`, v]))
  })
}

function need<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`${name} is required`)
  return value
}

function named(names: Record<number, string>, value: number): string {
  return names[value] ? `${names[value]} (${value})` : String(value)
}

function changed(sections: Section[]): Section[] {
  return sections.filter((s) => s.changes.length > 0)
}

function row(label: string, before: string, after: string): McpValueChange[] {
  return before === after ? [] : [{ label, before, after }]
}

async function expectOk(done: Promise<boolean>, what: string): Promise<void> {
  if (!(await done)) throw new Error(`the keyboard refused ${what}; the Keychron values may be partly changed (see list_backups)`)
}

function tellEditors(part: 'settings' | 'rgb' | 'analog'): void {
  window.dispatchEvent(new CustomEvent(KEYCHRON_MCP_WRITE_EVENT, { detail: { part } }))
}

// ---------------------------------------------------------------------
// set_keychron_settings
// ---------------------------------------------------------------------

interface SettingsTarget {
  debounceType: number
  debounceTime: number
  nkroEnabled: boolean
  reportRate: number
  pollRateUsb: number
  pollRate24g: number
  wirelessBacklitTime: number
  wirelessIdleTime: number
  snapClick: { type: number; key1: number; key2: number }[]
}

function settingsOf(kc: KeychronState): SettingsTarget {
  return {
    debounceType: kc.debounceType,
    debounceTime: kc.debounceTime,
    nkroEnabled: kc.nkroEnabled,
    reportRate: kc.reportRate,
    pollRateUsb: kc.pollRateUsb,
    pollRate24g: kc.pollRate24g,
    wirelessBacklitTime: kc.wirelessBacklitTime,
    wirelessIdleTime: kc.wirelessIdleTime,
    snapClick: kc.snapClickEntries.slice(0, kc.snapClickCount).map((e) => ({ type: e.type, key1: e.key1, key2: e.key2 })),
  }
}

function checkRate(rate: number | undefined, mask: number, name: string): void {
  if (rate === undefined) return
  if (!(mask & (1 << rate))) {
    const allowed = rateOptions(mask).map((o) => `${o.value} (${o.name})`).join(', ')
    throw new Error(`${name} ${rate} is not one this keyboard offers: ${allowed} (see get_keychron)`)
  }
}

function parseSettings(args: Args, kc: KeychronState, protocol: number): SettingsTarget {
  const next = settingsOf(kc)
  let given = false
  const debounce = group(args, 'debounce')
  if (debounce) {
    if (!kc.hasDebounce) throw new Error('this keyboard has no debounce setting (see get_keychron)')
    const type = optionalInt(debounce, 'debounce.type', 0, 255)
    if (type !== undefined && DEBOUNCE_TYPE_NAMES[type] === undefined) throw new Error(`debounce.type ${type} is not a debounce type (see get_keychron)`)
    const time = optionalInt(debounce, 'debounce.time_ms', 0, MAX_DEBOUNCE_MS)
    if (type === undefined && time === undefined) throw new Error('debounce needs type or time_ms')
    next.debounceType = type ?? next.debounceType
    next.debounceTime = time ?? next.debounceTime
    given = true
  }
  const nkro = optionalBool(args, 'nkro')
  if (nkro !== undefined) {
    if (!kc.hasNkro || !kc.nkroSupported) throw new Error('this keyboard cannot switch NKRO (see get_keychron)')
    if (kc.nkroAdaptive) throw new Error('this keyboard switches NKRO itself (adaptive NKRO)')
    next.nkroEnabled = nkro
    given = true
  }
  const rate = optionalInt(args, 'report_rate', 0, 7)
  const wirelessRate = optionalInt(args, 'wireless_report_rate', 0, 7)
  if (rate !== undefined || wirelessRate !== undefined) {
    if (!kc.hasReportRate) throw new Error('this keyboard has no report rate setting (see get_keychron)')
    if (kc.pollRateVersion === 2) {
      checkRate(rate, kc.pollRateUsbMask, 'report_rate')
      checkRate(wirelessRate, kc.pollRate24gMask, 'wireless_report_rate')
      next.pollRateUsb = rate ?? next.pollRateUsb
      next.pollRate24g = wirelessRate ?? next.pollRate24g
    } else {
      if (wirelessRate !== undefined) throw new Error('this keyboard has one report rate: give report_rate only')
      checkRate(rate, kc.reportRateMask, 'report_rate')
      next.reportRate = rate ?? next.reportRate
    }
    given = true
  }
  const wireless = group(args, 'wireless')
  if (wireless) {
    if (!kc.hasWireless) throw new Error('this keyboard has no wireless power settings (see get_keychron)')
    const backlit = optionalInt(wireless, 'wireless.backlit_time_s', ...BACKLIT_TIME_RANGE)
    const idle = optionalInt(wireless, 'wireless.idle_time_s', ...IDLE_TIME_RANGE)
    if (backlit === undefined && idle === undefined) throw new Error('wireless needs backlit_time_s or idle_time_s')
    next.wirelessBacklitTime = backlit ?? next.wirelessBacklitTime
    next.wirelessIdleTime = idle ?? next.wirelessIdleTime
    given = true
  }
  const snaps = list(args, 'snap_click', 64)
  if (snaps) {
    if (!kc.hasSnapClick || kc.snapClickCount === 0) throw new Error('this keyboard has no Snap Click (see get_keychron)')
    snaps.forEach((snap, i) => {
      const p = `snap_click[${i}]`
      const index = need(optionalInt(snap, `${p}.index`, 0, next.snapClick.length - 1), `${p}.index`)
      const type = optionalInt(snap, `${p}.type`, 0, 255)
      if (type !== undefined && SNAP_CLICK_TYPE_NAMES[type] === undefined) throw new Error(`${p}.type ${type} is not a Snap Click type (see get_keychron)`)
      const key = (name: 'key1' | 'key2') => {
        const id = snap[`${p}.${name}`]
        if (id === undefined || id === null) return undefined
        const code = parseKeycode(id, protocol, `${p}.${name}`)
        if (code > 0xff) throw new Error(`${p}.${name} must be a basic keycode (KC_A … KC_RGUI): Snap Click keys hold no modifiers or layers`)
        return code
      }
      const e = (next.snapClick[index] = { ...next.snapClick[index], ...(type !== undefined && { type }), key1: key('key1') ?? next.snapClick[index].key1, key2: key('key2') ?? next.snapClick[index].key2 })
      if (e.type !== 0 && (e.key1 === 0 || e.key2 === 0)) throw new Error(`${p}: a Snap Click type other than 0 needs both keys (the keyboard refuses it otherwise)`)
    })
    given = true
  }
  if (!given) throw new Error('give at least one Keychron setting (see get_keychron)')
  return next
}

function rateName(rate: number): string {
  return REPORT_RATE_NAMES[rate] ?? String(rate)
}

function settingsSections(kc: KeychronState, a: SettingsTarget, b: SettingsTarget, protocol: number): Section[] {
  const changes: McpValueChange[] = [
    ...row('debounce.type', named(DEBOUNCE_TYPE_NAMES, a.debounceType), named(DEBOUNCE_TYPE_NAMES, b.debounceType)),
    ...row('debounce.time_ms', String(a.debounceTime), String(b.debounceTime)),
    ...row('nkro', String(a.nkroEnabled), String(b.nkroEnabled)),
    ...(kc.pollRateVersion === 2
      ? [
          ...row('report_rate (USB)', rateName(a.pollRateUsb), rateName(b.pollRateUsb)),
          ...row('wireless_report_rate (2.4 GHz)', rateName(a.pollRate24g), rateName(b.pollRate24g)),
        ]
      : row('report_rate', rateName(a.reportRate), rateName(b.reportRate))),
    ...row('wireless.backlit_time_s', String(a.wirelessBacklitTime), String(b.wirelessBacklitTime)),
    ...row('wireless.idle_time_s', String(a.wirelessIdleTime), String(b.wirelessIdleTime)),
  ]
  const snap = (e: SettingsTarget['snapClick'][number]) =>
    `${named(SNAP_CLICK_TYPE_NAMES, e.type)}: ${snapKeyId(e.key1, protocol)} + ${snapKeyId(e.key2, protocol)}`
  const snaps = b.snapClick.flatMap((e, i) => row(String(i), snap(a.snapClick[i]), snap(e)))
  return changed([{ title: 'keychronSettings', changes }, { title: 'keychronSnapClick', changes: snaps }])
}

async function writeSettings(api: typeof window.vialAPI, kc: KeychronState, a: SettingsTarget, b: SettingsTarget): Promise<void> {
  if (a.debounceType !== b.debounceType || a.debounceTime !== b.debounceTime) {
    await expectOk(api.keychronSetDebounce(b.debounceType, b.debounceTime), 'the debounce setting')
  }
  if (a.nkroEnabled !== b.nkroEnabled) await expectOk(api.keychronSetNkro(b.nkroEnabled), 'the NKRO setting')
  if (kc.pollRateVersion === 2) {
    if (a.pollRateUsb !== b.pollRateUsb || a.pollRate24g !== b.pollRate24g) {
      await expectOk(api.keychronSetPollRateV2(b.pollRateUsb, b.pollRate24g), 'the report rate')
    }
  } else if (a.reportRate !== b.reportRate) {
    await expectOk(api.keychronSetReportRate(b.reportRate), 'the report rate')
  }
  if (a.wirelessBacklitTime !== b.wirelessBacklitTime || a.wirelessIdleTime !== b.wirelessIdleTime) {
    await expectOk(api.keychronSetWirelessLpm(b.wirelessBacklitTime, b.wirelessIdleTime), 'the wireless power settings')
  }
  let snapChanged = false
  for (const [i, e] of b.snapClick.entries()) {
    const old = a.snapClick[i]
    if (old.type === e.type && old.key1 === e.key1 && old.key2 === e.key2) continue
    await expectOk(api.keychronSetSnapClick(i, e.type, e.key1, e.key2), `Snap Click entry ${i}`)
    snapChanged = true
  }
  if (snapChanged) await expectOk(api.keychronSaveSnapClick(), 'saving the Snap Click entries')
}

export async function setKeychronSettings(args: unknown, context: McpToolContext): Promise<unknown> {
  const { keyboard, writer, actions } = requireWriter(context)
  const { state } = keyboard
  const kc = requireKeychron(state)
  const protocol = state.vialProtocol
  const current = settingsOf(kc)
  const next = parseSettings(asArgs(args), kc, protocol)
  const sections = settingsSections(kc, current, next, protocol)
  const read = (s: KeyboardState | undefined) => JSON.stringify(s?.keychron ? settingsOf(s.keychron) : null)
  return runApprovedWrite({
    context, writer, actions,
    uid: state.uid,
    request: { tool: 'set_keychron_settings', sections, backup: true },
    hasChanges: sections.length > 0,
    before: read(state),
    readBefore: () => read(context.keyboard()?.state),
    needsUnlock: () => false,
    write: async () => {
      try {
        await writeSettings(window.vialAPI, kc, current, next)
      } finally {
        await actions.refreshKeychron()
        tellEditors('settings')
      }
    },
    summary: { changes: sections.flatMap((s) => s.changes.map((c) => ({ setting: c.label, before: c.before, after: c.after }))) },
  })
}

// ---------------------------------------------------------------------
// set_keychron_rgb
// ---------------------------------------------------------------------

interface RgbTarget {
  mode: number
  perKeyType: number
  colors: [number, number, number][]
  indicator: { disableMask: number; hue: number; sat: number; val: number } | null
  regions: number[]
  effects: MixedRGBEffect[][]
}

function rgbOf(state: KeyboardState): RgbTarget | null {
  const rgb = state.keychron?.hasRgb ? state.keychron.rgb : null
  if (!rgb) return null
  const ind = rgb.osIndicatorConfig
  return {
    mode: state.vialRGBMode,
    perKeyType: rgb.perKeyRGBType,
    colors: rgb.perKeyColors.map(([h, s, v]) => [h, s, v]),
    indicator: ind ? { disableMask: ind.disableMask, hue: ind.hue, sat: ind.sat, val: ind.val } : null,
    regions: [...rgb.mixedRGBRegions],
    effects: rgb.mixedRGBEffects.map((slots) => slots.map((e) => ({ ...e }))),
  }
}

const byte = (args: Args, name: string) => optionalInt(args, name, 0, 255)

/** The LED of key `row,col`, or an error naming the argument. */
function ledAt(item: Args, prefix: string, ledMatrix: Map<string, number>): number {
  const r = need(optionalInt(item, `${prefix}.row`, 0, 255), `${prefix}.row`)
  const c = need(optionalInt(item, `${prefix}.col`, 0, 255), `${prefix}.col`)
  const led = ledMatrix.get(`${r},${c}`)
  if (led === undefined) throw new Error(`${prefix}: key ${r},${c} has no LED (see get_keychron_rgb)`)
  return led
}

function parseRgb(args: Args, state: KeyboardState, current: RgbTarget): RgbTarget {
  const rgb = state.keychron!.rgb!
  const next: RgbTarget = {
    ...current,
    colors: current.colors.map((c) => [...c] as [number, number, number]),
    indicator: current.indicator ? { ...current.indicator } : null,
    regions: [...current.regions],
    effects: current.effects.map((slots) => slots.map((e) => ({ ...e }))),
  }
  let given = false
  const mode = args.global_mode
  if (mode !== undefined && mode !== null) {
    if (mode !== 'per_key' && mode !== 'mixed') throw new Error('global_mode must be per_key or mixed (other modes: set_lighting)')
    if (mode === 'mixed' && rgb.mixedRGBLayers === 0) throw new Error('this keyboard has no Mixed RGB (see get_keychron_rgb)')
    next.mode = mode === 'per_key' ? EFFECT_PER_KEY_RGB : EFFECT_MIXED_RGB
    given = true
  }
  const type = optionalInt(args, 'per_key_type', 0, 255)
  if (type !== undefined) {
    if (PER_KEY_RGB_TYPE_NAMES[type] === undefined) throw new Error(`per_key_type ${type} is not a per-key effect (see get_keychron_rgb)`)
    next.perKeyType = type
    given = true
  }
  const color = (item: Args, prefix: string): [number, number, number] => [
    need(byte(item, `${prefix}.hue`), `${prefix}.hue`),
    need(byte(item, `${prefix}.saturation`), `${prefix}.saturation`),
    need(byte(item, `${prefix}.value`), `${prefix}.value`),
  ]
  const all = group(args, 'all_keys_color')
  if (all) {
    const hsv = color(all, 'all_keys_color')
    next.colors = next.colors.map(() => [...hsv] as [number, number, number])
    given = true
  }
  const colors = list(args, 'per_key_colors', 512)
  if (colors) {
    colors.forEach((item, i) => {
      const prefix = `per_key_colors[${i}]`
      const led = ledAt(item, prefix, rgb.ledMatrix)
      if (led >= next.colors.length) throw new Error(`${prefix}: LED ${led} is beyond the keyboard's ${next.colors.length} LEDs`)
      next.colors[led] = color(item, prefix)
    })
    given = true
  }
  const ind = group(args, 'os_indicator')
  if (ind) {
    if (!next.indicator) throw new Error('this keyboard has no OS indicator settings (see get_keychron_rgb)')
    const flags: [string, number][] = [['disable_num_lock', 1], ['disable_caps_lock', 2], ['disable_scroll_lock', 4]]
    for (const [name, bit] of flags) {
      const off = optionalBool(ind, `os_indicator.${name}`)
      if (off !== undefined) next.indicator.disableMask = off ? next.indicator.disableMask | bit : next.indicator.disableMask & ~bit
    }
    next.indicator.hue = byte(ind, 'os_indicator.hue') ?? next.indicator.hue
    next.indicator.sat = byte(ind, 'os_indicator.saturation') ?? next.indicator.sat
    next.indicator.val = byte(ind, 'os_indicator.value') ?? next.indicator.val
    given = true
  }
  const regions = list(args, 'mixed_regions', 512)
  if (regions) {
    if (rgb.mixedRGBLayers === 0) throw new Error('this keyboard has no Mixed RGB (see get_keychron_rgb)')
    regions.forEach((item, i) => {
      const prefix = `mixed_regions[${i}]`
      const led = ledAt(item, prefix, rgb.ledMatrix)
      const region = need(optionalInt(item, `${prefix}.region`, 0, rgb.mixedRGBLayers - 1), `${prefix}.region`)
      while (next.regions.length <= led) next.regions.push(0)
      next.regions[led] = region
    })
    given = true
  }
  const effects = list(args, 'mixed_effects', 64)
  if (effects) {
    if (rgb.mixedRGBLayers === 0) throw new Error('this keyboard has no Mixed RGB (see get_keychron_rgb)')
    effects.forEach((item, i) => {
      const prefix = `mixed_effects[${i}]`
      const region = need(optionalInt(item, `${prefix}.region`, 0, rgb.mixedRGBLayers - 1), `${prefix}.region`)
      const slots = next.effects[region]
      if (!slots || slots.length === 0) throw new Error(`${prefix}: region ${region} has no effect slots`)
      const slot = need(optionalInt(item, `${prefix}.slot`, 0, slots.length - 1), `${prefix}.slot`)
      const vialEffect = byte(item, `${prefix}.effect`)
      const effect = vialEffect === undefined ? undefined : mixedVialRgbToQmk(vialEffect, state.vialRGBSupported)
      if (effect === null) throw new Error(`${prefix}.effect ${vialEffect} is not a VialRGB effect this keyboard has (0 disables the slot)`)
      const old = slots[slot]
      slots[slot] = {
        effect: effect ?? old.effect,
        hue: byte(item, `${prefix}.hue`) ?? old.hue,
        sat: byte(item, `${prefix}.saturation`) ?? old.sat,
        speed: byte(item, `${prefix}.speed`) ?? old.speed,
        time: optionalInt(item, `${prefix}.time_ms`, 0, MAX_MIXED_TIME_MS) ?? old.time,
      }
    })
    given = true
  }
  if (!given) throw new Error('give at least one Keychron RGB value (see get_keychron_rgb)')
  return next
}

function rgbSections(state: KeyboardState, a: RgbTarget, b: RgbTarget): Section[] {
  const positions = ledPositions(state.keychron!.rgb!.ledMatrix)
  const ledLabel = (led: number) => (positions.has(led) ? `${positions.get(led)} (LED ${led})` : `LED ${led}`)
  const modeName = (m: number) => (m === EFFECT_PER_KEY_RGB ? 'Per-Key RGB' : m === EFFECT_MIXED_RGB ? 'Mixed RGB' : VIALRGB_EFFECTS.find((e) => e.index === m)?.name ?? String(m))
  const indicator = (i: RgbTarget['indicator']) =>
    i ? `off mask ${i.disableMask} (num 1, caps 2, scroll 4); ${i.hue},${i.sat},${i.val}` : ''
  const general: McpValueChange[] = [
    ...row('global mode', modeName(a.mode), modeName(b.mode)),
    ...row('per-key effect', named(PER_KEY_RGB_TYPE_NAMES, a.perKeyType), named(PER_KEY_RGB_TYPE_NAMES, b.perKeyType)),
    ...row('OS indicators', indicator(a.indicator), indicator(b.indicator)),
  ]
  const colors = b.colors.flatMap((c, led) => row(ledLabel(led), (a.colors[led] ?? []).join(','), c.join(',')))
  const effect = (e: MixedRGBEffect | undefined) => (e ? `${mixedRgbEffectName(e.effect, state.vialRGBSupported)}; ${e.hue},${e.sat}; speed ${e.speed}; ${e.time} ms` : '')
  const mixed: McpValueChange[] = [
    ...b.regions.flatMap((region, led) => row(`${ledLabel(led)} region`, a.regions[led] === undefined ? '' : String(a.regions[led]), String(region))),
    ...b.effects.flatMap((slots, region) => slots.flatMap((e, slot) => row(`region ${region} slot ${slot}`, effect(a.effects[region]?.[slot]), effect(e)))),
  ]
  return changed([
    { title: 'keychronRgb', changes: general },
    { title: 'keychronPerKeyColors', changes: colors },
    { title: 'keychronMixedRgb', changes: mixed },
  ])
}

async function writeRgb(actions: McpKeyboardActions, state: KeyboardState, a: RgbTarget, b: RgbTarget): Promise<void> {
  const api = window.vialAPI
  if (a.perKeyType !== b.perKeyType) await api.keychronSetPerKeyRGBType(b.perKeyType)
  for (const [led, [h, s, v]] of b.colors.entries()) {
    const old = a.colors[led]
    if (old && old[0] === h && old[1] === s && old[2] === v) continue
    await api.keychronSetPerKeyColor(led, h, s, v)
  }
  const ai = a.indicator
  const bi = b.indicator
  if (bi && JSON.stringify(ai) !== JSON.stringify(bi)) await api.keychronSetIndicators(bi.disableMask, bi.hue, bi.sat, bi.val)
  if (JSON.stringify(a.regions) !== JSON.stringify(b.regions)) await api.keychronSetMixedRGBRegions(0, b.regions)
  for (const [region, slots] of b.effects.entries()) {
    if (JSON.stringify(a.effects[region]) !== JSON.stringify(slots)) await api.keychronSetMixedRGBEffects(region, 0, slots)
  }
  await api.keychronSaveRGB()
  if (a.mode !== b.mode) {
    await actions.setVialRGB(b.mode, state.vialRGBSpeed, state.vialRGBHue, state.vialRGBSat, state.vialRGBVal)
    await api.saveLighting()
    // An open lighting editor takes the saved values as its baseline.
    const values = Object.fromEntries(LIGHTING_KEYS.map((key) => [key, state[key] as number]))
    values.vialRGBMode = b.mode
    window.dispatchEvent(lightingSavedEvent(values))
  }
}

export async function setKeychronRgb(args: unknown, context: McpToolContext): Promise<unknown> {
  const { keyboard, writer, actions } = requireWriter(context)
  const { state } = keyboard
  requireKeychron(state)
  const current = rgbOf(state)
  if (!current) throw new Error('this keyboard has no Keychron RGB (see get_keychron_rgb)')
  const next = parseRgb(asArgs(args), state, current)
  const sections = rgbSections(state, current, next)
  // The VialRGB values a global mode switch writes back as they were read.
  const read = (s: KeyboardState | undefined) =>
    JSON.stringify(s ? [rgbOf(s), s.vialRGBSpeed, s.vialRGBHue, s.vialRGBSat, s.vialRGBVal] : null)
  return runApprovedWrite({
    context, writer, actions,
    uid: state.uid,
    request: { tool: 'set_keychron_rgb', sections, backup: true },
    hasChanges: sections.length > 0,
    before: read(state),
    readBefore: () => read(context.keyboard()?.state),
    needsUnlock: () => false,
    write: async () => {
      try {
        await writeRgb(actions, state, current, next)
      } finally {
        await actions.refreshKeychron()
        tellEditors('rgb')
      }
    },
    summary: {
      changes: sections.reduce((n, s) => n + s.changes.length, 0),
      sections: sections.map((s) => s.title),
      ...(next.mode !== current.mode ? { globalMode: next.mode } : {}),
    },
  })
}

// ---------------------------------------------------------------------
// set_keychron_analog
// ---------------------------------------------------------------------

const TRAVEL_MODES: Readonly<Record<string, number>> = { global: AKM_GLOBAL, regular: AKM_REGULAR, rapid: AKM_RAPID }

interface Travel {
  mode: number
  act: number
  sens: number
  rls: number
  /** "row,col" of the keys, or null for every key. */
  keys: string[] | null
  /** Also the profile-wide setting (every key, no stick keys) */
  entire?: boolean
}

interface AnalogTarget {
  profile: number
  select: boolean
  name: string | undefined
  travel: Travel | undefined
  socd: Map<number, SOCDPair>
  curve: number[] | undefined
  gameControllerMode: number | undefined
}

/** `name` in millimetres as 0.1 mm units within the HE editor's range. */
function travelUnits(args: Args, name: string, max: number = TRAVEL_RANGE[1]): number | undefined {
  const value = args[name]
  if (value === undefined || value === null) return undefined
  const min = TRAVEL_RANGE[0]
  const units = typeof value === 'number' ? Math.round(value * 10) : NaN
  if (!Number.isFinite(units) || Math.abs(units - (value as number) * 10) > 1e-6 || units < min || units > max) {
    throw new Error(`${name} must be from ${min / 10} to ${max / 10} mm in steps of 0.1`)
  }
  return units
}

function keyPos(item: Args, prefix: string, rows: number, cols: number): { row: number; col: number } {
  const r = need(optionalInt(item, `${prefix}.row`, 0, rows - 1), `${prefix}.row`)
  const c = need(optionalInt(item, `${prefix}.col`, 0, cols - 1), `${prefix}.col`)
  return { row: r, col: c }
}

function parseAnalog(args: Args, state: KeyboardState, analog: KeychronAnalogState): AnalogTarget {
  const profile = optionalInt(args, 'profile', 0, analog.profileCount - 1) ?? analog.currentProfile
  const current = analog.profiles[profile]
  if (!current) throw new Error(`profile ${profile} was not read from the keyboard`)
  const target: AnalogTarget = {
    profile, select: false, name: undefined, travel: undefined, socd: new Map(), curve: undefined, gameControllerMode: undefined,
  }
  let given = false
  if (optionalBool(args, 'select_profile') === true) {
    target.select = true
    given = true
  }
  const name = args.name
  if (name !== undefined && name !== null) {
    if (typeof name !== 'string' || name.trim() === '') throw new Error('name must be a non-empty string')
    if (new TextEncoder().encode(name.trim()).length > MAX_PROFILE_NAME_BYTES) throw new Error(`name must fit in ${MAX_PROFILE_NAME_BYTES} bytes`)
    target.name = name.trim()
    given = true
  }
  const travel = group(args, 'travel')
  if (travel) {
    const modeName = optionalString(travel, 'travel.mode')
    if (modeName === undefined || !Object.hasOwn(TRAVEL_MODES, modeName)) throw new Error('travel.mode must be global, regular or rapid')
    const mode = TRAVEL_MODES[modeName]
    const act = need(travelUnits(travel, 'travel.actuation_mm', MAX_ACTUATION), 'travel.actuation_mm')
    const sens = travelUnits(travel, 'travel.press_sensitivity_mm')
    const rls = travelUnits(travel, 'travel.release_sensitivity_mm')
    if (mode === AKM_RAPID && (sens === undefined || rls === undefined)) {
      throw new Error('rapid trigger needs travel.press_sensitivity_mm and travel.release_sensitivity_mm')
    }
    let keys: string[] | null = null
    const listed = list(travel, 'travel.keys', 512)
    if (listed) {
      keys = listed.map((item, i) => {
        const prefix = `travel.keys[${i}]`
        const { row: r, col: c } = keyPos(item, prefix, state.rows, state.cols)
        if (stickKeysOf(state).has(`${r},${c}`)) throw new Error(`${prefix}: ${r},${c} is a five-way stick key, which takes no travel`)
        if (r >= TRAVEL_MASK_ROWS || c >= TRAVEL_MASK_COLS) {
          throw new Error(`${prefix}: Pipette sets the travel of single keys only in rows 0-${TRAVEL_MASK_ROWS - 1} and columns 0-${TRAVEL_MASK_COLS - 1}; set every key instead (leave out travel.keys)`)
        }
        return `${r},${c}`
      })
    } else if (mode === AKM_GLOBAL) {
      throw new Error('travel.mode global puts listed keys back to the profile setting: give travel.keys')
    }
    // Defaults as the HE editor starts with (0.3 mm); unused outside rapid trigger.
    target.travel = { mode, act, sens: sens ?? 3, rls: rls ?? 3, keys: keys ? [...new Set(keys)] : null }
    // Every key: also one by one (the profile-wide write skips keys with own values)
    if (!keys) target.travel = { ...target.travel, keys: allTravelKeys(state, TRAVEL_MASK_ROWS, TRAVEL_MASK_COLS), entire: stickKeysOf(state).size === 0 }
    given = true
  }
  const socd = list(args, 'socd', 64)
  if (socd) {
    if (analog.socdCount === 0) throw new Error('this keyboard has no analog SOCD pairs (see get_keychron_analog)')
    socd.forEach((item, i) => {
      const prefix = `socd[${i}]`
      const index = need(optionalInt(item, `${prefix}.index`, 0, analog.socdCount - 1), `${prefix}.index`)
      const old = target.socd.get(index) ?? current.socdPairs[index] ?? { type: 0, key1Row: 0, key1Col: 0, key2Row: 0, key2Col: 0 }
      const type = optionalInt(item, `${prefix}.type`, 0, 255)
      if (type !== undefined && SOCD_TYPE_NAMES[type] === undefined) throw new Error(`${prefix}.type ${type} is not an SOCD type (see get_keychron_analog)`)
      const pair: SOCDPair = { ...old, type: type ?? old.type }
      for (const which of ['key1', 'key2'] as const) {
        const value = item[`${prefix}.${which}`]
        if (value === undefined || value === null) continue
        if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`${prefix}.${which} must be {row, col}`)
        const sub = Object.fromEntries(Object.entries(value).map(([k, v]) => [`${prefix}.${which}.${k}`, v]))
        const pos = keyPos(sub, `${prefix}.${which}`, state.rows, state.cols)
        if (which === 'key1') { pair.key1Row = pos.row; pair.key1Col = pos.col } else { pair.key2Row = pos.row; pair.key2Col = pos.col }
      }
      target.socd.set(index, pair)
    })
    given = true
  }
  const curve = args.curve
  if (curve !== undefined && curve !== null) {
    const length = analog.curve.length || 8
    if (!Array.isArray(curve) || curve.length !== length || curve.some((v) => typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 255)) {
      throw new Error(`curve must be ${length} integers from 0 to 255 (see get_keychron_analog)`)
    }
    if (!isCurveOrdered(curve as number[])) throw new Error('curve points must be in travel order (x0 <= x1 <= x2 <= x3)')
    target.curve = curve as number[]
    given = true
  }
  const gc = group(args, 'game_controller')
  if (gc) {
    const xinput = optionalBool(gc, 'game_controller.xinput')
    const typing = optionalBool(gc, 'game_controller.typing')
    if (xinput === undefined && typing === undefined) throw new Error('game_controller needs xinput or typing')
    let mode = analog.gameControllerMode
    if (xinput !== undefined) mode = xinput ? mode | GC_MASK_XINPUT : mode & ~GC_MASK_XINPUT
    if (typing !== undefined) mode = typing ? mode | GC_MASK_TYPING : mode & ~GC_MASK_TYPING
    target.gameControllerMode = mode
    given = true
  }
  if (!given) throw new Error('give at least one analog value (see get_keychron_analog)')
  return target
}

function travelText(cfg: Pick<AnalogKeyConfig, 'mode' | 'actuationPoint' | 'sensitivity' | 'releaseSensitivity'>): string {
  const mode = AKM_MODE_NAMES[cfg.mode] ?? String(cfg.mode)
  if (cfg.mode === AKM_GLOBAL) return `${mode} (profile setting)`
  return cfg.mode === AKM_RAPID
    ? `${mode} ${mm(cfg.actuationPoint)} / ${mm(cfg.sensitivity)} / ${mm(cfg.releaseSensitivity)}`
    : `${mode} ${mm(cfg.actuationPoint)}`
}

function analogSections(analog: KeychronAnalogState, t: AnalogTarget): Section[] {
  const profile = analog.profiles[t.profile]
  const p = `profile ${t.profile}`
  const general: McpValueChange[] = [
    ...(t.select ? row('active profile', String(analog.currentProfile), String(t.profile)) : []),
    ...(t.name !== undefined ? row(`${p} name`, profile.name, t.name) : []),
    ...(t.curve ? row('curve', analog.curve.join(','), t.curve.join(',')) : []),
    ...(t.gameControllerMode !== undefined
      ? row('game controller mode (1 XInput, 2 typing)', String(analog.gameControllerMode), String(t.gameControllerMode))
      : []),
  ]
  const keys: McpValueChange[] = []
  if (t.travel) {
    const { mode, act, sens, rls } = t.travel
    const after = travelText({ mode, actuationPoint: act, sensitivity: sens, releaseSensitivity: rls })
    const positions = t.travel.keys ?? [...profile.keyConfigs.keys()]
    for (const pos of positions) {
      const cfg = profile.keyConfigs.get(pos)
      keys.push(...row(`${p} key ${pos}`, cfg ? travelText(cfg) : '', after))
    }
  }
  const pair = (s: SOCDPair | undefined) => (s ? `${named(SOCD_TYPE_NAMES, s.type)}: ${s.key1Row},${s.key1Col} + ${s.key2Row},${s.key2Col}` : '')
  const socd = [...t.socd].flatMap(([index, s]) => row(`${p} pair ${index}`, pair(profile.socdPairs[index]), pair(s)))
  return changed([
    { title: 'keychronAnalog', changes: general },
    { title: 'keychronAnalogKeys', changes: keys },
    { title: 'keychronAnalogSocd', changes: socd },
  ])
}

/** What a stale check compares: the values the request was built from. */
function analogFingerprint(analog: KeychronAnalogState | null, profile: number): string {
  if (!analog) return 'null'
  const p = analog.profiles[profile]
  return JSON.stringify({
    current: analog.currentProfile,
    curve: analog.curve,
    gc: analog.gameControllerMode,
    name: p?.name,
    keys: p ? [...p.keyConfigs] : null,
    socd: p?.socdPairs,
  })
}

async function writeAnalog(t: AnalogTarget, rows: number): Promise<void> {
  const api = window.vialAPI
  const profile = t.profile
  let profileChanged = false
  if (t.name !== undefined) {
    await expectOk(api.keychronAnalogSetProfileName(profile, t.name), 'the profile name')
    profileChanged = true
  }
  if (t.travel) {
    // Global mode sends 0s: the keys then take the profile's values.
    const [mode, act, sens, rls] = t.travel.mode === AKM_GLOBAL ? [0, 0, 0, 0] : [t.travel.mode, t.travel.act, t.travel.sens, t.travel.rls]
    if (t.travel.entire) await expectOk(api.keychronAnalogSetTravel(profile, mode, act, sens, rls, true), 'the profile travel')
    const rowMask = travelRowMask(t.travel.keys ?? [], Math.min(rows, TRAVEL_MASK_ROWS))
    await expectOk(api.keychronAnalogSetTravel(profile, mode, act, sens, rls, false, rowMask), 'the key travel')
    profileChanged = true
  }
  for (const [index, s] of t.socd) {
    await expectOk(api.keychronAnalogSetSocd(profile, s.key1Row, s.key1Col, s.key2Row, s.key2Col, index, s.type), `SOCD pair ${index}`)
    profileChanged = true
  }
  if (profileChanged) await expectOk(api.keychronAnalogSaveProfile(profile), 'saving the profile')
  if (t.curve) await expectOk(api.keychronAnalogSetCurve(t.curve), 'the curve')
  if (t.gameControllerMode !== undefined) {
    await expectOk(api.keychronAnalogSetGameControllerMode(t.gameControllerMode), 'the game controller mode')
  }
  if (t.select) await expectOk(api.keychronAnalogSetProfile(profile), 'selecting the profile')
}

/** The keyboard file with the analog profiles just read, which
 *  useKeyboard's serialize leaves out. */
export function withAnalog(vil: VilFile, kc: KeychronState, analog: KeychronAnalogState | null): VilFile {
  if (!analog) return vil
  const data = serializeKeychronState({ ...kc, hasAnalog: true, analog })
  if (!data?.analog) return vil
  return { ...vil, keychron: { ...(vil.keychron ?? {}), analog: data.analog } }
}

export async function setKeychronAnalog(args: unknown, context: McpToolContext): Promise<unknown> {
  const { keyboard, writer, actions } = requireWriter(context)
  const { state } = keyboard
  const kc = requireKeychron(state)
  if (!kc.hasAnalog) throw new Error('this keyboard has no analog (Hall effect) matrix (see get_keychron_analog)')
  const analog = await readAnalog(state)
  if (!analog || analog.profileCount === 0) throw new Error('the keyboard did not answer the analog matrix query')
  const target = parseAnalog(asArgs(args), state, analog)
  const sections = analogSections(analog, target)
  const readNow = async () => {
    const shown = context.keyboard()?.state
    return shown ? analogFingerprint(await readAnalog(shown), target.profile) : 'null'
  }
  return runApprovedWrite({
    context, writer, actions,
    uid: state.uid,
    request: { tool: 'set_keychron_analog', sections, backup: true },
    hasChanges: sections.length > 0,
    before: analogFingerprint(analog, target.profile),
    readBefore: readNow,
    needsUnlock: () => false,
    serializeBackup: async () => {
      const shown = context.keyboard()?.state ?? state
      return withAnalog(actions.serialize(), shown.keychron ?? kc, await readAnalog(shown))
    },
    write: async () => {
      try {
        await writeAnalog(target, state.rows)
      } finally {
        tellEditors('analog')
      }
    },
    summary: {
      profile: target.profile,
      changes: sections.reduce((n, s) => n + s.changes.length, 0),
      sections: sections.map((s) => s.title),
    },
  })
}
