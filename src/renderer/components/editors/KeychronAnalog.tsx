// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, useCallback, useEffect, useRef, useLayoutEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  KeychronAnalogState,
  AnalogKeyConfig,
  SOCDPair,
  OKMCSlotConfig,
} from '../../../shared/types/keychron'
import { KeyboardWidget } from '../keyboard/KeyboardWidget'
import { KEY_UNIT, KEY_SPACING, KEYBOARD_PADDING } from '../keyboard/constants'
import { keyCorners } from '../keyboard/key-geometry'
import type { KleKey } from '../../../shared/kle/types'
import {
  AKM_MODE_NAMES,
  AKM_REGULAR,
  AKM_RAPID,
  GC_MASK_XINPUT,
  GC_MASK_TYPING,
  CALIB_OFF,
  CALIB_ZERO_TRAVEL_MANUAL,
  CALIB_FULL_TRAVEL_MANUAL,
  CALIB_SAVE_AND_EXIT,
  AKM_DKS,
  AKM_GLOBAL,
  OKMC_ACTION_NAMES,
  OKMC_ACTION_NONE,
  SOCD_TYPE_NAMES,
  SOCD_TYPE_TOOLTIPS,
} from '../../../shared/constants/keychron'
import { codeToLabel } from '../../../shared/keycodes/keycodes'
import { Tooltip } from '../ui/Tooltip'
import { BTN_SECONDARY } from '../../constants/ui-tokens'
import { filterVisibleKeys, repositionLayoutKeys } from '../../../shared/kle/filter-keys'
import { packOkmcActions } from '../../../shared/keychron-okmc'
import { isCurveOrdered, MAX_ACTUATION, PROFILE_NAME_MAX_BYTES } from '../../../shared/keychron-analog-limits'
import {
  allKeysCalibrated,
  allocateDksSlots,
  analogKeyPositions,
  calibrationPositions,
  dksSlotOwners,
  isKeyCalibrated,
  posKey,
  stickPositions,
  travelRowMask,
} from '../../../shared/keychron-analog-keys'

/** How long a run whose required keys all report calibrated is left for
 *  the firmware to finish by itself before the editor saves and exits
 *  (the Launcher waits 4 s; the firmware's own exit delay is 3 s). */
const CALIB_COMPLETE_GRACE_MS = 4000

interface Props {
  analog: KeychronAnalogState
  keys: KleKey[]
  rows: number
  cols: number
  keymap: Map<string, number>
  defaultLayer?: number
  /** Selected layout options (layout index -> option) */
  layoutOptions?: Map<number, number>
  /** "row,col" of the definition's skipCalibrationKeys */
  skipCalibrationKeys?: ReadonlySet<string>
  /** Called with the analog state the editor re-read (profile reset) */
  onAnalogReloaded?: (analog: KeychronAnalogState) => void
}


const NO_LAYOUT_OPTIONS = new Map<number, number>()
const NO_SKIP_KEYS: ReadonlySet<string> = new Set()

type AnalogTab = 'actuation' | 'socd' | 'gamepad' | 'calibration' | 'dks'

export function KeychronAnalog({
  analog,
  keys,
  rows,
  cols,
  keymap,
  defaultLayer: defaultLayerProp,
  layoutOptions = NO_LAYOUT_OPTIONS,
  skipCalibrationKeys = NO_SKIP_KEYS,
  onAnalogReloaded,
}: Props) {
  const { t } = useTranslation()
  const api = window.vialAPI

  const defaultLayer = defaultLayerProp !== undefined && defaultLayerProp >= 0 ? defaultLayerProp : 0

  // Profile state
  const [currentProfile, setCurrentProfile] = useState(analog.currentProfile)
  const [profileNames, setProfileNames] = useState<string[]>(
    analog.profiles.map((p) => p.name || `Profile ${analog.profiles.indexOf(p) + 1}`),
  )
  const [editingName, setEditingName] = useState(false)
  const [nameInput, setNameInput] = useState('')

  // Tab state
  const [activeTab, setActiveTab] = useState<AnalogTab>('actuation')

  // Global actuation settings
  const [globalActPt, setGlobalActPt] = useState(20) // 0.1mm units → 2.0mm
  const [globalSens, setGlobalSens] = useState(3)
  const [globalRlsSens, setGlobalRlsSens] = useState(3)
  const [globalMode, setGlobalMode] = useState(AKM_REGULAR)

  // Per-key selection
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())

  // Keys of the selected layout options; five-way stick positions get no
  // travel, rapid trigger, DKS or calibration (Keychron Launcher rule).
  const visibleKeys = useMemo(
    () => filterVisibleKeys(repositionLayoutKeys(keys, layoutOptions), layoutOptions),
    [keys, layoutOptions],
  )
  const stickKeys = useMemo(() => stickPositions(keys), [keys])
  const analogPositions = useMemo(() => analogKeyPositions(visibleKeys), [visibleKeys])
  const calibPositions = useMemo(
    () => calibrationPositions(visibleKeys, skipCalibrationKeys),
    [visibleKeys, skipCalibrationKeys],
  )

  // SOCD state
  const [socdPairsState, setSocdPairsState] = useState<SOCDPair[]>(
    analog.profiles[currentProfile]?.socdPairs ?? [],
  )

  // DKS (OKMC) state
  const [dksError, setDksError] = useState<string | null>(null)
  // Key settings written since the profile was read ("row,col" -> the
  // fields written), so slot allocation and Key Info see them without a
  // reload.
  const [keyOverrides, setKeyOverrides] = useState<Map<string, Partial<AnalogKeyConfig>>>(new Map())
  const overrideKeys = useCallback((positions: Iterable<string>, fields: Partial<AnalogKeyConfig>) => {
    setKeyOverrides((prev) => {
      const next = new Map(prev)
      for (const pos of positions) next.set(pos, { ...next.get(pos), ...fields })
      return next
    })
  }, [])
  const [activeDksSlot, setActiveDksSlot] = useState(0)
  const [dksConfigsState, setDksConfigsState] = useState<OKMCSlotConfig[]>(
    analog.profiles[currentProfile]?.okmcConfigs ?? [],
  )

  const [gcMode, setGcMode] = useState(analog.gameControllerMode)
  const [curve, setCurve] = useState<number[]>(
    analog.curve && analog.curve.length === 8 ? analog.curve : [0, 0, 85, 85, 170, 170, 255, 255],
  )

  // Calibration
  const [calibrating, setCalibrating] = useState(false)
  const [calibPhase, setCalibPhase] = useState<'idle' | 'zero' | 'full'>('idle')
  const calibIntervalRef = useRef<number | null>(null)
  const [calibratedRows, setCalibratedRows] = useState<number[]>([])
  const [calibComplete, setCalibComplete] = useState(false)
  const calibFinishTimerRef = useRef<number | null>(null)

  // SOCD key-pick mode: { pairIndex, whichKey: 1|2 } or null
  const [socdPickMode, setSocdPickMode] = useState<{ pairIdx: number; whichKey: 1 | 2 } | null>(
    null,
  )

  // Build keycodes map for the keyboard widget (default layer labels)
  const widgetKeycodes = useMemo(() => {
    const map = new Map<string, string>()
    for (const k of keys) {
      if (k.row !== undefined && k.col !== undefined) {
        const code = keymap.get(`${defaultLayer},${k.row},${k.col}`) ?? 0
        map.set(`${k.row},${k.col}`, codeToLabel(code))
      }
    }
    return map
  }, [keys, keymap, defaultLayer])

  // Dynamic keyboard widget scaling
  const [kbContainerEl, setKbContainerEl] = useState<HTMLDivElement | null>(null)
  const [kbScale, setKbScale] = useState(1)

  // Realtime travel (for calibration display)
  const [realtimeTravel, setRealtimeTravel] = useState<{
    travelMm: number
    value: number
    zero: number
    full: number
  } | null>(null)
  const [selectedCalibKey, setSelectedCalibKey] = useState<{ row: number; col: number } | null>(
    null,
  )

  // Load profile data when profile changes
  useEffect(() => {
    const profile = analog.profiles[currentProfile]
    if (!profile) return

    // Load global config from the first key or just use defaults
    const globalKey = profile.keyConfigs.get('0,0')
    if (globalKey) {
      setGlobalActPt(globalKey.actuationPoint)
      setGlobalSens(globalKey.sensitivity)
      setGlobalRlsSens(globalKey.releaseSensitivity)
      setGlobalMode(globalKey.mode)
    }

    setSocdPairsState(profile.socdPairs)
    setDksConfigsState(profile.okmcConfigs)
    setKeyOverrides(new Map())
    setDksError(null)
  }, [currentProfile, analog.profiles])

  // A new analog state (reopened editor, reload, MCP write): take its
  // active profile, names, curve and game controller mode.
  useEffect(() => {
    setCurrentProfile(analog.currentProfile)
    setProfileNames(analog.profiles.map((p, i) => p.name || `Profile ${i + 1}`))
    setGcMode(analog.gameControllerMode)
    if (analog.curve && analog.curve.length === 8) setCurve(analog.curve)
  }, [analog])

  // The current profile's key configs with the writes made since it was read
  const advKeyConfigs = useMemo(() => {
    const merged = new Map<string, AnalogKeyConfig>(analog.profiles[currentProfile]?.keyConfigs ?? [])
    for (const [pos, fields] of keyOverrides) {
      const base = merged.get(pos) ?? {
        mode: AKM_GLOBAL, actuationPoint: 0, sensitivity: 0, releaseSensitivity: 0, advMode: 0, advModeData: 0,
      }
      merged.set(pos, { ...base, ...fields })
    }
    return merged
  }, [analog.profiles, currentProfile, keyOverrides])
  const dksOwners = useMemo(
    () => dksSlotOwners(advKeyConfigs, analog.okmcCount),
    [advKeyConfigs, analog.okmcCount],
  )

  // Measure keyboard widget container and compute scale
  useLayoutEffect(() => {
    if (!kbContainerEl) return

    const updateScale = () => {
      const containerWidth = kbContainerEl.clientWidth - 40
      if (containerWidth <= 0 || keys.length === 0) return

      let minX = Infinity
      let maxX = -Infinity
      for (const key of keys) {
        for (const [cx] of keyCorners(key, KEY_UNIT, KEY_SPACING)) {
          if (cx < minX) minX = cx
          if (cx > maxX) maxX = cx
        }
      }
      const keysWidth = maxX - minX
      const naturalWidth = keysWidth + KEYBOARD_PADDING * 2
      if (naturalWidth > containerWidth && keysWidth > 0) {
        const targetScale = Math.min(1, (containerWidth - KEYBOARD_PADDING * 2) / keysWidth)
        setKbScale(Math.max(0.2, targetScale))
      } else {
        setKbScale(1)
      }
    }

    updateScale()
    const observer = new ResizeObserver(updateScale)
    observer.observe(kbContainerEl)
    return () => observer.disconnect()
  }, [kbContainerEl, keys])

  // Debounced save
  const saveTimerRef = useRef<number | null>(null)
  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
    }
    saveTimerRef.current = window.setTimeout(async () => {
      await api.keychronAnalogSaveProfile(currentProfile)
    }, 1000)
  }, [api, currentProfile])

  // Profile selection
  const handleSelectProfile = useCallback(
    async (index: number) => {
      const ok = await api.keychronAnalogSetProfile(index)
      if (ok) {
        setCurrentProfile(index)
        setSelectedKeys(new Set())
      }
    },
    [api],
  )

  // Rename profile
  const handleStartRename = useCallback(() => {
    setNameInput(profileNames[currentProfile] ?? '')
    setEditingName(true)
  }, [profileNames, currentProfile])

  const handleFinishRename = useCallback(async () => {
    const trimmed = nameInput.trim()
    if (trimmed) {
      const ok = await api.keychronAnalogSetProfileName(currentProfile, trimmed)
      if (ok) {
        setProfileNames((prev) => {
          const next = [...prev]
          next[currentProfile] = trimmed
          return next
        })
        // The name only reaches EEPROM with the profile
        scheduleSave()
      }
    }
    setEditingName(false)
  }, [api, currentProfile, nameInput, scheduleSave])

  // Reset profile
  const handleReset = useCallback(async () => {
    const ok = await api.keychronAnalogResetProfile(currentProfile)
    if (ok) {
      // Reload the analog state, so the editor shows the reset values
      try {
        const reloaded = await api.keychronAnalogReload(rows, cols)
        if (reloaded) onAnalogReloaded?.(reloaded as KeychronAnalogState)
      } catch {
        // ignore
      }
    }
  }, [api, currentProfile, rows, cols, onAnalogReloaded])

  // A travel write. Global mode sends 0s: the keys then take the profile's
  // global values (update_key_config).
  const writeTravel = useCallback(
    (entire: boolean, rowMask?: number[]) => {
      const values: [number, number, number, number] =
        globalMode === AKM_GLOBAL ? [AKM_GLOBAL, 0, 0, 0] : [globalMode, globalActPt, globalSens, globalRlsSens]
      return entire
        ? api.keychronAnalogSetTravel(currentProfile, ...values, true)
        : api.keychronAnalogSetTravel(currentProfile, ...values, false, rowMask)
    },
    [api, currentProfile, globalMode, globalActPt, globalSens, globalRlsSens],
  )
  const travelFields = useCallback(
    (): Partial<AnalogKeyConfig> =>
      globalMode === AKM_GLOBAL
        ? { mode: AKM_GLOBAL, actuationPoint: 0, sensitivity: 0, releaseSensitivity: 0 }
        : { mode: globalMode, actuationPoint: globalActPt, sensitivity: globalSens, releaseSensitivity: globalRlsSens },
    [globalMode, globalActPt, globalSens, globalRlsSens],
  )

  // Apply to all keys: the profile-wide setting only reaches keys without
  // values of their own, so every key is written too (as the Launcher
  // does). The profile-wide write is skipped for the global mode (the
  // firmware refuses it) and when five-way stick keys must be left alone.
  const handleApplyGlobal = useCallback(async () => {
    let ok = true
    if (globalMode !== AKM_GLOBAL && stickKeys.size === 0) ok = await writeTravel(true)
    if (ok) ok = await writeTravel(false, travelRowMask(analogPositions, rows))
    if (ok) {
      overrideKeys(analogPositions, travelFields())
      scheduleSave()
    }
  }, [globalMode, stickKeys, writeTravel, analogPositions, rows, overrideKeys, travelFields, scheduleSave])

  // Apply to selected keys only. A DKS / gamepad / toggle key ignores its
  // basic mode, so choosing a travel for it clears its advance mode first.
  const handleApplySelected = useCallback(async () => {
    const targets = [...selectedKeys].filter((pos) => !stickKeys.has(pos))
    if (targets.length === 0) return
    const cleared: string[] = []
    for (const pos of targets) {
      if (!advKeyConfigs.get(pos)?.advMode) continue
      const [r, c] = pos.split(',').map(Number)
      if (await api.keychronAnalogSetAdvanceModeClear(currentProfile, r, c)) cleared.push(pos)
    }
    if (cleared.length > 0) overrideKeys(cleared, { advMode: 0, advModeData: 0 })
    const ok = await writeTravel(false, travelRowMask(targets, rows))
    if (ok) overrideKeys(targets, travelFields())
    if (ok || cleared.length > 0) scheduleSave()
  }, [
    api,
    currentProfile,
    selectedKeys,
    stickKeys,
    advKeyConfigs,
    writeTravel,
    travelFields,
    overrideKeys,
    rows,
    scheduleSave,
  ])

  // Key click for selection
  const handleKeyClick = useCallback(
    (key: KleKey, _maskClicked: boolean, event?: { ctrlKey: boolean; shiftKey: boolean }) => {
      const id = posKey(key.row, key.col)
      // Five-way stick positions take no analog settings
      if (stickKeys.has(id)) return
      setSelectedKeys((prev) => {
        if (event?.ctrlKey || event?.shiftKey) {
          // Toggle with modifier
          const next = new Set(prev)
          if (next.has(id)) {
            next.delete(id)
          } else {
            next.add(id)
          }
          return next
        }
        // Without modifier: select only this key
        return new Set([id])
      })
    },
    [stickKeys],
  )

  const handleSelectAll = useCallback(() => {
    setSelectedKeys(new Set(analogPositions))
  }, [analogPositions])

  const handleDeselectAll = useCallback(() => {
    setSelectedKeys(new Set())
  }, [])

  // SOCD handlers
  const handleSocdTypeChange = useCallback(
    async (index: number, newType: number) => {
      const pair = socdPairsState[index]
      if (!pair) return

      const ok = await api.keychronAnalogSetSocd(
        currentProfile,
        pair.key1Row,
        pair.key1Col,
        pair.key2Row,
        pair.key2Col,
        index,
        newType,
      )
      if (ok) {
        setSocdPairsState((prev) => {
          const next = [...prev]
          next[index] = { ...pair, type: newType }
          return next
        })
        scheduleSave()
      }
    },
    [api, currentProfile, socdPairsState, scheduleSave],
  )

  // SOCD key-pick: when in pick mode and a keyboard key is clicked
  const handleSocdKeyPick = useCallback(
    async (key: KleKey) => {
      if (!socdPickMode) return
      const { pairIdx, whichKey } = socdPickMode
      const pair = socdPairsState[pairIdx]
      if (!pair) return

      const newPair = { ...pair }
      if (whichKey === 1) {
        newPair.key1Row = key.row ?? 0
        newPair.key1Col = key.col ?? 0
      } else {
        newPair.key2Row = key.row ?? 0
        newPair.key2Col = key.col ?? 0
      }

      const ok = await api.keychronAnalogSetSocd(
        currentProfile,
        newPair.key1Row,
        newPair.key1Col,
        newPair.key2Row,
        newPair.key2Col,
        pairIdx,
        newPair.type,
      )
      if (ok) {
        setSocdPairsState((prev) => {
          const next = [...prev]
          next[pairIdx] = newPair
          return next
        })
        scheduleSave()
      }
      setSocdPickMode(null)
    },
    [socdPickMode, socdPairsState, api, currentProfile, scheduleSave],
  )

  // DKS handlers
  const handleDksConfigChange = useCallback((slot: number, newConfig: OKMCSlotConfig) => {
    setDksConfigsState((prev) => {
      const next = [...prev]
      next[slot] = newConfig
      return next
    })
  }, [])

  const handleApplyDksToSelected = useCallback(async () => {
    setDksError(null)
    const targets = [...selectedKeys].filter((pos) => !stickKeys.has(pos))
    if (targets.length === 0) return
    const cfg = dksConfigsState[activeDksSlot]
    if (!cfg) return

    // Each key keeps its own slot, else takes the first free one.
    const slots = allocateDksSlots(targets, advKeyConfigs, analog.okmcCount)
    if (!slots) {
      setDksError(
        t(
          'keychron.analog.dksSpaceFull',
          'Space full. Delete existing DKS to set a new one.',
        ),
      )
      return
    }

    const actions = packOkmcActions(cfg.events)

    let allOk = true
    const written = new Map<string, number>()
    for (const [pos, slot] of slots) {
      const [r, c] = pos.split(',').map(Number)
      const ok = await api.keychronAnalogSetAdvanceModeDks(
        currentProfile,
        r,
        c,
        slot,
        cfg.shallowAct,
        cfg.shallowDeact,
        cfg.deepAct,
        cfg.deepDeact,
        cfg.keycodes,
        actions,
      )
      if (ok) written.set(pos, slot)
      else allOk = false
    }

    if (written.size > 0) {
      setKeyOverrides((prev) => {
        const next = new Map(prev)
        for (const [pos, slot] of written) next.set(pos, { ...next.get(pos), advMode: AKM_DKS, advModeData: slot })
        return next
      })
      setDksConfigsState((prev) => {
        const next = [...prev]
        for (const slot of written.values()) next[slot] = { ...cfg, events: [...cfg.events], keycodes: [...cfg.keycodes] }
        return next
      })
    }
    if (allOk) {
      scheduleSave()
    }
  }, [
    selectedKeys,
    stickKeys,
    dksConfigsState,
    activeDksSlot,
    advKeyConfigs,
    analog.okmcCount,
    currentProfile,
    api,
    scheduleSave,
    t,
  ])

  // Game Controller mode
  const handleGcModeChange = useCallback(
    async (mode: number) => {
      const ok = await api.keychronAnalogSetGameControllerMode(mode)
      if (ok) {
        setGcMode(mode)
        scheduleSave()
      }
    },
    [api, scheduleSave],
  )

  const handleCurvePointChange = useCallback((index: number, value: number) => {
    setCurve((prev) => {
      const next = [...prev]
      next[index] = Math.max(0, Math.min(255, value))
      return next
    })
  }, [])

  const curveOrdered = isCurveOrdered(curve)
  const handleApplyCurve = useCallback(async () => {
    // The firmware validates the curve it already has, so an out-of-order
    // curve would lock every later curve write.
    if (!isCurveOrdered(curve)) return
    const ok = await api.keychronAnalogSetCurve(curve)
    if (ok) {
      scheduleSave()
    }
  }, [api, curve, scheduleSave])

  // Calibration
  const clearCalibFinishTimer = useCallback(() => {
    if (calibFinishTimerRef.current !== null) {
      window.clearTimeout(calibFinishTimerRef.current)
      calibFinishTimerRef.current = null
    }
  }, [])

  const handleStartCalibZero = useCallback(async () => {
    const ok = await api.keychronAnalogStartCalibration(CALIB_ZERO_TRAVEL_MANUAL)
    if (ok) {
      clearCalibFinishTimer()
      setCalibratedRows([])
      setCalibComplete(false)
      setCalibrating(true)
      setCalibPhase('zero')
    }
  }, [api, clearCalibFinishTimer])

  const stopCalibUi = useCallback(() => {
    clearCalibFinishTimer()
    setCalibrating(false)
    setCalibPhase('idle')
    setRealtimeTravel(null)
    if (calibIntervalRef.current) {
      window.clearInterval(calibIntervalRef.current)
      calibIntervalRef.current = null
    }
  }, [clearCalibFinishTimer])

  // Finish and Cancel both save and exit: the firmware keeps the previous
  // full-travel value of every key not pressed in this run.
  const handleFinishCalib = useCallback(async () => {
    await api.keychronAnalogStartCalibration(CALIB_SAVE_AND_EXIT)
    stopCalibUi()
  }, [api, stopCalibUi])

  const handleCancelCalib = handleFinishCalib

  useEffect(() => clearCalibFinishTimer, [clearCalibFinishTimer])

  // Closing the editor mid-run: leave calibration (saving what was
  // measured), or the keyboard stays in it.
  const calibratingRef = useRef(false)
  calibratingRef.current = calibrating
  useEffect(
    () => () => {
      if (calibratingRef.current) void api.keychronAnalogStartCalibration(CALIB_SAVE_AND_EXIT)
    },
    [api],
  )

  // Poll calibration state and realtime travel during calibration.
  useEffect(() => {
    if (calibrating) {
      calibIntervalRef.current = window.setInterval(async () => {
        const state = await api.keychronAnalogGetCalibrationState()
        if (state) {
          const bits = state.calibratedRows ?? []
          setCalibratedRows(bits)
          if (state.state === CALIB_ZERO_TRAVEL_MANUAL) {
            setCalibPhase('zero')
          } else if (state.state === CALIB_FULL_TRAVEL_MANUAL) {
            setCalibPhase('full')
            // Complete once every real key (not stick, not in
            // skipCalibrationKeys) reports calibrated. Keys that never
            // calibrate keep the firmware from finishing by itself, so
            // save and exit after a grace period.
            if (allKeysCalibrated(calibPositions, bits)) {
              setCalibComplete(true)
              if (calibFinishTimerRef.current === null) {
                calibFinishTimerRef.current = window.setTimeout(() => {
                  calibFinishTimerRef.current = null
                  void handleFinishCalib()
                }, CALIB_COMPLETE_GRACE_MS)
              }
            }
          } else if (state.state === CALIB_OFF) {
            if (allKeysCalibrated(calibPositions, bits)) setCalibComplete(true)
            stopCalibUi()
            return
          }
        }

        if (selectedCalibKey) {
          const travel = await api.keychronAnalogGetRealtimeTravel(
            selectedCalibKey.row,
            selectedCalibKey.col,
          )
          if (travel) {
            setRealtimeTravel({
              travelMm: travel.travelMm,
              value: travel.value,
              zero: travel.zero,
              full: travel.full,
            })
          }
        }
      }, 100)

      return () => {
        if (calibIntervalRef.current) {
          window.clearInterval(calibIntervalRef.current)
          calibIntervalRef.current = null
        }
      }
    }
  }, [api, calibrating, selectedCalibKey, calibPositions, handleFinishCalib, stopCalibUi])

  const tabBtnClass = (tab: AnalogTab) =>
    `rounded px-3 py-1.5 text-sm font-medium transition-colors ${
      activeTab === tab
        ? 'bg-accent text-on-accent'
        : 'bg-surface-dim text-content-secondary hover:text-content hover:bg-surface'
    }`

  return (
    <div className="flex flex-col gap-4">
      {analog.isDebug && (
        <div className="rounded border border-warning/50 bg-warning/10 p-3 text-sm text-warning-content">
          <strong>Debug Mode Active:</strong> Simulating Keychron HE device. Settings saved will not be written to physical EEPROM.
        </div>
      )}

      {/* Profile selector */}
      <div className="flex items-center gap-3 flex-wrap">
        <span className="text-sm font-medium text-content-secondary">
          {t('keychron.analog.profile', 'Profile')}:
        </span>
        <div className="flex gap-1">
          {Array.from({ length: analog.profileCount }, (_, i) => (
            <button
              key={i}
              className={`rounded px-3 py-1 text-sm transition-colors ${
                currentProfile === i
                  ? 'bg-accent text-on-accent'
                  : 'bg-surface-dim text-content-secondary hover:text-content hover:bg-surface'
              }`}
              onClick={() => handleSelectProfile(i)}
            >
              {profileNames[i] || `P${i + 1}`}
            </button>
          ))}
        </div>

        {editingName ? (
          <div className="flex items-center gap-1">
            <input
              className="rounded border border-edge bg-surface px-2 py-0.5 text-sm"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleFinishRename()
                if (e.key === 'Escape') setEditingName(false)
              }}
              autoFocus
              maxLength={PROFILE_NAME_MAX_BYTES}
            />
            <button
              className="rounded border border-edge px-2 py-0.5 text-xs hover:bg-surface-dim"
              onClick={handleFinishRename}
            >
              ✓
            </button>
          </div>
        ) : (
          <button
            className="rounded border border-edge px-2 py-0.5 text-xs text-content-secondary hover:text-content"
            onClick={handleStartRename}
          >
            {t('keychron.analog.rename', 'Rename')}
          </button>
        )}

        <button
          className="ml-auto rounded border border-edge px-2 py-0.5 text-xs text-content-secondary hover:text-content"
          onClick={handleReset}
        >
          {t('keychron.analog.reset', 'Reset Profile')}
        </button>
        <button
          className="rounded border border-edge px-2 py-0.5 text-xs text-content-secondary hover:text-content"
          onClick={() => api.keychronAnalogSaveProfile(currentProfile)}
        >
          {t('keychron.analog.save', 'Save')}
        </button>
      </div>

      {/* Tab bar */}
      <div className="flex gap-2 border-b border-edge pb-2">
        <button className={tabBtnClass('actuation')} onClick={() => setActiveTab('actuation')}>
          {t('keychron.analog.actuation', 'Actuation')}
        </button>
        {analog.okmcCount > 0 && (
          <button className={tabBtnClass('dks')} onClick={() => setActiveTab('dks')}>
            {t('keychron.analog.dks', 'DKS (OKMC)')}
          </button>
        )}
        {analog.socdCount > 0 && (
          <button className={tabBtnClass('socd')} onClick={() => setActiveTab('socd')}>
            {t('keychron.analog.socd', 'SOCD')}
          </button>
        )}
        <button className={tabBtnClass('gamepad')} onClick={() => setActiveTab('gamepad')}>
          {t('keychron.analog.gamepad', 'Gamepad')}
        </button>
        <button className={tabBtnClass('calibration')} onClick={() => setActiveTab('calibration')}>
          {t('keychron.analog.calibration', 'Calibration')}
        </button>
      </div>

      {/* Actuation Tab */}
      {activeTab === 'actuation' && (
        <div className="flex flex-col gap-4">
          {/* Keyboard visualization */}
          <div ref={setKbContainerEl} className="rounded-lg border border-edge bg-surface-dim p-4 flex justify-center overflow-x-auto">
            <div data-kb-widget>
              <KeyboardWidget
                keys={keys}
                layoutOptions={layoutOptions}
                keycodes={widgetKeycodes}
                multiSelectedKeys={selectedKeys}
                onKeyClick={handleKeyClick}
                scale={kbScale}
              />
            </div>
          </div>

          <div className="flex gap-2">
            <button
              className="rounded border border-edge px-2 py-0.5 text-xs text-content-secondary hover:text-content"
              onClick={handleSelectAll}
            >
              {t('keychron.selectAll', 'Select All')}
            </button>
            <button
              className="rounded border border-edge px-2 py-0.5 text-xs text-content-secondary hover:text-content"
              onClick={handleDeselectAll}
            >
              {t('keychron.deselectAll', 'Deselect All')}
            </button>
          </div>

          {/* Global settings */}
          <div className="grid grid-cols-2 gap-4 rounded-lg border border-edge bg-surface p-4">
            <div className="flex flex-col gap-2">
              <label className="text-sm font-medium text-content-secondary">
                {t('keychron.analog.mode', 'Mode')}
              </label>
              <select
                className="rounded border border-edge bg-surface-dim px-2 py-1 text-sm"
                value={globalMode}
                onChange={(e) => setGlobalMode(Number(e.target.value))}
              >
                {Object.entries(AKM_MODE_NAMES)
                  .filter(([k]) => Number(k) <= AKM_RAPID)
                  .map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
              </select>
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-sm font-medium text-content-secondary">
                {t('keychron.analog.actuationPoint', 'Actuation Point')}
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min={1}
                  max={MAX_ACTUATION}
                  step={1}
                  disabled={globalMode === AKM_GLOBAL}
                  value={globalActPt}
                  onChange={(e) => setGlobalActPt(Number(e.target.value))}
                  className="flex-1"
                />
                <span className="w-14 text-right text-sm tabular-nums">
                  {(globalActPt / 10).toFixed(1)}mm
                </span>
              </div>
            </div>

            {globalMode === AKM_RAPID && (
              <>
                <div className="flex flex-col gap-2">
                  <label className="text-sm font-medium text-content-secondary">
                    {t('keychron.analog.sensitivity', 'Press Sensitivity')}
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="range"
                      min={1}
                      max={40}
                      step={1}
                      value={globalSens}
                      onChange={(e) => setGlobalSens(Number(e.target.value))}
                      className="flex-1"
                    />
                    <span className="w-14 text-right text-sm tabular-nums">
                      {(globalSens / 10).toFixed(1)}mm
                    </span>
                  </div>
                </div>

                <div className="flex flex-col gap-2">
                  <label className="text-sm font-medium text-content-secondary">
                    {t('keychron.analog.releaseSensitivity', 'Release Sensitivity')}
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="range"
                      min={1}
                      max={40}
                      step={1}
                      value={globalRlsSens}
                      onChange={(e) => setGlobalRlsSens(Number(e.target.value))}
                      className="flex-1"
                    />
                    <span className="w-14 text-right text-sm tabular-nums">
                      {(globalRlsSens / 10).toFixed(1)}mm
                    </span>
                  </div>
                </div>
              </>
            )}

            <div className="col-span-2 flex gap-2 pt-2">
              <button
                className="rounded bg-accent px-4 py-1.5 text-sm font-medium text-on-accent transition-colors hover:bg-accent/90"
                onClick={handleApplyGlobal}
              >
                {t('keychron.analog.applyAll', 'Apply to All Keys')}
              </button>
              <button
                className="rounded border border-accent px-4 py-1.5 text-sm font-medium text-accent transition-colors hover:bg-accent/10 disabled:opacity-40"
                onClick={handleApplySelected}
                disabled={selectedKeys.size === 0}
              >
                {t('keychron.analog.applySelected', 'Apply to Selected')} ({selectedKeys.size})
              </button>
            </div>
          </div>

          {/* Selected key info */}
          {selectedKeys.size === 1 &&
            (() => {
              const [id] = [...selectedKeys]
              const cfg = advKeyConfigs.get(id!)
              if (!cfg) return null
              const mmText = (v: number) => (v === 0 ? t('keychron.analog.profileValue', 'profile') : `${(v / 10).toFixed(1)}mm`)
              return (
                <div className="rounded-lg border border-edge bg-surface p-4">
                  <h4 className="mb-2 text-sm font-medium">
                    {t('keychron.analog.keyInfo', 'Key Info')}: {id}
                  </h4>
                  <div className="grid grid-cols-4 gap-2 text-xs text-content-secondary">
                    <div>
                      Mode:{' '}
                      <span className="text-content">
                        {AKM_MODE_NAMES[cfg.advMode || cfg.mode] ?? cfg.mode}
                      </span>
                    </div>
                    <div>
                      Act:{' '}
                      <span className="text-content">{mmText(cfg.actuationPoint)}</span>
                    </div>
                    <div>
                      Sens:{' '}
                      <span className="text-content">{mmText(cfg.sensitivity)}</span>
                    </div>
                    <div>
                      Rls:{' '}
                      <span className="text-content">{mmText(cfg.releaseSensitivity)}</span>
                    </div>
                  </div>
                </div>
              )
            })()}
          </div>
        )}

      {/* DKS Tab */}
      {activeTab === 'dks' && (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-content-secondary">
            {t(
              'keychron.analog.dksDesc',
              'Dynamic Keystroke (DKS) allows mapping up to 4 keycodes to different travel depths (Shallow Actuation, Deep Actuation, Deep Release, Shallow Release). Assign a DKS slot to analog keys.',
            )}
          </p>

          <div className="flex items-center gap-3">
            <label className="text-sm font-medium">
              {t('keychron.analog.dksSlot', 'DKS Slot')}:
            </label>
            <select
              className="rounded border border-edge bg-surface px-2 py-1 text-sm font-mono"
              value={activeDksSlot}
              onChange={(e) => setActiveDksSlot(Number(e.target.value))}
            >
              {dksConfigsState.map((_, i) => (
                <option key={i} value={i}>
                  Slot {i}
                  {dksOwners[i] ? ` (${dksOwners[i]})` : ''}
                </option>
              ))}
            </select>
            <span className="text-xs text-content-secondary">
              {t(
                'keychron.analog.dksSlotHint',
                'Assigning gives each key its own slot (the one it already has, else the first free one).',
              )}
            </span>
          </div>
          {dksError && (
            <div className="rounded border border-danger/50 bg-danger/10 p-2 text-sm text-danger" role="alert">
              {dksError}
            </div>
          )}

          {dksConfigsState[activeDksSlot] &&
            (() => {
              const cfg = dksConfigsState[activeDksSlot]!
              const updateCfg = (newCfg: Partial<OKMCSlotConfig>) => {
                handleDksConfigChange(activeDksSlot, { ...cfg, ...newCfg })
              }

              return (
                <div className="flex flex-col gap-4 rounded-lg border border-edge bg-surface p-4">
                  <div className="grid grid-cols-4 gap-4">
                    {/* Travel thresholds */}
                    {[
                      { key: 'shallowAct', label: 'Shallow Press' },
                      { key: 'deepAct', label: 'Deep Press' },
                      { key: 'deepDeact', label: 'Deep Release' },
                      { key: 'shallowDeact', label: 'Shallow Release' },
                    ].map(({ key, label }) => (
                      <div key={key} className="flex flex-col gap-1">
                        <label className="text-xs font-medium text-content-secondary">
                          {label}
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            min={1}
                            max={40}
                            className="w-16 rounded border border-edge bg-surface-dim px-2 py-1 text-sm"
                            value={cfg[key as keyof OKMCSlotConfig] as number}
                            onChange={(e) => updateCfg({ [key]: Number(e.target.value) })}
                          />
                          <span className="text-xs text-content-secondary">
                            {((cfg[key as keyof OKMCSlotConfig] as number) / 10).toFixed(1)}mm
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-edge text-content-secondary">
                          <th className="pb-2 font-medium">Keycode</th>
                          <th className="pb-2 font-medium">Shallow Press</th>
                          <th className="pb-2 font-medium">Deep Press</th>
                          <th className="pb-2 font-medium">Deep Release</th>
                          <th className="pb-2 font-medium">Shallow Release</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[0, 1, 2, 3].map((kcIdx) => (
                          <tr key={kcIdx} className="border-b border-edge/50 last:border-0">
                            <td className="py-2">
                              <Tooltip content="Enter hexadecimal keycode (e.g., 0x0004 for A)">
                                <input
                                  className="w-24 rounded border border-edge bg-surface-dim px-2 py-1 text-sm font-mono"
                                  value={`0x${cfg.keycodes[kcIdx]?.toString(16).padStart(4, '0')}`}
                                  onChange={(e) => {
                                    const val = parseInt(e.target.value, 16)
                                    if (!isNaN(val)) {
                                      const keycodes = [...cfg.keycodes]
                                      keycodes[kcIdx] = val
                                      updateCfg({ keycodes })
                                    }
                                  }}
                                />
                              </Tooltip>
                            </td>
                            {[
                              { eventIdx: kcIdx * 2 }, // shallow act
                              { eventIdx: 8 + kcIdx * 2 }, // deep act
                              { eventIdx: 8 + kcIdx * 2 + 1 }, // deep deact
                              { eventIdx: kcIdx * 2 + 1 }, // shallow deact
                            ].map(({ eventIdx }, colIdx) => (
                              <td key={colIdx} className="py-2 pr-2">
                                <select
                                  className="w-full max-w-[140px] rounded border border-edge bg-surface-dim px-1.5 py-1 text-xs"
                                  value={cfg.events[eventIdx] ?? OKMC_ACTION_NONE}
                                  onChange={(e) => {
                                    const events = [...cfg.events]
                                    events[eventIdx] = Number(e.target.value)
                                    updateCfg({ events })
                                  }}
                                >
                                  {Object.entries(OKMC_ACTION_NAMES).map(([val, name]) => (
                                    <option key={val} value={val}>
                                      {name}
                                    </option>
                                  ))}
                                </select>
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )
            })()}

          <div className="flex flex-col gap-2 pt-2">
            <div ref={setKbContainerEl} className="rounded-lg border border-edge bg-surface-dim p-4 flex justify-center overflow-x-auto">
              <div data-kb-widget>
                <KeyboardWidget
                  keys={keys}
                  layoutOptions={layoutOptions}
                  keycodes={widgetKeycodes}
                  multiSelectedKeys={selectedKeys}
                  onKeyClick={handleKeyClick}
                  scale={kbScale}
                />
              </div>
            </div>
            <div className="flex gap-2">
              <button
                className="rounded border border-edge px-2 py-0.5 text-xs text-content-secondary hover:text-content"
                onClick={handleSelectAll}
              >
                {t('keychron.selectAll', 'Select All')}
              </button>
              <button
                className="rounded border border-edge px-2 py-0.5 text-xs text-content-secondary hover:text-content"
                onClick={handleDeselectAll}
              >
                {t('keychron.deselectAll', 'Deselect All')}
              </button>
              <div className="ml-auto flex gap-2">
                <Tooltip content="Remove DKS/Gamepad/Toggle bindings from selected keys">
                  <button
                    className="rounded border border-edge px-4 py-1.5 text-sm font-medium hover:bg-surface-dim disabled:opacity-40"
                    onClick={async () => {
                      if (selectedKeys.size === 0) return
                      setDksError(null)
                      let allOk = true
                      const cleared: string[] = []
                      for (const key of selectedKeys) {
                        const [r, c] = key.split(',').map(Number)
                        if (r !== undefined && c !== undefined) {
                          const ok = await api.keychronAnalogSetAdvanceModeClear(currentProfile, r, c)
                          if (ok) cleared.push(key)
                          else allOk = false
                        }
                      }
                      if (cleared.length > 0) overrideKeys(cleared, { advMode: 0, advModeData: 0 })
                      if (allOk) scheduleSave()
                    }}
                    disabled={selectedKeys.size === 0}
                  >
                    {t('keychron.analog.clearAdvance', 'Clear Mode')}
                  </button>
                </Tooltip>
                <button
                  className="rounded bg-accent px-4 py-1.5 text-sm font-medium text-on-accent transition-colors hover:bg-accent/90 disabled:opacity-40"
                  onClick={handleApplyDksToSelected}
                  disabled={selectedKeys.size === 0}
                >
                  {t('keychron.analog.assignDks', 'Assign DKS to Selected')} ({selectedKeys.size})
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SOCD Tab */}
      {activeTab === 'socd' && (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-content-secondary">
            {t(
              'keychron.analog.socdDesc',
              'Configure Simultaneous Opposite Cardinal Direction (SOCD) key pairs. When both keys in a pair are pressed, the selected resolution mode determines which key takes priority.',
            )}
          </p>

          {/* Show keyboard widget when in pick mode */}
          {socdPickMode && (
            <div ref={setKbContainerEl} className="w-full rounded-lg border-2 border-accent bg-surface-dim p-4 flex flex-col mb-4">
              <p className="mb-2 self-start text-sm font-medium text-accent">
                Click a key on the keyboard to assign it as Key {socdPickMode.whichKey} for SOCD pair #{socdPickMode.pairIdx + 1}
              </p>
              <div className="flex justify-center overflow-x-auto w-full">
                <div data-kb-widget>
                  <KeyboardWidget
                    keys={keys}
                    layoutOptions={layoutOptions}
                    keycodes={widgetKeycodes}
                    multiSelectedKeys={new Set()}
                    onKeyClick={(key) => handleSocdKeyPick(key)}
                    scale={kbScale}
                  />
                </div>
              </div>
              <button
                type="button"
                className={`mt-3 self-center ${BTN_SECONDARY}`}
                onClick={() => setSocdPickMode(null)}
              >
                Cancel
              </button>
            </div>
          )}

          {socdPairsState.length === 0 ? (
            <div className="rounded-lg border border-dashed border-edge p-8 text-center text-sm italic text-content-secondary">
              {t('keychron.analog.noSocd', 'No SOCD slots available for this keyboard.')}
            </div>
          ) : (
            <div className="space-y-3">
              {socdPairsState.map((pair, i) => {
                const key1Kc = keymap.get(`0,${pair.key1Row},${pair.key1Col}`)
                const key1Label = key1Kc ? codeToLabel(key1Kc) : ''
                const key1Sub = `R${pair.key1Row}C${pair.key1Col}`

                const key2Kc = keymap.get(`0,${pair.key2Row},${pair.key2Col}`)
                const key2Label = key2Kc ? codeToLabel(key2Kc) : ''
                const key2Sub = `R${pair.key2Row}C${pair.key2Col}`

                return (
                  <div
                    key={i}
                    className="flex items-center justify-between gap-3 rounded-lg border border-edge bg-surface p-3.5 transition-colors hover:border-edge-focus"
                  >
                    <div className="flex items-center gap-2 min-w-[70px]">
                      <span className="rounded-md bg-surface-dim px-2.5 py-1 text-xs font-semibold text-content-secondary">
                        {t('keychron.snapPair', 'Pair {{n}}', { n: i + 1 })}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <Tooltip content={t('keychron.socd.clickToAssign1', 'Click to assign Key 1')}>
                        <button
                          type="button"
                          className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                            socdPickMode?.pairIdx === i && socdPickMode?.whichKey === 1
                              ? 'border-accent bg-accent/10 text-accent font-semibold ring-1 ring-accent'
                              : 'border-edge bg-surface-alt text-content-secondary hover:text-content hover:bg-surface-dim'
                          }`}
                          onClick={() => setSocdPickMode({ pairIdx: i, whichKey: 1 })}
                        >
                          <span className="text-content-muted">Key 1:</span>
                          <span className="font-semibold text-content">
                            {key1Label ? `(${key1Label})` : t('common.unassigned', 'None')}
                          </span>
                          <span className="font-mono text-[10px] text-content-muted">{key1Sub}</span>
                        </button>
                      </Tooltip>

                      <span className="text-content-muted font-bold text-sm">↔</span>

                      <Tooltip content={t('keychron.socd.clickToAssign2', 'Click to assign Key 2')}>
                        <button
                          type="button"
                          className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                            socdPickMode?.pairIdx === i && socdPickMode?.whichKey === 2
                              ? 'border-accent bg-accent/10 text-accent font-semibold ring-1 ring-accent'
                              : 'border-edge bg-surface-alt text-content-secondary hover:text-content hover:bg-surface-dim'
                          }`}
                          onClick={() => setSocdPickMode({ pairIdx: i, whichKey: 2 })}
                        >
                          <span className="text-content-muted">Key 2:</span>
                          <span className="font-semibold text-content">
                            {key2Label ? `(${key2Label})` : t('common.unassigned', 'None')}
                          </span>
                          <span className="font-mono text-[10px] text-content-muted">{key2Sub}</span>
                        </button>
                      </Tooltip>
                    </div>

                    <div className="w-56 shrink-0">
                      <Tooltip content={SOCD_TYPE_TOOLTIPS[pair.type] ?? ''}>
                        <select
                          className="w-full rounded-md border border-edge bg-surface-alt px-2.5 py-1.5 text-xs font-medium text-content focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                          value={pair.type}
                          onChange={(e) => handleSocdTypeChange(i, Number(e.target.value))}
                        >
                          {Object.entries(SOCD_TYPE_NAMES).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </select>
                      </Tooltip>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* Gamepad Tab */}
      {activeTab === 'gamepad' && (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-content-secondary">
            {t(
              'keychron.analog.gamepadDesc',
              'Configure Game Controller mode. When enabled, analog keys can act as gamepad axes or buttons.',
            )}
          </p>
          <div className="flex flex-col gap-3 rounded-lg border border-edge bg-surface p-4">
            <label className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={!!(gcMode & GC_MASK_XINPUT)}
                onChange={(e) =>
                  handleGcModeChange(
                    e.target.checked ? gcMode | GC_MASK_XINPUT : gcMode & ~GC_MASK_XINPUT,
                  )
                }
                className="h-4 w-4 rounded border-edge"
              />
              <span className="text-sm">{t('keychron.analog.xinput', 'XInput Mode')}</span>
            </label>
            <label className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={!!(gcMode & GC_MASK_TYPING)}
                onChange={(e) =>
                  handleGcModeChange(
                    e.target.checked ? gcMode | GC_MASK_TYPING : gcMode & ~GC_MASK_TYPING,
                  )
                }
                className="h-4 w-4 rounded border-edge"
              />
              <span className="text-sm">
                {t(
                  'keychron.analog.keepTyping',
                  'Keep Typing Mode (send keypresses alongside gamepad)',
                )}
              </span>
            </label>
          </div>

          <div className="mt-4 flex flex-col gap-4 rounded-lg border border-edge bg-surface p-4">
            <h4 className="text-sm font-medium">
              {t('keychron.analog.joystickCurve', 'Joystick Response Curve')}
            </h4>
            <div className="grid grid-cols-2 gap-4">
              {[0, 1, 2, 3].map((ptIndex) => (
                <div key={ptIndex} className="flex flex-col gap-1">
                  <label className="text-xs font-medium text-content-secondary">
                    Point {ptIndex + 1}
                  </label>
                  <div className="flex items-center gap-2">
                    <span className="text-xs">X:</span>
                    <input
                      type="number"
                      min={0}
                      max={255}
                      className="w-16 rounded border border-edge bg-surface-dim px-2 py-0.5 text-sm"
                      value={curve[ptIndex * 2] ?? 0}
                      onChange={(e) => handleCurvePointChange(ptIndex * 2, Number(e.target.value))}
                    />
                    <span className="text-xs">Y:</span>
                    <input
                      type="number"
                      min={0}
                      max={255}
                      className="w-16 rounded border border-edge bg-surface-dim px-2 py-0.5 text-sm"
                      value={curve[ptIndex * 2 + 1] ?? 0}
                      onChange={(e) =>
                        handleCurvePointChange(ptIndex * 2 + 1, Number(e.target.value))
                      }
                    />
                  </div>
                </div>
              ))}
            </div>
            <button
              className="mt-2 self-start rounded border border-edge bg-surface-dim px-3 py-1.5 text-sm font-medium hover:bg-surface-elevated transition-colors"
              onClick={handleApplyCurve}
              disabled={!curveOrdered}
            >
              {t('keychron.analog.applyCurve', 'Apply Curve')}
            </button>
          </div>
        </div>
      )}

      {/* Calibration Tab */}
      {activeTab === 'calibration' && (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-content-secondary">
            {t(
              'keychron.analog.calibDesc',
              'Calibrate the Hall Effect sensors. Start zero calibration first; the firmware will automatically advance to full travel and save when complete.',
            )}
          </p>
          {(skipCalibrationKeys.size > 0 || stickKeys.size > 0) && (
            <p className="text-sm text-content-secondary">
              {t(
                'keychron.analog.calibSkipNote',
                'Certain controls, such as the five-way knob, do not require calibration.',
              )}
            </p>
          )}
          {calibComplete && !calibrating && (
            <p className="text-sm text-green-500">
              {t('keychron.analog.calibDone', 'All keys calibrated.')}
            </p>
          )}

          {!calibrating ? (
            <div className="flex gap-2">
              <button
                className="rounded bg-accent px-4 py-1.5 text-sm font-medium text-on-accent transition-colors hover:bg-accent/90"
                onClick={handleStartCalibZero}
              >
                {t('keychron.analog.calibStart', 'Start Calibration')}
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-4 rounded-lg border border-edge bg-surface p-4">
              <div className="text-sm">
                <span className="font-medium">Phase: </span>
                <span className={calibPhase === 'zero' ? 'text-yellow-500' : 'text-green-500'}>
                  {calibPhase === 'zero'
                    ? t('keychron.analog.calibZero', 'Zero Travel (do NOT press any keys)')
                    : t('keychron.analog.calibFull', 'Full Travel (press each key fully)')}
                </span>
              </div>

              {calibPhase === 'full' && calibPositions.length > 0 && (
                <div className="text-sm" data-testid="calib-progress">
                  {t('keychron.analog.calibProgress', '{{done}} of {{total}} keys calibrated', {
                    done: calibPositions.filter((pos) => {
                      const [r, c] = pos.split(',').map(Number)
                      return isKeyCalibrated(calibratedRows, r, c)
                    }).length,
                    total: calibPositions.length,
                  })}
                  {calibComplete &&
                    ` - ${t('keychron.analog.calibSaving', 'all done, saving...')}`}
                </div>
              )}

              {/* Key selector for realtime monitoring */}
              <div className="flex items-center gap-2">
                <label className="text-sm text-content-secondary">
                  {t('keychron.analog.monitorKey', 'Monitor Key')}:
                </label>
                <input
                  type="number"
                  min={0}
                  max={rows - 1}
                  className="w-16 rounded border border-edge bg-surface-dim px-2 py-0.5 text-sm"
                  placeholder="Row"
                  onChange={(e) =>
                    setSelectedCalibKey((prev) => ({
                      row: Number(e.target.value),
                      col: prev?.col ?? 0,
                    }))
                  }
                />
                <input
                  type="number"
                  min={0}
                  max={cols - 1}
                  className="w-16 rounded border border-edge bg-surface-dim px-2 py-0.5 text-sm"
                  placeholder="Col"
                  onChange={(e) =>
                    setSelectedCalibKey((prev) => ({
                      row: prev?.row ?? 0,
                      col: Number(e.target.value),
                    }))
                  }
                />
              </div>

              {/* Realtime travel display */}
              {realtimeTravel && (
                <div className="grid grid-cols-4 gap-2 text-xs">
                  <div className="rounded bg-surface-dim p-2 text-center">
                    <div className="text-content-secondary">Travel</div>
                    <div className="text-lg font-mono">
                      {(realtimeTravel.travelMm / 10).toFixed(1)}mm
                    </div>
                  </div>
                  <div className="rounded bg-surface-dim p-2 text-center">
                    <div className="text-content-secondary">Value</div>
                    <div className="text-lg font-mono">{realtimeTravel.value}</div>
                  </div>
                  <div className="rounded bg-surface-dim p-2 text-center">
                    <div className="text-content-secondary">Zero</div>
                    <div className="text-lg font-mono">{realtimeTravel.zero}</div>
                  </div>
                  <div className="rounded bg-surface-dim p-2 text-center">
                    <div className="text-content-secondary">Full</div>
                    <div className="text-lg font-mono">{realtimeTravel.full}</div>
                  </div>
                </div>
              )}

              <div className="flex gap-2 pt-2">
                {calibPhase === 'full' && (
                  <button
                    className="rounded bg-green-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-green-700"
                    onClick={handleFinishCalib}
                  >
                    {t('keychron.analog.calibFinish', 'Finish Early')}
                  </button>
                )}
                <button
                  className="rounded border border-edge px-4 py-1.5 text-sm text-content-secondary hover:text-content"
                  onClick={handleCancelCalib}
                >
                  {t('keychron.analog.calibCancel', 'Cancel')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Version info */}
      <div className="mt-2 text-xs text-content-secondary">
        {t('keychron.analog.version', 'Analog v{{version}}', { version: analog.version })} •{' '}
        {analog.profileCount} {t('keychron.analog.profiles', 'profiles')} • {analog.okmcCount} DKS •{' '}
        {analog.socdCount} SOCD
      </div>
    </div>
  )
}
