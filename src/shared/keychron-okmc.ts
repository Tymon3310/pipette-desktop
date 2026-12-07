// SPDX-License-Identifier: GPL-2.0-or-later
// Keychron DKS (OKMC) slot encoding, as the firmware stores it
// (keyboards/keychron/common/analog_matrix/analog_matrix_type.h):
//
//   okmc_config_t (19 bytes)
//     travel   3 bytes: shallow_act:6 shallow_deact:6 deep_act:6 deep_deact:6
//     keycode  4 x uint16 LE
//     action   4 x okmc_action_t (2 bytes each):
//              byte0 = shallow_act:4 | shallow_deact:4 << 4
//              byte1 = deep_act:4    | deep_deact:4    << 4
//
// The editor keeps the actions as 16 nibbles ("events"): for keycode k,
// events[2k] shallow press, events[2k+1] shallow release, events[8+2k] deep
// press, events[8+2k+1] deep release.

import type { OKMCSlotConfig } from './types/keychron'

export const OKMC_SLOT_SIZE = 19

/** okmc_action_t bytes (8) -> the editor's 16 event nibbles. */
export function unpackOkmcActions(bytes: ArrayLike<number>): number[] {
  const events = new Array<number>(16).fill(0)
  for (let k = 0; k < 4; k++) {
    const b0 = bytes[k * 2] ?? 0
    const b1 = bytes[k * 2 + 1] ?? 0
    events[k * 2] = b0 & 0x0f
    events[k * 2 + 1] = (b0 >> 4) & 0x0f
    events[8 + k * 2] = b1 & 0x0f
    events[8 + k * 2 + 1] = (b1 >> 4) & 0x0f
  }
  return events
}

/** The editor's 16 event nibbles -> okmc_action_t bytes (8). */
export function packOkmcActions(events: readonly number[]): number[] {
  const bytes: number[] = []
  for (let k = 0; k < 4; k++) {
    const sa = (events[k * 2] ?? 0) & 0x0f
    const sd = (events[k * 2 + 1] ?? 0) & 0x0f
    const da = (events[8 + k * 2] ?? 0) & 0x0f
    const dd = (events[8 + k * 2 + 1] ?? 0) & 0x0f
    bytes.push(sa | (sd << 4), da | (dd << 4))
  }
  return bytes
}

/** Parse one 19-byte okmc_config_t. */
export function parseOkmcSlot(d: ArrayLike<number>, base = 0): OKMCSlotConfig {
  const t0 = d[base]
  const t1 = d[base + 1]
  const t2 = d[base + 2]
  const keycodes: number[] = []
  for (let j = 0; j < 4; j++) keycodes.push(d[base + 3 + j * 2] | (d[base + 4 + j * 2] << 8))
  const actions: number[] = []
  for (let j = 0; j < 8; j++) actions.push(d[base + 11 + j])
  return {
    shallowAct: t0 & 0x3f,
    shallowDeact: ((t0 >> 6) & 0x03) | ((t1 & 0x0f) << 2),
    deepAct: ((t1 >> 4) & 0x0f) | ((t2 & 0x03) << 4),
    deepDeact: (t2 >> 2) & 0x3f,
    keycodes,
    events: unpackOkmcActions(actions),
  }
}

/** vial-gui's .vil shape of a slot's actions: one dict per keycode. */
export interface OkmcFileAction {
  shallow_act: number
  shallow_deact: number
  deep_act: number
  deep_deact: number
}

export function okmcActionsToFile(events: readonly number[]): OkmcFileAction[] {
  return [0, 1, 2, 3].map((k) => ({
    shallow_act: events[k * 2] ?? 0,
    shallow_deact: events[k * 2 + 1] ?? 0,
    deep_act: events[8 + k * 2] ?? 0,
    deep_deact: events[8 + k * 2 + 1] ?? 0,
  }))
}

/** A file's slot actions -> event nibbles. Accepts vial-gui's dicts, 16
 *  event nibbles, or 8 packed okmc_action_t bytes. */
export function okmcActionsFromFile(raw: unknown): number[] {
  if (!Array.isArray(raw)) return new Array<number>(16).fill(0)
  if (raw.length > 0 && raw.every((a) => a !== null && typeof a === 'object' && !Array.isArray(a))) {
    const events = new Array<number>(16).fill(0)
    raw.slice(0, 4).forEach((a: Record<string, unknown>, k) => {
      const n = (key: string) => (typeof a[key] === 'number' ? (a[key] as number) & 0x0f : 0)
      events[k * 2] = n('shallow_act')
      events[k * 2 + 1] = n('shallow_deact')
      events[8 + k * 2] = n('deep_act')
      events[8 + k * 2 + 1] = n('deep_deact')
    })
    return events
  }
  const nums = raw.map((v) => (typeof v === 'number' ? v : 0))
  if (nums.length === 16) return nums.map((v) => v & 0x0f)
  return unpackOkmcActions(nums.slice(0, 8))
}
