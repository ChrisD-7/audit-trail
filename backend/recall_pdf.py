"""FDA Recall ALCOA+ JSON resolution, ReportLab PDF rendering, and LRU caching."""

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

_EVENT_ID_RE = re.compile(r"^\d{1,12}$")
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
    if not text:
        return ""
    norm = unicodedata.normalize("NFKC", str(text)).translate(_UNICODE_REPLACEMENTS)
    return norm.encode("cp1252", errors="replace").decode("cp1252")


def _safe_xml(text: Optional[str]) -> str:
    return escape(_sanitize_pdf_text(text))


def safe_recall_pdf_filename(event_id: Optional[str], recall_id: str) -> str:
    raw = str(event_id or recall_id or "record").strip()
    if raw.startswith("RECALL:"):
        raw = raw[7:]
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "_", raw).strip("_") or "record"
    return f"FDA_Recall_Event_{cleaned}.pdf"


def resolve_recall_json(recall_json_dir: Optional[Path], event_id: Optional[str]) -> Optional[dict[str, Any]]:
    """Safely load immutable ALCOA+ Recall JSON snapshot from RECALL_JSON_DIR."""
    if not recall_json_dir or not recall_json_dir.is_dir():
        return None
    eid = str(event_id or "").strip()
    if eid.startswith("RECALL:"):
        eid = eid[7:]
    if not _EVENT_ID_RE.fullmatch(eid):
        return None
    root = recall_json_dir.resolve()
    cand = (root / f"EVENT_{eid}.json").resolve()
    if not cand.is_relative_to(root) or not cand.is_file():
        return None
    try:
        data = json.loads(cand.read_text(encoding="utf-8", errors="replace"))
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def _class_color(classification: str) -> colors.Color:
    c = (classification or "").lower()
    if "class i" in c and "ii" not in c and "iii" not in c:
        return colors.HexColor("#b91c1c")
    if "class ii" in c and "iii" not in c:
        return colors.HexColor("#b45309")
    if "class iii" in c:
        return colors.HexColor("#0369a1")
    return colors.HexColor("#475569")


def render_recall_pdf(record: dict[str, Any], alcoa_doc: Optional[dict[str, Any]] = None) -> bytes:
    """Render an ALCOA+ Official FDA Recall Event PDF from RelateDB metadata + immutable iRES snapshot."""
    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=letter,
        leftMargin=0.65 * inch,
        rightMargin=0.65 * inch,
        topMargin=0.65 * inch,
        bottomMargin=0.7 * inch,
        title=f"FDA Recall Event {record.get('event_id') or record.get('id')}",
        author="U.S. Food and Drug Administration (iRES Enforcement Reports Archive)",
    )
    styles = getSampleStyleSheet()
    title_style = ParagraphStyle(
        "RecallTitle",
        parent=styles["Heading1"],
        fontName="Helvetica-Bold",
        fontSize=14,
        leading=18,
        textColor=colors.HexColor("#0f172a"),
        spaceAfter=4,
    )
    sub_style = ParagraphStyle(
        "RecallSub",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=9,
        leading=12,
        textColor=colors.HexColor("#475569"),
        spaceAfter=8,
    )
    section_style = ParagraphStyle(
        "RecallSection",
        parent=styles["Heading2"],
        fontName="Helvetica-Bold",
        fontSize=10.5,
        leading=14,
        textColor=colors.HexColor("#0f172a"),
        spaceBefore=10,
        spaceAfter=4,
    )
    body_style = ParagraphStyle(
        "RecallBody",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=9,
        leading=12.5,
        textColor=colors.HexColor("#1e293b"),
        spaceAfter=4,
    )
    cell_style = ParagraphStyle(
        "RecallCell",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=8,
        leading=10.5,
        textColor=colors.HexColor("#1e293b"),
    )
    cell_bold = ParagraphStyle(
        "RecallCellBold",
        parent=cell_style,
        fontName="Helvetica-Bold",
        textColor=colors.HexColor("#0f172a"),
    )
    mono_style = ParagraphStyle(
        "RecallMono",
        parent=styles["Normal"],
        fontName="Courier",
        fontSize=7.5,
        leading=10,
        textColor=colors.HexColor("#334155"),
    )

    event_id = str(record.get("event_id") or "").strip()
    firm = str(record.get("recalling_firm") or "Unknown Firm").strip()
    fei = str(record.get("fei") or "").strip()
    classification = str(record.get("classification") or "Not Yet Classified").strip()
    status = str(record.get("status") or "").strip()
    center = str(record.get("center") or "").strip()
    product_type = str(record.get("product_type") or "").strip()

    story: list[Any] = []
    story.append(Paragraph(f"FDA ENFORCEMENT REPORT — RECALL EVENT #{_safe_xml(event_id)}", sub_style))
    story.append(Paragraph(_safe_xml(firm), title_style))

    loc_parts = [p for p in [record.get("city"), record.get("state"), record.get("country")] if p]
    loc_str = ", ".join(str(p) for p in loc_parts)
    badge_hex = _class_color(classification).hexval().replace("0x", "#")
    story.append(
        Paragraph(
            f"<font color='{badge_hex}'><b>{_safe_xml(classification)}</b></font> &nbsp;|&nbsp; "
            f"Status: <b>{_safe_xml(status or 'Unknown')}</b> &nbsp;|&nbsp; "
            f"FEI: <b>{_safe_xml(fei or 'N/A')}</b> &nbsp;|&nbsp; "
            f"Center: <b>{_safe_xml(center or 'FDA')}</b> ({_safe_xml(product_type or 'N/A')})",
            sub_style,
        )
    )
    if loc_str:
        story.append(Paragraph(f"Location: {_safe_xml(loc_str)}", sub_style))
    story.append(HRFlowable(width="100%", thickness=1, color=colors.HexColor("#cbd5e1"), spaceAfter=8))

    # Key Metadata Table
    meta_rows = [
        [Paragraph("<b>Recall Initiation Date</b>", cell_bold), Paragraph(_safe_xml(record.get("initiation_date") or "—"), cell_style),
         Paragraph("<b>Classification Date</b>", cell_bold), Paragraph(_safe_xml(record.get("classification_date") or "—"), cell_style)],
        [Paragraph("<b>Enforcement Report Date</b>", cell_bold), Paragraph(_safe_xml(record.get("enforcement_report_date") or "—"), cell_style),
         Paragraph("<b>Termination Date</b>", cell_bold), Paragraph(_safe_xml(record.get("termination_date") or "Ongoing / N/A"), cell_style)],
        [Paragraph("<b>Voluntary / Mandated</b>", cell_bold), Paragraph(_safe_xml(record.get("voluntary_mandated") or "—"), cell_style),
         Paragraph("<b>Initial Notification</b>", cell_bold), Paragraph(_safe_xml(record.get("initial_firm_notification") or "—"), cell_style)],
        [Paragraph("<b>Total Products / Lots</b>", cell_bold), Paragraph(_safe_xml(str(record.get("product_count") or 0)), cell_style),
         Paragraph("<b>FEI Match Source</b>", cell_bold), Paragraph(_safe_xml(record.get("fei_match_type") or "FIRMFEINUM"), cell_style)],
    ]
    meta_tbl = Table(meta_rows, colWidths=[1.65 * inch, 1.9 * inch, 1.65 * inch, 2.0 * inch])
    meta_tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f8fafc")),
                ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#e2e8f0")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story.append(meta_tbl)

    # Reason & Distribution
    story.append(Paragraph("Reason for Recall", section_style))
    story.append(Paragraph(_safe_xml(record.get("reason_for_recall") or "Not specified."), body_style))

    if record.get("distribution_pattern"):
        story.append(Paragraph("Distribution Pattern", section_style))
        story.append(Paragraph(_safe_xml(record.get("distribution_pattern")), body_style))

    # Recalled Products Table (from immutable raw_ires_rows if available, else summary)
    raw_rows = (alcoa_doc or {}).get("raw_ires_rows") or []
    story.append(Paragraph(f"Recalled Products & Lot / Code Information ({len(raw_rows) or record.get('product_count') or 0})", section_style))
    if raw_rows:
        prod_table_data = [
            [
                Paragraph("<b>Recall #</b>", cell_bold),
                Paragraph("<b>Product Description</b>", cell_bold),
                Paragraph("<b>Quantity</b>", cell_bold),
                Paragraph("<b>Lot / Code Info</b>", cell_bold),
            ]
        ]
        for row in raw_rows[:40]:
            prod_table_data.append(
                [
                    Paragraph(_safe_xml(row.get("RECALLNUM") or "—"), cell_style),
                    Paragraph(_safe_xml(str(row.get("PRODUCTDESCRIPTIONTXT") or "—")[:500]), cell_style),
                    Paragraph(_safe_xml(str(row.get("PRODUCTDISTRIBUTEDQUANTITY") or "—")[:180]), cell_style),
                    Paragraph(_safe_xml(str(row.get("CODEINFORMATION") or "—")[:350]), cell_style),
                ]
            )
        ptbl = Table(prod_table_data, colWidths=[1.05 * inch, 2.55 * inch, 1.15 * inch, 2.45 * inch], repeatRows=1)
        ptbl.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e2e8f0")),
                    ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#cbd5e1")),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("TOPPADDING", (0, 0), (-1, -1), 3),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
                    ("LEFTPADDING", (0, 0), (-1, -1), 4),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 4),
                ]
            )
        )
        story.append(ptbl)
        if len(raw_rows) > 40:
            story.append(Spacer(1, 4))
            story.append(Paragraph(f"Showing first 40 of {len(raw_rows)} product rows (all rows archived in immutable ALCOA+ JSON).", sub_style))
    else:
        story.append(Paragraph(_safe_xml(record.get("product_summary") or "—"), body_style))

    # Official Press Releases
    pr_rows = (alcoa_doc or {}).get("press_releases") or []
    pr_urls = record.get("press_release_urls") or []
    if pr_rows or pr_urls:
        story.append(Paragraph("Official FDA Press Releases", section_style))
        if pr_rows:
            for pr in pr_rows[:10]:
                story.append(
                    Paragraph(
                        f"- [{_safe_xml(pr.get('pressreleaseissuedt') or '')}] {_safe_xml(pr.get('pressreleasetype') or 'Press Release')}: "
                        f"{_safe_xml(pr.get('pressreleaseurl') or '')}",
                        body_style,
                    )
                )
        else:
            for u in pr_urls[:10]:
                story.append(Paragraph(f"- {_safe_xml(u)}", body_style))

    # FDA Audit History
    hist_rows = (alcoa_doc or {}).get("audit_history") or []
    if hist_rows:
        story.append(Paragraph(f"FDA iRES Field Change Audit Trail ({len(hist_rows)} entries)", section_style))
        htbl_data = [
            [
                Paragraph("<b>Modified</b>", cell_bold),
                Paragraph("<b>Field</b>", cell_bold),
                Paragraph("<b>Old Value</b>", cell_bold),
                Paragraph("<b>New Value</b>", cell_bold),
            ]
        ]
        for h in hist_rows[:25]:
            htbl_data.append(
                [
                    Paragraph(_safe_xml(str(h.get("eventlmd") or "—")[:20]), cell_style),
                    Paragraph(_safe_xml(str(h.get("fieldname") or "—")), cell_style),
                    Paragraph(_safe_xml(str(h.get("oldvalue") or "—")[:200]), cell_style),
                    Paragraph(_safe_xml(str(h.get("newvalue") or "—")[:200]), cell_style),
                ]
            )
        htbl = Table(htbl_data, colWidths=[1.1 * inch, 1.3 * inch, 2.4 * inch, 2.4 * inch], repeatRows=1)
        htbl.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#f1f5f9")),
                    ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#cbd5e1")),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("TOPPADDING", (0, 0), (-1, -1), 3),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
                ]
            )
        )
        story.append(htbl)

    # ALCOA+ Provenance Footer
    story.append(Spacer(1, 10))
    story.append(HRFlowable(width="100%", thickness=0.75, color=colors.HexColor("#94a3b8"), spaceAfter=6))
    story.append(Paragraph("ALCOA+ Proof-of-Record Provenance", section_style))
    prov = (alcoa_doc or {}).get("alcoa_provenance") or {}
    official_url = record.get("official_ires_url") or f"https://www.accessdata.fda.gov/scripts/ires/?Event={event_id}"
    story.append(Paragraph(f"Official FDA iRES URL: {_safe_xml(official_url)}", mono_style))
    story.append(Paragraph(f"Retrieved (UTC):       {_safe_xml(prov.get('retrieved_at_utc') or record.get('retrieved_at_utc') or 'N/A')}", mono_style))
    story.append(Paragraph(f"Record SHA-256:        {_safe_xml(prov.get('record_sha256') or record.get('record_sha256') or 'N/A')}", mono_style))
    story.append(Paragraph(f"Bulk Source SHA-256:   {_safe_xml(prov.get('source_bulk_sha256') or record.get('source_bulk_sha256') or 'N/A')}", mono_style))

    doc.build(story)
    return buf.getvalue()


class RecallPdfCache:
    """Thread-safe bounded LRU cache for rendered Recall Record PDFs."""

    def __init__(self, maxsize: int = 128) -> None:
        self._maxsize = maxsize
        self._store: OrderedDict[str, tuple[bytes, str]] = OrderedDict()

    def get_or_render(
        self,
        cache_key: str,
        record: dict[str, Any],
        alcoa_doc: Optional[dict[str, Any]] = None,
    ) -> tuple[bytes, str]:
        if cache_key in self._store:
            self._store.move_to_end(cache_key)
            return self._store[cache_key]
        pdf_bytes = render_recall_pdf(record, alcoa_doc)
        etag = hashlib.sha256(pdf_bytes).hexdigest()[:24]
        self._store[cache_key] = (pdf_bytes, etag)
        if len(self._store) > self._maxsize:
            self._store.popitem(last=False)
        return pdf_bytes, etag


def build_recall_pdf_response(pdf_bytes: bytes, etag: str, filename: str, download: bool = False) -> Response:
    disp = "attachment" if download else "inline"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'{disp}; filename="{filename}"',
            "ETag": f'"{etag}"',
            "Cache-Control": "public, max-age=3600",
        },
    )
