"""FastAPI application for FDA 483 Relate regulatory intelligence platform."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal, Optional

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.config import PROJECT_ROOT, Settings, get_settings
from backend.evidence import EvidenceResolver
from backend.openrouter_client import (
    CURATED_MODELS,
    EventCallback,
    ensure_example_graph,
    GuardrailViolationError,
    OpenRouterClient,
    OpenRouterError,
    check_query_guardrails,
    sanitize_history,
    validate_model_id,
)
from backend.rate_limit import (
    AgentResponseCache,
    SlidingWindowRateLimiter,
    extract_client_ip,
    is_loopback_peer,
    match_preset,
)
from backend.relate_client import RelateClient, RelateQueryError
from backend.relate_embedded import EmbeddedRelateClient
from backend.search_service import (
    execute_search,
    fetch_corpus_counts,
    get_filters_payload,
    get_graph_establishment,
    get_graph_overview,
    get_inspection_detail,
    get_recall_detail,
    get_warning_letter_detail,
)
from backend.recall_pdf import (
    RecallPdfCache,
    build_recall_pdf_response,
    safe_recall_pdf_filename,
)
from backend.wl_pdf import (
    WarningLetterPdfCache,
    build_range_pdf_response,
    resolve_wl_archive_pdf,
    safe_wl_pdf_filename,
)

logger = logging.getLogger("uvicorn.error")


class SearchRequest(BaseModel):
    query: str = ""
    scope: Literal["all", "observations", "483_docs", "warning_letters", "recalls"] = "all"
    mode: Literal["hybrid", "semantic", "fulltext"] = "hybrid"
    country: Optional[str] = None
    product_type: Optional[str] = None
    escalated_only: bool = False
    classification: Optional[Literal["OAI", "VAI", "NAI"]] = None
    limit: int = Field(default=20, ge=1, le=50)


class ChatHistoryItem(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(..., max_length=20000)


class AgentQueryRequest(BaseModel):
    question: str = Field(..., min_length=1, max_length=600)
    model: Optional[str] = None
    history: list[ChatHistoryItem] = Field(default_factory=list)


CSP_POLICY = "; ".join(
    [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' data: https://fonts.gstatic.com",
        "img-src 'self' data: blob: https:",
        "connect-src 'self'",
        "frame-src 'self' blob: https://www.fda.gov https://*.fda.gov",
        "worker-src 'self' blob:",
        "object-src 'self'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'self'",
    ]
)


def _host_is_loopback(host: str) -> bool:
    return (host or "").strip() in ("127.0.0.1", "::1", "localhost")


def _docs_enabled() -> bool:
    return os.environ.get("ENABLE_API_DOCS", "").strip().lower() in ("1", "true", "yes")


def create_app(settings_override: Optional[Settings] = None) -> FastAPI:
    """Create and configure the FastAPI application instance."""

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        cfg = settings_override or get_settings()
        app.state.settings = cfg
        app.state.relate_mode_effective = "http"
        if cfg.relate_mode == "embedded":
            emb = None
            try:
                emb = EmbeddedRelateClient(
                    cfg.relate_store_path or (PROJECT_ROOT / "data" / "fda483_demo.rl"),
                    database=cfg.relate_database,
                )
                await emb.warmup()
                app.state.relate = emb
                app.state.relate_mode_effective = "embedded"
            except Exception as exc:
                logger.warning(
                    "RELATE_MODE=embedded unavailable (%s); falling back to http (relate serve)", exc
                )
                if emb is not None:
                    await emb.aclose()
        if app.state.relate_mode_effective != "embedded":
            app.state.relate = RelateClient(cfg.relate_http_url, database=cfg.relate_database)
        app.state.openrouter = OpenRouterClient(
            api_key=cfg.openrouter_api_key,
            base_url=cfg.openrouter_base_url,
        )
        app.state.evidence = EvidenceResolver(cfg.pdf_dir, cfg.fda_media_urls_path)
        app.state.rate_limiter = SlidingWindowRateLimiter(
            daily_limit=cfg.daily_agent_limit,
            burst_limit=cfg.ip_burst_limit,
            global_daily_limit=cfg.global_daily_agent_limit,
        )
        app.state.agent_cache = AgentResponseCache()
        app.state.wl_pdf_cache = WarningLetterPdfCache(max_items=128)
        app.state.recall_pdf_cache = RecallPdfCache(maxsize=128)
        app.state.db_fp_cache = (0.0, "default")
        app.state.engine_cache = (0.0, None)
        try:
            yield
        finally:
            await asyncio.gather(
                app.state.relate.aclose(),
                app.state.openrouter.aclose(),
                return_exceptions=True,
            )

    app = FastAPI(
        title="FDA 483 Relate",
        description="Multi-Hop Regulatory Intelligence & Page-Level Evidence backed by RelateDB",
        version="1.0.0",
        lifespan=lifespan,
        docs_url="/docs" if _docs_enabled() else None,
        redoc_url="/redoc" if _docs_enabled() else None,
        openapi_url="/openapi.json" if _docs_enabled() else None,
    )

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        h = response.headers
        h.setdefault("Content-Security-Policy", CSP_POLICY)
        h.setdefault("X-Content-Type-Options", "nosniff")
        h.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        return response

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    async def _db_fingerprint(request: Request) -> str:
        ts, fp = request.app.state.db_fp_cache
        now = time.monotonic()
        if (now - ts) < 30.0 and fp != "default":
            return fp
        ok, _, counts = await fetch_corpus_counts(request.app.state.relate)
        if ok:
            fp = f"{counts['inspections']}:{counts['observations']}:{counts['warning_letters']}"
            request.app.state.db_fp_cache = (now, fp)
        return fp

    @app.get("/api/health")
    async def health(request: Request) -> dict:
        cfg: Settings = request.app.state.settings
        evidence: EvidenceResolver = request.app.state.evidence
        connected, elapsed_ms, counts = await fetch_corpus_counts(request.app.state.relate)
        return {
            "status": "ok" if connected else "degraded",
            "relate_connected": connected,
            "elapsed_ms": elapsed_ms,
            "counts": counts,
            "embedding_model": cfg.embedding_model,
            "embedding_dims": cfg.embedding_dims,
            "sample_pdf_count": evidence.pdf_count,
            # True when an OpenRouter key is loaded (live chat + semantic search); never exposes the key.
            "live_ai_enabled": bool(cfg.openrouter_api_key),
        }

    @app.get("/api/engine")
    async def engine(request: Request) -> dict:
        """Read-only summary of how Relate backs the app (cached 60 s; basename only for the store)."""
        cfg: Settings = request.app.state.settings
        ts, cached = request.app.state.engine_cache
        now = time.monotonic()
        if cached is not None and (now - ts) < 60.0:
            return cached
        relate: RelateClient = request.app.state.relate
        try:
            t0 = time.perf_counter()
            nodes_res, rels_res, idx_res = await asyncio.gather(
                relate.query("MATCH (n) RETURN labels(n)[0] AS label, count(*) AS count"),
                relate.query("MATCH ()-[r]->() RETURN type(r) AS type, count(*) AS count"),
                relate.query("SHOW INDEXES YIELD name, type, state"),
            )
            query_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        except RelateQueryError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
        labels = sorted(
            ({"label": str(r["label"]), "count": int(r["count"])} for r in nodes_res.rows if r.get("label")),
            key=lambda d: (-d["count"], d["label"]),
        )
        rel_types = sorted(
            ({"type": str(r["type"]), "count": int(r["count"])} for r in rels_res.rows if r.get("type")),
            key=lambda d: (-d["count"], d["type"]),
        )
        indexes = sorted(
            (
                {"name": str(r["name"]), "type": str(r["type"]), "state": str(r["state"])}
                for r in idx_res.rows
            ),
            key=lambda d: (d["type"], d["name"]),
        )
        store_file: Optional[str] = None
        store_size: Optional[float] = None
        if cfg.relate_store_path is not None:
            store_file = cfg.relate_store_path.name
            try:
                store_size = round(os.stat(cfg.relate_store_path).st_size / (1024 * 1024), 2)
            except OSError:
                store_size = None
        # Local relate serve MCP URL by default (loopback only, so not reachable from outside); PUBLIC_MCP_URL overrides it for a hosted MCP endpoint.
        public_mcp_url = os.environ.get("PUBLIC_MCP_URL", "").strip() or cfg.relate_mcp_url
        payload = {
            "engine": "Relate",
            "relate_version": cfg.relate_version,
            "mode": "single file",
            "access_mode": (
                "embedded (in-process)"
                if getattr(request.app.state, "relate_mode_effective", cfg.relate_mode) == "embedded"
                else "http (relate serve)"
            ),
            "store_file": store_file,
            "store_size_mib": store_size,
            "read_only": True,
            "node_count": sum(d["count"] for d in labels),
            "relationship_count": sum(d["count"] for d in rel_types),
            "labels": labels,
            "relationship_types": rel_types,
            "indexes": indexes,
            "indexes_online": sum(1 for i in indexes if i["state"].upper() == "ONLINE"),
            "indexes_total": len(indexes),
            "vector_indexes": [i["name"] for i in indexes if i["type"].upper() == "VECTOR"],
            "fulltext_indexes": [i["name"] for i in indexes if i["type"].upper() == "FULLTEXT"],
            "query_ms": query_ms,
            "mcp_url": public_mcp_url,
        }
        request.app.state.engine_cache = (now, payload)
        return payload

    @app.get("/api/models")
    async def models(request: Request) -> dict:
        cfg: Settings = request.app.state.settings
        return {
            "default_model": cfg.default_agent_model,
            "embedding_model": cfg.embedding_model,
            "models": CURATED_MODELS,
        }

    @app.get("/api/filters")
    async def filters(request: Request) -> dict:
        cfg: Settings = request.app.state.settings
        try:
            return await get_filters_payload(
                request.app.state.relate,
                request.app.state.evidence,
                cache_key=cfg.relate_query_url,
            )
        except RelateQueryError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    @app.post("/api/search")
    async def search(req: SearchRequest, request: Request) -> dict:
        cfg: Settings = request.app.state.settings
        try:
            return await execute_search(
                request.app.state.relate,
                request.app.state.openrouter,
                request.app.state.evidence,
                cfg,
                query=req.query,
                scope=req.scope,
                mode=req.mode,
                country=(req.country or "").strip() or None,
                product_type=(req.product_type or "").strip() or None,
                escalated_only=req.escalated_only,
                limit=req.limit,
                classification=req.classification,
            )
        except OpenRouterError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
        except RelateQueryError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    @app.get("/api/inspection/{inspection_id:path}")
    async def inspection_detail(inspection_id: str, request: Request) -> dict:
        try:
            detail = await get_inspection_detail(
                request.app.state.relate,
                request.app.state.evidence,
                inspection_id.strip(),
            )
        except RelateQueryError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
        if detail is None:
            raise HTTPException(status_code=404, detail=f"Inspection '{inspection_id}' not found.")
        return detail

    async def _fetch_wl_detail(request: Request, wl_id: str) -> dict[str, Any]:
        cfg: Settings = request.app.state.settings
        try:
            detail = await get_warning_letter_detail(
                request.app.state.relate,
                request.app.state.evidence,
                wl_id.strip(),
                wl_json_dir=cfg.wl_json_dir,
                wl_pdf_dir=cfg.wl_pdf_dir,
            )
        except RelateQueryError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
        if detail is None:
            raise HTTPException(status_code=404, detail=f"Warning Letter '{wl_id}' not found.")
        return detail

    # Keep /pdf route registered BEFORE greedy {wl_id:path} so Starlette matches the suffix first.
    @app.get("/api/warning-letter/{wl_id:path}/pdf", response_model=None)
    async def warning_letter_pdf(
        wl_id: str,
        request: Request,
        download: bool = Query(default=False),
    ) -> Response:
        cfg: Settings = request.app.state.settings
        detail = await _fetch_wl_detail(request, wl_id)
        if not detail.get("wl_pdf_available"):
            raise HTTPException(
                status_code=404,
                detail="No full text or archived PDF is available for this historical Warning Letter record.",
            )
        filename = safe_wl_pdf_filename(detail.get("marcs_id"), detail["id"])
        archive_pdf = resolve_wl_archive_pdf(cfg.wl_pdf_dir, detail.get("marcs_id"))
        if archive_pdf is not None:
            disp = "attachment" if download else "inline"
            return FileResponse(
                path=archive_pdf,
                media_type="application/pdf",
                headers={
                    "Content-Disposition": f'{disp}; filename="{filename}"',
                    "Accept-Ranges": "bytes",
                    "Cache-Control": "public, max-age=3600",
                },
            )
        pdf_bytes = request.app.state.wl_pdf_cache.get_or_render(detail)
        return build_range_pdf_response(
            pdf_bytes,
            filename=filename,
            download=download,
            range_header=request.headers.get("range"),
        )

    @app.get("/api/warning-letter/{wl_id:path}")
    async def warning_letter_detail(wl_id: str, request: Request) -> dict:
        return await _fetch_wl_detail(request, wl_id)

    async def _fetch_recall_detail(request: Request, recall_id: str) -> dict:
        cfg: Settings = request.app.state.settings
        try:
            detail = await get_recall_detail(
                request.app.state.relate,
                request.app.state.evidence,
                recall_id,
                recall_json_dir=cfg.recall_json_dir,
            )
        except RelateQueryError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
        if detail is None:
            raise HTTPException(status_code=404, detail=f"Recall '{recall_id}' not found.")
        return detail

    @app.get("/api/recall/{recall_id:path}/pdf", response_model=None)
    async def recall_pdf(
        recall_id: str,
        request: Request,
        download: bool = Query(default=False),
    ) -> Response:
        detail = await _fetch_recall_detail(request, recall_id)
        alcoa_doc = detail.pop("_alcoa_doc", None)
        filename = safe_recall_pdf_filename(detail.get("event_id"), detail["id"])
        cache_key = f"{detail['id']}:{detail.get('record_sha256') or ''}"
        pdf_bytes, etag = request.app.state.recall_pdf_cache.get_or_render(cache_key, detail, alcoa_doc)
        return build_recall_pdf_response(pdf_bytes, etag=etag, filename=filename, download=download)

    @app.get("/api/recall/{recall_id:path}")
    async def recall_detail(recall_id: str, request: Request) -> dict:
        detail = await _fetch_recall_detail(request, recall_id)
        detail.pop("_alcoa_doc", None)
        return detail

    @app.get("/api/graph/overview")
    async def graph_overview(
        request: Request,
        limit: int = Query(default=60, ge=10, le=200),
    ) -> dict:
        try:
            return await get_graph_overview(
                request.app.state.relate,
                request.app.state.evidence,
                limit=limit,
            )
        except RelateQueryError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    @app.get("/api/graph/establishment/{fei}")
    async def graph_establishment(fei: str, request: Request) -> dict:
        try:
            graph = await get_graph_establishment(
                request.app.state.relate,
                request.app.state.evidence,
                fei,
            )
        except RelateQueryError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
        if graph is None:
            raise HTTPException(status_code=404, detail=f"Establishment '{fei}' not found.")
        return graph

    async def _execute_agent_turn(
        req: AgentQueryRequest,
        request: Request,
        *,
        on_event: Optional[EventCallback] = None,
    ) -> dict[str, Any]:
        cfg: Settings = request.app.state.settings
        relate: RelateClient = request.app.state.relate
        openrouter: OpenRouterClient = request.app.state.openrouter
        evidence: EvidenceResolver = request.app.state.evidence
        limiter: SlidingWindowRateLimiter = request.app.state.rate_limiter
        cache: AgentResponseCache = request.app.state.agent_cache

        question = (req.question or "").strip()
        if not question:
            raise HTTPException(status_code=400, detail="Question must not be empty.")
        try:
            model = validate_model_id(req.model, cfg.default_agent_model)
            check_query_guardrails(question)
            clean_history = sanitize_history([item.model_dump() for item in req.history])
            for h_item in clean_history:
                check_query_guardrails(h_item["content"])
        except (GuardrailViolationError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        peer_host = request.client.host if request.client else None
        client_ip = extract_client_ip(request.headers, peer_host)
        db_fp = await _db_fingerprint(request)

        async def _replay_cached(
            payload: dict[str, Any], rem_quota: int, key: str = ""
        ) -> dict[str, Any]:
            # Older cache entries may hold an empty graph (aggregate-only answers): recompute it.
            if not (payload.get("graph") or {}).get("nodes") and payload.get("executed_queries"):
                if await ensure_example_graph(payload, relate, evidence) and key:
                    cache.set(key, payload)
            if on_event is not None:
                await on_event(
                    "status",
                    {"phase": "thinking", "step": 1, "message": "Loading verified RelateDB result…"},
                )
                for idx, q in enumerate(payload.get("executed_queries") or [], start=1):
                    await on_event(
                        "tool_result",
                        {
                            "step": idx,
                            "tool": q.get("tool") or "run_readonly_cypher",
                            "cypher": q.get("cypher") or "",
                            "elapsed_ms": float(q.get("elapsed_ms") or 0.0),
                            "row_count": int(q.get("row_count") or 0),
                        },
                    )
            payload["cached"] = True
            payload["remaining_quota"] = rem_quota
            payload["daily_limit"] = cfg.daily_agent_limit
            return payload

        # 1. Presets & cache apply only to fresh (history-less) single-turn questions.
        if not clean_history:
            preset = match_preset(question)
            if preset is not None:
                cache_key = cache.make_key(preset["question"], model, db_fp)
                cached_payload = cache.get(cache_key)
                if cached_payload is not None:
                    return await _replay_cached(cached_payload, limiter.remaining(client_ip), cache_key)
                try:
                    result = await openrouter.run_preset(
                        preset["id"],
                        preset["question"],
                        model,
                        relate,
                        evidence,
                        on_event=on_event,
                    )
                except RelateQueryError as exc:
                    raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
                cache.set(cache_key, result)
                result["remaining_quota"] = limiter.remaining(client_ip)
                result["daily_limit"] = cfg.daily_agent_limit
                return result

        # Free-form answers are never cached or shared across users.
        cache_key = ""

        # 2. Live non-cached (or multi-turn follow-up) queries require API key and daily quota.
        if not cfg.has_openrouter_key:
            raise HTTPException(
                status_code=503,
                detail=(
                    "OPENROUTER_API_KEY is not configured; live multi-hop AI queries require an API key. "
                    "You can still run any of the preset regulatory questions or use search & graph views."
                ),
            )

        is_local_bypass = (
            cfg.dev_unlimited_local
            and _host_is_loopback(os.environ.get("HOST", "127.0.0.1"))
            and is_loopback_peer(peer_host)
            and not any(h in request.headers for h in ("cf-connecting-ip", "x-forwarded-for", "x-real-ip"))
        )
        if is_local_bypass:
            allowed, rem, deny_reason = True, cfg.daily_agent_limit, ""
        else:
            allowed, rem, deny_reason = limiter.consume_with_reason(client_ip)
        if not allowed:
            raise HTTPException(
                status_code=429,
                detail=deny_reason
                or (
                    f"Daily live AI query limit ({cfg.daily_agent_limit}) reached for this IP. "
                    "Use any of the cached preset questions or retry in 24 hours."
                ),
            )

        try:
            result = await openrouter.run_agent(
                question,
                model,
                relate,
                evidence,
                history=clean_history,
                on_event=on_event,
            )
        except OpenRouterError as exc:
            if not is_local_bypass:
                limiter.refund(client_ip)
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
        except RelateQueryError as exc:
            if not is_local_bypass:
                limiter.refund(client_ip)
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
        except Exception as exc:
            if not is_local_bypass:
                limiter.refund(client_ip)
            raise HTTPException(
                status_code=500,
                detail="Agent execution failed due to an unexpected internal error.",
            ) from exc

        if cache_key:
            cache.set(cache_key, result)
        result["remaining_quota"] = rem
        result["daily_limit"] = cfg.daily_agent_limit
        return result

    @app.post("/api/agent/query")
    async def agent_query(req: AgentQueryRequest, request: Request) -> dict:
        return await _execute_agent_turn(req, request)

    @app.post("/api/agent/stream")
    async def agent_stream(req: AgentQueryRequest, request: Request) -> StreamingResponse:
        def _sse_frame(event_name: str, payload: dict[str, Any]) -> str:
            return f"event: {event_name}\ndata: {json.dumps(payload, ensure_ascii=False, separators=(',', ':'))}\n\n"

        async def _event_generator():
            queue: asyncio.Queue[Optional[tuple[str, dict[str, Any]]]] = asyncio.Queue()

            async def _on_event(ev_type: str, data: dict[str, Any]) -> None:
                await queue.put((ev_type, data))

            async def _producer() -> None:
                try:
                    final_payload = await _execute_agent_turn(req, request, on_event=_on_event)
                    await queue.put(("done", final_payload))
                except HTTPException as exc:
                    await queue.put(
                        ("error", {"status_code": exc.status_code, "detail": str(exc.detail)})
                    )
                except Exception:
                    await queue.put(
                        (
                            "error",
                            {
                                "status_code": 500,
                                "detail": "Agent execution failed due to an unexpected internal error.",
                            },
                        )
                    )
                finally:
                    await queue.put(None)

            task = asyncio.create_task(_producer())
            try:
                while True:
                    if await request.is_disconnected():
                        break
                    item = await queue.get()
                    if item is None:
                        break
                    ev_name, ev_data = item
                    yield _sse_frame(ev_name, ev_data)
            finally:
                if not task.done():
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)

        return StreamingResponse(
            _event_generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @app.get("/api/pdf/{stem:path}")
    async def serve_pdf(
        stem: str,
        request: Request,
        download: bool = Query(default=False),
    ) -> FileResponse:
        evidence: EvidenceResolver = request.app.state.evidence
        try:
            pdf_path = evidence.resolve_pdf_path(stem)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        if not pdf_path.is_file():
            raise HTTPException(
                status_code=404,
                detail="PDF file is not bundled in local PDF_DIR; use fda_media_url to view on FDA.gov.",
            )

        disposition = (
            f'attachment; filename="{pdf_path.name}"'
            if download
            else f'inline; filename="{pdf_path.name}"'
        )
        return FileResponse(
            path=pdf_path,
            media_type="application/pdf",
            headers={
                "Content-Disposition": disposition,
                "Cache-Control": "public, max-age=3600",
            },
        )

    # Serve built React SPA if frontend/dist is present
    active_settings = settings_override or get_settings()
    dist_dir = active_settings.frontend_dist_dir
    assets_dir = dist_dir / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=assets_dir), name="spa-assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa_fallback(full_path: str):
        norm = (full_path or "").lstrip("/")
        if norm in ("docs", "redoc", "openapi.json") and not _docs_enabled():
            raise HTTPException(status_code=404, detail="Not found")
        if norm == "api" or norm.startswith("api/") or ".." in norm or norm.startswith("etc/"):
            raise HTTPException(status_code=404, detail="Not found")

        index_file = dist_dir / "index.html"
        if index_file.is_file():
            if norm:
                candidate = (dist_dir / norm).resolve()
                if candidate.is_relative_to(dist_dir.resolve()) and candidate.is_file():
                    return FileResponse(candidate)
            return FileResponse(index_file)

        if not norm:
            return JSONResponse(
                {
                    "service": "fda483-relate",
                    "status": "ok",
                    "api_docs": "/docs" if _docs_enabled() else None,
                    "spa_built": False,
                }
            )
        raise HTTPException(status_code=404, detail="Not found")

    return app


app = create_app()

if __name__ == "__main__":
    import uvicorn

    cfg = get_settings()
    uvicorn.run("backend.main:app", host="127.0.0.1", port=cfg.port, reload=False)
