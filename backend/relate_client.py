"""Async HTTP Query API v2 client and strict read-only Cypher validator for RelateDB."""

from __future__ import annotations

import re
import time
from dataclasses import dataclass
from typing import Any, Optional

import httpx


class ReadOnlyCypherError(ValueError):
    """Raised when a Cypher statement violates read-only policy."""


class RelateQueryError(RuntimeError):
    """Raised when RelateDB returns an error response or is unreachable."""

    def __init__(self, message: str, *, code: str = "RELATE_ERROR", status_code: int = 502) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code


_FORBIDDEN_KEYWORDS_RE = re.compile(
    r"\b(?:CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|ALTER|GRANT|REVOKE|DENY|FOREACH|TERMINATE)\b"
    r"|\bLOAD\s+CSV\b",
    re.IGNORECASE,
)

_FORBIDDEN_CALL_RE = re.compile(
    r"\bCALL\s+(?:dbms|system|admin)\b"
    r"|\bCALL\s+[A-Za-z0-9_.]*\.(?:create|merge|delete|detach|set|remove|drop|alter|grant|revoke|"
    r"deny|write|import|export|load|store|shutdown|kill|terminate|clear|prepare|await|resample|"
    r"trigger|checkpoint)\w*\b"
    r"|\bSHOW\s+(?:USERS?|ROLES?|PRIVILEGES?|SERVERS?|DATABASES?|SETTINGS?|TRANSACTIONS?)\b",
    re.IGNORECASE,
)

_FULLTEXT_UNSAFE_RE = re.compile(r"[^\w.\s-]+", re.UNICODE)


def _strip_literals_and_comments(cypher: str) -> str:
    """Replace Cypher quoted string literals and comments with spaces for safe keyword scanning."""
    out: list[str] = []
    n = len(cypher)
    i = 0
    while i < n:
        ch = cypher[i]
        nxt = cypher[i + 1] if i + 1 < n else ""

        # Line comment // ...
        if ch == "/" and nxt == "/":
            out.append(" ")
            i += 2
            while i < n and cypher[i] != "\n":
                i += 1
            continue

        # Block comment /* ... */
        if ch == "/" and nxt == "*":
            out.append(" ")
            i += 2
            while i + 1 < n and not (cypher[i] == "*" and cypher[i + 1] == "/"):
                i += 1
            i += 2 if i + 1 < n else 1
            continue

        # Single or double quoted string literal (supports \' and \")
        if ch in ("'", '"'):
            quote = ch
            out.append(" ")
            i += 1
            while i < n:
                c = cypher[i]
                if c == "\\":
                    i += 2
                    continue
                if c == quote:
                    # Cypher also allows doubled quote '' inside single quotes
                    if i + 1 < n and cypher[i + 1] == quote:
                        i += 2
                        continue
                    i += 1
                    break
                i += 1
            continue

        out.append(ch)
        i += 1

    return "".join(out)


def validate_readonly_cypher(cypher: str) -> str:
    """Validate that a Cypher query is strictly read-only outside quoted literals."""
    if not isinstance(cypher, str) or not cypher.strip():
        raise ReadOnlyCypherError("Cypher statement must be a non-empty string.")

    stripped = _strip_literals_and_comments(cypher)
    trimmed_body = stripped.strip()
    if trimmed_body.endswith(";"):
        trimmed_body = trimmed_body[:-1].strip()

    if ";" in trimmed_body:
        raise ReadOnlyCypherError("Multiple semicolon-separated Cypher statements are not allowed.")

    kw_match = _FORBIDDEN_KEYWORDS_RE.search(stripped)
    if kw_match:
        raise ReadOnlyCypherError(
            f"Write/schema/admin keyword '{kw_match.group(0).upper()}' is forbidden in read-only mode."
        )

    call_match = _FORBIDDEN_CALL_RE.search(stripped)
    if call_match:
        raise ReadOnlyCypherError(
            f"Restricted procedure/command '{call_match.group(0)}' is forbidden in read-only mode."
        )

    return cypher.strip()


def sanitize_fulltext_query(raw: str) -> str:
    """Sanitize user query text into safe fulltext search terms."""
    cleaned = _FULLTEXT_UNSAFE_RE.sub(" ", raw or "")
    tokens = [tok.strip(".-_") for tok in cleaned.split() if tok.strip(".-_")]
    return " ".join(tokens)


@dataclass(frozen=True)
class RelateQueryResult:
    """Structured result from a RelateDB HTTP Query API v2 execution."""

    rows: list[dict[str, Any]]
    elapsed_ms: float
    executed_cypher: str


class RelateClient:
    """Async client for RelateDB HTTP Query API v2 (/db/{database}/query/v2)."""

    def __init__(
        self,
        http_url: str,
        database: str = "neo4j",
        timeout: float = 30.0,
        client: Optional[httpx.AsyncClient] = None,
    ) -> None:
        self.http_url = http_url.rstrip("/")
        self.database = database
        self.query_url = f"{self.http_url}/db/{self.database}/query/v2"
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(
            timeout=httpx.Timeout(timeout, connect=5.0),
            limits=httpx.Limits(max_connections=32, max_keepalive_connections=16),
        )

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def query(
        self,
        statement: str,
        parameters: Optional[dict[str, Any]] = None,
        *,
        readonly: bool = True,
    ) -> RelateQueryResult:
        """Execute a Cypher statement against RelateDB HTTP Query API v2."""
        stmt = validate_readonly_cypher(statement) if readonly else statement.strip()
        payload: dict[str, Any] = {"statement": stmt}
        if parameters:
            payload["parameters"] = parameters

        t0 = time.perf_counter()
        try:
            resp = await self._client.post(self.query_url, json=payload)
        except httpx.RequestError as exc:
            raise RelateQueryError(
                f"Failed to connect to RelateDB at {self.query_url}: {exc}",
                code="RELATE_UNREACHABLE",
                status_code=503,
            ) from exc

        wall_ms = (time.perf_counter() - t0) * 1000.0
        try:
            body = resp.json()
        except ValueError as exc:
            raise RelateQueryError(
                f"Invalid JSON from RelateDB (HTTP {resp.status_code}): {resp.text[:240]}",
                code="RELATE_BAD_RESPONSE",
                status_code=502,
            ) from exc

        errors = body.get("errors") or []
        if resp.status_code >= 400 or errors:
            first_err = errors[0] if errors else {}
            msg = first_err.get("message") or f"RelateDB HTTP {resp.status_code}"
            code = first_err.get("code") or "RELATE_QUERY_ERROR"
            raise RelateQueryError(msg, code=code, status_code=400 if resp.status_code < 500 else 502)

        data = body.get("data") or {}
        fields = data.get("fields") or []
        values = data.get("values") or []
        rows = [dict(zip(fields, row)) for row in values]

        timings = body.get("timings") or {}
        relate_ms = timings.get("elapsed_ms")
        elapsed_ms = round(float(relate_ms if relate_ms is not None else wall_ms), 2)

        return RelateQueryResult(
            rows=rows,
            elapsed_ms=elapsed_ms,
            executed_cypher=stmt,
        )

    async def ping(self) -> tuple[bool, float]:
        """Check RelateDB connectivity and return (connected, elapsed_ms)."""
        try:
            res = await self.query("RETURN 1 AS ok")
            return bool(res.rows and res.rows[0].get("ok") == 1), res.elapsed_ms
        except Exception:
            return False, 0.0
