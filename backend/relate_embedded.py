"""In-process (embedded) read-only Relate client, a drop-in for the HTTP RelateClient."""

from __future__ import annotations

import asyncio
import datetime as _dt
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Optional

from backend.relate_client import RelateQueryError, RelateQueryResult, validate_readonly_cypher

try:  # optional dependency: only needed when RELATE_MODE=embedded
    import relate as _relate
except ImportError:  # pragma: no cover - exercised only without the package
    _relate = None


def embedded_available() -> bool:
    return _relate is not None


def _props(obj: Any) -> dict[str, Any]:
    return {k: _convert(v) for k, v in dict(obj.properties).items()}


def _convert(value: Any) -> Any:
    """Map relate-db native values onto the JSON shapes the HTTP Query API v2 returns."""
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, (list, tuple)):
        return [_convert(v) for v in value]
    if isinstance(value, dict):
        return {str(k): _convert(v) for k, v in value.items()}
    if _relate is not None:
        if isinstance(value, _relate.Node):
            return {"elementId": str(value.id), "labels": list(value.labels), "properties": _props(value)}
        if isinstance(value, _relate.Relationship):
            return {
                "elementId": str(value.id),
                "startNodeElementId": str(value.start_node),
                "endNodeElementId": str(value.end_node),
                "type": value.type,
                "properties": _props(value),
            }
        if isinstance(value, _relate.Path):
            return {
                "nodes": [_convert(n) for n in value.nodes],
                "relationships": [_convert(r) for r in value.relationships],
            }
        if isinstance(value, _relate.Vector):
            return [float(x) for x in value.values]
    if isinstance(value, (_dt.date, _dt.time, _dt.datetime)):
        return value.isoformat()
    return str(value)


class EmbeddedRelateClient:
    """Opens the single .rl store read-only inside this process via the relate-db library.

    Connections are thread-affine, so a small worker pool owns one read-only connection per
    thread and ``query`` hops onto it with ``run_in_executor`` (the event loop is never blocked).
    """

    def __init__(self, store_path: Path | str, database: str = "neo4j", workers: Optional[int] = None) -> None:
        if _relate is None:
            raise RuntimeError("RELATE_MODE=embedded requires the 'relate-db' Python package (pip install relate-db).")
        self.store_path = str(store_path)
        self.database = database
        if workers is None:
            try:
                workers = int(os.environ.get("RELATE_EMBEDDED_WORKERS", "") or 1)
            except ValueError:
                workers = 1
        self._workers = max(1, workers)
        self._local = threading.local()
        self._pool = ThreadPoolExecutor(max_workers=self._workers, thread_name_prefix="relate-embedded")

    def _conn(self) -> Any:
        conn = getattr(self._local, "conn", None)
        if conn is None:
            try:
                conn = _relate.connect(self.store_path, read_only=True)
            except Exception as exc:
                raise RelateQueryError(
                    f"Failed to open Relate store {Path(self.store_path).name} read-only: {exc}",
                    code="RELATE_UNREACHABLE",
                    status_code=503,
                ) from exc
            self._local.conn = conn
        return conn

    def _run(self, stmt: str, parameters: Optional[dict[str, Any]]) -> list[dict[str, Any]]:
        conn = self._conn()
        try:
            cur = conn.execute(stmt, parameters or {})
            return [{k: _convert(v) for k, v in rec.items()} for rec in cur]
        except _relate.Error as exc:
            code = getattr(exc, "neo4j_code", None) or "RELATE_QUERY_ERROR"
            internal = getattr(exc, "stage", None) == "internal" or isinstance(exc, _relate.InternalError)
            raise RelateQueryError(str(exc), code=code, status_code=502 if internal else 400) from exc

    async def query(
        self,
        statement: str,
        parameters: Optional[dict[str, Any]] = None,
        *,
        readonly: bool = True,
    ) -> RelateQueryResult:
        stmt = validate_readonly_cypher(statement) if readonly else statement.strip()
        t0 = time.perf_counter()
        rows = await asyncio.get_running_loop().run_in_executor(self._pool, self._run, stmt, parameters)
        return RelateQueryResult(
            rows=rows,
            elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 2),
            executed_cypher=stmt,
        )

    def _warm_own(self, barrier: threading.Barrier) -> None:
        try:
            barrier.wait(timeout=10)
        except threading.BrokenBarrierError:
            pass
        self._conn()

    async def warmup(self) -> None:
        """Open one connection on every worker thread now (raises RelateQueryError if the store won't open)."""
        barrier = threading.Barrier(self._workers)
        loop = asyncio.get_running_loop()
        await asyncio.gather(*(loop.run_in_executor(self._pool, self._warm_own, barrier) for _ in range(self._workers)))

    async def ping(self) -> tuple[bool, float]:
        try:
            res = await self.query("RETURN 1 AS ok")
            return bool(res.rows and res.rows[0].get("ok") == 1), res.elapsed_ms
        except Exception:
            return False, 0.0

    def _close_own(self, barrier: threading.Barrier) -> None:
        try:
            barrier.wait(timeout=5)
        except threading.BrokenBarrierError:
            pass
        conn = getattr(self._local, "conn", None)
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
            self._local.conn = None

    async def aclose(self) -> None:
        barrier = threading.Barrier(self._workers)
        loop = asyncio.get_running_loop()
        await asyncio.gather(
            *(loop.run_in_executor(self._pool, self._close_own, barrier) for _ in range(self._workers)),
            return_exceptions=True,
        )
        self._pool.shutdown(wait=False)
