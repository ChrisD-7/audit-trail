import { useState, type FormEvent } from 'react'
import { BorderBeam } from 'border-beam'
import DotField from '@/components/kokonutui/dot-field'
import TypewriterTitle from '@/components/kokonutui/type-writer'
import {
  Activity,
  ArrowUp,
  FileWarning,
  ScanSearch,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react'
import type { HealthCounts, ThemeMode, WorkspaceMode } from '../types/api'
import { FALLBACK_PRESETS } from '../lib/presets'

interface LandingHeroProps {
  mode: WorkspaceMode
  onSelectMode: (mode: WorkspaceMode) => void
  onSubmitPrompt: (prompt: string, selectedMode: WorkspaceMode) => void
  counts: HealthCounts | null
  theme: ThemeMode
}

const TYPEWRITER_SEQUENCES = [
  { text: 'FEIs', deleteAfter: true },
  { text: 'Form 483s', deleteAfter: true },
  { text: 'Warning Letters', deleteAfter: true },
  { text: 'Recalls', deleteAfter: true },
]

const CHAT_SUGGESTION_ICONS = [TrendingUp, ShieldAlert, Activity] as const

const CHAT_SUGGESTIONS = FALLBACK_PRESETS.slice(0, 3).map((preset, idx) => ({
  label: preset.shortLabel,
  prompt: preset.question,
  icon: CHAT_SUGGESTION_ICONS[idx] ?? Activity,
}))

const SEARCH_SUGGESTIONS: ReadonlyArray<{
  label: string
  prompt: string
  icon: typeof ScanSearch
}> = [
  {
    label: 'Sterility Failure Endotoxin',
    prompt: 'Sterility Failure Endotoxin',
    icon: ScanSearch,
  },
  {
    label: 'Data Integrity Audit Trail Deleted',
    prompt: 'Data Integrity Audit Trail Deleted',
    icon: ShieldAlert,
  },
  {
    label: '21 CFR 211.192 Investigation',
    prompt: '21 CFR 211.192 Investigation',
    icon: FileWarning,
  },
  {
    label: 'Environmental Monitoring ISO 5',
    prompt: 'Environmental Monitoring ISO 5',
    icon: Activity,
  },
]

export function LandingHero({
  mode,
  onSelectMode,
  onSubmitPrompt,
  counts,
  theme,
}: LandingHeroProps) {
  const [prompt, setPrompt] = useState('')

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const clean = prompt.trim()
    if (!clean) return
    onSubmitPrompt(clean, mode)
  }

  const suggestions = mode === 'chat' ? CHAT_SUGGESTIONS : SEARCH_SUGGESTIONS

  return (
    <main
      id="workspace-main"
      tabIndex={-1}
      className="flex-1 min-h-0 flex flex-col bg-[var(--surface-0)] focus:outline-none overflow-hidden"
    >
      <DotField
        spacing={14}
        interactive={false}
        seed={42}
        className="flex-1 min-h-0 w-full flex-col justify-start pt-[20vh] sm:pt-[22vh] pb-12 px-6 overflow-y-auto"
      >
        {/* Soft center radial scrim so moving dots stay calm behind centered text */}
        <div
          aria-hidden="true"
          style={{
            background:
              theme === 'dark'
                ? 'radial-gradient(ellipse 760px 440px at 50% 50%, rgba(9, 9, 11, 0.92) 32%, rgba(9, 9, 11, 0.65) 65%, transparent 100%)'
                : 'radial-gradient(ellipse 760px 440px at 50% 50%, rgba(243, 244, 246, 0.95) 36%, rgba(243, 244, 246, 0.75) 68%, transparent 100%)',
          }}
          className="pointer-events-none absolute inset-0 z-[1]"
        />
        <div className="relative z-10 w-full max-w-[680px] mx-auto flex flex-col items-center text-center">
          {/* Typewriter Heading */}
          <h2 className="m-0 mb-8 text-[28px] sm:text-[36px] font-medium tracking-tight text-[var(--ink)] text-center leading-tight inline-flex flex-wrap items-baseline justify-center gap-x-2.5">
            <span>Ask about</span>
            <TypewriterTitle
              as="span"
              reserveWidth={false}
              sequences={TYPEWRITER_SEQUENCES}
              typingSpeed={55}
              deleteSpeed={32}
              pauseBeforeDelete={1400}
              loopDelay={500}
              autoLoop
              naturalVariance
              className="inline-flex w-auto font-sans text-[var(--ink)] tracking-tight"
              textClassName="text-[28px] sm:text-[36px] font-medium leading-tight pr-[0.12em]"
            />
          </h2>

          {/* Unified Pill Prompt Bar with Balanced Monochromatic Outside Pulse */}
          <form onSubmit={handleSubmit} className="w-full">
            <BorderBeam
              size="pulse-outside"
              colorVariant="mono"
              theme={theme}
              active
              strength={0.9}
              className="w-full rounded-full mono-pulse-boost"
            >
              <div className="w-full flex items-center gap-3 pl-5 pr-2.5 py-2 rounded-full border border-[var(--line-strong)] bg-[var(--surface-1)] focus-within:border-[var(--brand)] shadow-lg transition-colors">
                <input
                  type="text"
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  autoFocus
                  maxLength={600}
                  placeholder="Where should we start?"
                  aria-label={
                    mode === 'chat'
                      ? 'Ask Audit Trail a regulatory question'
                      : 'Search FDA records in Audit Trail'
                  }
                  className="input-bare flex-1 min-w-0 bg-transparent border-0 py-2 text-[14.5px] text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:outline-none"
                />

                <button
                  type="submit"
                  disabled={!prompt.trim()}
                  aria-label={mode === 'chat' ? 'Start Chat' : 'Run Search'}
                  className="size-9 rounded-full bg-[var(--brand)] text-[var(--brand-ink)] hover:opacity-90 active:scale-[0.96] disabled:opacity-30 inline-flex items-center justify-center cursor-pointer transition-all duration-150 shrink-0"
                >
                  <ArrowUp className="size-4" strokeWidth={2} aria-hidden="true" />
                </button>
              </div>
            </BorderBeam>
          </form>

          {/* Centered Chat | Search Mode Toggle */}
          <div
            role="tablist"
            aria-label="Choose workspace mode"
            className="mt-4 inline-flex items-center gap-1"
          >
            <button
              id="landing-mode-chat"
              type="button"
              role="tab"
              aria-selected={mode === 'chat'}
              onClick={() => onSelectMode('chat')}
              className={`px-4 py-1.5 rounded-full text-[13px] font-medium cursor-pointer transition-all duration-150 ${
                mode === 'chat'
                  ? 'bg-[var(--surface-3)] text-[var(--ink)] border border-[var(--line-strong)] shadow-xs'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink)] border border-transparent'
              }`}
            >
              Chat
            </button>
            <button
              id="landing-mode-search"
              type="button"
              role="tab"
              aria-selected={mode === 'search'}
              onClick={() => onSelectMode('search')}
              className={`px-4 py-1.5 rounded-full text-[13px] font-medium cursor-pointer transition-all duration-150 ${
                mode === 'search'
                  ? 'bg-[var(--surface-3)] text-[var(--ink)] border border-[var(--line-strong)] shadow-xs'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink)] border border-transparent'
              }`}
            >
              Search
            </button>
          </div>

          {/* Centered Suggestion Rows (fixed min-height prevents layout jump when toggling Chat <-> Search) */}
          <div className="mt-8 w-full max-w-[560px] min-h-[168px] flex flex-col items-center justify-start gap-1">
            {suggestions.map((item) => {
              const Icon = item.icon
              return (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => onSubmitPrompt(item.prompt, mode)}
                  className="group w-full flex items-center justify-center gap-2.5 px-4 py-2 text-center text-[13.5px] text-[var(--ink-muted)] hover:text-[var(--ink)] bg-transparent border-0 outline-none focus-visible:outline-none cursor-pointer transition-colors duration-150"
                >
                  <Icon
                    className="size-4 text-[var(--ink-muted)] group-hover:text-[var(--ink)] shrink-0 transition-colors"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span className="truncate">{item.label}</span>
                </button>
              )
            })}
          </div>

          {/* Subtle Corpus Footnote */}
          {counts && (
            <p className="mt-10 text-[11px] font-mono text-[var(--ink-muted)]/80 tabular-nums text-center">
              {counts.inspections.toLocaleString()} Form 483s ·{' '}
              {counts.observations.toLocaleString()} Observations ·{' '}
              {counts.warning_letters.toLocaleString()} Warning Letters
              {typeof counts.recalls === 'number' && counts.recalls > 0
                ? ` · ${counts.recalls.toLocaleString()} Recalls`
                : ''}
            </p>
          )}
        </div>
      </DotField>
    </main>
  )
}
