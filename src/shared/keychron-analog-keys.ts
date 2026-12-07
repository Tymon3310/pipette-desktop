// SPDX-License-Identifier: GPL-2.0-or-later
// Which layout keys the Keychron analog (Hall effect) features act on, and
// the DKS slot allocation, following the Keychron Launcher (December 2026
// build):
// - a layout key marked `stick: 1` (five-way stick) is not an analog key: it
//   gets no travel / rapid trigger, is not selectable for them, is not
//   calibrated and is skipped by profile import. Its `subkey` positions (up,
//   right, down, left) are its direction switches and are skipped the same
//   way.
// - the definition's top-level `skipCalibrationKeys: [[row, col], ...]` keys
//   never report calibrated.
// - calibration is complete when every real layout key (row/col, not an
//   encoder, not a decal, not stick, not skipped) reports calibrated.
// - adding DKS to a key reuses the slot the key already has, else the first
//   free slot; with no free slot the write is refused ("space full").

import { AKM_DKS } from './constants/keychron'
import type { KleKey } from './kle/types'
import type { AnalogKeyConfig } from './types/keychron'

/** "row,col" as the analog editor and profile key configs use it. */
export function posKey(row: number, col: number): string {
  return `${row},${col}`
}

function isPos(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0)
  )
}

/** A key with a matrix position: not an encoder and not a decal. */
function isMatrixKey(key: KleKey): boolean {
  return !key.decal && key.encoderIdx < 0 && key.row >= 0 && key.col >= 0
}

/** Matrix positions of five-way stick keys and their direction subkeys. */
export function stickPositions(keys: readonly KleKey[]): Set<string> {
  const out = new Set<string>()
  for (const key of keys) {
    if (!key.stick || !isMatrixKey(key)) continue
    out.add(posKey(key.row, key.col))
    for (const sub of key.subkey ?? []) out.add(posKey(sub[0], sub[1]))
  }
  return out
}

/** The definition's `skipCalibrationKeys`, ignoring malformed entries. */
export function skipCalibrationPositions(definition: unknown): Set<string> {
  const out = new Set<string>()
  const raw = (definition as { skipCalibrationKeys?: unknown } | null | undefined)?.skipCalibrationKeys
  if (!Array.isArray(raw)) return out
  for (const entry of raw) {
    if (isPos(entry)) out.add(posKey(entry[0], entry[1]))
  }
  return out
}

/** Positions of the layout keys travel / rapid trigger / DKS apply to:
 *  matrix keys that are not five-way stick positions. */
export function analogKeyPositions(keys: readonly KleKey[]): string[] {
  const stick = stickPositions(keys)
  const out = new Set<string>()
  for (const key of keys) {
    if (!isMatrixKey(key)) continue
    const pos = posKey(key.row, key.col)
    if (!stick.has(pos)) out.add(pos)
  }
  return [...out]
}

/** Positions that must report calibrated before a calibration run counts
 *  as complete. `keys` should be the visible keys (selected layout options). */
export function calibrationPositions(keys: readonly KleKey[], skip: ReadonlySet<string>): string[] {
  return analogKeyPositions(keys).filter((pos) => !skip.has(pos))
}

/** Whether a key reports calibrated in the AMC_GET_CALIBRATE_STATE row
 *  bitmaps (24 bits per row, bit = column). */
export function isKeyCalibrated(calibratedRows: readonly number[], row: number, col: number): boolean {
  return (((calibratedRows[row] ?? 0) >>> col) & 1) === 1
}

/** Whether every required position reports calibrated. An empty list never
 *  counts as complete (nothing to judge by). */
export function allKeysCalibrated(required: readonly string[], calibratedRows: readonly number[]): boolean {
  if (required.length === 0) return false
  return required.every((pos) => {
    const [r, c] = pos.split(',').map(Number)
    return isKeyCalibrated(calibratedRows, r, c)
  })
}

/** Which key uses each DKS slot (null = free), from a profile's key configs.
 *  The profile stores the advance mode as AKM_DKS / AKM_GAMEPAD / AKM_TOGGLE
 *  (3/4/5), not as the ADV_MODE_* request codes. */
export function dksSlotOwners(
  keyConfigs: ReadonlyMap<string, Pick<AnalogKeyConfig, 'advMode' | 'advModeData'>>,
  okmcCount: number,
): (string | null)[] {
  const owners: (string | null)[] = new Array(okmcCount).fill(null)
  for (const [pos, cfg] of keyConfigs) {
    if (cfg.advMode !== AKM_DKS) continue
    const slot = cfg.advModeData
    if (slot >= 0 && slot < okmcCount && owners[slot] === null) owners[slot] = pos
  }
  return owners
}

/** The DKS slot each target key is written to: the slot it already uses,
 *  else the first free one. Null when a key is left without a slot (the
 *  Launcher's "Space full. Delete existing command to set a new one."). */
export function allocateDksSlots(
  targets: readonly string[],
  keyConfigs: ReadonlyMap<string, Pick<AnalogKeyConfig, 'advMode' | 'advModeData'>>,
  okmcCount: number,
): Map<string, number> | null {
  const owners = dksSlotOwners(keyConfigs, okmcCount)
  const used = owners.map((o) => o !== null)
  const result = new Map<string, number>()
  for (const pos of targets) {
    if (result.has(pos)) continue
    let slot = owners.indexOf(pos)
    if (slot < 0) slot = used.indexOf(false)
    if (slot < 0) return null
    used[slot] = true
    result.set(pos, slot)
  }
  return result
}

/** AMC_SET_TRAVEL row bitmaps (bit = column) for the given positions. */
export function travelRowMask(positions: Iterable<string>, rows: number): number[] {
  const mask = new Array<number>(rows).fill(0)
  for (const pos of positions) {
    const [r, c] = pos.split(',').map(Number)
    if (r >= 0 && r < rows) mask[r] |= 1 << c
  }
  return mask
}
