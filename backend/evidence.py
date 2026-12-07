"""Shared evidence resolution, PDF path sanitization, CFR formatting, and graph formatting helpers."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Iterable, Optional

PDF_STEM_RE = re.compile(r"^[A-Za-z0-9_.&(), '#@’ -]+$")
CAM_SUFFIX_RE = re.compile(r"_(\d{5,7})$")
CFR_NUMERIC_RE = re.compile(r"^(\d+)\s+cfr\s+(\d{3,4})(\d+)([a-z0-9-]*)$", re.IGNORECASE)
CFR_PART_RE = re.compile(r"^(\d+)\s+cfr\s+(parts?)\s+(.+)$", re.IGNORECASE)
CFR_SIMPLE_RE = re.compile(r"^(\d+)\s+cfr\s+(.+)$", re.IGNORECASE)

NODE_COLORS: dict[str, str] = {
    "Establishment": "#1E3A8A",     # Deep regulatory navy
    "Firm": "#2563EB",              # Royal blue
    "Inspection": "#0F766E",        # Teal
    "Observation": "#D97706",       # Amber
    "CFRCitation": "#7C3AED",       # Violet
    "WarningLetter": "#DC2626",     # Crimson alert
    "Recall": "#EA580C",            # Deep orange recall alert
    "ComplianceAction": "#BE123C",  # Rose: court-ordered injunction / seizure
    "ImportRefusal": "#0E7490",     # Cyan: shipment refused at the border
    "Inspector": "#0284C7",         # Sky blue
    "DistrictOffice": "#475569",    # Slate
    "ReportRecipient": "#059669",   # Emerald
}

PRODUCT_TYPE_SYNONYMS: dict[str, list[str]] = {
    "drugs": ["drug", "pharm", "api", "outsourcing", "compounding", "otc", "repackager", "sterile"],
    "devices": ["device", "diagnostic", "ivd", "implant", "surgical", "medical"],
    "biologics": ["biologic", "blood", "plasma", "vaccine", "tissue", "cell", "gene therapy"],
    "food/cosmetics": ["food", "cosmetic", "egg", "dietary", "supplement", "dairy", "seafood", "bakery"],
    "veterinary": ["vet", "animal", "feed"],
    "tobacco": ["tobacco", "vape", "nicotine", "e-liquid"],
}


def sanitize_pdf_stem(raw_stem: str) -> str:
    """Validate a Form 483 PDF stem against traversal or invalid characters."""
    stem = (raw_stem or "").strip()
    if stem.lower().endswith(".pdf"):
        stem = stem[:-4]
    if not stem or stem.startswith(".") or ".." in stem or "/" in stem or "\\" in stem:
        raise ValueError("Invalid PDF stem.")
    if not PDF_STEM_RE.fullmatch(stem):
        raise ValueError("PDF stem contains disallowed characters.")
    return stem


def strip_source_extension(source_file: Optional[str]) -> Optional[str]:
    """Strip .diff.json / .json / .pdf from a source_file name cleanly."""
    if not source_file or not isinstance(source_file, str):
        return None
    name = Path(source_file.strip()).name
    if not name:
        return None
    lower = name.lower()
    if lower.endswith(".diff.json"):
        return name[:-10]
    if lower.endswith(".json"):
        return name[:-5]
    if lower.endswith(".pdf"):
        return name[:-4]
    return name


def parse_firm_location(raw: Any) -> dict[str, Optional[str]]:
    """Parse Inspection.firm_location JSON string or dict safely."""
    if isinstance(raw, dict):
        return {
            "city": _clean_str(raw.get("city")),
            "state": _clean_str(raw.get("state")),
            "country": _clean_str(raw.get("country")),
            "zip": _clean_str(raw.get("zip")),
        }
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                return {
                    "city": _clean_str(parsed.get("city")),
                    "state": _clean_str(parsed.get("state")),
                    "country": _clean_str(parsed.get("country")),
                    "zip": _clean_str(parsed.get("zip")),
                }
        except ValueError:
            pass
    return {"city": None, "state": None, "country": None, "zip": None}


def _clean_str(val: Any) -> Optional[str]:
    if val is None:
        return None
    s = str(val).strip()
    return s if s and s != "-" else None


def format_cfr_citation(key: Optional[str]) -> str:
    """Format normalized CFR citation key (e.g. '21 cfr 211192') for display ('21 CFR 211.192')."""
    raw = (key or "").strip()
    if not raw:
        return ""
    m_part = CFR_PART_RE.match(raw)
    if m_part:
        return f"{m_part.group(1)} CFR {m_part.group(2).title()} {m_part.group(3).upper()}"
    m_num = CFR_NUMERIC_RE.match(raw)
    if m_num:
        title, part, section, suffix = m_num.groups()
        # 21 CFR parts like 211, 820, 606, 1271 -> 3 or 4 digit part before section
        if len(part) == 4 and not part.startswith(("127", "117", "111", "112", "114", "106", "108")):
            section = part[3:] + section
            part = part[:3]
        tail = f"({suffix})" if suffix and suffix.isalpha() and len(suffix) == 1 else suffix
        return f"{title} CFR {part}.{section}{tail}"
    m_simple = CFR_SIMPLE_RE.match(raw)
    if m_simple:
        return f"{m_simple.group(1)} CFR {m_simple.group(2).upper()}"
    return raw.upper() if raw.startswith(("21 ", "42 ", "45 ")) else raw


def format_cfr_list(keys: Iterable[Any]) -> list[str]:
    """Deduplicate and format a list of CFR citation keys."""
    seen: set[str] = set()
    out: list[str] = []
    for item in keys or []:
        if not item:
            continue
        formatted = format_cfr_citation(str(item))
        if formatted and formatted not in seen:
            seen.add(formatted)
            out.append(formatted)
    return out


def compute_reconciliation_status(
    observation_text: Optional[str],
    observation_text_gemini: Optional[str],
    explicit_status: Optional[str] = None,
) -> str:
    """Derive 3-engine OCR reconciliation badge status."""
    if explicit_status:
        return explicit_status
    gem = (observation_text_gemini or "").strip()
    txt = (observation_text or "").strip()
    if gem and txt and gem != txt:
        return "patched_3engine"
    if gem:
        return "verified"
    return "standard"


def make_snippet(text: Optional[str], max_len: int = 280) -> str:
    """Create a clean single-line snippet for search result cards."""
    collapsed = " ".join((text or "").split())
    if len(collapsed) <= max_len:
        return collapsed
    return collapsed[: max_len - 1].rstrip() + "…"


def product_type_terms(product_type: Optional[str]) -> list[str]:
    """Expand high-level FDA product category into matching establishment_type substrings."""
    val = (product_type or "").strip().lower()
    if not val:
        return []
    return PRODUCT_TYPE_SYNONYMS.get(val, [val])


def infer_product_type(wl_product_type: Optional[str], establishment_type: Optional[str]) -> Optional[str]:
    """Pick cleanest product type label for display."""
    wl_pt = _clean_str(wl_product_type)
    if wl_pt:
        return wl_pt
    return _clean_str(establishment_type)


class EvidenceResolver:
    """Resolves local Form 483 PDFs and official FDA.gov download URLs."""

    def __init__(self, pdf_dir: Path, fda_media_urls_path: Path) -> None:
        self.pdf_dir = pdf_dir
        self.fda_media_urls_path = fda_media_urls_path
        self._pdf_mtime: Optional[float] = None
        self._stems: set[str] = set()
        self._cam_to_stem: dict[str, str] = {}
        self._media_mtime: Optional[float] = None
        self._by_stem: dict[str, str] = {}
        self._by_cam: dict[str, str] = {}
        self._by_fei: dict[str, str] = {}

    def _refresh_pdfs(self) -> None:
        if not self.pdf_dir.is_dir():
            self._stems = set()
            self._cam_to_stem = {}
            self._pdf_mtime = None
            return
        try:
            mtime = self.pdf_dir.stat().st_mtime
        except OSError:
            return
        if self._pdf_mtime == mtime and self._stems:
            return
        stems: set[str] = set()
        cam_map: dict[str, str] = {}
        for p in self.pdf_dir.glob("*.pdf"):
            if p.is_file():
                stems.add(p.stem)
                m = CAM_SUFFIX_RE.search(p.stem)
                if m:
                    cam_map[m.group(1)] = p.stem
        self._stems = stems
        self._cam_to_stem = cam_map
        self._pdf_mtime = mtime

    @staticmethod
    def _extract_url(val: Any) -> Optional[str]:
        if isinstance(val, str) and val.strip().startswith("http"):
            return val.strip()
        if isinstance(val, dict):
            for k in ("url", "download", "download_url", "fda_media_url", "media_url", "href"):
                v = val.get(k)
                if isinstance(v, str) and v.strip().startswith("http"):
                    return v.strip()
        return None

    def _refresh_media_urls(self) -> None:
        if not self.fda_media_urls_path.is_file():
            self._by_stem = {}
            self._by_cam = {}
            self._by_fei = {}
            self._media_mtime = None
            return
        try:
            mtime = self.fda_media_urls_path.stat().st_mtime
        except OSError:
            return
        if self._media_mtime == mtime:
            return
        try:
            data = json.loads(self.fda_media_urls_path.read_text(encoding="utf-8"))
        except Exception:
            return

        by_stem: dict[str, str] = {}
        by_cam: dict[str, str] = {}
        by_fei: dict[str, str] = {}

        if isinstance(data, dict):
            # Structured layout: {by_stem: ..., by_record_id/by_cam: ..., by_fei: ...}
            for k_group, target in [
                ("by_stem", by_stem),
                ("stems", by_stem),
                ("by_record_id", by_cam),
                ("by_cam", by_cam),
                ("record_ids", by_cam),
                ("by_fei", by_fei),
                ("feis", by_fei),
            ]:
                sub = data.get(k_group)
                if isinstance(sub, dict):
                    for k, v in sub.items():
                        u = self._extract_url(v)
                        if u:
                            target[str(k).strip()] = u

            # Flat dict fallback: {stem_or_id: url_or_record}
            if not (by_stem or by_cam or by_fei):
                for k, v in data.items():
                    ks = str(k).strip()
                    u = self._extract_url(v)
                    if isinstance(v, dict):
                        rec_id = _clean_str(v.get("record_id") or v.get("cam"))
                        fei = _clean_str(v.get("fei") or v.get("fei_number"))
                        stem = _clean_str(v.get("stem") or v.get("pdf_stem"))
                        if u:
                            if stem:
                                by_stem[stem] = u
                            if rec_id:
                                by_cam[rec_id] = u
                            if fei and fei not in by_fei:
                                by_fei[fei] = u
                    if u:
                        if ks.isdigit():
                            if len(ks) <= 7:
                                by_cam[ks] = u
                            else:
                                by_fei.setdefault(ks, u)
                        else:
                            by_stem[strip_source_extension(ks) or ks] = u

        elif isinstance(data, list):
            for item in data:
                if not isinstance(item, dict):
                    continue
                u = self._extract_url(item)
                if not u:
                    continue
                stem = _clean_str(item.get("stem") or item.get("pdf_stem"))
                rec_id = _clean_str(item.get("record_id") or item.get("cam"))
                fei = _clean_str(item.get("fei") or item.get("fei_number"))
                if stem:
                    by_stem[strip_source_extension(stem) or stem] = u
                if rec_id:
                    by_cam[rec_id] = u
                if fei and fei not in by_fei:
                    by_fei[fei] = u

        self._by_stem = by_stem
        self._by_cam = by_cam
        self._by_fei = by_fei
        self._media_mtime = mtime

    @property
    def pdf_count(self) -> int:
        self._refresh_pdfs()
        return len(self._stems)

    def resolve_pdf(
        self,
        source_file: Optional[str] = None,
        source_files: Optional[list[Any]] = None,
        cam: Optional[str] = None,
    ) -> tuple[Optional[str], bool]:
        """Return (pdf_stem, pdf_available) for an inspection."""
        self._refresh_pdfs()
        raw = source_file or (str(source_files[0]) if source_files else None)
        stem = strip_source_extension(raw)
        if stem and stem in self._stems:
            return stem, True
        cam_clean = _clean_str(cam)
        if cam_clean and cam_clean in self._cam_to_stem:
            matched_stem = self._cam_to_stem[cam_clean]
            return matched_stem, True
        return stem, False

    def resolve_pdf_path(self, raw_stem: str) -> Path:
        """Sanitize stem and return resolved PDF path inside pdf_dir (may not exist)."""
        stem = sanitize_pdf_stem(raw_stem)
        base = self.pdf_dir.resolve()
        candidate = (base / f"{stem}.pdf").resolve()
        if not candidate.is_relative_to(base):
            raise ValueError("Resolved PDF path escapes PDF_DIR.")
        return candidate

    def resolve_fda_media_url(
        self,
        pdf_stem: Optional[str] = None,
        cam: Optional[str] = None,
        fei: Optional[str] = None,
    ) -> Optional[str]:
        """Lookup official https://www.fda.gov/media/<id>/download URL."""
        self._refresh_media_urls()
        if pdf_stem:
            stem_clean = strip_source_extension(pdf_stem) or pdf_stem
            if stem_clean in self._by_stem:
                return self._by_stem[stem_clean]
            m = CAM_SUFFIX_RE.search(stem_clean)
            if m and m.group(1) in self._by_cam:
                return self._by_cam[m.group(1)]
        cam_clean = _clean_str(cam)
        if cam_clean and cam_clean in self._by_cam:
            return self._by_cam[cam_clean]
        fei_clean = _clean_str(fei)
        if fei_clean and fei_clean in self._by_fei:
            return self._by_fei[fei_clean]
        return None
