import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  FileSearch,
  Loader2,
  Network,
  SlidersHorizontal,
} from 'lucide-react'
import { searchEvidence } from '../api/client'
import type {
  InspectionClassification,
  FiltersResponse,
  SearchHit,
  SearchMode,
  SearchResponse,
  SearchScope,
  ThemeMode,
} from '../types/api'
import AIToolCalls, { type ToolCallItem } from '@/components/kokonutui/ai-tool-calls'
import ScrollIndex from '@/components/kokonutui/scroll-index'
import { FullscreenToggleButton } from './FullscreenToggleButton'
import { ClassificationBadge } from './FdaDashboardBadges'
import { ScanBars } from './ScanBars'

interface SearchPanelProps {
  filters: FiltersResponse | null
  activeHitId: string | null
  initialQuery?: string
  theme?: ThemeMode
  isFullscreen?: boolean
  onToggleFullscreen?: () => void
  onInspectHit: (hit: SearchHit) => void
  onExploreFeiGraph: (fei: string) => void
}

const SCOPE_OPTIONS: ReadonlyArray<{ value: SearchScope; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'observations', label: 'Observations' },
  { value: '483_docs', label: 'Form 483s' },
  { value: 'warning_letters', label: 'Warning Letters' },
  { value: 'recalls', label: 'Recalls' },
]

const MODE_OPTIONS: ReadonlyArray<{ value: SearchMode; label: string }> = [
  { value: 'hybrid', label: 'Hybrid' },
  { value: 'semantic', label: 'Semantic' },
  { value: 'fulltext', label: 'Fulltext' },
]

const QUICK_QUERIES = [
  'aseptic processing sterility environmental monitoring',
  'data integrity audit trail laboratory records',
  '21 CFR 211.192 unexplained discrepancy',
]

export function SearchPanel({
  filters,
  activeHitId,
  initialQuery,
  theme = 'dark',
  isFullscreen = false,
  onToggleFullscreen,
  onInspectHit,
  onExploreFeiGraph,
}: SearchPanelProps) {
  const queryId = useId()
  const countryId = useId()
  const productId = useId()
  const escId = useId()
  const classId = useId()

  const [query, setQuery] = useState(initialQuery?.trim() || QUICK_QUERIES[0])
  const [scope, setScope] = useState<SearchScope>('all')
  const [mode, setMode] = useState<SearchMode>('hybrid')
  const [country, setCountry] = useState('')
  const [productType, setProductType] = useState('')
  const [escalatedOnly, setEscalatedOnly] = useState(false)
  const [classification, setClassification] = useState<InspectionClassification | ''>('')
  const [showFilters, setShowFilters] = useState(false)

  const activeFilterCount =
    (mode !== 'hybrid' ? 1 : 0) +
    (country ? 1 : 0) +
    (productType ? 1 : 0) +
    (escalatedOnly ? 1 : 0) +
    (classification ? 1 : 0)

  const [response, setResponse] = useState<SearchResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const supportsNativeSwitch = useMemo(
    () =>
      typeof HTMLInputElement !== 'undefined' &&
      'switch' in HTMLInputElement.prototype,
    [],
  )

  const runSearch = async (overrides?: {
    query?: string
    scope?: SearchScope
    mode?: SearchMode
    country?: string
    productType?: string
    escalatedOnly?: boolean
    classification?: InspectionClassification | ''
  }) => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setLoading(true)
    setError(null)
    try {
      const data = await searchEvidence(
        {
          query: (overrides?.query ?? query).trim() || QUICK_QUERIES[0],
          scope: overrides?.scope ?? scope,
          mode: overrides?.mode ?? mode,
          country: (overrides?.country ?? country) || null,
          product_type: (overrides?.productType ?? productType) || null,
          escalated_only: overrides?.escalatedOnly ?? escalatedOnly,
          classification: (overrides?.classification ?? classification) || null,
          limit: 20,
        },
        controller.signal,
      )
      setResponse(data)
    } catch (err) {
      if ((err as Error).name === 'AbortError') return
      setError(err instanceof Error ? err.message : 'Search failed')
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  useEffect(() => {
    const seed = initialQuery?.trim()
    if (seed) {
      setQuery(seed)
      void runSearch({ query: seed })
    } else {
      void runSearch()
    }
    return () => abortRef.current?.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuery])

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    void runSearch()
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) {
      e.preventDefault()
    }
  }

  const results = response?.results ?? []
  const searchToolCalls = useMemo<ToolCallItem[]>(() => {
    if (!response?.executed_cypher?.length) return []
    return response.executed_cypher.map((q, idx) => {
      const compact = q.replace(/\s+/g, ' ').trim()
      return {
        id: `search-q-${idx}`,
        tool: 'search_index',
        done: 'Searched index',
        detail: compact.length > 96 ? `${compact.slice(0, 96)}…` : compact,
        code: q.trim(),
        result: `${response.elapsed_ms.toFixed(1)} ms`,
        state: 'output-available',
      }
    })
  }, [response?.executed_cypher, response?.elapsed_ms])

  return (
    <div className="flex flex-col h-full min-h-0 bg-[var(--surface-1)] border-r border-[var(--line)]">
      {/* Sub-header */}
      <div className="h-[46px] min-h-[46px] px-4 border-b border-[var(--line)] bg-[var(--surface-1)] flex flex-nowrap items-center justify-between gap-2 shrink-0">
        <span className="text-[13px] font-medium text-[var(--ink)] truncate">
          Records Search
        </span>
        <div className="flex items-center gap-2 shrink-0">
          <ScanBars active={loading} state="solving" theme={theme} />
          {onToggleFullscreen && (
            <FullscreenToggleButton
              paneName="Search"
              isFullscreen={isFullscreen}
              onToggle={onToggleFullscreen}
            />
          )}
        </div>
      </div>

      {/* Filter & Query Form */}
      <div className="p-3.5 border-b border-[var(--line)] bg-[var(--surface-2)]/50 space-y-2.5 shrink-0">
        <search>
          <form onSubmit={handleSubmit} className="space-y-2.5">
            {/* Clean Search Bar (No Leading Logo, Capitalized Placeholder) */}
            <div className="flex items-center gap-1.5 p-1 rounded-full border border-[var(--line-strong)] bg-[var(--surface-0)] focus-within:border-[var(--brand)] shadow-xs transition-colors">
              <div className="flex-1 min-w-0 relative flex items-center">
                <label htmlFor={queryId} className="visually-hidden">
                  Search Form 483s, observations, warning letters, and recalls
                </label>
                <input
                  id={queryId}
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={handleKeyDown}
                  enterKeyHint="search"
                  spellCheck={false}
                  placeholder="Search Firms, FEIs, 483s, Warning Letters, Recalls, or Citations"
                  className="input-bare w-full min-h-[34px] pl-4 pr-2.5 py-1 bg-transparent border-0 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="h-8 px-4 rounded-full bg-[var(--brand)] text-[var(--brand-ink)] hover:opacity-90 active:scale-[0.98] font-medium text-[12px] cursor-pointer disabled:opacity-50 transition-all duration-150 shrink-0"
              >
                {loading ? 'Searching' : 'Search'}
              </button>
            </div>

            {/* Quick Query Pills */}
            <div className="flex flex-wrap gap-1.5">
              {QUICK_QUERIES.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => {
                    setQuery(q)
                    void runSearch({ query: q })
                  }}
                  className="px-2.5 py-1 rounded-full border border-[var(--line)] bg-[var(--surface-0)]/80 text-[12px] font-normal text-[var(--ink-muted)] hover:border-[var(--line-strong)] hover:text-[var(--ink)] hover:bg-[var(--surface-2)] cursor-pointer truncate max-w-full transition-colors"
                >
                  {q}
                </button>
              ))}
            </div>

            {/* Primary Scope Track + Compact Collapsible Filters Trigger */}
            <div className="space-y-2 pt-0.5">
              <div className="flex items-start gap-1.5">
                <fieldset className="flex flex-wrap items-center gap-1 flex-1 min-w-0 p-1 rounded-xl border border-[var(--line)] bg-[var(--surface-0)]">
                  <legend className="visually-hidden">Index scope</legend>
                  {SCOPE_OPTIONS.map((opt) => {
                    const id = `search-scope-${opt.value}`
                    const checked = scope === opt.value
                    return (
                      <div key={opt.value} className="relative shrink-0">
                        <input
                          id={id}
                          type="radio"
                          name="search-scope"
                          value={opt.value}
                          checked={checked}
                          onChange={() => {
                            setScope(opt.value)
                            void runSearch({ scope: opt.value })
                          }}
                          className="scope-radio sr-only-control"
                        />
                        <label
                          htmlFor={id}
                          title={opt.label}
                          className={`flex items-center justify-center h-7 px-2.5 rounded-lg text-[12px] font-medium cursor-pointer whitespace-nowrap transition-all duration-150 ${
                            checked
                              ? 'bg-[var(--brand)] text-[var(--brand-ink)] shadow-xs'
                              : 'text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-2)]'
                          }`}
                        >
                          {opt.label}
                        </label>
                      </div>
                    )
                  })}
                </fieldset>

                <button
                  type="button"
                  aria-expanded={showFilters}
                  onClick={() => setShowFilters((v) => !v)}
                  className={`h-[38px] px-3 rounded-xl border text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors shrink-0 ${
                    showFilters || activeFilterCount > 0
                      ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                      : 'border-[var(--line)] bg-[var(--surface-0)] text-[var(--ink-muted)] hover:text-[var(--ink)] hover:border-[var(--line-strong)]'
                  }`}
                >
                  <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                  <span>Filters</span>
                  {activeFilterCount > 0 && (
                    <span className="inline-flex items-center justify-center h-4 min-w-4 px-1 rounded-full bg-[var(--brand)] text-[var(--brand-ink)] text-[10px] font-semibold leading-none tabular-nums">
                      {activeFilterCount}
                    </span>
                  )}
                </button>
              </div>

              {showFilters && (
                <div className="p-2.5 rounded-xl border border-[var(--line)] bg-[var(--surface-0)]/80 space-y-2">
                  <fieldset className="grid grid-cols-3 gap-1 w-full p-1 rounded-lg border border-[var(--line)] bg-[var(--surface-1)]">
                    <legend className="visually-hidden">Retrieval mode</legend>
                    {MODE_OPTIONS.map((opt) => {
                      const id = `search-mode-${opt.value}`
                      const checked = mode === opt.value
                      return (
                        <div key={opt.value} className="relative min-w-0">
                          <input
                            id={id}
                            type="radio"
                            name="search-mode"
                            value={opt.value}
                            checked={checked}
                            onChange={() => {
                              setMode(opt.value)
                              void runSearch({ mode: opt.value })
                            }}
                            className="scope-radio sr-only-control"
                          />
                          <label
                            htmlFor={id}
                            className={`flex items-center justify-center h-7 w-full px-2 rounded-md text-[12px] font-medium cursor-pointer truncate transition-all duration-150 ${
                              checked
                                ? 'bg-[var(--surface-3)] text-[var(--ink)] shadow-xs'
                                : 'text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-2)]'
                            }`}
                          >
                            {opt.label}
                          </label>
                        </div>
                      )
                    })}
                  </fieldset>

                  <div className="grid grid-cols-2 gap-1.5 w-full">
                    <label htmlFor={countryId} className="visually-hidden">
                      Country filter
                    </label>
                    <select
                      id={countryId}
                      value={country}
                      onChange={(e) => {
                        const next = e.target.value
                        setCountry(next)
                        void runSearch({ country: next })
                      }}
                      className="w-full h-8 px-2.5 rounded-lg border border-[var(--line)] bg-[var(--surface-1)] text-[12px] font-medium text-[var(--ink)] hover:border-[var(--line-strong)] transition-colors truncate"
                    >
                      <option value="">All Countries</option>
                      {(filters?.countries ?? []).map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>

                    <label htmlFor={productId} className="visually-hidden">
                      Product type filter
                    </label>
                    <select
                      id={productId}
                      value={productType}
                      onChange={(e) => {
                        const next = e.target.value
                        setProductType(next)
                        void runSearch({ productType: next })
                      }}
                      className="w-full h-8 px-2.5 rounded-lg border border-[var(--line)] bg-[var(--surface-1)] text-[12px] font-medium text-[var(--ink)] hover:border-[var(--line-strong)] transition-colors truncate"
                    >
                      <option value="">All Product Types</option>
                      {(filters?.product_types ?? []).map((pt) => (
                        <option key={pt} value={pt}>
                          {pt}
                        </option>
                      ))}
                    </select>

                    <label htmlFor={classId} className="visually-hidden">
                      Inspection classification filter
                    </label>
                    <select
                      id={classId}
                      value={classification}
                      onChange={(e) => {
                        const next = e.target.value as InspectionClassification | ''
                        setClassification(next)
                        void runSearch({ classification: next })
                      }}
                      title="FDA Data Dashboard inspection classification (OAI / VAI / NAI)"
                      className="w-full h-8 px-2.5 rounded-lg border border-[var(--line)] bg-[var(--surface-1)] text-[12px] font-medium text-[var(--ink)] hover:border-[var(--line-strong)] transition-colors truncate"
                    >
                      <option value="">All Classifications</option>
                      {(filters?.classifications ?? []).map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.value} ({c.count})
                        </option>
                      ))}
                    </select>

                    <div className="flex items-center justify-center gap-2 h-8 px-2.5 rounded-lg border border-[var(--line)] bg-[var(--surface-1)] hover:border-[var(--line-strong)] transition-colors">
                      <input
                        id={escId}
                        type="checkbox"
                        checked={escalatedOnly}
                        onChange={(e) => {
                          const next = e.target.checked
                          setEscalatedOnly(next)
                          void runSearch({ escalatedOnly: next })
                        }}
                        role={supportsNativeSwitch ? undefined : 'switch'}
                        className={supportsNativeSwitch ? undefined : 'switch-fallback'}
                        {...({ switch: '' } as Record<string, string>)}
                      />
                      <label
                        htmlFor={escId}
                        className="text-[12px] font-medium text-[var(--ink)] cursor-pointer select-none truncate"
                      >
                        Escalated Only
                      </label>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </form>
        </search>

        {searchToolCalls.length > 0 && (
          <AIToolCalls calls={searchToolCalls} className="max-w-none" />
        )}
      </div>

      {/* Results List with Kokonut ScrollIndex */}
      <ScrollIndex
        selector="article h3"
        className="flex-1 min-h-0 h-full border-0 rounded-none bg-[var(--surface-0)]/50"
        contentClassName="p-3.5 pr-11 space-y-2.5"
      >
        {error && (
          <div
            role="alert"
            className="rounded-xl border border-[var(--danger)]/50 bg-[var(--surface-2)] px-3.5 py-2.5 text-xs text-[var(--danger)]"
          >
            {error}
          </div>
        )}

        {response?.warning && (
          <div
            role="status"
            className="rounded-lg border border-[var(--brand-line)] bg-[var(--brand-soft)] px-3 py-1.5 text-[11px] font-mono text-[var(--brand)]"
          >
            {response.warning}
          </div>
        )}

        <div
          className="flex items-center justify-between text-[11px] font-mono text-[var(--ink-muted)]"
          role="status"
          aria-live="polite"
        >
          <span>
            {loading
              ? 'Querying RelateDB indexes...'
              : `${results.length} matches`}
          </span>
          {response && !loading && (
            <span className="tabular-nums">
              {response.elapsed_ms.toFixed(1)} ms
            </span>
          )}
        </div>

        {loading && results.length === 0 && (
          <div className="py-10 text-center text-xs text-[var(--ink-muted)]">
            <Loader2 className="size-5 animate-spin mx-auto mb-2 text-[var(--brand)]" aria-hidden="true" />
            Querying RelateDB...
          </div>
        )}

        {!loading && !error && response !== null && results.length === 0 && (
          <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)]/70 p-6 text-center space-y-2.5">
            <FileSearch
              className="size-6 mx-auto text-[var(--ink-muted)]"
              aria-hidden="true"
            />
            <div className="space-y-1">
              <p className="text-[13px] font-medium text-[var(--ink)] m-0">
                No matching FDA records
              </p>
              <p className="text-xs text-[var(--ink-muted)] leading-relaxed m-0 max-w-sm mx-auto">
                Try broader terms, switch to Hybrid or Semantic retrieval, or clear active scope and metadata filters.
              </p>
            </div>
            {(activeFilterCount > 0 || scope !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setScope('all')
                  setMode('hybrid')
                  setCountry('')
                  setProductType('')
                  setEscalatedOnly(false)
                  setClassification('')
                  void runSearch({
                    scope: 'all',
                    mode: 'hybrid',
                    country: '',
                    productType: '',
                    escalatedOnly: false,
                    classification: '',
                  })
                }}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-[var(--brand-line)] bg-[var(--brand-soft)] text-[var(--brand)] hover:border-[var(--brand)] text-xs font-medium cursor-pointer transition-colors"
              >
                Reset Filters
              </button>
            )}
          </div>
        )}

        {results.map((hit) => {
          const isSelected = activeHitId === hit.id
          const legalName =
            hit.fda_legal_name || hit.firm_name || 'Unknown Establishment'
          const pStart = hit.pdf_page ?? 1
          const pEnd = hit.pdf_page_end ?? pStart
          const pageLabel = pEnd > pStart ? `p.${pStart}–${pEnd}` : `p.${pStart}`

          return (
            <article
              key={`${hit.kind}-${hit.id}`}
              className={`rounded-xl border p-3.5 space-y-2 transition-all duration-150 hover:-translate-y-0.5 ${
                isSelected
                  ? 'border-[var(--brand)] bg-[var(--brand-soft)]/35 shadow-xs'
                  : 'border-[var(--line)] bg-[var(--surface-2)] hover:border-[var(--line-strong)]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="px-2 py-0.5 rounded-md border border-[var(--line-strong)] bg-[var(--surface-1)] text-[var(--brand)] font-mono uppercase">
                    {hit.kind}
                    {hit.observation_number != null
                      ? ` #${hit.observation_number}`
                      : ''}
                  </span>
                  <ClassificationBadge classification={hit.inspection_classification} />
                  {hit.fda_verified && (
                    <span className="inline-flex items-center gap-1 text-[var(--success)] font-medium">
                      <CheckCircle2 className="size-3" aria-hidden="true" />
                      Verified
                    </span>
                  )}
                  {hit.pdf_available && (
                    <button
                      type="button"
                      onClick={() => onInspectHit(hit)}
                      title={`Open PDF (${pageLabel}) in Inspector`}
                      className="px-1.5 py-0.5 rounded border border-[var(--brand-line)] bg-[var(--brand-soft)] text-[var(--brand)] hover:bg-[var(--brand)] hover:text-[var(--brand-ink)] font-mono cursor-pointer transition-colors"
                    >
                      PDF
                    </button>
                  )}
                </div>
                <span className="font-mono text-[var(--ink-muted)] tabular-nums">
                  {hit.score.toFixed(3)}
                </span>
              </div>

              <div>
                <h3 className="text-[14px] font-semibold text-[var(--ink)] m-0 leading-snug">
                  {legalName}
                </h3>
                <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11px] font-mono text-[var(--ink-muted)] mt-0.5">
                  {hit.fei_number && (
                    <span className="text-[var(--ink)]">FEI {hit.fei_number}</span>
                  )}
                  {hit.country && <span>{hit.country}</span>}
                  {hit.issue_date && <span>{hit.issue_date}</span>}
                </div>
              </div>

              {hit.escalation && (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border border-[var(--danger)]/40 bg-[var(--surface-1)] text-[11px] font-medium text-[var(--danger)]">
                  <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                  <span>
                    {hit.escalation.days_after_483 != null
                      ? `Escalated in ${hit.escalation.days_after_483}d → WL`
                      : 'Escalated → WL'}
                  </span>
                </div>
              )}

              {hit.cfr_citations && hit.cfr_citations.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {hit.cfr_citations.slice(0, 5).map((cfr) => (
                    <span
                      key={cfr}
                      className="px-2 py-0.5 rounded-md border border-[var(--line)] bg-[var(--surface-1)] font-mono text-[10px] text-[var(--rel)]"
                    >
                      {cfr}
                    </span>
                  ))}
                </div>
              )}

              {hit.snippet && (
                <p className="text-xs text-[var(--ink-muted)] line-clamp-2 m-0 leading-relaxed">
                  {hit.snippet}
                </p>
              )}

              <div className="flex flex-wrap gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => onInspectHit(hit)}
                  aria-label={
                    hit.kind === 'warning_letter'
                      ? `Inspect Warning Letter for ${legalName}`
                      : hit.inspection_id
                        ? `Inspect PDF ${pageLabel} for ${legalName}`
                        : `Inspect Evidence for ${legalName}`
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--brand-line)] bg-[var(--brand-soft)] text-[var(--brand)] hover:border-[var(--brand)] text-[11px] font-medium cursor-pointer transition-colors"
                >
                  <FileSearch className="size-3" aria-hidden="true" />
                  {hit.kind === 'warning_letter'
                    ? 'Inspect Warning Letter'
                    : hit.inspection_id
                      ? `Inspect PDF ${pageLabel}`
                      : 'Inspect Evidence'}
                </button>

                {hit.fei_number && (
                  <button
                    type="button"
                    onClick={() => onExploreFeiGraph(hit.fei_number!)}
                    aria-label={`View FEI Graph for ${legalName}`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-1)] text-[var(--ink-muted)] hover:text-[var(--ink)] text-[11px] font-medium cursor-pointer transition-colors"
                  >
                    <Network className="size-3" aria-hidden="true" />
                    FEI Graph
                  </button>
                )}
              </div>
            </article>
          )
        })}
      </ScrollIndex>
    </div>
  )
}
