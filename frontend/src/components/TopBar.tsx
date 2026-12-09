import { useRef, type KeyboardEvent } from 'react'
import { EnginePopover } from '@/components/EnginePopover'
import SwitchButton from '@/components/kokonutui/switch-button'
import type { ThemeMode, WorkspaceMode } from '../types/api'

export type { ThemeMode }

interface TopBarProps {
  mode: WorkspaceMode
  onSelectMode: (mode: WorkspaceMode) => void
  showModeTabs?: boolean
  transparent?: boolean
  onGoHome?: () => void
  theme: ThemeMode
  onToggleTheme: () => void
}

const MODE_TABS: ReadonlyArray<{ id: WorkspaceMode; label: string }> = [
  { id: 'chat', label: 'Chat' },
  { id: 'search', label: 'Search' },
]

export function TopBar({
  mode,
  onSelectMode,
  showModeTabs = true,
  transparent = false,
  onGoHome,
  theme,
  onToggleTheme,
}: TopBarProps) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

  const handleKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % MODE_TABS.length
    else if (event.key === 'ArrowLeft')
      nextIndex = (index - 1 + MODE_TABS.length) % MODE_TABS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = MODE_TABS.length - 1

    if (nextIndex !== null) {
      event.preventDefault()
      tabRefs.current[nextIndex]?.focus()
    }
  }

  return (
    <header
      className={
        transparent
          ? 'fixed top-0 inset-x-0 z-20 bg-transparent border-b-0 min-h-[52px]'
          : 'bg-[var(--surface-1)] border-b border-[var(--line)] min-h-[52px]'
      }
    >
      <div className="max-w-[1840px] mx-auto px-4 min-h-[52px] flex items-center justify-between gap-3">
        {/* Left: Brand + Clean Text-Only Chat | Search Switcher */}
        <div className="flex items-center gap-4 min-w-0">
          <button
            type="button"
            onClick={onGoHome}
            className="flex items-center gap-2.5 shrink-0 bg-transparent border-0 p-0 cursor-pointer hover:opacity-85 transition-opacity"
            title="Return to Audit Trail start screen"
          >
            <span
              className="size-2.5 rounded-[3px] inline-block bg-[var(--brand)] shrink-0"
              aria-hidden="true"
            />
            <h1 className="m-0 text-[14px] font-semibold tracking-tight text-[var(--ink)] whitespace-nowrap">
              Audit Trail
            </h1>
          </button>

          {showModeTabs && (
            <div
              role="tablist"
              aria-label="Workspace mode"
              className="inline-flex items-center p-0.5 rounded-lg border border-[var(--line)] bg-[var(--surface-0)] gap-0.5"
            >
              {MODE_TABS.map((tab, idx) => {
                const selected = mode === tab.id
                return (
                  <button
                    key={tab.id}
                    ref={(el) => {
                      tabRefs.current[idx] = el
                    }}
                    id={`mode-tab-${tab.id}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => onSelectMode(tab.id)}
                    onKeyDown={(e) => handleKeyDown(e, idx)}
                    className={`px-3 py-1 rounded-md text-[12px] font-medium cursor-pointer transition-all duration-150 active:scale-[0.98] ${
                      selected
                        ? 'bg-[var(--brand)] text-[var(--brand-ink)] shadow-xs'
                        : 'text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-2)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Right: Relate engine popover + animated theme switch */}
        <div className="flex items-center gap-2 ml-auto">
          <EnginePopover />
          <SwitchButton
            size="sm"
            showLabel={false}
            theme={theme}
            onThemeChange={() => onToggleTheme()}
          />
        </div>
      </div>
    </header>
  )
}
