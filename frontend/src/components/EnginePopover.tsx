import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Check, Copy, Database } from 'lucide-react'
import { getEngine } from '../api/client'
import type { EngineIndex, EngineResponse } from '../types/api'

const MAX_LABELS = 10
const MAX_REL_TYPES = 8

const INDEX_GROUPS: ReadonlyArray<{ type: string; title: string }> = [
  { type: 'VECTOR', title: 'Vector (HNSW)' },
  { type: 'FULLTEXT', title: 'Fulltext' },
  { type: 'RANGE', title: 'Range / Lookup' },
]

function groupFor(index: EngineIndex): string {
  const t = index.type.toUpperCase()
  return t === 'VECTOR' || t === 'FULLTEXT' ? t : 'RANGE'
}

function absoluteUrl(url: string): string {
  try {
    return new URL(url, window.location.origin).toString()
  } catch {
    return url
  }
}

function mcpConfigJson(rawUrl: string): string {
  const mcpUrl = absoluteUrl(rawUrl)
  return JSON.stringify(
    { mcpServers: { 'audit-trail-fda483': { type: 'http', url: mcpUrl } } },
    null,
    2,
  )
}

function SectionTitle({ children }: { children: string }) {
  return (
    <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] mb-1.5">
      {children}
    </div>
  )
}

function CountList({
  rows,
}: {
  rows: ReadonlyArray<{ name: string; count: number }>
}) {
  return (
    <ul className="m-0 p-0 list-none space-y-0.5">
      {rows.map((row) => (
        <li
          key={row.name}
          className="flex items-baseline justify-between gap-2 text-[11px] font-mono"
        >
          <span className="truncate text-[var(--ink)]" title={row.name}>
            {row.name}
          </span>
          <span className="tabular-nums text-[var(--ink-muted)] shrink-0">
            {row.count.toLocaleString()}
          </span>
        </li>
      ))}
    </ul>
  )
}

export function EnginePopover() {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<EngineResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [copied, setCopied] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const panelId = useId()

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus) buttonRef.current?.focus()
  }, [])

  // Fetch fresh details each time the popover opens (the API caches for 60 s).
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    getEngine(controller.signal)
      .then((res) => setData(res))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setError(err instanceof Error ? err.message : 'Engine details unavailable')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        close(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close(true)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, close])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1800)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copyConfig = async () => {
    if (!data) return
    const text = mcpConfigJson(data.mcp_url)
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.setAttribute('readonly', '')
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      try {
        document.execCommand('copy')
      } finally {
        document.body.removeChild(ta)
      }
    }
    setCopied(true)
  }

  const grouped = (type: string) =>
    (data?.indexes ?? []).filter((i) => groupFor(i) === type)

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={panelId}
        aria-haspopup="dialog"
        title="How Audit Trail uses the Relate graph engine"
        className="inline-flex items-center gap-1.5 h-7 px-2 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] text-[11px] font-mono text-[var(--ink-muted)] hover:text-[var(--ink)] hover:border-[var(--line-strong)] cursor-pointer transition-colors"
      >
        <Database className="size-3.5" aria-hidden="true" />
        <span>Relate</span>
      </button>

      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label="Relate engine details"
          className="absolute right-0 top-full mt-2 z-30 w-[420px] max-sm:fixed max-sm:inset-x-4 max-sm:top-[56px] max-sm:mt-0 max-sm:w-auto max-h-[min(640px,calc(100vh-76px))] overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--surface-1)] text-[var(--ink)] shadow-2xl p-4 space-y-4 text-left"
        >
          <div>
            <div className="text-[13px] font-semibold tracking-tight">
              Relate · single-file graph store
            </div>
            {data && (
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono text-[var(--ink-muted)]">
                <span className="text-[var(--ink)]">{data.store_file ?? 'store'}</span>
                {data.store_size_mib !== null && (
                  <span className="tabular-nums">{data.store_size_mib.toFixed(2)} MiB</span>
                )}
                {data.relate_version && <span>v{data.relate_version}</span>}
                {data.access_mode && (
                  <span
                    className="px-1.5 rounded border border-[var(--line)] bg-[var(--surface-2)]"
                    title={`Access mode: ${data.access_mode}`}
                  >
                    {data.access_mode.startsWith('embedded')
                      ? 'embedded · in-process'
                      : 'http · relate serve'}
                  </span>
                )}
                {data.read_only && (
                  <span className="px-1.5 rounded border border-[var(--line)] bg-[var(--surface-2)]">
                    read-only
                  </span>
                )}
              </div>
            )}
          </div>

          {loading && !data && (
            <div role="status" className="text-[11px] font-mono text-[var(--ink-muted)]">
              Loading engine details…
            </div>
          )}
          {error && !data && (
            <div role="alert" className="text-[11px] font-mono text-[var(--ink-muted)]">
              Engine details unavailable: {error}
            </div>
          )}

          {data && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-[1fr_1.25fr_1.6fr_1fr] gap-2">
                {[
                  { k: 'nodes', v: data.node_count.toLocaleString() },
                  { k: 'relationships', v: data.relationship_count.toLocaleString() },
                  { k: 'indexes', v: `${data.indexes_online}/${data.indexes_total} online` },
                  { k: 'last query', v: `${data.query_ms.toFixed(1)} ms` },
                ].map((s) => (
                  <div
                    key={s.k}
                    className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-2 py-1.5 min-w-0"
                  >
                    <div className="text-[13px] font-mono font-medium tabular-nums truncate">
                      {s.v}
                    </div>
                    <div className="text-[10px] text-[var(--ink-muted)] truncate">{s.k}</div>
                  </div>
                ))}
              </div>

              <div className="space-y-2">
                <button
                  type="button"
                  onClick={copyConfig}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[var(--brand)] text-[var(--brand-ink)] text-[12px] font-medium cursor-pointer hover:bg-[var(--brand-hover)] transition-colors"
                >
                  {copied ? (
                    <Check className="size-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="size-3.5" aria-hidden="true" />
                  )}
                  {copied ? 'Copied' : 'Copy MCP config'}
                </button>
                <div
                  aria-live="polite"
                  className="text-[10px] font-mono text-[var(--ink-muted)] break-all"
                >
                  MCP {absoluteUrl(data.mcp_url)}
                </div>
              </div>

              <div className="grid grid-cols-1 min-[380px]:grid-cols-2 gap-4">
                <div className="min-w-0">
                  <SectionTitle>Node labels</SectionTitle>
                  <CountList
                    rows={data.labels
                      .slice(0, MAX_LABELS)
                      .map((l) => ({ name: l.label, count: l.count }))}
                  />
                </div>
                <div className="min-w-0">
                  <SectionTitle>Relationship types</SectionTitle>
                  <CountList
                    rows={data.relationship_types
                      .slice(0, MAX_REL_TYPES)
                      .map((r) => ({ name: r.type, count: r.count }))}
                  />
                </div>
              </div>

              <div className="space-y-2.5">
                {INDEX_GROUPS.map((group) => {
                  const items = grouped(group.type)
                  if (items.length === 0) return null
                  return (
                    <div key={group.type}>
                      <SectionTitle>{`${group.title} · ${items.length}`}</SectionTitle>
                      <ul className="m-0 p-0 list-none flex flex-wrap gap-x-3 gap-y-1">
                        {items.map((idx) => {
                          const online = idx.state.toUpperCase() === 'ONLINE'
                          return (
                            <li
                              key={idx.name}
                              className="inline-flex items-center gap-1.5 text-[11px] font-mono"
                              title={`${idx.name}: ${idx.state}`}
                            >
                              <span
                                aria-hidden="true"
                                className={`size-1.5 rounded-full ${
                                  online ? 'bg-[var(--success)]' : 'bg-[var(--ink-muted)]'
                                }`}
                              />
                              <span>{idx.name}</span>
                              <span className="sr-only">{idx.state}</span>
                            </li>
                          )
                        })}
                      </ul>
                    </div>
                  )
                })}
              </div>

            </>
          )}
        </div>
      )}
    </div>
  )
}
