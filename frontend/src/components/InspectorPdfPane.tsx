import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileCheck2,
  FileText,
  GitCompareArrows,
  Loader2,
  Network,
  X,
} from 'lucide-react'
import { safeFdaUrl } from '../lib/utils'
import { useEscapeKey } from '../hooks/useEscapeKey'
import { FullscreenToggleButton } from './FullscreenToggleButton'
import {
  buildPdfDownloadUrl,
  buildPdfUrl,
  buildRecallPdfDownloadUrl,
  buildRecallPdfUrl,
  buildWlPdfDownloadUrl,
  buildWlPdfUrl,
} from '../api/client'
import { toneForLabel } from '../lib/relateGraph'
import {
  ClassificationBadge,
  OfficialCitationChip,
  normalizeClassification,
} from './FdaDashboardBadges'
import type {
  EscalationInfo,
  InspectionDetailResponse,
  InspectionObservation,
  InspectorTarget,
  RecallDetailResponse,
  WarningLetterDetailResponse,
} from '../types/api'
import { highlightReconciledTokens } from '../utils/textDiff'
import { PaneSplitter } from './PaneSplitter'

const FDA_WARNING_LETTERS_SEARCH_URL =
  'https://www.fda.gov/inspections-compliance-enforcement-and-criminal-investigations/compliance-actions-and-activities/warning-letters'

interface InspectorPdfPaneProps {
  target: InspectorTarget | null
  inspectionDetail: InspectionDetailResponse | null
  warningLetterDetail?: WarningLetterDetailResponse | null
  recallDetail?: RecallDetailResponse | null
  inspectionLoading: boolean
  inspectionError: string | null
  activeObservationId: string | null
  activePage: number
  pdfHeightPct?: number
  isParentDragging?: boolean
  onChangePdfHeightPct?: (next: number) => void
  onResetPdfHeightPct?: () => void
  onSelectPage: (page: number) => void
  onSelectObservation: (obs: InspectionObservation) => void
  onExpandFei: (fei: string) => void
  onViewTriggeringForm483?: (
    inspectionId: string,
    context?: {
      title?: string
      feiNumber?: string | null
      pdfStem?: string | null
      pdfAvailable?: boolean
      fdaMediaUrl?: string | null
    },
  ) => void
  isFullscreen?: boolean
  onToggleFullscreen?: () => void
  onClose: () => void
}

const SKIP_PROP_KEYS = new Set([
  'embedding',
  'vector',
  'embeddings',
  'text',
  'text_preview',
  'full_text',
  'local_json_path',
  'wl_pdf_url',
  'observation_text',
  'observation_text_gemini',
])

interface PdfToolbarActionsProps {
  downloadHref?: string
  downloadName?: string
  tabHref?: string
  showDocActions?: boolean
  isPdfFullscreen: boolean
  onToggleFullscreen: () => void
  onClose: () => void
}

function PdfToolbarActions({
  downloadHref,
  downloadName,
  tabHref,
  showDocActions = true,
  isPdfFullscreen,
  onToggleFullscreen,
  onClose,
}: PdfToolbarActionsProps) {
  return (
    <>
      {showDocActions && downloadHref && tabHref && (
        <>
          <a
            href={downloadHref}
            download={downloadName}
            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md border border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)] hover:bg-[var(--brand)] hover:text-[var(--brand-ink)] font-medium transition-colors"
          >
            <Download className="size-3" aria-hidden="true" />
            Download PDF
          </a>

          <a
            href={tabHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-[var(--line-strong)] bg-[var(--surface-1)] text-[var(--ink-muted)] hover:text-[var(--ink)] transition-colors"
          >
            Tab ↗
          </a>

          <FullscreenToggleButton
            paneName="PDF"
            isFullscreen={isPdfFullscreen}
            onToggle={onToggleFullscreen}
            ariaLabel={
              isPdfFullscreen ? 'Exit PDF fullscreen' : 'Fullscreen PDF viewer'
            }
            title={
              isPdfFullscreen ? 'Exit PDF fullscreen (Esc)' : 'Fullscreen PDF'
            }
            className="inline-flex items-center justify-center size-7 rounded-md border border-[var(--line-strong)] bg-[var(--surface-1)] text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer transition-colors"
          />
        </>
      )}

      <button
        type="button"
        onClick={onClose}
        aria-label="Close PDF viewer"
        title="Close PDF viewer"
        className="inline-flex items-center justify-center size-7 rounded-md border border-[var(--line-strong)] bg-[var(--surface-1)] text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer transition-colors"
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </>
  )
}

export function InspectorPdfPane({
  target,
  inspectionDetail,
  warningLetterDetail = null,
  recallDetail = null,
  inspectionLoading,
  inspectionError,
  activeObservationId,
  activePage,
  pdfHeightPct = 50,
  isParentDragging = false,
  onChangePdfHeightPct,
  onResetPdfHeightPct,
  onSelectPage,
  onSelectObservation,
  onExpandFei,
  onViewTriggeringForm483,
  isFullscreen = false,
  onToggleFullscreen,
  onClose,
}: InspectorPdfPaneProps) {
  const [compareOcr, setCompareOcr] = useState(false)
  const [isDraggingSplit, setIsDraggingSplit] = useState(false)
  const [showTopSection, setShowTopSection] = useState(true)
  const [showPdfSection, setShowPdfSection] = useState(true)
  const [isPdfFullscreen, setIsPdfFullscreen] = useState(false)
  const splitBodyRef = useRef<HTMLDivElement | null>(null)

  // Restore both halves when the user selects a new entity/document
  useEffect(() => {
    setShowTopSection(true)
    setShowPdfSection(true)
    setIsPdfFullscreen(false)
  }, [target?.activeKey, target?.inspectionId, target?.warningLetterId, target?.recallId, target?.title])

  useEscapeKey(isPdfFullscreen, () => setIsPdfFullscreen(false))

  const observations = inspectionDetail?.observations ?? []
  const matchedObs =
    observations.find(
      (o) =>
        (activeObservationId && o.id === activeObservationId) ||
        (target?.observationNumber != null &&
          String(o.number) === String(target.observationNumber)),
    ) ??
    observations[0] ??
    null

  const inspection = inspectionDetail?.inspection
  const establishment =
    inspectionDetail?.establishment ?? warningLetterDetail?.establishment ?? null
  const isWarningLetter = target?.nodeType === 'WarningLetter'
  const isRecall = target?.nodeType === 'Recall'
  const recallId =
    recallDetail?.id ??
    target?.recallId ??
    (isRecall && typeof target?.properties?.id === 'string'
      ? target.properties.id
      : null)
  const recallEventId =
    recallDetail?.event_id ??
    (recallId ? recallId.replace(/^RECALL:/i, '') : null)

  const wlId =
    warningLetterDetail?.id ??
    target?.warningLetterId ??
    (typeof target?.properties?.id === 'string' ? target.properties.id : null)
  const wlMarcsId =
    warningLetterDetail?.marcs_id ??
    (typeof target?.properties?.marcs_id === 'string'
      ? target.properties.marcs_id
      : null) ??
    (wlId ? wlId.replace(/^CMS:/i, '') : null)
  const wlIssueDate =
    warningLetterDetail?.issue_date ??
    (typeof target?.properties?.issue_date === 'string'
      ? target.properties.issue_date
      : null)
  const wlSubject =
    warningLetterDetail?.subject ??
    (typeof target?.properties?.subject === 'string'
      ? target.properties.subject
      : null)
  const wlOffice =
    warningLetterDetail?.issuing_office ??
    (typeof target?.properties?.issuing_office === 'string'
      ? target.properties.issuing_office
      : null)
  const wlSourceUrl = safeFdaUrl(
    warningLetterDetail?.source_url ??
    target?.sourceUrl ??
    (typeof target?.properties?.source_url === 'string'
      ? target.properties.source_url
      : '') ??
    ''
  )
  const wlFullText = (
    warningLetterDetail?.full_text ??
    warningLetterDetail?.text_preview ??
    (typeof target?.properties?.text_preview === 'string'
      ? target.properties.text_preview
      : '') ??
    (isWarningLetter ? target?.observationText ?? '' : '')
  ).trim()
  const wlDaysAfter483 =
    warningLetterDetail?.days_after_483 ??
    warningLetterDetail?.inspection?.days_after_483 ??
    target?.daysAfter483 ??
    (typeof target?.properties?.days_after_483 === 'number'
      ? target.properties.days_after_483
      : null)
  const wlLinkedInspectionId =
    warningLetterDetail?.inspection?.inspection_id ??
    warningLetterDetail?.inspection?.id ??
    warningLetterDetail?.linked_inspection_id ??
    target?.inspectionId ??
    (typeof target?.properties?.linked_inspection_id === 'string'
      ? target.properties.linked_inspection_id
      : null)
  const wlPendingDetail =
    isWarningLetter && inspectionLoading && !warningLetterDetail
  const wlPdfAvailable = isWarningLetter
    ? Boolean(
        warningLetterDetail
          ? (warningLetterDetail.wl_pdf_available ?? Boolean(wlFullText))
          : typeof target?.properties?.has_local_text === 'boolean'
            ? target.properties.has_local_text
            : false,
      )
    : false

  const pdfStem = isWarningLetter
    ? null
    : inspectionDetail?.pdf_stem ?? target?.pdfStem ?? null
  const pdfAvailable = isWarningLetter
    ? false
    : Boolean(inspectionDetail?.pdf_available ?? target?.pdfAvailable)
  const fdaMediaUrl = isWarningLetter
    ? null
    : safeFdaUrl(inspectionDetail?.fda_media_url ?? target?.fdaMediaUrl ?? null) || null

  const fei =
    establishment?.fei_number ||
    establishment?.fei ||
    inspection?.fei_number ||
    inspection?.fei ||
    warningLetterDetail?.fei_number ||
    target?.feiNumber ||
    null

  const legalName =
    warningLetterDetail?.fda_legal_name ||
    warningLetterDetail?.company_name ||
    establishment?.fda_legal_name ||
    inspection?.fda_legal_name ||
    establishment?.firm_name ||
    inspection?.firm_name ||
    (typeof target?.properties?.company_name === 'string'
      ? target.properties.company_name
      : null) ||
    target?.title ||
    'Regulatory Evidence'

  const fdaVerified = Boolean(establishment?.fda_verified ?? inspection?.fda_verified)
  const inspectionClassification = normalizeClassification(
    inspection?.classification ??
      (target?.nodeType === 'Inspection' ? target?.properties?.classification : null),
  )
  const officialCitation = matchedObs?.official_citation ?? null
  const location = [
    establishment?.city ?? (target?.properties?.city as string | undefined),
    establishment?.state ?? (target?.properties?.state as string | undefined),
    establishment?.country ?? (target?.properties?.country as string | undefined),
  ]
    .filter((v) => v && String(v).trim() && v !== '-')
    .join(', ')

  const issueDate =
    (isWarningLetter ? wlIssueDate : null) ||
    inspection?.date_issued_iso ||
    inspection?.date_issued ||
    inspection?.issue_date ||
    (target?.properties?.date_issued_iso as string | undefined) ||
    (target?.properties?.issue_date as string | undefined) ||
    null

  const productType =
    inspection?.product_type ||
    inspection?.establishment_type ||
    establishment?.product_type ||
    (target?.properties?.product_type as string | undefined) ||
    null

  const escalations: EscalationInfo[] = isWarningLetter
    ? []
    : inspectionDetail?.warning_letters ??
      inspectionDetail?.escalations ??
      (target?.escalation ? [target.escalation] : [])

  const primaryText =
    matchedObs?.text ||
    matchedObs?.observation_text ||
    (isWarningLetter ? '' : target?.observationText || '') ||
    (typeof target?.properties?.text === 'string' ? target.properties.text : '') ||
    (!isWarningLetter && typeof target?.properties?.text_preview === 'string'
      ? target.properties.text_preview
      : '') ||
    ''

  const legacyText =
    matchedObs?.observation_text_gemini || target?.observationTextGemini || ''

  const hasOcrDiff =
    Boolean(legacyText.trim()) &&
    Boolean(primaryText.trim()) &&
    legacyText.trim() !== primaryText.trim()

  useEffect(() => {
    setCompareOcr(false)
  }, [target?.inspectionId, target?.title, activeObservationId])

  const diffSegments = useMemo(() => {
    if (!compareOcr || !hasOcrDiff) return []
    return highlightReconciledTokens(primaryText, legacyText)
  }, [compareOcr, hasOcrDiff, primaryText, legacyText])

  const obsStartPage = matchedObs?.pdf_page ?? target?.pdfPage ?? 1
  const obsEndPage =
    matchedObs?.pdf_page_end ?? target?.pdfPageEnd ?? obsStartPage

  const propertyEntries = useMemo(() => {
    const props = target?.properties ?? {}
    return Object.entries(props).filter(
      ([k, v]) =>
        !SKIP_PROP_KEYS.has(k) &&
        v !== null &&
        v !== undefined &&
        String(v).trim() !== '',
    )
  }, [target?.properties])

  const cfrList =
    matchedObs?.cfr_citations?.length
      ? matchedObs.cfr_citations
      : target?.cfrCitations ?? []

  if (!target && !inspectionDetail && !inspectionLoading) {
    return null
  }

  const hasPdfContent = isRecall
    ? Boolean(recallId)
    : isWarningLetter
      ? Boolean(wlPdfAvailable && wlId)
      : Boolean(pdfAvailable && pdfStem)
  const canShowBottomPdf = isRecall
    ? hasPdfContent
    : isWarningLetter
      ? hasPdfContent
      : hasPdfContent || Boolean(fdaMediaUrl) || !wlSourceUrl
  const showBottomPdfSection = canShowBottomPdf && showPdfSection
  const showSplitPdf = hasPdfContent && showTopSection && showBottomPdfSection
  const isDraggingAny = isDraggingSplit || isParentDragging

  const handleCloseTopSection = () => {
    if (!showBottomPdfSection) {
      onClose()
      return
    }
    setShowTopSection(false)
  }

  const handleClosePdfSection = () => {
    setIsPdfFullscreen(false)
    if (!showTopSection) {
      onClose()
      return
    }
    setShowPdfSection(false)
  }

  const clampPdfPct = (rawPct: number) => {
    const bodyHeight = splitBodyRef.current?.clientHeight || 720
    const minByPx = (220 / Math.max(360, bodyHeight)) * 100
    const minPct = Math.min(70, Math.max(20, minByPx))
    return Math.min(75, Math.max(minPct, rawPct))
  }

  const handleVerticalDragDelta = (deltaPx: number) => {
    if (!onChangePdfHeightPct) return
    const bodyHeight = splitBodyRef.current?.clientHeight || 720
    const deltaPct = (-deltaPx / Math.max(360, bodyHeight)) * 100
    onChangePdfHeightPct(clampPdfPct(pdfHeightPct + deltaPct))
  }

  const handleVerticalStep = (deltaPct: number) => {
    if (!onChangePdfHeightPct) return
    onChangePdfHeightPct(clampPdfPct(pdfHeightPct + deltaPct))
  }

  const minPdfPctForAria = Math.round(clampPdfPct(0))
  const clampedPdfPct = clampPdfPct(pdfHeightPct)

  return (
    <div className="h-full flex flex-col bg-[var(--surface-1)] overflow-hidden border-l border-[var(--line)]">
      {/* Pane Header with Independent Restore, Fullscreen & Close Controls */}
      <div className="h-[46px] min-h-[46px] px-4 border-b border-[var(--line)] bg-[var(--surface-1)] flex flex-nowrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--ink)] min-w-0">
          <FileText className="size-4 text-[var(--brand)] shrink-0" aria-hidden="true" />
          <span className="truncate">Inspector &amp; PDF</span>
          {!showTopSection && (
            <button
              type="button"
              onClick={() => setShowTopSection(true)}
              className="h-7 px-2 rounded-md border border-[var(--line)] bg-[var(--surface-2)] text-[11px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] hover:border-[var(--line-strong)] cursor-pointer transition-colors whitespace-nowrap shrink-0"
            >
              Show details
            </button>
          )}
          {canShowBottomPdf && !showPdfSection && (
            <button
              type="button"
              onClick={() => setShowPdfSection(true)}
              className="h-7 px-2 rounded-md border border-[var(--line)] bg-[var(--surface-2)] text-[11px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] hover:border-[var(--line-strong)] cursor-pointer transition-colors whitespace-nowrap shrink-0"
            >
              Show PDF
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {onToggleFullscreen && (
            <FullscreenToggleButton
              paneName="Inspector"
              isFullscreen={isFullscreen}
              onToggle={onToggleFullscreen}
            />
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Inspector and PDF pane"
            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] text-[var(--ink-muted)] hover:text-[var(--ink)] hover:border-[var(--line-strong)] text-[12px] font-medium cursor-pointer transition-colors whitespace-nowrap shrink-0"
          >
            <X className="size-3.5" aria-hidden="true" />
            Close
          </button>
        </div>
      </div>

      {/* Resizable Body: Top Metadata/Observations + Optional Draggable PDF Split */}
      <div
        ref={splitBodyRef}
        className={`flex-1 min-h-0 flex flex-col ${
          showSplitPdf || !showTopSection ? 'overflow-hidden' : 'overflow-y-auto pane-scroll'
        }`}
      >
        {showTopSection && (
        <div
          className={`${
            showSplitPdf ? 'flex-1 min-h-[110px] overflow-y-auto pane-scroll' : ''
          } ${isDraggingAny ? 'pointer-events-none select-none' : ''}`}
        >
          {showBottomPdfSection && (
            <div className="px-3 py-1.5 border-b border-[var(--line)] bg-[var(--surface-2)] flex items-center justify-between gap-2 text-[11px]">
              <span className="font-medium text-[var(--ink-muted)]">Record Details</span>
              <button
                type="button"
                onClick={handleCloseTopSection}
                aria-label="Close record details section"
                title="Hide details to expand PDF"
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-3)] cursor-pointer transition-colors"
              >
                <X className="size-3" aria-hidden="true" />
                <span>Hide</span>
              </button>
            </div>
          )}
          {/* Top Entity Context Card */}
      <div className="p-4 border-b border-[var(--line)] bg-[var(--surface-2)]/70 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {target?.nodeType && (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-[var(--line-strong)] bg-[var(--surface-1)] text-[var(--ink)] font-medium">
                  <span
                    className="size-2 rounded-[2px] inline-block shrink-0"
                    style={{ backgroundColor: toneForLabel(target.nodeType) }}
                    aria-hidden="true"
                  />
                  {target.nodeType}
                </span>
              )}
              {fei && (
                <span className="px-2 py-0.5 rounded-md border border-[var(--brand-line)] bg-[var(--brand-soft)] text-[var(--brand)] font-mono">
                  FEI {fei}
                </span>
              )}
              {fdaVerified && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[var(--success)]/40 bg-[var(--surface-1)] text-[var(--success)] font-medium">
                  <CheckCircle2 className="size-3" aria-hidden="true" />
                  FDA Verified
                </span>
              )}
              {inspectionClassification && !isWarningLetter && !isRecall && (
                <ClassificationBadge
                  classification={inspectionClassification}
                  classificationFull={inspection?.classification_full}
                />
              )}
            </div>

            <h2 className="text-[15px] font-semibold text-[var(--ink)] leading-snug m-0">
              {legalName}
            </h2>

            {(location || issueDate || productType) && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--ink-muted)]">
                {location && <span>{location}</span>}
                {issueDate && <span className="font-mono">Issued {issueDate}</span>}
                {productType && (
                  <span className="text-[var(--rel)] font-medium">{productType}</span>
                )}
              </div>
            )}
          </div>

          {fei && (
            <button
              type="button"
              onClick={() => onExpandFei(fei)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--brand-line)] bg-[var(--brand-soft)] text-[var(--brand)] hover:border-[var(--brand)] text-[12px] font-medium cursor-pointer transition-colors shrink-0"
            >
              <Network className="size-3.5" aria-hidden="true" />
              Expand FEI
            </button>
          )}
        </div>

        {/* Rich ALCOA+ Recall Event Card */}
        {isRecall && (
          <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-1)] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {recallEventId && (
                  <span className="px-2 py-0.5 rounded-md border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono text-[var(--ink)]">
                    Event #{recallEventId}
                  </span>
                )}
                {recallDetail?.classification && (
                  <span className="px-2 py-0.5 rounded-md border border-[var(--danger)]/40 bg-[var(--danger-soft)] text-[var(--danger)] font-semibold">
                    {recallDetail.classification}
                  </span>
                )}
                {recallDetail?.status && (
                  <span className="px-2 py-0.5 rounded-md border border-[var(--line)] bg-[var(--surface-2)] text-[var(--ink-muted)] font-medium">
                    {recallDetail.status}
                  </span>
                )}
                {recallDetail?.center && (
                  <span className="px-2 py-0.5 rounded-md border border-[var(--line)] bg-[var(--surface-2)] font-mono text-[var(--ink-muted)]">
                    {recallDetail.center}
                  </span>
                )}
              </div>
              {recallDetail?.record_sha256 && (
                <span
                  title={`ALCOA+ SHA-256: ${recallDetail.record_sha256}`}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[var(--success)]/40 bg-[var(--success-soft)] text-[var(--success)] font-mono text-[10px]"
                >
                  ALCOA+ SHA-256 · {recallDetail.record_sha256.slice(0, 8)}
                </span>
              )}
            </div>

            {recallDetail?.reason_for_recall && (
              <div className="text-[12.5px] leading-relaxed text-[var(--ink)]">
                <span className="text-[10.5px] font-mono uppercase tracking-wider text-[var(--ink-muted)] block mb-0.5">
                  Reason for Recall
                </span>
                {recallDetail.reason_for_recall}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 text-[11px] pt-1 border-t border-[var(--line)]">
              <div>
                <span className="text-[var(--ink-muted)]">Initiated:</span>{' '}
                <span className="font-mono text-[var(--ink)]">
                  {recallDetail?.initiation_date || '—'}
                </span>
              </div>
              <div>
                <span className="text-[var(--ink-muted)]">Products/Lots:</span>{' '}
                <span className="font-mono text-[var(--ink)]">
                  {recallDetail?.product_count ?? 0}
                </span>
              </div>
              <div>
                <span className="text-[var(--ink-muted)]">Report Date:</span>{' '}
                <span className="font-mono text-[var(--ink)]">
                  {recallDetail?.enforcement_report_date || '—'}
                </span>
              </div>
              <div>
                <span className="text-[var(--ink-muted)]">FDA Audit Entries:</span>{' '}
                <span className="font-mono text-[var(--ink)]">
                  {recallDetail?.audit_history_count ?? 0}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              {safeFdaUrl(recallDetail?.official_ires_url) && (
                <a
                  href={safeFdaUrl(recallDetail?.official_ires_url)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--line-strong)] bg-[var(--surface-2)] text-[var(--ink)] hover:border-[var(--brand)] text-[11.5px] font-medium"
                >
                  Official FDA iRES Record
                  <ExternalLink className="size-3" aria-hidden="true" />
                </a>
              )}
              {(recallDetail?.press_release_urls ?? []).filter((x) => safeFdaUrl(x)).slice(0, 2).map((u, idx) => (
                <a
                  key={u}
                  href={safeFdaUrl(u)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--brand-line)] bg-[var(--brand-soft)] text-[var(--brand)] text-[11.5px] font-medium"
                >
                  FDA Press Release {idx > 0 ? `#${idx + 1}` : ''}
                  <ExternalLink className="size-3" aria-hidden="true" />
                </a>
              ))}
              {(recallDetail?.related_inspections ?? []).slice(0, 2).map((ri) => (
                <button
                  key={ri.inspection_id}
                  type="button"
                  onClick={() =>
                    onViewTriggeringForm483?.(ri.inspection_id, {
                      title: ri.firm_name ?? undefined,
                      feiNumber: recallDetail?.fei_number,
                      pdfStem: ri.pdf_stem,
                      pdfAvailable: ri.pdf_available,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)] hover:bg-[var(--brand)] hover:text-[var(--brand-ink)] text-[11.5px] font-medium cursor-pointer"
                >
                  View Related Form 483 ({ri.days_from_483 != null ? `${ri.days_from_483 >= 0 ? '+' : ''}${ri.days_from_483}d` : ri.date_issued_iso}) →
                </button>
              ))}
            </div>

            {(recallDetail?.products?.length ?? 0) > 0 && (
              <details className="pt-1 border-t border-[var(--line)]">
                <summary className="cursor-pointer text-[11.5px] font-medium text-[var(--ink)]">
                  Recalled Products & Lot / Code Info ({recallDetail?.products?.length})
                </summary>
                <div className="mt-2 space-y-2 max-h-[200px] overflow-y-auto pr-1">
                  {(recallDetail?.products ?? []).slice(0, 25).map((pr, idx) => (
                    <div
                      key={`${pr.recall_number ?? idx}`}
                      className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] p-2 text-[11px] space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] text-[var(--ink-muted)]">
                        <span>{pr.recall_number || `Product #${idx + 1}`}</span>
                        <span>{pr.quantity || ''}</span>
                      </div>
                      <p className="m-0 text-[var(--ink)] leading-snug">
                        {pr.product_description}
                      </p>
                      {pr.code_info && (
                        <p className="m-0 font-mono text-[10px] text-[var(--ink-muted)] break-words">
                          Lot/Code: {pr.code_info}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </details>
            )}

            {(recallDetail?.audit_history?.length ?? 0) > 0 && (
              <details className="pt-1 border-t border-[var(--line)]">
                <summary className="cursor-pointer text-[11.5px] font-medium text-[var(--ink)]">
                  FDA iRES Field Change Audit Trail ({recallDetail?.audit_history?.length})
                </summary>
                <div className="mt-2 space-y-1.5 max-h-[160px] overflow-y-auto pr-1 text-[10.5px] font-mono">
                  {(recallDetail?.audit_history ?? []).slice(0, 20).map((h, idx) => (
                    <div
                      key={idx}
                      className="rounded border border-[var(--line)] bg-[var(--surface-2)] p-1.5 text-[var(--ink-muted)]"
                    >
                      <span className="text-[var(--ink)]">{h.fieldname}</span> · {h.eventlmd}
                      <div className="truncate">
                        {String(h.oldvalue ?? '—')} → {String(h.newvalue ?? '—')}
                      </div>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        )}

        {/* Rich Warning Letter Summary & Enforcement Card */}
        {isWarningLetter && (
          <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-1)] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {wlMarcsId && (
                  <span className="px-2 py-0.5 rounded-md border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono text-[var(--ink)]">
                    MARCS #{wlMarcsId}
                  </span>
                )}
                {wlOffice && (
                  <span className="px-2 py-0.5 rounded-md border border-[var(--line)] bg-[var(--surface-2)] text-[var(--ink-muted)] font-medium">
                    {wlOffice}
                  </span>
                )}
                {(wlDaysAfter483 != null || wlLinkedInspectionId) && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[var(--danger)]/40 bg-[var(--surface-2)] text-[var(--danger)] font-medium">
                    <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                    {wlDaysAfter483 != null
                      ? `Escalated in ${wlDaysAfter483}d from Form 483`
                      : 'Escalated from Form 483'}
                  </span>
                )}
              </div>

              {wlLinkedInspectionId && onViewTriggeringForm483 && (
                <button
                  type="button"
                  onClick={() =>
                    onViewTriggeringForm483(wlLinkedInspectionId, {
                      title: legalName,
                      feiNumber: fei,
                      pdfStem:
                        warningLetterDetail?.inspection?.pdf_stem ??
                        warningLetterDetail?.pdf_stem ??
                        null,
                      pdfAvailable:
                        warningLetterDetail?.inspection?.pdf_available ??
                        warningLetterDetail?.pdf_available ??
                        false,
                      fdaMediaUrl:
                        warningLetterDetail?.inspection?.fda_media_url ??
                        warningLetterDetail?.fda_media_url ??
                        null,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)] hover:bg-[var(--brand)] hover:text-[var(--brand-ink)] text-[11.5px] font-medium cursor-pointer transition-colors"
                >
                  {wlDaysAfter483 != null
                    ? `View Triggering Form 483 (${wlDaysAfter483}d prior) →`
                    : 'View Triggering Form 483 →'}
                </button>
              )}
            </div>

            {wlSubject && (
              <div className="text-[13px] font-medium text-[var(--ink)] leading-snug">
                {wlSubject}
              </div>
            )}

            {wlFullText && (wlPendingDetail || wlPdfAvailable) && (
              <div className="rounded-lg border border-[var(--line)] bg-[var(--surface-0)] p-3 space-y-1.5">
                <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--ink-muted)]">
                  WARNING LETTER FULL TEXT
                </div>
                <p className="text-[12.5px] text-[var(--term-ink)] whitespace-pre-wrap leading-relaxed m-0">
                  {wlFullText}
                </p>
              </div>
            )}

            {!wlPendingDetail && (wlPdfAvailable ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  {wlSourceUrl ? (
                    <a
                      href={wlSourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)] hover:bg-[var(--brand)] hover:text-[var(--brand-ink)] text-xs font-medium transition-colors"
                    >
                      Open Official Warning Letter on FDA.gov ↗
                    </a>
                  ) : (
                    <a
                      href={FDA_WARNING_LETTERS_SEARCH_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-[var(--brand)] hover:border-[var(--brand)] text-xs font-medium transition-colors"
                    >
                      Search FDA Warning Letters ↗
                    </a>
                  )}
                </div>
              </>
            ) : (
              <div className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] p-3.5 space-y-2.5 text-xs">
                <div className="text-[12.5px] font-semibold text-[var(--ink)]">
                  Historical FDA Compliance Dashboard Record (
                  {wlIssueDate || 'Pre-2021'}
                  {wlMarcsId ? ` · MARCS #${wlMarcsId}` : ''})
                </div>
                <p className="m-0 text-[var(--ink-muted)] leading-relaxed">
                  FDA&apos;s Compliance Actions dataset records this enforcement action, but
                  FDA&apos;s online Warning Letters archive (2021–2026) does not publish full
                  letter text for this pre-2021 record.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={FDA_WARNING_LETTERS_SEARCH_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--line-strong)] bg-[var(--surface-1)] text-[var(--brand)] hover:border-[var(--brand)] text-[11px] font-medium transition-colors"
                  >
                    Search FDA Warning Letters ↗
                  </a>
                  {wlSourceUrl && (
                    <a
                      href={wlSourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)] hover:bg-[var(--brand)] hover:text-[var(--brand-ink)] text-[11px] font-medium transition-colors"
                    >
                      Open Official Warning Letter on FDA.gov ↗
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Escalation Banner */}
        {escalations.map((esc, idx) => (
          <div
            key={`${esc.warning_letter_id ?? esc.marcs_id ?? idx}`}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--danger)]/40 bg-[var(--surface-1)] px-3 py-2 text-[12px]"
          >
            <div className="flex items-center gap-2 text-[var(--danger)] font-medium">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              <span>
                {esc.days_after_483 != null
                  ? `Escalated in ${esc.days_after_483}d → Warning Letter`
                  : 'Escalated → Warning Letter'}
                {esc.marcs_id ? ` · MARCS #${esc.marcs_id}` : ''}
              </span>
            </div>
            {safeFdaUrl(esc.source_url) && (
              <a
                href={safeFdaUrl(esc.source_url)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[var(--brand)] underline hover:text-[var(--brand-hover)]"
              >
                Open WL on FDA.gov
                <ExternalLink className="size-3" aria-hidden="true" />
              </a>
            )}
          </div>
        ))}
      </div>

      {/* Observations, Text, OCR Diff & Node Properties */}
      <div className="p-4 space-y-3 border-b border-[var(--line)]">
        {inspectionLoading && (
          <div className="flex items-center gap-2 text-xs text-[var(--brand)] font-medium">
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            <span>
              {isRecall
                ? 'Loading Recall event & ALCOA+ PDF metadata...'
                : isWarningLetter
                  ? 'Loading Warning Letter text & PDF metadata...'
                  : 'Loading Form 483 observations & PDF metadata...'}
            </span>
          </div>
        )}

        {inspectionError && (
          <div className="rounded-lg border border-[var(--danger)]/50 bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--danger)]">
            Could not load full regulatory record: {inspectionError}
          </div>
        )}

        {observations.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--ink-muted)]">
              Form 483 Observations ({observations.length})
            </div>
            <div
              className="flex flex-wrap gap-1.5"
              role="group"
              aria-label="Form 483 observations"
            >
              {observations.map((obs, idx) => {
                const isSelected = matchedObs?.id === obs.id
                const obsNum = obs.number ?? obs.ordinal ?? idx + 1
                const pageNum = obs.pdf_page ?? 1
                return (
                  <button
                    key={obs.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onSelectObservation(obs)}
                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-mono cursor-pointer transition-colors ${
                      isSelected
                        ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                        : 'border-[var(--line-strong)] bg-[var(--surface-2)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    Obs #{obsNum} · p.{pageNum}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {officialCitation && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--ink-muted)]">
              Official citation
            </span>
            <OfficialCitationChip citation={officialCitation} />
            {officialCitation.short_description && (
              <span className="text-[11px] text-[var(--ink-muted)]">
                {officialCitation.short_description}
              </span>
            )}
          </div>
        )}

        {cfrList.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {cfrList.map((cfr) => (
              <span
                key={cfr}
                className="px-2 py-0.5 rounded-md border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono text-[11px] text-[var(--rel)]"
              >
                {cfr}
              </span>
            ))}
          </div>
        )}

        {primaryText && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--ink-muted)]">
                {matchedObs?.number != null
                  ? `Observation #${matchedObs.number}${
                      matchedObs.heading ? ` — ${matchedObs.heading}` : ''
                    }`
                  : 'Evidence Text'}
              </span>

              {hasOcrDiff && (
                <button
                  type="button"
                  aria-pressed={compareOcr}
                  onClick={() => setCompareOcr((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer transition-colors ${
                    compareOcr
                      ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                      : 'border-[var(--line-strong)] bg-[var(--surface-2)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  <GitCompareArrows className="size-3.5" aria-hidden="true" />
                  {compareOcr ? 'Hide OCR Diff' : 'Compare 3-Engine OCR'}
                </button>
              )}
            </div>

            {compareOcr && hasOcrDiff ? (
              <div className="grid grid-cols-1 gap-2.5">
                <div className="rounded-xl border border-[var(--brand-line)] bg-[var(--surface-2)] p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-[var(--brand)] font-medium">
                    <span className="inline-flex items-center gap-1">
                      <FileCheck2 className="size-3.5" aria-hidden="true" />
                      3-Engine Reconciled OCR
                    </span>
                    <span className="font-mono tabular-nums">{primaryText.length} chars</span>
                  </div>
                  <p className="text-xs text-[var(--ink)] whitespace-pre-wrap leading-relaxed m-0">
                    {diffSegments.map((seg, idx) =>
                      seg.changed ? (
                        <mark
                          key={idx}
                          className="bg-[var(--brand-soft)] text-[var(--brand)] px-0.5 rounded border border-[var(--brand-line)]"
                        >
                          {seg.text}
                        </mark>
                      ) : (
                        <span key={idx}>{seg.text}</span>
                      ),
                    )}
                  </p>
                </div>

                <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-[var(--ink-muted)] font-medium">
                    <span>Legacy Single-Engine OCR</span>
                    <span className="font-mono tabular-nums">{legacyText.length} chars</span>
                  </div>
                  <p className="text-xs text-[var(--ink-muted)] whitespace-pre-wrap leading-relaxed m-0">
                    {legacyText}
                  </p>
                </div>
              </div>
            ) : (
              <p className="text-[13px] text-[var(--term-ink)] whitespace-pre-wrap leading-relaxed m-0">
                {primaryText}
              </p>
            )}
          </div>
        )}

        {propertyEntries.length > 0 && (
          <details
            open={!isWarningLetter && !target?.inspectionId}
            className="cypher-disclosure rounded-xl border border-[var(--line)] bg-[var(--surface-2)] overflow-hidden"
          >
            <summary className="px-3 py-1.5 text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink)]">
              Node Properties ({propertyEntries.length})
            </summary>
            <dl className="m-0 border-t border-[var(--line)] divide-y divide-[var(--line)] text-xs font-mono">
              {propertyEntries.map(([key, value]) => (
                <div
                  key={key}
                  className="grid grid-cols-3 gap-2 px-3 py-1.5 bg-[var(--surface-0)]"
                >
                  <dt className="text-[var(--ink-muted)] break-words">{key}</dt>
                  <dd className="col-span-2 m-0 text-[var(--ink)] break-words whitespace-pre-wrap">
                    {Array.isArray(value)
                      ? value.join(', ')
                      : typeof value === 'object'
                        ? JSON.stringify(value)
                        : String(value)}
                  </dd>
                </div>
              ))}
            </dl>
          </details>
        )}
      </div>
        </div>
        )}

        {showSplitPdf && (
          <PaneSplitter
            orientation="horizontal"
            label={
              isWarningLetter
                ? 'Resize Warning Letter PDF viewer height'
                : 'Resize Form 483 PDF viewer height'
            }
            valueNow={clampedPdfPct}
            valueMin={minPdfPctForAria}
            valueMax={75}
            onDragStart={() => setIsDraggingSplit(true)}
            onDragDelta={handleVerticalDragDelta}
            onDragEnd={() => setIsDraggingSplit(false)}
            onStepPercent={handleVerticalStep}
            onReset={() => onResetPdfHeightPct?.()}
          />
        )}

      {/* Embedded Warning Letter PDF or Form 483 PDF Viewer */}
      {showBottomPdfSection && (
      <div
        style={
          !isPdfFullscreen && showSplitPdf
            ? { height: `${clampedPdfPct}%` }
            : undefined
        }
        className={`${
          isPdfFullscreen
            ? 'fixed inset-0 z-50 bg-[var(--surface-0)] flex flex-col overflow-hidden'
            : showSplitPdf
              ? 'shrink-0 min-h-[220px] flex flex-col overflow-hidden'
              : 'flex-1 shrink-0 min-h-[220px] flex flex-col overflow-hidden'
        } ${isDraggingAny ? 'pointer-events-none select-none' : ''}`}
      >
        {isRecall && recallId ? (
          <>
            <div className="px-3 py-2 border-b border-[var(--line)] bg-[var(--surface-2)] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[12px] min-w-0">
                <span className="font-medium text-[var(--ink)]">
                  ALCOA+ Recall Record PDF
                </span>
                <span className="font-mono text-[11px] text-[var(--ink-muted)] truncate max-w-[180px]">
                  FDA_Recall_Event_{recallEventId || 'record'}.pdf
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <PdfToolbarActions
                  downloadHref={buildRecallPdfDownloadUrl(recallId)}
                  downloadName={`FDA_Recall_Event_${recallEventId || 'record'}.pdf`}
                  tabHref={buildRecallPdfUrl(recallId)}
                  isPdfFullscreen={isPdfFullscreen}
                  onToggleFullscreen={() => setIsPdfFullscreen((v) => !v)}
                  onClose={handleClosePdfSection}
                />
              </div>
            </div>

            <iframe
              key={`recall-${recallId}`}
              title={`FDA Recall Event PDF ${recallEventId || recallId}`}
              src={buildRecallPdfUrl(recallId)}
              className={`w-full flex-1 min-h-0 border-0 bg-white block ${
                isDraggingAny ? 'pointer-events-none select-none' : ''
              }`}
            />
          </>
        ) : isWarningLetter && wlPdfAvailable && wlId ? (
          <>
            <div className="px-3 py-2 border-b border-[var(--line)] bg-[var(--surface-2)] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[12px] min-w-0">
                <span className="font-medium text-[var(--ink)]">
                  Warning Letter PDF
                </span>
                <span className="font-mono text-[11px] text-[var(--ink-muted)] truncate max-w-[180px]">
                  FDA_WL_{wlMarcsId || 'letter'}.pdf
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <PdfToolbarActions
                  downloadHref={buildWlPdfDownloadUrl(wlId)}
                  downloadName={`FDA_Warning_Letter_${wlMarcsId || 'letter'}.pdf`}
                  tabHref={buildWlPdfUrl(wlId)}
                  isPdfFullscreen={isPdfFullscreen}
                  onToggleFullscreen={() => setIsPdfFullscreen((v) => !v)}
                  onClose={handleClosePdfSection}
                />
              </div>
            </div>

            <iframe
              key={`wl-${wlId}`}
              title={`FDA Warning Letter PDF ${wlMarcsId ? `MARCS ${wlMarcsId}` : wlId}`}
              src={buildWlPdfUrl(wlId)}
              className={`w-full flex-1 min-h-0 border-0 bg-white block ${
                isDraggingAny ? 'pointer-events-none select-none' : ''
              }`}
            />
          </>
        ) : (
          <>
        <div className="px-3 py-2 border-b border-[var(--line)] bg-[var(--surface-2)] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[12px] min-w-0">
            <span className="font-medium text-[var(--ink)]">Form 483 PDF</span>
            {pdfStem && (
              <span className="font-mono text-[11px] text-[var(--ink-muted)] truncate max-w-[160px]">
                {pdfStem}.pdf
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {pdfAvailable && pdfStem && (
              <>
                <button
                  type="button"
                  aria-pressed={activePage === 1}
                  onClick={() => onSelectPage(1)}
                  className={`inline-flex items-center h-7 px-2 rounded-md border font-mono cursor-pointer transition-colors ${
                    activePage === 1
                      ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                      : 'border-[var(--line-strong)] bg-[var(--surface-1)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  p.1
                </button>
                <button
                  type="button"
                  aria-pressed={activePage === obsStartPage}
                  onClick={() => onSelectPage(obsStartPage)}
                  className={`inline-flex items-center h-7 px-2 rounded-md border font-mono cursor-pointer transition-colors ${
                    activePage === obsStartPage
                      ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                      : 'border-[var(--line-strong)] bg-[var(--surface-1)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  Obs p.{obsStartPage}
                </button>
                {obsEndPage > obsStartPage && (
                  <button
                    type="button"
                    aria-pressed={activePage === obsEndPage}
                    onClick={() => onSelectPage(obsEndPage)}
                    className={`inline-flex items-center h-7 px-2 rounded-md border font-mono cursor-pointer transition-colors ${
                      activePage === obsEndPage
                        ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                        : 'border-[var(--line-strong)] bg-[var(--surface-1)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    End p.{obsEndPage}
                  </button>
                )}
              </>
            )}

            <PdfToolbarActions
              downloadHref={pdfAvailable && pdfStem ? buildPdfDownloadUrl(pdfStem) : undefined}
              downloadName={pdfStem ? `${pdfStem}.pdf` : undefined}
              tabHref={pdfAvailable && pdfStem ? buildPdfUrl(pdfStem, activePage) : undefined}
              showDocActions={Boolean(pdfAvailable && pdfStem)}
              isPdfFullscreen={isPdfFullscreen}
              onToggleFullscreen={() => setIsPdfFullscreen((v) => !v)}
              onClose={handleClosePdfSection}
            />
          </div>
        </div>

        {pdfAvailable && pdfStem ? (
          <iframe
            key={`${pdfStem}-${activePage}`}
            title={`FDA Form 483 PDF ${pdfStem} page ${activePage}`}
            src={buildPdfUrl(pdfStem, activePage)}
            className={`w-full flex-1 min-h-0 border-0 bg-white block ${
              isDraggingAny ? 'pointer-events-none select-none' : ''
            }`}
          />
        ) : (
          <div className="flex-1 p-6 bg-[var(--surface-0)] flex flex-col items-center justify-center text-center space-y-3">
            <FileText
              className="size-8 text-[var(--ink-muted)]"
              aria-hidden="true"
            />
            <div className="space-y-1 max-w-md">
              <p className="text-sm font-medium text-[var(--ink)] m-0">
                Remote Official FDA Form 483 PDF
              </p>
              <p className="text-xs text-[var(--ink-muted)] leading-relaxed m-0">
                {`All reconciled OCR text and page coordinates (p.${obsStartPage}${
                  obsEndPage > obsStartPage ? `–${obsEndPage}` : ''
                }) are stored in RelateDB. This PDF is not bundled with this build; open the official PDF directly on FDA.gov below.`}
              </p>
            </div>

            {fdaMediaUrl ? (
              <a
                href={fdaMediaUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)] hover:bg-[var(--brand)] hover:text-[var(--brand-ink)] text-xs font-medium transition-colors"
              >
                Open on FDA.gov ↗
              </a>
            ) : (
              <span className="text-[11px] font-mono text-[var(--ink-muted)]">
                {pdfStem ? `Source file: ${pdfStem}.pdf` : 'No external PDF URL recorded'}
              </span>
            )}
          </div>
        )}
          </>
        )}
      </div>
      )}
      </div>
    </div>
  )
}
