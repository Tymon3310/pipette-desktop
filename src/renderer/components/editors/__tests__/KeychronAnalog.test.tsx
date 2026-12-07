// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { KeychronAnalog } from '../KeychronAnalog'
import type { KeychronAnalogState } from '../../../../shared/types/keychron'
import type { KleKey } from '../../../../shared/kle/types'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, fallbackOrParams?: string | Record<string, unknown>, params?: Record<string, unknown>) => {
      let str = typeof fallbackOrParams === 'string' ? fallbackOrParams : k
      const p = typeof fallbackOrParams === 'object' && fallbackOrParams !== null ? fallbackOrParams : params
      if (p) {
        for (const [key, val] of Object.entries(p)) {
          str = str.replace(`{{${key}}}`, String(val))
        }
      }
      return str
    },
  }),
}))

global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const KEY_DEFAULTS: KleKey = {
  color: '#cccccc',
  labels: [],
  textColor: [],
  textSize: [],
  x: 0,
  y: 0,
  width: 1,
  height: 1,
  x2: 0,
  y2: 0,
  width2: 1,
  height2: 1,
  rotation: 0,
  rotationX: 0,
  rotationY: 0,
  nub: false,
  stepped: false,
  decal: false,
  ghost: false,
  row: 0,
  col: 0,
  encoderIdx: -1,
  encoderDir: 0,
  layoutIndex: -1,
  layoutOption: -1,
}

describe('KeychronAnalog', () => {
  const mockKeys: KleKey[] = [
    { ...KEY_DEFAULTS, x: 0, row: 0, col: 0 },
    { ...KEY_DEFAULTS, x: 1, row: 0, col: 1 },
  ]
  const mockKeymap = new Map<string, number>([
    ['0,0,0', 0x0004], // 'A'
    ['0,0,1', 0x0007], // 'D'
  ])

  const mockAnalogState: KeychronAnalogState = {
    version: 1,
    profileCount: 3,
    currentProfile: 0,
    profileSize: 256,
    okmcCount: 4,
    socdCount: 2,
    gameControllerMode: 0,
    curve: [0, 0, 85, 85, 170, 170, 255, 255],
    profiles: [
      {
        name: 'Gaming',
        keyConfigs: new Map([
          ['0,0', { mode: 0, actuationPoint: 20, sensitivity: 3, releaseSensitivity: 3, advMode: 0, advModeData: 0 }],
          ['0,1', { mode: 0, actuationPoint: 15, sensitivity: 3, releaseSensitivity: 3, advMode: 0, advModeData: 0 }],
        ]),
        socdPairs: [{ type: 1, key1Row: 0, key1Col: 0, key2Row: 0, key2Col: 1 }],
        okmcConfigs: [
          {
            shallowAct: 10,
            shallowDeact: 8,
            deepAct: 30,
            deepDeact: 28,
            keycodes: [0x04, 0x05, 0x00, 0x00],
            events: [1, 2, 0, 0, 0, 0, 0, 0, 1, 2, 0, 0, 0, 0, 0, 0],
          },
        ],
      },
      {
        name: 'Typing',
        keyConfigs: new Map(),
        socdPairs: [],
        okmcConfigs: [],
      },
      {
        name: 'Profile 3',
        keyConfigs: new Map(),
        socdPairs: [],
        okmcConfigs: [],
      },
    ],
  }

  beforeEach(() => {
    window.vialAPI = {
      ...window.vialAPI,
      keychronAnalogSetProfile: vi.fn().mockResolvedValue(true),
      keychronAnalogSetProfileName: vi.fn().mockResolvedValue(true),
      keychronAnalogResetProfile: vi.fn().mockResolvedValue(true),
      keychronAnalogSetTravel: vi.fn().mockResolvedValue(true),
      keychronAnalogSaveProfile: vi.fn().mockResolvedValue(true),
      keychronAnalogSetSocd: vi.fn().mockResolvedValue(true),
      keychronAnalogSetAdvanceModeDks: vi.fn().mockResolvedValue(true),
      keychronAnalogSetAdvanceModeClear: vi.fn().mockResolvedValue(true),
      keychronAnalogSetGameControllerMode: vi.fn().mockResolvedValue(true),
      keychronAnalogSetCurve: vi.fn().mockResolvedValue(true),
    } as unknown as typeof window.vialAPI
  })

  it('renders tabs and profile buttons', () => {
    render(
      <KeychronAnalog
        analog={mockAnalogState}
        keys={mockKeys}
        rows={1}
        cols={2}
        keymap={mockKeymap}
        defaultLayer={0}
      />,
    )

    expect(screen.getByRole('button', { name: 'Gaming' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Typing' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Actuation' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'DKS (OKMC)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'SOCD' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Gamepad' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Calibration' })).toBeInTheDocument()
  })

  it('switches profiles when profile button is clicked', async () => {
    render(
      <KeychronAnalog
        analog={mockAnalogState}
        keys={mockKeys}
        rows={1}
        cols={2}
        keymap={mockKeymap}
        defaultLayer={0}
      />,
    )

    const typingProfileBtn = screen.getByRole('button', { name: 'Typing' })
    fireEvent.click(typingProfileBtn)

    await waitFor(() => {
      expect(window.vialAPI.keychronAnalogSetProfile).toHaveBeenCalledWith(1)
    })
  })

  it('switches tabs between Actuation, DKS, and SOCD', () => {
    render(
      <KeychronAnalog
        analog={mockAnalogState}
        keys={mockKeys}
        rows={1}
        cols={2}
        keymap={mockKeymap}
        defaultLayer={0}
      />,
    )

    // Initially on Actuation
    expect(screen.getByRole('button', { name: 'Apply to All Keys' })).toBeInTheDocument()

    // Switch to DKS
    fireEvent.click(screen.getByRole('button', { name: 'DKS (OKMC)' }))
    expect(screen.getByRole('button', { name: /Assign DKS to Selected/i })).toBeInTheDocument()

    // Switch to SOCD
    fireEvent.click(screen.getByRole('button', { name: 'SOCD' }))
    expect(screen.getByText(/Configure Simultaneous Opposite Cardinal Direction/i)).toBeInTheDocument()
  })

  it('applies global travel settings when Apply to All Keys is clicked', async () => {
    render(
      <KeychronAnalog
        analog={mockAnalogState}
        keys={mockKeys}
        rows={1}
        cols={2}
        keymap={mockKeymap}
        defaultLayer={0}
      />,
    )

    const applyAllBtn = screen.getByRole('button', { name: 'Apply to All Keys' })
    fireEvent.click(applyAllBtn)

    // Key 0,0 follows the profile (Global): every key is set back to the
    // profile values (0s); no profile-wide write, the firmware refuses
    // it with the global mode.
    await waitFor(() => {
      expect(window.vialAPI.keychronAnalogSetTravel).toHaveBeenCalledWith(0, 0, 0, 0, 0, false, [0b11])
    })
    expect(window.vialAPI.keychronAnalogSetTravel).toHaveBeenCalledTimes(1)
  })
  describe('five-way stick, DKS slots and calibration (Launcher 2026-12 rules)', () => {
    // 0,0 and 0,1 are analog keys; 0,2 is a five-way stick with directions on row 1.
    const stickKeys: KleKey[] = [
      ...mockKeys,
      { ...KEY_DEFAULTS, x: 2, row: 0, col: 2, stick: true, subkey: [[1, 0], [1, 1], [1, 2], [1, 3]] },
    ]
    const dksCfg = (slot: number) => ({
      mode: 1, actuationPoint: 20, sensitivity: 3, releaseSensitivity: 3, advMode: 3, advModeData: slot, // AKM_DKS
    })
    const plain = { mode: 1, actuationPoint: 20, sensitivity: 3, releaseSensitivity: 3, advMode: 0, advModeData: 0 }
    const okmc = mockAnalogState.profiles[0].okmcConfigs[0]
    const withKeys = (okmcCount: number, keyConfigs: Array<[string, typeof plain]>): KeychronAnalogState => ({
      ...mockAnalogState,
      okmcCount,
      profiles: [
        { ...mockAnalogState.profiles[0], keyConfigs: new Map(keyConfigs), okmcConfigs: Array(okmcCount).fill(okmc) },
        ...mockAnalogState.profiles.slice(1),
      ],
    })
    const renderWith = (analog: KeychronAnalogState, skip?: ReadonlySet<string>) =>
      render(
        <KeychronAnalog
          analog={analog}
          keys={stickKeys}
          rows={2}
          cols={4}
          keymap={mockKeymap}
          defaultLayer={0}
          skipCalibrationKeys={skip}
        />,
      )

    it('applies "all keys" travel per key, leaving the stick out', async () => {
      renderWith(mockAnalogState)
      fireEvent.click(screen.getByRole('button', { name: 'Apply to All Keys' }))
      await waitFor(() => {
        expect(window.vialAPI.keychronAnalogSetTravel).toHaveBeenCalledWith(0, 0, 0, 0, 0, false, [0b011, 0])
      })
    })

    it('gives each key its own DKS slot: its existing one, else the first free one', async () => {
      renderWith(withKeys(3, [['0,0', dksCfg(1)], ['0,1', plain]]))
      fireEvent.click(screen.getByRole('button', { name: 'DKS (OKMC)' }))
      fireEvent.click(screen.getByRole('button', { name: 'Select All' }))
      fireEvent.click(screen.getByRole('button', { name: /Assign DKS to Selected \(2\)/ }))
      const set = window.vialAPI.keychronAnalogSetAdvanceModeDks as ReturnType<typeof vi.fn>
      await waitFor(() => expect(set).toHaveBeenCalledTimes(2))
      const slotOf = (row: number, col: number) => set.mock.calls.find((c) => c[1] === row && c[2] === col)?.[3]
      expect(slotOf(0, 0)).toBe(1)
      expect(slotOf(0, 1)).toBe(0)
      expect(set.mock.calls.some((c) => c[2] === 2)).toBe(false)
    })

    it('reports "space full" and writes nothing when no DKS slot is free', async () => {
      renderWith(withKeys(1, [['0,0', dksCfg(0)], ['0,1', plain]]))
      fireEvent.click(screen.getByRole('button', { name: 'DKS (OKMC)' }))
      fireEvent.click(screen.getByRole('button', { name: 'Select All' }))
      fireEvent.click(screen.getByRole('button', { name: /Assign DKS to Selected/ }))
      expect(await screen.findByRole('alert')).toHaveTextContent(/Space full/)
      expect(window.vialAPI.keychronAnalogSetAdvanceModeDks).not.toHaveBeenCalled()
    })

    describe('calibration', () => {
      beforeEach(() => vi.useFakeTimers())
      afterEach(() => vi.useRealTimers())

      const runCalibration = async (calibratedRows: number[], skip?: ReadonlySet<string>) => {
        const start = vi.fn().mockResolvedValue(true)
        window.vialAPI = {
          ...window.vialAPI,
          keychronAnalogStartCalibration: start,
          keychronAnalogGetCalibrationState: vi.fn().mockResolvedValue({ calibrated: 1, state: 3, calibratedRows }),
        } as unknown as typeof window.vialAPI
        renderWith(mockAnalogState, skip)
        fireEvent.click(screen.getByRole('button', { name: 'Calibration' }))
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Start Calibration' }))
        })
        await act(async () => {
          await vi.advanceTimersByTimeAsync(500)
        })
        return start
      }

      it('saves and exits once every real key reports calibrated (stick ignored)', async () => {
        const start = await runCalibration([0b011])
        expect(screen.getByTestId('calib-progress')).toHaveTextContent('2 of 2 keys calibrated')
        expect(start).not.toHaveBeenCalledWith(4)
        await act(async () => {
          await vi.advanceTimersByTimeAsync(4100)
        })
        expect(start).toHaveBeenCalledWith(4) // CALIB_SAVE_AND_EXIT
      })

      it('ignores skipCalibrationKeys and keeps waiting for the other keys', async () => {
        const start = await runCalibration([0b001], new Set(['0,1']))
        expect(screen.getByTestId('calib-progress')).toHaveTextContent('1 of 1 keys calibrated')
        await act(async () => {
          await vi.advanceTimersByTimeAsync(4100)
        })
        expect(start).toHaveBeenCalledWith(4)
      })

      it('does not finish while a real key is missing', async () => {
        const start = await runCalibration([0b001])
        expect(screen.getByTestId('calib-progress')).toHaveTextContent('1 of 2 keys calibrated')
        await act(async () => {
          await vi.advanceTimersByTimeAsync(6000)
        })
        expect(start).not.toHaveBeenCalledWith(4)
      })
    })
  })
  it('applies a real mode to every key and the profile, and clears advance modes on Apply to Selected', async () => {
    const analog: KeychronAnalogState = {
      ...mockAnalogState,
      profiles: [
        {
          ...mockAnalogState.profiles[0],
          keyConfigs: new Map([
            ['0,0', { mode: 1, actuationPoint: 20, sensitivity: 3, releaseSensitivity: 3, advMode: 0, advModeData: 0 }],
            ['0,1', { mode: 1, actuationPoint: 15, sensitivity: 3, releaseSensitivity: 3, advMode: 5, advModeData: 0 }],
          ]),
        },
        ...mockAnalogState.profiles.slice(1),
      ],
    }
    render(<KeychronAnalog analog={analog} keys={mockKeys} rows={1} cols={2} keymap={mockKeymap} defaultLayer={0} />)
    fireEvent.click(screen.getByRole('button', { name: 'Apply to All Keys' }))
    await waitFor(() => {
      expect(window.vialAPI.keychronAnalogSetTravel).toHaveBeenCalledWith(0, 1, 20, 3, 3, true)
      expect(window.vialAPI.keychronAnalogSetTravel).toHaveBeenCalledWith(0, 1, 20, 3, 3, false, [0b11])
    })
    // The actuation slider stops at 3.9 mm (the firmware refuses 4.0)
    expect(screen.getAllByRole('slider')[0]).toHaveAttribute('max', '39')

    fireEvent.click(screen.getByRole('button', { name: 'Select All' }))
    fireEvent.click(screen.getByRole('button', { name: /Apply to Selected/ }))
    await waitFor(() => {
      // 0,1 is a Toggle key (AKM_TOGGLE): its advance mode would override the travel
      expect(window.vialAPI.keychronAnalogSetAdvanceModeClear).toHaveBeenCalledWith(0, 0, 1)
    })
    expect(window.vialAPI.keychronAnalogSetAdvanceModeClear).toHaveBeenCalledTimes(1)
  })

  it('refuses to apply a curve whose points are out of travel order', () => {
    const analog = { ...mockAnalogState, curve: [0, 0, 170, 85, 85, 170, 255, 255] }
    render(<KeychronAnalog analog={analog} keys={mockKeys} rows={1} cols={2} keymap={mockKeymap} defaultLayer={0} />)
    fireEvent.click(screen.getByRole('button', { name: 'Gamepad' }))
    const apply = screen.getByRole('button', { name: /Apply Curve/i })
    expect(apply).toBeDisabled()
  })

  it('follows a new analog state (reopened editor) instead of the first one', () => {
    const { rerender } = render(
      <KeychronAnalog analog={mockAnalogState} keys={mockKeys} rows={1} cols={2} keymap={mockKeymap} defaultLayer={0} />,
    )
    const renamed = {
      ...mockAnalogState,
      currentProfile: 1,
      profiles: mockAnalogState.profiles.map((p, i) => (i === 1 ? { ...p, name: 'Renamed' } : p)),
    }
    rerender(<KeychronAnalog analog={renamed} keys={mockKeys} rows={1} cols={2} keymap={mockKeymap} defaultLayer={0} />)
    expect(screen.getByRole('button', { name: 'Renamed' })).toHaveClass('bg-accent')
  })
})
