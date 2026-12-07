// SPDX-License-Identifier: GPL-2.0-or-later
// Keychron Mixed RGB effect lists store raw QMK rgb_matrix effect numbers
// (keyboards/keychron/common/rgb/mixed_rgb.c), which count only the effects
// compiled into the board, in QMK order — not VialRGB IDs.

import { VIALRGB_EFFECTS } from './constants/lighting'

/** VialRGB IDs in the order QMK numbers its effects
 *  (quantum/rgb_matrix/animations/rgb_matrix_effects.inc, matched through
 *  quantum/vialrgb_effects.inc). QMK effects without a VialRGB ID (flower
 *  blooming, pixel flow, starlight, riverflow) are not enabled on Keychron
 *  boards. Keychron's own effects come after these and are not valid in a
 *  mixed effect list. */
const QMK_EFFECT_ORDER_VIALRGB = [
  2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28,
  43, 44, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 1,
]

/** VialRGB ID per QMK effect number for a board: result[qmk] = VialRGB ID
 *  (result[0] = 0, off). `supported` is the board's VialRGB effect list. */
export function mixedRgbEffectIds(supported: readonly number[]): number[] {
  const set = new Set(supported)
  return [0, ...QMK_EFFECT_ORDER_VIALRGB.filter((id) => set.has(id))]
}

/** The effects a mixed effect slot can take: QMK number, VialRGB ID, name. */
export function mixedRgbEffectOptions(
  supported: readonly number[],
): { qmk: number; vialrgb: number; name: string }[] {
  return mixedRgbEffectIds(supported).map((vialrgb, qmk) => ({
    qmk,
    vialrgb,
    name: qmk === 0 ? 'Disabled' : VIALRGB_EFFECTS.find((e) => e.index === vialrgb)?.name ?? `Effect ${vialrgb}`,
  }))
}

/** Name of a stored (QMK) mixed effect number on this board. */
export function mixedRgbEffectName(qmk: number, supported: readonly number[]): string {
  return mixedRgbEffectOptions(supported)[qmk]?.name ?? `QMK effect ${qmk}`
}

/** The VialRGB ID of a stored (QMK) mixed effect number, or null. */
export function mixedQmkToVialRgb(qmk: number, supported: readonly number[]): number | null {
  return mixedRgbEffectIds(supported)[qmk] ?? null
}

/** The stored (QMK) number of a VialRGB effect on this board, or null when
 *  the board has no such effect. */
export function mixedVialRgbToQmk(vialrgb: number, supported: readonly number[]): number | null {
  const qmk = mixedRgbEffectIds(supported).indexOf(vialrgb)
  return qmk < 0 ? null : qmk
}
