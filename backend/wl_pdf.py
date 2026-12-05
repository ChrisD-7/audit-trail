"""Warning Letter full-text file resolution, ReportLab PDF rendering, and LRU caching."""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections import OrderedDict
from io import BytesIO
from pathlib import Path
from typing import Any, Optional
from xml.sax.saxutils import escape

from fastapi import Response
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import (
    HRFlowable,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

_MARCS_RE = re.compile(r"^\d{4,10}$")
_UNICODE_REPLACEMENTS = str.maketrans(
    {
        "\u2264": "<=",
        "\u2265": ">=",
        "\u2192": "->",
        "\u2190": "<-",
        "\u2260": "!=",
        "\u00a0": " ",
        "\u200b": "",
        "\ufeff": "",
    }
)


def _sanitize_pdf_text(text: Optional[str]) -> str:
    """Normalize text safely into WinAnsi (cp1252) characters for ReportLab Paragraph flowables."""
    if not text:
        return ""
    norm = unicodedata.normalize("NFKC", str(text)).translate(_UNICODE_REPLACEMENTS)
    return norm.encode("cp1252", errors="replace").decode("cp1252")


def _safe_xml(text: Optional[str]) -> str:
    return escape(_sanitize_pdf_text(text))


def safe_wl_pdf_filename(marcs_id: Optional[str], wl_id: str) -> str:
    """Return a clean download filename like FDA_Warning_Letter_710247.pdf."""
    raw = str(marcs_id or wl_id or "record").strip()
    if raw.startswith("CMS:"):
        raw = raw[4:]
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "_", raw).strip("_") or "record"
    return f"FDA_Warning_Letter_{cleaned}.pdf"


def resolve_wl_json_text(
    wl_json_dir: Optional[Path],
    local_json_path: Optional[str],
    marcs_id: Optional[str],
) -> Optional[str]:
    """Safely load full_text from WL_JSON_DIR without allowing path traversal."""
    if not wl_json_dir or not wl_json_dir.is_dir():
        return None
    root = wl_json_dir.resolve()
    candidates: list[Path] = []

    if local_json_path:
        fname = Path(str(local_json_path).strip()).name
        if fname and fname not in (".", "..") and fname.lower().endswith(".json"):
            cand = (root / fname).resolve()
            if cand.is_relative_to(root) and cand.is_file():
                candidates.append(cand)

    marcs = str(marcs_id or "").strip()
    if not candidates and _MARCS_RE.fullmatch(marcs):
        for cand in sorted(root.glob(f"*-{marcs}-*.json"))[:2]:
            resolved = cand.resolve()
            if resolved.is_relative_to(root) and resolved.is_file():
                candidates.append(resolved)
                break

    for path in candidates:
        try:
            payload = json.loads(path.read_text(encoding="utf-8", errors="replace"))
        except (OSError, ValueError):
            continue
        if isinstance(payload, dict):
            full_text = str(payload.get("full_text") or "").strip()
            if full_text:
                return full_text
    return None


def resolve_wl_archive_pdf(
    wl_pdf_dir: Optional[Path],
    marcs_id: Optional[str],
) -> Optional[Path]:
    """Safely locate an authentic archived FDA Warning Letter PDF in WL_PDF_DIR."""
    if not wl_pdf_dir or not wl_pdf_dir.is_dir():
        return None
    marcs = str(marcs_id or "").strip()
    if not _MARCS_RE.fullmatch(marcs):
        return None
    root = wl_pdf_dir.resolve()
    for cand in sorted(root.glob(f"{marcs}_*.pdf")):
        resolved = cand.resolve()
        if resolved.is_relative_to(root) and resolved.is_file():
            return resolved
    return None


def render_warning_letter_pdf(detail: dict[str, Any]) -> bytes:
    """Render an authoritative multi-page FDA Warning Letter PDF from stored text and metadata."""
    buf = BytesIO()
    marcs = str(detail.get("marcs_id") or detail.get("id") or "").strip()
    firm = detail.get("fda_legal_name") or detail.get("company_name") or "FDA Regulated Establishment"

    doc = SimpleDocTemplate(
        buf,
        pagesize=letter,
        leftMargin=0.65 * inch,
        rightMargin=0.65 * inch,
        topMargin=0.65 * inch,
        bottomMargin=0.65 * inch,
        title=f"FDA Warning Letter MARCS {marcs} - {firm}",
        author="FDA 483 Relate",
    )

    styles = getSampleStyleSheet()
    banner_style = ParagraphStyle(
        "FdaBanner",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=11,
        leading=14,
        textColor=colors.white,
    )
    title_style = ParagraphStyle(
        "WlTitle",
        parent=styles["Heading1"],
        fontName="Helvetica-Bold",
        fontSize=15,
        leading=19,
        textColor=colors.HexColor("#0F172A"),
        spaceAfter=4,
    )
    meta_label_style = ParagraphStyle(
        "MetaLabel",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=8.5,
        leading=11,
        textColor=colors.HexColor("#475569"),
    )
    meta_val_style = ParagraphStyle(
        "MetaVal",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=8.5,
        leading=11.5,
        textColor=colors.HexColor("#0F172A"),
    )
    section_style = ParagraphStyle(
        "BodyHdr",
        parent=styles["Heading2"],
        fontName="Helvetica-Bold",
        fontSize=10,
        leading=13,
        textColor=colors.HexColor("#0B1F3A"),
        spaceBefore=8,
        spaceAfter=6,
    )
    body_style = ParagraphStyle(
        "WlBody",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=9.5,
        leading=13.5,
        textColor=colors.HexColor("#1E293B"),
        spaceAfter=7,
    )

    story: list[Any] = []

    banner = Table(
        [[Paragraph("U.S. FOOD &amp; DRUG ADMINISTRATION  &middot;  WARNING LETTER", banner_style)]],
        colWidths=[7.2 * inch],
    )
    banner.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#0B1F3A")),
                ("LEFTPADDING", (0, 0), (-1, -1), 10),
                ("RIGHTPADDING", (0, 0), (-1, -1), 10),
                ("TOPPADDING", (0, 0), (-1, -1), 8),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
            ]
        )
    )
    story.append(banner)
    story.append(HRFlowable(width="100%", thickness=2, color=colors.HexColor("#B91C1C"), spaceAfter=10))

    story.append(Paragraph(_safe_xml(firm), title_style))

    meta_rows_raw: list[tuple[str, str]] = [
        ("MARCS-CMS ID", f"MARCS #{marcs}" if marcs else str(detail.get("id") or "-")),
        ("FEI Number", str(detail.get("fei_number") or detail.get("fei") or "Not Assigned")),
        ("Issue Date", str(detail.get("issue_date") or "-")),
        ("Issuing Office", str(detail.get("issuing_office") or "FDA Compliance")),
        ("Product / Action", str(detail.get("product_type") or detail.get("action_type") or "Warning Letter")),
        ("Subject", str(detail.get("subject") or "-")),
    ]
    if detail.get("linked_inspection_id"):
        days = detail.get("days_after_483")
        days_txt = f" ({days} days prior)" if days is not None else ""
        meta_rows_raw.append(("Related Form 483", f"{detail['linked_inspection_id']}{days_txt}"))
    if detail.get("source_url"):
        meta_rows_raw.append(("Official FDA URL", str(detail["source_url"])))

    meta_table = Table(
        [
            [Paragraph(_safe_xml(k), meta_label_style), Paragraph(_safe_xml(v), meta_val_style)]
            for k, v in meta_rows_raw
        ],
        colWidths=[1.45 * inch, 5.75 * inch],
    )
    meta_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#F8FAFC")),
                ("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#CBD5E1")),
                ("LINEBELOW", (0, 0), (-1, -2), 0.35, colors.HexColor("#E2E8F0")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 8),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    story.append(meta_table)
    story.append(Spacer(1, 10))
    story.append(Paragraph("WARNING LETTER TEXT", section_style))

    raw_body = (detail.get("full_text") or detail.get("text_preview") or "").replace("\r\n", "\n").strip()
    paragraphs = [p.strip() for p in re.split(r"\n{2,}", raw_body) if p.strip()]
    if not paragraphs:
        paragraphs = [raw_body or "Full text excerpt unavailable."]

    for para in paragraphs:
        # Preserve explicit line breaks inside recipient address/header blocks while wrapping long prose lines.
        lines = [_safe_xml(ln) for ln in para.splitlines() if ln.strip()]
        if lines:
            story.append(Paragraph("<br/>".join(lines), body_style))

    def _draw_footer(canvas_obj: Any, _doc: Any) -> None:
        canvas_obj.saveState()
        canvas_obj.setFont("Helvetica", 7.5)
        canvas_obj.setFillColor(colors.HexColor("#64748B"))
        footer_left = _sanitize_pdf_text(f"FDA Warning Letter MARCS #{marcs} | {firm}")[:85]
        canvas_obj.drawString(0.65 * inch, 0.42 * inch, footer_left)
        canvas_obj.drawRightString(7.85 * inch, 0.42 * inch, f"Page {canvas_obj.getPageNumber()}")
        canvas_obj.restoreState()

    doc.build(story, onFirstPage=_draw_footer, onLaterPages=_draw_footer)
    return buf.getvalue()


class WarningLetterPdfCache:
    """Bounded LRU cache (<=128 rendered PDFs) for fast Warning Letter PDF serving."""

    def __init__(self, max_items: int = 128) -> None:
        self._max_items = max(1, max_items)
        self._cache: OrderedDict[str, bytes] = OrderedDict()

    def get_or_render(self, detail: dict[str, Any]) -> bytes:
        text_basis = (detail.get("full_text") or detail.get("text_preview") or "").encode(
            "utf-8", errors="ignore"
        )
        digest = hashlib.sha1(text_basis).hexdigest()[:12]
        key = f"{detail.get('id')}:{digest}"
        cached = self._cache.get(key)
        if cached is not None:
            self._cache.move_to_end(key)
            return cached
        pdf_bytes = render_warning_letter_pdf(detail)
        self._cache[key] = pdf_bytes
        if len(self._cache) > self._max_items:
            self._cache.popitem(last=False)
        return pdf_bytes


def build_range_pdf_response(
    pdf_bytes: bytes,
    *,
    filename: str,
    download: bool = False,
    range_header: Optional[str] = None,
) -> Response:
    """Serve in-memory PDF bytes with inline/attachment disposition and HTTP 206 byte ranges."""
    disposition = "attachment" if download else "inline"
    total = len(pdf_bytes)
    base_headers = {
        "Content-Disposition": f'{disposition}; filename="{filename}"',
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=3600",
    }

    if range_header and range_header.lower().startswith("bytes="):
        spec = range_header.split("=", 1)[1].split(",", 1)[0].strip()
        m = re.fullmatch(r"(\d*)-(\d*)", spec)
        if m and (m.group(1) or m.group(2)):
            if m.group(1) and m.group(2):
                start, end = int(m.group(1)), min(int(m.group(2)), total - 1)
            elif m.group(1):
                start, end = int(m.group(1)), total - 1
            else:
                suffix = int(m.group(2))
                start = max(0, total - suffix)
                end = total - 1
            if 0 <= start <= end < total:
                chunk = pdf_bytes[start : end + 1]
                return Response(
                    content=chunk,
                    status_code=206,
                    media_type="application/pdf",
                    headers={
                        **base_headers,
                        "Content-Range": f"bytes {start}-{end}/{total}",
                        "Content-Length": str(len(chunk)),
                    },
                )
        return Response(
            status_code=416,
            headers={**base_headers, "Content-Range": f"bytes */{total}"},
        )

    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={**base_headers, "Content-Length": str(total)},
    )
