// SPDX-License-Identifier: GPL-2.0-or-later
// Values the Keychron analog matrix firmware refuses
// (keyboards/keychron/common/analog_matrix).

/** profile_set_traval: act_pt above 39 (3.9 mm) is refused. */
export const MAX_ACTUATION = 39

/** The firmware refuses longer profile names (profile_set_name). */
export const PROFILE_NAME_MAX_BYTES = 28

/** UTF-8 bytes of `text`, cut to `max` bytes on a character boundary. */
export function truncateUtf8(text: string, max: number): Uint8Array {
  const out: number[] = []
  const enc = new TextEncoder()
  for (const ch of text) {
    const b = enc.encode(ch)
    if (out.length + b.length > max) break
    out.push(...b)
  }
  return new Uint8Array(out)
}

/** 4 points (x, y flattened), x non-decreasing, values 0-255. */
export function isCurveOrdered(curvePoints: readonly number[]): boolean {
  if (curvePoints.length !== 8) return false
  if (curvePoints.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) return false
  return curvePoints[0] <= curvePoints[2] && curvePoints[2] <= curvePoints[4] && curvePoints[4] <= curvePoints[6]
}
