// SPDX-License-Identifier: GPL-2.0-or-later
// Sanity checks on a firmware .bin before the Keychron STM32 DFU flasher
// reboots the keyboard and writes it to 0x08000000.

/** Where an STM32 application image is linked (dfu-util --dfuse-address). */
export const STM32_FLASH_BASE = 0x0800_0000
const MIN_IMAGE_LEN = 1024
const MAX_IMAGE_LEN = 2 * 1024 * 1024

export type FirmwareCheck =
  | { ok: false; error: string }
  | { ok: true; matchesDevice: boolean | null }

function u32(bytes: Uint8Array, at: number): number {
  return (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0
}

/** Whether a 16-bit LE VID followed by the PID (a USB device descriptor's
 *  idVendor / idProduct) appears in the image. */
function hasUsbIds(bytes: Uint8Array, vid: number, pid: number): boolean {
  const v0 = vid & 0xff
  const v1 = (vid >> 8) & 0xff
  const p0 = pid & 0xff
  const p1 = (pid >> 8) & 0xff
  for (let i = 0; i + 3 < bytes.length; i++) {
    if (bytes[i] === v0 && bytes[i + 1] === v1 && bytes[i + 2] === p0 && bytes[i + 3] === p1) return true
  }
  return false
}

/**
 * Checks that `bytes` looks like a Cortex-M application image linked at
 * 0x08000000: the vector table's initial stack pointer is in SRAM (or CCM)
 * and its reset handler is a Thumb address inside the image. With `device`,
 * also reports whether the image carries the keyboard's USB VID:PID
 * (null when no device is given).
 */
export function checkStm32Firmware(
  bytes: Uint8Array,
  device?: { vendorId: number; productId: number } | null,
): FirmwareCheck {
  if (bytes.length < MIN_IMAGE_LEN) return { ok: false, error: 'The file is too small to be keyboard firmware.' }
  if (bytes.length > MAX_IMAGE_LEN) return { ok: false, error: 'The file is too large for the keyboard.' }
  const sp = u32(bytes, 0)
  const reset = u32(bytes, 4)
  const spOk = (sp >= 0x2000_0000 && sp <= 0x2010_0000) || (sp >= 0x1000_0000 && sp <= 0x1001_0000)
  const resetOk = (reset & 1) === 1 && reset > STM32_FLASH_BASE && reset < STM32_FLASH_BASE + bytes.length
  if (!spOk || !resetOk) {
    return {
      ok: false,
      error:
        'This is not an STM32 firmware image for address 0x08000000 (its vector table does not match). ' +
        'Use the .bin built for this keyboard.',
    }
  }
  if (!device) return { ok: true, matchesDevice: null }
  return { ok: true, matchesDevice: hasUsbIds(bytes, device.vendorId, device.productId) }
}
