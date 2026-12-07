// SPDX-License-Identifier: GPL-2.0-or-later
// What restoring a snapshot or a backup changes on the keyboard whose
// keymap Pipette is showing:
// the approval request of restore_snapshot. It covers what applyVilFile
// (useKeyboardPersistence.ts) writes: keymap, encoders, macros, layout
// options, the dynamic entries, the QMK settings the keyboard supports, the
// layer names (a name the file lacks becomes empty), and on a Keychron
// keyboard the Keychron settings, RGB and analog profiles the file holds
// (restoreKeychronSettings, keychron-serialize.ts).

import { serialize } from '../../shared/keycodes/keycodes'
import { withSerializeProtocol } from '../../shared/keycodes/with-protocol'
import type { VilFile } from '../../shared/types/protocol'
import type { McpApprovalRequest, McpKeyChange, McpSectionTitle, McpValueChange } from './approval-store'

/** The fields applyVilFile writes, as one comparable string. */
export function deviceFingerprint(vil: VilFile): string {
  const { keymap, encoderLayout, macros, layoutOptions, tapDance, combo, keyOverride, altRepeatKey, qmkSettings, layerNames, keychron } = vil
  return JSON.stringify({ keymap, encoderLayout, macros, layoutOptions, tapDance, combo, keyOverride, altRepeatKey, qmkSettings, layerNames, keychron })
}

function ids(record: Record<string, number>, protocol: number | undefined): Map<string, string> {
  return withSerializeProtocol(protocol, () => new Map(Object.entries(record).map(([key, code]) => [key, serialize(code)])))
}

function idChanges(current: Record<string, number>, target: Record<string, number>, currentProtocol?: number, targetProtocol?: number): McpValueChange[] {
  const now = ids(current, currentProtocol)
  const then = ids(target, targetProtocol)
  return [...then].flatMap(([label, after]) => {
    const before = now.get(label)
    return before === undefined || before === after ? [] : [{ label, before, after }]
  })
}

function keyChanges(current: VilFile, target: VilFile): McpKeyChange[] {
  return idChanges(current.keymap, target.keymap, current.vialProtocol, target.vialProtocol).map(({ label, before, after }) => {
    const [layer, row, col] = label.split(',').map(Number)
    return { layer, row, col, before, after }
  })
}

/** Over the current layer count, as applyVilFile writes them. */
function layerNameChanges(current: VilFile, target: VilFile): McpValueChange[] {
  return (current.layerNames ?? []).flatMap((name, i) => {
    const after = target.layerNames?.[i] ?? ''
    return name === after ? [] : [{ label: String(i), before: name, after }]
  })
}

function json(value: unknown): string {
  return value === undefined ? '' : JSON.stringify(value)
}

function listChanges(current: readonly unknown[], target: readonly unknown[]): McpValueChange[] {
  const changes: McpValueChange[] = []
  for (let i = 0; i < Math.max(current.length, target.length); i++) {
    const before = json(current[i])
    const after = json(target[i])
    if (i < target.length && before !== after) changes.push({ label: String(i), before, after })
  }
  return changes
}

function macroChanges(current: VilFile, target: VilFile): McpValueChange[] {
  if (current.macroJson && target.macroJson) return listChanges(current.macroJson, target.macroJson)
  if (target.macros.length === 0 || json(current.macros) === json(target.macros)) return []
  return [{ label: '*', before: json(current.macros), after: json(target.macros) }]
}

function qmkChanges(current: VilFile, target: VilFile, supported: ReadonlySet<number>): McpValueChange[] {
  return Object.entries(target.qmkSettings).flatMap(([qsid, value]) => {
    if (!supported.has(Number(qsid))) return []
    const before = (current.qmkSettings[qsid] ?? []).join(',')
    const after = value.join(',')
    return before === after ? [] : [{ label: qsid, before, after }]
  })
}

/** The leaves of a Keychron block by path (`rgb.per_key_colors.3`); a list
 *  of numbers (a color, the curve) is one leaf. */
function keychronLeaves(value: unknown, path: string, out: Map<string, string>): Map<string, string> {
  if (Array.isArray(value) && value.every((v) => typeof v !== 'object' || v === null)) {
    out.set(path, value.join(','))
  } else if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) keychronLeaves(child, path ? `${path}.${key}` : key, out)
  } else if (value !== undefined) {
    out.set(path, String(value))
  }
  return out
}

/** The Keychron values the file holds that differ from the keyboard's. The
 *  keyboard's side is empty for what it was not read for (its analog
 *  profiles unless the caller read them). */
function keychronChanges(current: VilFile, target: VilFile): McpValueChange[] {
  if (!current.keychron || !target.keychron) return []
  const now = keychronLeaves(current.keychron, '', new Map())
  const then = keychronLeaves(target.keychron, '', new Map())
  return [...then].flatMap(([label, after]) => {
    const before = now.get(label) ?? ''
    return before === after ? [] : [{ label, before, after }]
  })
}

/** The approval request for writing `target` over `current`. */
export function buildRestoreRequest(current: VilFile, target: VilFile, supportedQsids: ReadonlySet<number>): McpApprovalRequest {
  const groups: [McpSectionTitle, McpValueChange[]][] = [
    ['layerNames', layerNameChanges(current, target)],
    ['encoders', idChanges(current.encoderLayout, target.encoderLayout, current.vialProtocol, target.vialProtocol)],
    ['tapDance', listChanges(current.tapDance, target.tapDance)],
    ['combo', listChanges(current.combo, target.combo)],
    ['keyOverride', listChanges(current.keyOverride, target.keyOverride)],
    ['altRepeatKey', listChanges(current.altRepeatKey, target.altRepeatKey)],
    ['macros', macroChanges(current, target)],
    ['qmkSettings', qmkChanges(current, target, supportedQsids)],
    ['layoutOptions', current.layoutOptions === target.layoutOptions ? [] : [{ label: '', before: String(current.layoutOptions), after: String(target.layoutOptions) }]],
    ['keychron', keychronChanges(current, target)],
  ]
  return {
    tool: 'restore_snapshot',
    keys: keyChanges(current, target),
    sections: groups.filter(([, changes]) => changes.length > 0).map(([title, changes]) => ({ title, changes })),
    backup: true,
  }
}

export function requestHasChanges(request: McpApprovalRequest): boolean {
  return (request.keys?.length ?? 0) > 0 || (request.sections ?? []).some((s) => s.changes.length > 0)
}
