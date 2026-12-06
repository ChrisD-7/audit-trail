import { ShieldAlert } from 'lucide-react'
import type { OfficialCitation } from '../types/api'

const CLASS_STYLE: Record<string, { cls: string; label: string }> = {
  OAI: {
    cls: 'border-[var(--danger)]/50 bg-[var(--danger-soft)] text-[var(--danger)]',
    label: 'Official Action Indicated',
  },
  VAI: {
    cls: 'border-[var(--warn)]/50 bg-[var(--warn-soft)] text-[var(--warn)]',
    label: 'Voluntary Action Indicated',
  },
  NAI: {
    cls: 'border-[var(--line-strong)] bg-[var(--surface-1)] text-[var(--ink-muted)]',
    label: 'No Action Indicated',
  },
}

export function normalizeClassification(value: unknown): 'OAI' | 'VAI' | 'NAI' | null {
  if (typeof value !== 'string') return null
  const v = value.trim().toUpperCase()
  return v === 'OAI' || v === 'VAI' || v === 'NAI' ? v : null
}

interface ClassificationBadgeProps {
  classification?: string | null
  classificationFull?: string | null
  className?: string
}

/** FDA Data Dashboard inspection outcome: OAI (red), VAI (amber), NAI (neutral). */
export function ClassificationBadge({
  classification,
  classificationFull,
  className = '',
}: ClassificationBadgeProps) {
  const cls = normalizeClassification(classification)
  if (!cls) return null
  const style = CLASS_STYLE[cls]
  const full = classificationFull?.trim() || `${style.label} (${cls})`
  return (
    <span
      data-testid="classification-badge"
      data-classification={cls}
      title={`${full} — FDA Data Dashboard inspection classification`}
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border font-medium ${style.cls} ${className}`}
    >
      <ShieldAlert className="size-3" aria-hidden="true" />
      {cls}
    </span>
  )
}

export function officialCitationTooltip(oc: OfficialCitation): string {
  const desc = oc.short_description ? `${oc.short_description}. ` : ''
  if (oc.method === 'library_text') {
    const score = oc.score != null ? oc.score.toFixed(2) : 'n/a'
    return `${desc}Matched to FDA citation library by wording (score ${score}).`
  }
  const usage =
    oc.fy_latest_count != null && oc.fy_latest_year != null
      ? ` Used ${oc.fy_latest_count.toLocaleString('en-US')} times nationally in FY${oc.fy_latest_year}.`
      : ''
  return `${desc}Official FDA citation (FDA Data Dashboard).${usage}`
}

/** "21 CFR 211.192 · Cite 2027" chip; renders nothing when there is no official citation. */
export function OfficialCitationChip({ citation }: { citation?: OfficialCitation | null }) {
  if (!citation?.cfr) return null
  return (
    <span
      data-testid="official-citation-chip"
      data-method={citation.method ?? ''}
      title={officialCitationTooltip(citation)}
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[var(--brand-line)] bg-[var(--brand-soft)] font-mono text-[11px] text-[var(--ink)]"
    >
      {citation.cfr}
      {citation.cite_id ? (
        <span className="text-[var(--ink-muted)]">{` · Cite ${citation.cite_id}`}</span>
      ) : null}
    </span>
  )
}
