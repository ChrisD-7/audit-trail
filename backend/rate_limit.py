"""Per-IP sliding 24-hour rate limiter, preset question registry, and response cache."""

from __future__ import annotations

import json
import os
import tempfile
import threading
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Any, Deque, Mapping, Optional

PRESET_QUESTIONS: list[dict[str, str]] = [
    {
        "id": "fastest_escalations",
        "title": "Fastest 483 → Warning Letter Escalations",
        "question": (
            "Which FDA-verified establishments escalated fastest from Form 483 to a Warning Letter, "
            "and what were their Observation #1 findings and exact PDF pages?"
        ),
    },
    {
        "id": "data_integrity",
        "title": "Data Integrity & Audit Trail Failures",
        "question": (
            "Find Form 483 observations and Warning Letters involving data integrity, audit trail gaps, "
            "or deleted laboratory records, and show which escalated to Warning Letters."
        ),
    },
    {
        "id": "top_cfr_escalated",
        "title": "Most Cited 21 CFR Sections in Escalated 483s",
        "question": (
            "Which 21 CFR citations appear most frequently in Form 483s that escalated to Warning Letters, "
            "with example observations and PDF page numbers?"
        ),
    },
    {
        "id": "sterile_aseptic",
        "title": "Aseptic Processing & Sterility Assurance",
        "question": (
            "Analyze sterile drug manufacturing and aseptic processing failures (smoke studies, "
            "environmental monitoring, endotoxin) across Form 483s and Warning Letters."
        ),
    },
    {
        "id": "repeat_offenders",
        "title": "Repeat Offender Establishments & Global Trends",
        "question": (
            "Which establishments have multiple Form 483 inspections or multiple Warning Letters, "
            "and which countries have the most escalations?"
        ),
    },
    {
        "id": "oai_escalated_recall",
        "title": "OAI Inspections Escalated to Warning Letter and Recall",
        "question": (
            "Which OAI inspections escalated to a Warning Letter and a Recall, "
            "and which CFRs did FDA cite?"
        ),
    },
    {
        "id": "action_after_483",
        "title": "Injunctions, Seizures & Import Refusals After a 483",
        "question": (
            "Which sites with a 483 later got an injunction, seizure or import refusal?"
        ),
    },
]


def normalize_question(text: str) -> str:
    """Normalize a question string for preset and cache matching."""
    return " ".join((text or "").strip().lower().split())


_PRESET_BY_NORM: dict[str, dict[str, str]] = {
    normalize_question(item["question"]): item for item in PRESET_QUESTIONS
}
_PRESET_BY_ID: dict[str, dict[str, str]] = {item["id"]: item for item in PRESET_QUESTIONS}


def match_preset(question: str) -> Optional[dict[str, str]]:
    """Return matching preset metadata if the question matches a preset ID or text."""
    q_norm = normalize_question(question)
    if q_norm in _PRESET_BY_ID:
        return _PRESET_BY_ID[q_norm]
    return _PRESET_BY_NORM.get(q_norm)


def extract_client_ip(headers: Mapping[str, str], client_host: Optional[str] = None) -> str:
    """Extract client IP honoring Cloudflare CF-Connecting-IP and X-Forwarded-For."""
    lowered = {k.lower(): v for k, v in headers.items()}
    cf_ip = (lowered.get("cf-connecting-ip") or "").strip()
    if cf_ip:
        return cf_ip

    xff = (lowered.get("x-forwarded-for") or "").strip()
    if xff:
        first = xff.split(",")[0].strip()
        if first:
            return first

    x_real = (lowered.get("x-real-ip") or "").strip()
    if x_real:
        return x_real

    return (client_host or "127.0.0.1").strip() or "127.0.0.1"


class SlidingWindowRateLimiter:
    """Thread-safe per-IP daily, per-IP burst (60s), and global daily sliding window limiter."""

    def __init__(
        self,
        daily_limit: int = 5,
        window_seconds: int = 86400,
        burst_limit: int = 4,
        burst_window_seconds: int = 60,
        global_daily_limit: int = 300,
    ) -> None:
        self.daily_limit = max(0, int(daily_limit))
        self.window_seconds = max(1, int(window_seconds))
        self.burst_limit = max(0, int(burst_limit))
        self.burst_window_seconds = max(1, int(burst_window_seconds))
        self.global_daily_limit = max(0, int(global_daily_limit))
        self._hits: dict[str, Deque[float]] = defaultdict(deque)
        self._burst_hits: dict[str, Deque[float]] = defaultdict(deque)
        self._global_hits: Deque[float] = deque()
        self._lock = threading.Lock()

    @staticmethod
    def _prune(dq: Deque[float], now: float, window: int) -> None:
        cutoff = now - window
        while dq and dq[0] <= cutoff:
            dq.popleft()

    def remaining(self, client_ip: str, now: Optional[float] = None) -> int:
        ts = time.time() if now is None else now
        with self._lock:
            dq = self._hits[client_ip]
            self._prune(dq, ts, self.window_seconds)
            self._prune(self._global_hits, ts, self.window_seconds)
            ip_rem = max(0, self.daily_limit - len(dq))
            global_rem = max(0, self.global_daily_limit - len(self._global_hits))
            return min(ip_rem, global_rem)

    def consume_with_reason(
        self, client_ip: str, now: Optional[float] = None
    ) -> tuple[bool, int, Optional[str]]:
        """Try to consume 1 quota unit across burst, per-IP daily, and global daily windows."""
        ts = time.time() if now is None else now
        with self._lock:
            dq = self._hits[client_ip]
            burst_dq = self._burst_hits[client_ip]
            self._prune(dq, ts, self.window_seconds)
            self._prune(burst_dq, ts, self.burst_window_seconds)
            self._prune(self._global_hits, ts, self.window_seconds)

            ip_rem = max(0, self.daily_limit - len(dq))
            global_rem = max(0, self.global_daily_limit - len(self._global_hits))
            cur_rem = min(ip_rem, global_rem)

            if len(burst_dq) >= self.burst_limit:
                return (
                    False,
                    cur_rem,
                    (
                        f"Burst limit reached ({self.burst_limit} live AI queries per {self.burst_window_seconds}s). "
                        "Wait a moment or try one of the cached preset questions."
                    ),
                )
            if len(dq) >= self.daily_limit:
                return (
                    False,
                    0,
                    (
                        f"Daily live AI query limit ({self.daily_limit}) reached for this IP. "
                        "Use any of the cached preset questions or retry in 24 hours."
                    ),
                )
            if len(self._global_hits) >= self.global_daily_limit:
                return (
                    False,
                    0,
                    (
                        f"Global daily live AI query limit ({self.global_daily_limit}) reached. "
                        "Use any of the cached preset questions or retry later."
                    ),
                )

            dq.append(ts)
            burst_dq.append(ts)
            self._global_hits.append(ts)
            new_rem = min(
                max(0, self.daily_limit - len(dq)),
                max(0, self.global_daily_limit - len(self._global_hits)),
            )
            return True, new_rem, None

    def consume(self, client_ip: str, now: Optional[float] = None) -> tuple[bool, int]:
        """Try to consume 1 quota unit for client_ip. Returns (allowed, remaining_quota)."""
        allowed, rem, _ = self.consume_with_reason(client_ip, now=now)
        return allowed, rem

    def refund(self, client_ip: str) -> int:
        """Refund the most recent quota hit (e.g. if upstream call failed before answering)."""
        with self._lock:
            dq = self._hits.get(client_ip)
            if dq:
                dq.pop()
            burst_dq = self._burst_hits.get(client_ip)
            if burst_dq:
                burst_dq.pop()
            if self._global_hits:
                self._global_hits.pop()
            ip_rem = max(0, self.daily_limit - len(dq or ()))
            global_rem = max(0, self.global_daily_limit - len(self._global_hits))
            return min(ip_rem, global_rem)


class AgentResponseCache:
    """Bounded in-memory + optional disk-backed response cache keyed by question/model/db."""

    def __init__(self, cache_path: Optional[Path] = None, max_entries: int = 256) -> None:
        env_path = os.environ.get("RELATE_AGENT_CACHE_PATH")
        self.cache_path = cache_path or (
            Path(env_path) if env_path else Path(tempfile.gettempdir()) / "fda483_relate_agent_cache.json"
        )
        self.max_entries = max_entries
        self._lock = threading.Lock()
        self._entries: dict[str, dict[str, Any]] = {}
        self._load_from_disk()

    @staticmethod
    def make_key(question: str, model: str, db_fingerprint: str = "default") -> str:
        return f"v2::{db_fingerprint}::{model}::{normalize_question(question)}"

    def _load_from_disk(self) -> None:
        try:
            if self.cache_path.is_file():
                raw = json.loads(self.cache_path.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    self._entries = {
                        str(k): v for k, v in list(raw.items())[-self.max_entries :] if isinstance(v, dict)
                    }
        except Exception:
            self._entries = {}

    def _save_to_disk(self) -> None:
        try:
            self.cache_path.parent.mkdir(parents=True, exist_ok=True)
            self.cache_path.write_text(
                json.dumps(self._entries, ensure_ascii=False),
                encoding="utf-8",
            )
        except Exception:
            pass

    def get(self, key: str) -> Optional[dict[str, Any]]:
        with self._lock:
            val = self._entries.get(key)
            if val is None:
                return None
            return json.loads(json.dumps(val))

    def set(self, key: str, value: dict[str, Any]) -> None:
        with self._lock:
            if key in self._entries:
                self._entries.pop(key)
            elif len(self._entries) >= self.max_entries:
                oldest = next(iter(self._entries))
                self._entries.pop(oldest, None)
            self._entries[key] = json.loads(json.dumps(value))
            self._save_to_disk()
