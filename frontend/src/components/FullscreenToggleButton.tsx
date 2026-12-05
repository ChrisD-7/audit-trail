import { Maximize2, Minimize2 } from 'lucide-react'

interface FullscreenToggleButtonProps {
  paneName: string
  isFullscreen: boolean
  onToggle: () => void
  ariaLabel?: string
  title?: string
  iconClassName?: string
  className?: string
}

export function FullscreenToggleButton({
  paneName,
  isFullscreen,
  onToggle,
  ariaLabel,
  title,
  iconClassName = 'size-3.5',
  className = 'inline-flex items-center justify-center size-7 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] text-[var(--ink-muted)] hover:text-[var(--ink)] hover:border-[var(--line-strong)] cursor-pointer transition-colors shrink-0',
}: FullscreenToggleButtonProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={
        ariaLabel ??
        (isFullscreen
          ? `Exit ${paneName} fullscreen`
          : `Fullscreen ${paneName} pane`)
      }
      title={
        title ??
        (isFullscreen ? 'Exit fullscreen (Esc)' : `Fullscreen ${paneName}`)
      }
      className={className}
    >
      {isFullscreen ? (
        <Minimize2 className={iconClassName} aria-hidden="true" />
      ) : (
        <Maximize2 className={iconClassName} aria-hidden="true" />
      )}
    </button>
  )
}
