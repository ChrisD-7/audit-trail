import {
  useId,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  ArrowUp,
  PlusCircle,
} from 'lucide-react'
import { Orb } from '@/components/aicss/Orb'
import { buildPdfUrl, buildWlPdfUrl } from '../api/client'
import { FALLBACK_PRESETS } from '../lib/presets'
import type {
  AgentCitation,
  ChatTurn,
  FiltersResponse,
  HealthCounts,
  ThemeMode,
} from '../types/api'
import { BorderBeam } from 'border-beam'
import type { OrbState } from 'thinking-orbs'
import { TextResponse } from '@/components/aicss/TextResponse'
import AICitations, {
  type AnswerPart,
  type CitationSource,
} from '@/components/kokonutui/ai-citations'
import AILoadingState, { type AgentStep } from '@/components/kokonutui/ai-loading'
import AIToolCalls, { type ToolCallItem } from '@/components/kokonutui/ai-tool-calls'
import ScrollIndex from '@/components/kokonutui/scroll-index'
import { FullscreenToggleButton } from './FullscreenToggleButton'
import { ScanBars } from './ScanBars'

const REMARK_PLUGINS = [remarkGfm]

const MARKDOWN_COMPONENTS: Components = {
  table: ({ children }) => (
    <div className="my-3 w-full overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--surface-2)] shadow-xs">
      <table className="w-full min-w-max border-collapse text-[12.5px] tabular-nums">
        {children}
      </table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-[var(--surface-2)] text-[var(--ink-muted)]">
      {children}
    </thead>
  ),
  tbody: ({ children }) => (
    <tbody className="bg-[var(--surface-1)] divide-y divide-[var(--line)]/60">
      {children}
    </tbody>
  ),
  th: ({ children }) => (
    <th className="px-3 py-2 text-left text-[11.5px] font-medium whitespace-nowrap border-b border-[var(--line)]">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="px-3 py-2 align-top whitespace-nowrap text-[var(--ink)]">
      {children}
    </td>
  ),
}

function phaseToOrbState(phase?: string): OrbState {
  switch (phase) {
    case 'tool':
      return 'solving'
    case 'hydrating':
      return 'connecting'
    case 'synthesizing':
      return 'composing'
    default:
      return 'working'
  }
}

function buildLoadingSteps(turn: ChatTurn): AgentStep[] {
  const isFinished = turn.status === 'done'
  const isError = turn.status === 'error'
  const phase = turn.streamStatus?.phase ?? 'thinking'
  const phaseOrder = ['thinking', 'tool', 'hydrating', 'synthesizing']
  const currentIdx = Math.max(0, phaseOrder.indexOf(phase))

  const executed = turn.response?.executed_queries ?? turn.streamSteps ?? []
  const completedToolLines = executed.map((s) => {
    const rc = s.row_count ?? 0
    const ms = s.elapsed_ms ?? 0
    return `${s.tool.replace(/_/g, ' ')} · ${rc} ${rc === 1 ? 'row' : 'rows'} (${ms.toFixed(1)} ms)`
  })

  const statusFor = (idx: number): AgentStep['status'] => {
    if (isFinished) return 'done'
    if (isError) return idx <= currentIdx ? 'error' : 'pending'
    return idx < currentIdx ? 'done' : idx === currentIdx ? 'running' : 'pending'
  }

  return [
    {
      id: 'plan',
      label: 'Planning regulatory queries',
      status: statusFor(0),
      detail:
        currentIdx === 0 && turn.streamStatus?.message
          ? [turn.streamStatus.message]
          : ['Analyzing question and FDA entities'],
    },
    {
      id: 'search',
      label: 'Searching graph & indexes',
      status: statusFor(1),
      detail:
        completedToolLines.length > 0
          ? completedToolLines
          : [turn.streamStatus?.message ?? 'Querying Form 483s, Warning Letters & Recalls'],
    },
    {
      id: 'hydrate',
      label: 'Building RelateGraph subgraph',
      status: statusFor(2),
      detail: [
        turn.graphNodes.length > 0
          ? `Hydrated ${turn.graphNodes.length} nodes & ${turn.graphEdges.length} relationships`
          : 'Linking establishments, inspections, Warning Letters & recalls',
      ],
    },
    {
      id: 'synthesize',
      label: 'Writing grounded briefing',
      status: statusFor(3),
      detail: ['Formatting ASD-STE100 summary & PDF page citations'],
    },
  ]
}

function buildToolCalls(
  queries:
    | Array<{
        tool: string
        cypher?: string | null
        elapsed_ms?: number | null
        row_count?: number | null
      }>
    | undefined,
): ToolCallItem[] {
  if (!queries || queries.length === 0) return []
  return queries.map((q, idx) => {
    const cleanCypher = (q.cypher ?? '').replace(/\s+/g, ' ').trim()
    const toolLabel =
      q.tool === 'vector_search_relate'
        ? 'Vector search'
        : q.tool === 'get_establishment_history'
          ? 'Establishment history'
          : 'Graph query'
    const rc = q.row_count ?? 0
    const ms = q.elapsed_ms ?? 0
    return {
      id: `q-${idx}-${q.tool}`,
      tool: q.tool === 'run_readonly_cypher' ? 'search_graph' : q.tool,
      done: toolLabel,
      detail: cleanCypher.length > 96 ? `${cleanCypher.slice(0, 96)}…` : cleanCypher,
      code: (q.cypher ?? '').trim() || undefined,
      result: `${rc} ${rc === 1 ? 'row' : 'rows'} · ${ms.toFixed(1)} ms`,
      state: 'output-available' as const,
    }
  })
}

function buildKokonutCitationData(citations: AgentCitation[]): {
  parts: AnswerPart[]
  sources: CitationSource[]
} {
  const sources: CitationSource[] = citations.map((cite, idx) => {
    const id = `cite-${idx}`
    const isWl = Boolean(cite.warning_letter_id || cite.marcs_id)
    const wlKey = cite.warning_letter_id || (cite.marcs_id ? `CMS:${cite.marcs_id}` : '')
    const url = isWl
      ? buildWlPdfUrl(wlKey)
      : cite.pdf_stem
        ? buildPdfUrl(cite.pdf_stem, cite.pdf_page ?? 1)
        : cite.source_url || cite.fda_media_url || '#'
    const site = isWl
      ? `WL ${cite.marcs_id || cite.warning_letter_id}`
      : cite.pdf_page != null
        ? `Form 483 · p.${cite.pdf_page}`
        : 'Form 483'
    const title =
      cite.fda_legal_name ||
      cite.firm_name ||
      (cite.fei_number ? `FEI ${cite.fei_number}` : formatCitationChip(cite))
    const snippetParts: string[] = []
    if (cite.fei_number) snippetParts.push(`FEI ${cite.fei_number}`)
    if (cite.observation_number != null) snippetParts.push(`Obs #${cite.observation_number}`)
    if (cite.pdf_page != null) snippetParts.push(`Page ${cite.pdf_page}`)
    if (cite.label) snippetParts.push(cite.label)
    return {
      id,
      title,
      url,
      site,
      snippet: snippetParts.join(' · ') || 'Verified FDA record in Audit Trail.',
    }
  })

  const parts: AnswerPart[] = [
    {
      text: `Grounded in ${sources.length} FDA ${sources.length === 1 ? 'record' : 'records'}`,
      cite: sources.map((s) => s.id),
    },
  ]
  return { parts, sources }
}

const MAX_QUESTION_CHARS = 600

interface ChatWorkspaceProps {
  turns: ChatTurn[]
  activeTurnId: string | null
  isQuerying: boolean
  counts: HealthCounts | null
  filters: FiltersResponse | null
  remainingQuota: number | null
  theme?: ThemeMode
  isFullscreen?: boolean
  onToggleFullscreen?: () => void
  onSubmitQuestion: (question: string) => void
  onSelectTurn: (turnId: string) => void
  onClearChat: () => void
  onOpenCitation: (citation: AgentCitation) => void
}

function formatCitationChip(cite: AgentCitation): string {
  if (cite.label) return cite.label
  const parts: string[] = []
  if (cite.fei_number) parts.push(`FEI ${cite.fei_number}`)
  else if (cite.firm_name) parts.push(cite.firm_name)
  if (cite.observation_number != null) parts.push(`Obs #${cite.observation_number}`)
  if (cite.pdf_page != null) parts.push(`p.${cite.pdf_page}`)
  if (cite.warning_letter_id || cite.marcs_id) {
    parts.push(`WL ${cite.marcs_id || cite.warning_letter_id}`)
  }
  return parts.join(' · ') || 'Evidence Record'
}

export function ChatWorkspace({
  turns,
  activeTurnId,
  isQuerying,
  counts,
  filters,
  remainingQuota,
  theme = 'dark',
  isFullscreen = false,
  onToggleFullscreen,
  onSubmitQuestion,
  onSelectTurn,
  onClearChat,
  onOpenCitation,
}: ChatWorkspaceProps) {
  const promptId = useId()
  const [draft, setDraft] = useState('')

  const presets =
    filters?.preset_questions && filters.preset_questions.length > 0
      ? filters.preset_questions
      : FALLBACK_PRESETS
  const completedTurnCount = turns.filter((t) => t.status === 'done').length

  const submitDraft = () => {
    const clean = draft.trim().slice(0, MAX_QUESTION_CHARS)
    if (!clean || isQuerying) return
    setDraft('')
    onSubmitQuestion(clean)
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    submitDraft()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      if (event.nativeEvent.isComposing || event.keyCode === 229) return
      submitDraft()
    }
  }

  return (
    <div className="flex flex-col h-full min-h-0 bg-[var(--surface-1)] border-r border-[var(--line)]">
      {/* Thread Controls */}
      {(turns.length > 0 || isQuerying || onToggleFullscreen) && (
        <div className="h-[46px] min-h-[46px] px-4 border-b border-[var(--line)] bg-[var(--surface-1)] flex flex-nowrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <ScanBars active={isQuerying} theme={theme} />
            {turns.length > 0 ? (
              <span
                className="px-2 py-0.5 rounded-md border border-[var(--line)] bg-[var(--surface-2)] text-[11px] font-mono text-[var(--ink-muted)] tabular-nums truncate"
                title="Completed turns retained in follow-up conversation memory (up to 3 turns)"
              >
                Context: {completedTurnCount}{' '}
                {completedTurnCount === 1 ? 'turn' : 'turns'}
              </span>
            ) : (
              <span className="text-[13px] font-medium text-[var(--ink)] truncate">
                Agent Console
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {turns.length > 0 && (
              <button
                type="button"
                onClick={onClearChat}
                className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] hover:border-[var(--line-strong)] cursor-pointer transition-colors whitespace-nowrap"
              >
                <PlusCircle className="size-3.5" aria-hidden="true" />
                New Thread
              </button>
            )}
            {onToggleFullscreen && (
              <FullscreenToggleButton
                paneName="Chat"
                isFullscreen={isFullscreen}
                onToggle={onToggleFullscreen}
              />
            )}
          </div>
        </div>
      )}

      {/* Scrollable Multi-Turn Conversation Feed with Kokonut ScrollIndex */}
      <ScrollIndex
        selector="[data-scroll-item='true'], h2, h3"
        className="flex-1 min-h-0 h-full border-0 rounded-none bg-[var(--surface-0)]/50"
        contentClassName="p-4 pr-11 space-y-4"
      >
        {turns.length === 0 ? (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--brand)] m-0">
                Multi-Hop RelateDB GraphRAG
              </p>
              <h2 className="text-[18px] font-semibold text-[var(--ink)] tracking-tight leading-snug m-0">
                {counts
                  ? `Ask across ${counts.inspections.toLocaleString()} Form 483s, ${counts.observations.toLocaleString()} observations & ${counts.warning_letters.toLocaleString()} Warning Letters.`
                  : 'Ask across FDA Form 483s, observations & Warning Letters.'}
              </h2>
              <p className="text-[13px] text-[var(--ink-muted)] leading-relaxed m-0">
                Every query runs vector + Cypher traversals in RelateDB, builds the live entity graph in the center pane, and links directly to exact Form 483 PDF pages.
              </p>
            </div>

            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-[var(--ink-muted)]">
                <span>Starter Investigations (Cached · Instant)</span>
              </div>
              <div className="grid grid-cols-1 gap-2">
                {presets.slice(0, 7).map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={isQuerying}
                    onClick={() => onSubmitQuestion(preset.question)}
                    className="text-left p-3.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] hover:border-[var(--brand)] hover:bg-[var(--surface-3)] hover:-translate-y-0.5 active:translate-y-0 transition-all duration-150 cursor-pointer space-y-1 disabled:opacity-50"
                  >
                    <div className="text-[13px] font-semibold text-[var(--brand)]">
                      {preset.title}
                    </div>
                    <div className="text-[12px] text-[var(--ink-muted)] leading-relaxed">
                      {preset.question}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          turns.map((turn) => {
            const isActiveTurn = turn.id === activeTurnId
            const resp = turn.response
            const hasGraph = turn.graphNodes.length > 0

            return (
              <article
                key={turn.id}
                className="space-y-4 pb-5 border-b border-[var(--line)]/60 last:border-b-0"
              >
                {/* Standalone Right-Aligned User Message Bubble */}
                <div className="flex justify-end">
                  <div
                    data-scroll-item="true"
                    onClick={hasGraph ? () => onSelectTurn(turn.id) : undefined}
                    className={`max-w-[85%] rounded-2xl rounded-br-md bg-[var(--surface-3)] px-4 py-2.5 text-[14px] text-[var(--ink)] leading-snug ${
                      hasGraph ? 'cursor-pointer hover:bg-[var(--surface-2)] transition-colors' : ''
                    }`}
                  >
                    {turn.question}
                  </div>
                </div>

                {/* Persistent Left-Aligned AI Loading Steps (stays expandable after completion) */}
                {(turn.status === 'pending' || turn.status === 'done') && (
                  <div
                    aria-live={turn.status === 'pending' ? 'polite' : undefined}
                    className="w-full space-y-1.5"
                  >
                    {turn.status === 'pending' && (
                      <div className="flex items-center gap-2 text-xs text-[var(--ink-muted)]">
                        <ScanBars active state={phaseToOrbState(turn.streamStatus?.phase)} theme={theme} />
                        <span className="truncate text-[var(--ink)] font-medium">
                          {turn.streamStatus?.message ?? 'Searching Audit Trail regulatory graph'}
                        </span>
                      </div>
                    )}
                    <AILoadingState
                      steps={buildLoadingSteps(turn)}
                      collapseWhenDone={turn.status === 'done'}
                      className="max-w-none"
                    />
                  </div>
                )}

                {turn.status === 'error' && (
                  <div
                    role="alert"
                    className="rounded-xl border border-[var(--danger)]/50 bg-[var(--surface-1)] px-3.5 py-2.5 text-xs text-[var(--danger)] space-y-2"
                  >
                    <div>{turn.error}</div>
                    {turn.errorStatus !== 429 && (
                      <div className="flex flex-wrap gap-1.5">
                        {presets.slice(0, 3).map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => onSubmitQuestion(p.question)}
                            className="px-2.5 py-1 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-3)] text-[var(--ink)] hover:border-[var(--brand)] text-[11px] font-medium cursor-pointer"
                          >
                            Try preset: {p.title}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {turn.status === 'done' && resp && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[var(--ink-muted)] pb-1 tabular-nums">
                      <div className="flex items-center gap-2">
                        {hasGraph && (
                          <button
                            type="button"
                            onClick={() => onSelectTurn(turn.id)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[10.5px] font-medium cursor-pointer transition-colors ${
                              isActiveTurn
                                ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                                : 'border-[var(--line)] bg-[var(--surface-2)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
                            }`}
                          >
                            <Orb variant="S5" size={14} label="Graph nodes" />
                            <span>{turn.graphNodes.length} nodes</span>
                          </button>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span>RelateDB: {resp.relate_ms.toFixed(1)} ms</span>
                        <span>·</span>
                        <span>Total: {resp.elapsed_ms.toFixed(0)} ms</span>
                      </div>
                    </div>

                    <TextResponse>
                      <div className="agent-markdown">
                        <ReactMarkdown
                          remarkPlugins={REMARK_PLUGINS}
                          components={MARKDOWN_COMPONENTS}
                        >
                          {resp.answer}
                        </ReactMarkdown>
                      </div>
                    </TextResponse>

                    {resp.citations && resp.citations.length > 0 && (() => {
                      const { parts, sources } = buildKokonutCitationData(resp.citations)
                      return (
                        <div className="pt-2">
                          <AICitations
                            parts={parts}
                            sources={sources}
                            onSelectSource={(src) => {
                              const idx = Number(src.id.replace('cite-', ''))
                              const cite = resp.citations[idx]
                              if (cite) onOpenCitation(cite)
                            }}
                            className="max-w-none text-[13px]"
                          />
                        </div>
                      )
                    })()}

                    {resp.executed_queries && resp.executed_queries.length > 0 && (
                      <div className="pt-2 border-t border-[var(--line)]">
                        <AIToolCalls
                          calls={buildToolCalls(resp.executed_queries)}
                          className="max-w-none"
                        />
                      </div>
                    )}
                  </div>
                )}
              </article>
            )
          })
        )}
      </ScrollIndex>

      {/* Compact Rounded Bottom Composer */}
      <form
        onSubmit={handleSubmit}
        className="bg-[var(--surface-1)] px-3 py-2.5 shrink-0"
      >
        <BorderBeam
          size="pulse-outside"
          colorVariant="mono"
          active={isQuerying}
          strength={0.9}
          theme={theme}
          className={isQuerying ? 'rounded-3xl mono-pulse-boost' : undefined}
        >
          <div className="rounded-3xl bg-[var(--surface-2)]/90 focus-within:bg-[var(--surface-2)] transition-colors px-3.5 py-2 space-y-1.5 shadow-sm">
          <label htmlFor={promptId} className="visually-hidden">
            Ask Audit Trail GraphRAG question
          </label>
          <textarea
            id={promptId}
            rows={1}
            maxLength={MAX_QUESTION_CHARS}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask a question or follow up"
            className="input-bare w-full min-h-[28px] max-h-[110px] px-0.5 py-0.5 bg-transparent border-0 text-[13.5px] leading-snug text-[var(--ink)] placeholder:text-[var(--ink-muted)] resize-none focus:outline-none"
          />

          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">
              {remainingQuota != null
                ? `${remainingQuota} live/day left`
                : '5 live/day · presets free'}
            </span>

            <div className="flex items-center gap-2 shrink-0">
              {draft.length >= 450 && (
                <span
                  className={`text-[11px] tabular-nums ${
                    draft.length >= 585
                      ? 'text-[var(--danger)]'
                      : 'text-[var(--ink-muted)]'
                  }`}
                  aria-live="polite"
                >
                  {draft.length}/{MAX_QUESTION_CHARS}
                </span>
              )}
              <button
                type="submit"
                disabled={isQuerying || !draft.trim()}
                className="h-7 px-3 rounded-full bg-[var(--brand)] text-[var(--brand-ink)] hover:opacity-90 active:scale-[0.98] disabled:opacity-40 text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer transition-all duration-150 shrink-0"
              >
                <span>{isQuerying ? 'Running' : 'Send'}</span>
                {!isQuerying && <ArrowUp className="size-3.5" aria-hidden="true" />}
              </button>
            </div>
          </div>
        </div>
        </BorderBeam>
      </form>
    </div>
  )
}
