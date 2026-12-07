// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Keychron Settings editor — general keyboard settings panel.
 *
 * Handles debounce, NKRO, USB/2.4 GHz report rate, wireless power
 * management, Snap Click (SOCD), factory reset tutorial, and firmware info.
 *
 * Port of vial-gui/editor/keychron_settings.py to React.
 */

import { useState, useEffect, useCallback, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { KeychronState } from '../../../shared/types/keychron'
import {
  DEBOUNCE_TYPE_NAMES,
  REPORT_RATE_NAMES,
  REPORT_RATE_8000HZ,
  REPORT_RATE_125HZ,
} from '../../../shared/constants/keychron'
import { BTN_SECONDARY } from '../../constants/ui-tokens'
import { FactoryResetDialog } from './FactoryResetDialog'

const DEBOUNCE_TIME_MIN = 0
const DEBOUNCE_TIME_MAX = 255
const LPM_BACKLIT_MIN = 5
const LPM_BACKLIT_MAX = 3600
const LPM_IDLE_MIN = 60
const LPM_IDLE_MAX = 7200

/** Parse a number field; an empty or non-numeric entry keeps `fallback`. */
function clampInt(text: string, min: number, max: number, fallback: number): number {
  const n = Number.parseInt(text, 10)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

interface Props {
  keychron: KeychronState
  /** Called after any setting is written to the keyboard so parent can refresh state. */
  onSettingChanged?: () => void
}

export function KeychronSettings({ keychron, onSettingChanged }: Props) {
  const { t } = useTranslation()
  const api = window.vialAPI
  const updating = useRef(false)

  // Local mirrors of mutable settings
  const [debounceType, setDebounceType] = useState(keychron.debounceType)
  const [debounceTime, setDebounceTime] = useState(keychron.debounceTime)
  const [nkroEnabled, setNkroEnabled] = useState(keychron.nkroEnabled)
  const [reportRate, setReportRate] = useState(keychron.reportRate)
  const [pollRateUsb, setPollRateUsb] = useState(keychron.pollRateUsb)
  const [pollRate24g, setPollRate24g] = useState(keychron.pollRate24g)
  const [backlitTime, setBacklitTime] = useState(keychron.wirelessBacklitTime)
  const [idleTime, setIdleTime] = useState(keychron.wirelessIdleTime)
  const [showFactoryReset, setShowFactoryReset] = useState(false)
  const [settingError, setSettingError] = useState<string | null>(null)

  // Sync local state when keychron prop changes
  useEffect(() => {
    updating.current = true
    setDebounceType(keychron.debounceType)
    setDebounceTime(keychron.debounceTime)
    setNkroEnabled(keychron.nkroEnabled)
    setReportRate(keychron.reportRate)
    setPollRateUsb(keychron.pollRateUsb)
    setPollRate24g(keychron.pollRate24g)
    setBacklitTime(keychron.wirelessBacklitTime)
    setIdleTime(keychron.wirelessIdleTime)
    updating.current = false
  }, [keychron])

  // --- Debounce ---
  const handleDebounceType = useCallback(
    async (e: React.ChangeEvent<HTMLSelectElement>) => {
      if (updating.current) return
      const type = parseInt(e.target.value, 10)
      setDebounceType(type)
      const ok = await api.keychronSetDebounce(type, debounceTime)
      if (!ok) {
        setDebounceType(keychron.debounceType)
        setSettingError(t('keychron.debounceFailed', 'The keyboard refused the debounce setting.'))
        return
      }
      setSettingError(null)
      onSettingChanged?.()
    },
    [api, debounceTime, keychron.debounceType, onSettingChanged, t],
  )

  // Number fields keep a text draft while typing and write on blur / Enter
  // (writing on every keystroke sent intermediate values such as "1" on the
  // way to "15"). The firmware takes debounce as a uint8 (0-255; the
  // asym eager defer type clamps it to 127 itself) and rejects LPM
  // backlight < 5 s or idle < 60 s (wireless_lpm_set).
  const [debounceDraft, setDebounceDraft] = useState<string | null>(null)
  const [backlitDraft, setBacklitDraft] = useState<string | null>(null)
  const [idleDraft, setIdleDraft] = useState<string | null>(null)

  const commitDebounceTime = useCallback(async () => {
    if (debounceDraft === null) return
    setDebounceDraft(null)
    const time = clampInt(debounceDraft, DEBOUNCE_TIME_MIN, DEBOUNCE_TIME_MAX, debounceTime)
    if (time === debounceTime) return
    setDebounceTime(time)
    const ok = await api.keychronSetDebounce(debounceType, time)
    if (!ok) {
      setDebounceTime(keychron.debounceTime)
      setSettingError(t('keychron.debounceFailed', 'The keyboard refused the debounce setting.'))
      return
    }
    setSettingError(null)
    onSettingChanged?.()
  }, [api, debounceDraft, debounceTime, debounceType, keychron.debounceTime, onSettingChanged, t])

  // --- NKRO ---
  const handleNkro = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      if (updating.current) return
      const enabled = e.target.checked
      setNkroEnabled(enabled)
      await api.keychronSetNkro(enabled)
      onSettingChanged?.()
    },
    [api, onSettingChanged],
  )

  // --- Report Rate (v1 single / v2 dual) ---
  const isV2 = keychron.pollRateVersion === 2

  const handleReportRate = useCallback(
    async (e: React.ChangeEvent<HTMLSelectElement>) => {
      if (updating.current) return
      const rate = parseInt(e.target.value, 10)
      if (isV2) {
        setPollRateUsb(rate)
        await api.keychronSetPollRateV2(rate, pollRate24g)
      } else {
        setReportRate(rate)
        await api.keychronSetReportRate(rate)
      }
      onSettingChanged?.()
    },
    [api, isV2, pollRate24g, onSettingChanged],
  )

  const handleFrRate = useCallback(
    async (e: React.ChangeEvent<HTMLSelectElement>) => {
      if (updating.current) return
      const rate = parseInt(e.target.value, 10)
      setPollRate24g(rate)
      await api.keychronSetPollRateV2(pollRateUsb, rate)
      onSettingChanged?.()
    },
    [api, pollRateUsb, onSettingChanged],
  )

  // --- Wireless LPM ---
  const commitLpm = useCallback(
    async (field: 'backlit' | 'idle') => {
      const draft = field === 'backlit' ? backlitDraft : idleDraft
      if (draft === null) return
      ;(field === 'backlit' ? setBacklitDraft : setIdleDraft)(null)
      const backlit =
        field === 'backlit' ? clampInt(draft, LPM_BACKLIT_MIN, LPM_BACKLIT_MAX, backlitTime) : backlitTime
      const idle = field === 'idle' ? clampInt(draft, LPM_IDLE_MIN, LPM_IDLE_MAX, idleTime) : idleTime
      if (backlit === backlitTime && idle === idleTime) return
      setBacklitTime(backlit)
      setIdleTime(idle)
      const ok = await api.keychronSetWirelessLpm(backlit, idle)
      if (!ok) {
        setBacklitTime(keychron.wirelessBacklitTime)
        setIdleTime(keychron.wirelessIdleTime)
        setSettingError(t('keychron.lpmFailed', 'The keyboard refused the power setting.'))
        return
      }
      setSettingError(null)
      onSettingChanged?.()
    },
    [
      api,
      backlitDraft,
      idleDraft,
      backlitTime,
      idleTime,
      keychron.wirelessBacklitTime,
      keychron.wirelessIdleTime,
      onSettingChanged,
      t,
    ],
  )

  // Build supported rate options from bitmask
  function rateOptions(mask: number) {
    const opts: { value: number; label: string }[] = []
    for (let rate = REPORT_RATE_8000HZ; rate <= REPORT_RATE_125HZ; rate++) {
      if (mask & (1 << rate)) {
        opts.push({ value: rate, label: REPORT_RATE_NAMES[rate] ?? `${rate}` })
      }
    }
    return opts
  }

  return (
    <div className="flex flex-col gap-6" data-testid="keychron-settings">
      {settingError && (
        <p className="text-sm text-danger" role="alert" data-testid="keychron-settings-error">
          {settingError}
        </p>
      )}
      {/* Debounce */}
      {keychron.hasDebounce && (
        <section>
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-content-muted">
            {t('keychron.debounce', 'Debounce')}
          </h4>
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <label className="flex-1 min-w-0 text-sm text-content">
                {t('keychron.debounceAlgorithm', 'Algorithm')}
              </label>
              <select
                value={debounceType}
                onChange={handleDebounceType}
                className="w-64 rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-content"
                data-testid="keychron-debounce-type"
              >
                {Object.entries(DEBOUNCE_TYPE_NAMES)
                  .sort(([a], [b]) => Number(a) - Number(b))
                  .map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
              </select>
            </div>
            <div className="flex items-center gap-3">
              <label className="flex-1 min-w-0 text-sm text-content">
                {t('keychron.debounceTime', 'Time (ms)')}
              </label>
              <input
                type="number"
                min={DEBOUNCE_TIME_MIN}
                max={DEBOUNCE_TIME_MAX}
                value={debounceDraft ?? String(debounceTime)}
                onChange={(e) => setDebounceDraft(e.target.value)}
                onBlur={() => void commitDebounceTime()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
                className="w-28 rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-content"
                data-testid="keychron-debounce-time"
              />
            </div>
          </div>
        </section>
      )}

      {/* NKRO */}
      {keychron.hasNkro && (
        <section>
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-content-muted">
            {t('keychron.nkro', 'N-Key Rollover')}
          </h4>
          <div className="flex items-center gap-3">
            <input
              type="checkbox"
              checked={nkroEnabled}
              onChange={handleNkro}
              disabled={keychron.nkroAdaptive || !keychron.nkroSupported}
              className="h-4 w-4 rounded border-edge text-accent focus:ring-accent accent-accent disabled:cursor-not-allowed disabled:opacity-50"
              data-testid="keychron-nkro"
            />
            <span className={`text-sm ${keychron.nkroAdaptive || !keychron.nkroSupported ? 'text-content-muted' : 'text-content'}`}>
              {t('keychron.enableNkro', 'Enable NKRO')}
            </span>
            <span className="text-xs text-content-muted">
              {keychron.nkroAdaptive
                ? t('keychron.nkroAdaptive', '(Adaptive — controlled by firmware)')
                : keychron.nkroSupported
                  ? t('keychron.nkroSupported', '(NKRO supported)')
                  : t('keychron.nkroUnsupported', '(Not supported)')}
            </span>
          </div>
        </section>
      )}

      {/* Report Rate */}
      {keychron.hasReportRate && (
        <section>
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-content-muted">
            {isV2
              ? t('keychron.pollingRate', 'Polling Rate')
              : t('keychron.usbReportRate', 'USB Report Rate')}
          </h4>
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <label className="flex-1 min-w-0 text-sm text-content">
                {t('keychron.usbPollingRate', 'USB Polling Rate')}
              </label>
              <select
                value={isV2 ? pollRateUsb : reportRate}
                onChange={handleReportRate}
                className="w-44 rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-content"
                data-testid="keychron-report-rate"
              >
                {rateOptions(isV2 ? keychron.pollRateUsbMask : keychron.reportRateMask).map(
                  (opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ),
                )}
              </select>
            </div>
            {isV2 && (
              <div className="flex items-center gap-3">
                <label className="flex-1 min-w-0 text-sm text-content">
                  {t('keychron.frPollingRate', '2.4 GHz Polling Rate')}
                </label>
                <select
                  value={pollRate24g}
                  onChange={handleFrRate}
                  className="w-44 rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-content"
                  data-testid="keychron-fr-rate"
                >
                  {rateOptions(keychron.pollRate24gMask).map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Wireless LPM */}
      {keychron.hasWireless && (
        <section>
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-content-muted">
            {t('keychron.wirelessPower', 'Wireless Power Management')}
          </h4>
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <label className="flex-1 min-w-0 text-sm text-content">
                {t('keychron.backlightOff', 'Backlight off after (seconds)')}
              </label>
              <input
                type="number"
                min={LPM_BACKLIT_MIN}
                max={LPM_BACKLIT_MAX}
                value={backlitDraft ?? String(backlitTime)}
                onChange={(e) => setBacklitDraft(e.target.value)}
                onBlur={() => void commitLpm('backlit')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
                className="w-28 rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-content"
                data-testid="keychron-backlit-time"
              />
            </div>
            <div className="flex items-center gap-3">
              <label className="flex-1 min-w-0 text-sm text-content">
                {t('keychron.sleepAfter', 'Sleep after idle (seconds)')}
              </label>
              <input
                type="number"
                min={LPM_IDLE_MIN}
                max={LPM_IDLE_MAX}
                value={idleDraft ?? String(idleTime)}
                onChange={(e) => setIdleDraft(e.target.value)}
                onBlur={() => void commitLpm('idle')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
                className="w-28 rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-content"
                data-testid="keychron-idle-time"
              />
            </div>
          </div>
        </section>
      )}

      {/* Factory Reset */}
      <section className="border-t border-edge pt-4">
        <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-content-muted">
          {t('keychron.factoryReset', 'Factory Reset')}
        </h4>
        <p className="mb-3 text-xs text-content-secondary">
          {t(
            'keychron.factoryResetInfo',
            'Factory reset restores all settings to their defaults. This cannot be triggered via USB — use the hardware key combo instead.',
          )}
        </p>
        <button
          className={BTN_SECONDARY}
          onClick={() => setShowFactoryReset(true)}
          data-testid="keychron-factory-reset-btn"
        >
          {t('keychron.howToFactoryReset', 'How to Factory Reset...')}
        </button>
        {showFactoryReset && <FactoryResetDialog onClose={() => setShowFactoryReset(false)} />}
      </section>

      {/* Firmware info */}
      <section className="border-t border-edge pt-4">
        {keychron.firmwareVersion && (
          <div className="text-xs text-content-muted">
            {t('keychron.firmware', 'Firmware')}: {keychron.firmwareVersion}
          </div>
        )}
        {keychron.mcuInfo && (
          <div className="text-xs text-content-muted">
            {t('keychron.mcu', 'MCU')}: {keychron.mcuInfo}
          </div>
        )}
        <div className="text-xs text-content-muted">
          {t('keychron.protocol', 'Protocol')}: v{keychron.protocolVersion}
          {keychron.miscProtocolVersion > 0 && ` / misc v${keychron.miscProtocolVersion}`}
        </div>
      </section>
    </div>
  )
}
