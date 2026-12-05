import { ThinkingOrb, type OrbState } from 'thinking-orbs'
import type { ThemeMode } from '../types/api'

interface ScanBarsProps {
  active?: boolean
  state?: OrbState
  theme?: ThemeMode
}

export function ScanBars({
  active = false,
  state = 'working',
  theme,
}: ScanBarsProps) {
  if (!active) return null

  const resolvedTheme =
    theme ??
    (typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-theme') === 'light'
      ? 'light'
      : 'dark')

  return (
    <span
      className="thinking-orb-wrap inline-flex items-center justify-center shrink-0"
      data-active="true"
      data-orb-state={state}
      aria-hidden="true"
    >
      <ThinkingOrb
        state={state}
        size={20}
        theme={resolvedTheme}
        aria-hidden="true"
      />
    </span>
  )
}
