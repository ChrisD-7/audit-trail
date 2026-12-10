"""Pre-launch security tests: client IP trust, query limits, cache, CSP, docs."""

from __future__ import annotations

import asyncio
import dataclasses
import json
import os
import stat
import threading
import time
from pathlib import Path

import httpx
import pytest

from backend.config import Settings
from backend.main import create_app
from backend.rate_limit import (
    PRESET_QUESTIONS,
    AgentResponseCache,
    SlidingWindowRateLimiter,
    extract_client_ip,
)
from backend import relate_client
from backend.relate_client import RelateClient, RelateQueryError, ensure_limit



pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _cfg(tmp_path: Path, **kw) -> Settings:
    base = dict(
        relate_http_url="http://127.0.0.1:7481",
        relate_mcp_url="http://127.0.0.1:8006",
        relate_database="neo4j",
        pdf_dir=tmp_path,
        fda_media_urls_path=tmp_path / "none.json",
        frontend_dist_dir=tmp_path / "dist",
        openrouter_api_key="",
        openrouter_base_url="https://openrouter.ai/api/v1",
        port=8484,
        daily_agent_limit=2,
        default_agent_model="deepseek/deepseek-v4.1-flash-1017:floor",
    )
    base.update(kw)
    return Settings(**base)


# ---- S1 -------------------------------------------------------------------
def test_spoofed_headers_ignored_from_public_peer():
    h = {"CF-Connecting-IP": "1.1.1.1", "X-Forwarded-For": "2.2.2.2", "X-Real-IP": "3.3.3.3"}
    assert extract_client_ip(h, "203.0.113.7") == "203.0.113.7"


def test_cf_header_trusted_only_from_loopback(monkeypatch):
    monkeypatch.delenv("TRUSTED_PROXY", raising=False)
    h = {"CF-Connecting-IP": "198.51.100.4", "X-Forwarded-For": "2.2.2.2"}
    assert extract_client_ip(h, "127.0.0.1") == "198.51.100.4"
    assert extract_client_ip({"X-Forwarded-For": "2.2.2.2", "X-Real-IP": "3.3.3.3"}, "127.0.0.1") == "127.0.0.1"
    monkeypatch.setenv("TRUSTED_PROXY", "1")
    assert extract_client_ip({"X-Forwarded-For": "2.2.2.2"}, "127.0.0.1") == "2.2.2.2"
    assert extract_client_ip({"X-Forwarded-For": "2.2.2.2"}, "203.0.113.7") == "203.0.113.7"


def test_limiter_evicts_idle_buckets_and_caps_ips():
    lim = SlidingWindowRateLimiter(daily_limit=5, window_seconds=100, burst_limit=5, burst_window_seconds=10, max_tracked_ips=50)
    for i in range(30):
        lim.consume(f"10.0.0.{i}", now=1000.0)
    lim.remaining("never-seen", now=1001.0)
    assert "never-seen" not in lim._hits
    lim.consume("fresh", now=2000.0)  # all older buckets idle -> evicted
    assert set(lim._hits) == {"fresh"} and set(lim._burst_hits) == {"fresh"}
    for i in range(500):
        lim.consume(f"192.0.2.{i}", now=2000.0 + i * 0.01)
    assert len(lim._hits) <= 50


# ---- S2 -------------------------------------------------------------------
def test_ensure_limit_appends_only_when_missing():
    assert ensure_limit("MATCH (n) RETURN n", 10).endswith("LIMIT 10")
    assert ensure_limit("MATCH (n) RETURN n;", 10).endswith("LIMIT 10")
    assert ensure_limit("MATCH (n) RETURN n LIMIT 3", 10).endswith("LIMIT 3")
    assert ensure_limit("MATCH (n) WHERE n.x = 'LIMIT' RETURN n", 10).endswith("LIMIT 10")


async def test_http_client_row_cap_and_limit():
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content)["statement"])
        return httpx.Response(200, json={"data": {"fields": ["x"], "values": [[i] for i in range(100)]}})

    c = RelateClient("http://r", client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    res = await c.query("MATCH (n) RETURN n.x AS x", max_rows=5)
    assert len(res.rows) == 5 and seen[0].endswith("LIMIT 5")


async def test_http_client_timeout_is_clear_error():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow")

    c = RelateClient("http://r", client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    with pytest.raises(RelateQueryError) as ei:
        await c.query("MATCH (n) RETURN n", timeout_s=1)
    assert ei.value.code == "RELATE_QUERY_TIMEOUT"


async def test_embedded_row_cap_and_timeout(monkeypatch):
    from backend import relate_embedded as emb

    class FakeCur:
        def __init__(self, n, delay=0.0):
            self.n, self.delay = n, delay

        def __iter__(self):
            for i in range(self.n):
                if self.delay:
                    time.sleep(self.delay)
                yield {"x": i}

    class FakeConn:
        def execute(self, stmt, params):
            if "slow" in stmt:
                return FakeCur(1000, delay=0.05)
            return FakeCur(10_000)

    monkeypatch.setattr(emb, "_relate", type("R", (), {"Error": Exception, "InternalError": RuntimeError, "Node": (), "Relationship": (), "Path": (), "Vector": ()}))
    c = emb.EmbeddedRelateClient.__new__(emb.EmbeddedRelateClient)
    from concurrent.futures import ThreadPoolExecutor

    c.store_path, c.database, c._workers = "x", "neo4j", 1
    c._local = threading.local()
    c._local.conn = FakeConn()
    c._abandoned = []
    c._pool = ThreadPoolExecutor(max_workers=1)
    # cap: only max_rows materialised (worker thread has the fake conn on c._local only for this thread)
    c._conn = lambda: FakeConn()
    res = await c.query("MATCH (n) RETURN n", max_rows=7)
    assert len(res.rows) == 7
    first_pool = c._pool
    with pytest.raises(RelateQueryError) as ei:
        await c.query("MATCH (slow) RETURN slow", max_rows=500, timeout_s=0.2)
    assert ei.value.code == "RELATE_QUERY_TIMEOUT"
    assert c._pool is not first_pool  # fresh pool: other requests are not pinned
    res2 = await asyncio.wait_for(c.query("RETURN 1", max_rows=3), timeout=2)
    assert len(res2.rows) == 3


async def test_agent_tool_returns_error_on_timeout_and_flags_truncation():
    from backend.openrouter_client import OpenRouterClient
    from backend.relate_client import RelateQueryResult

    class R:
        def __init__(self, mode):
            self.mode = mode

        async def query(self, cypher, params=None, *, readonly=True, max_rows=None, timeout_s=None):
            if self.mode == "timeout":
                raise RelateQueryError("Query exceeded the 8s time limit", code="RELATE_QUERY_TIMEOUT", status_code=504)
            return RelateQueryResult(rows=[{"x": i} for i in range(max_rows)], elapsed_ms=1.0, executed_cypher=cypher)

    oc = OpenRouterClient(api_key="k")
    out = await oc._tool_readonly_cypher("MATCH (n) RETURN n", {}, R("timeout"), None, [], {})
    assert "time limit" in out["error"]
    out = await oc._tool_readonly_cypher("MATCH (n) RETURN n", {}, R("big"), None, [], {})
    assert out["row_count"] == relate_client.agent_row_cap() and "truncated" in out


# ---- S3 / S5 / S7 ---------------------------------------------------------
async def _client(app, **kw):
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app, **kw), base_url="http://test")


async def test_dev_unlimited_requires_loopback_host(monkeypatch, tmp_path):
    from backend.openrouter_client import OpenRouterClient

    def or_handler(request):
        return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": "ok"}}], "usage": {}})

    def relate_handler(request):
        return httpx.Response(200, json={"data": {"fields": ["x"], "values": [[1]]}})

    async def run(host, headers):
        monkeypatch.setenv("HOST", host)
        cfg = _cfg(tmp_path, openrouter_api_key="k", dev_unlimited_local=True, daily_agent_limit=1)
        app = create_app(cfg)
        async with app.router.lifespan_context(app):
            app.state.relate = RelateClient("http://r", client=httpx.AsyncClient(transport=httpx.MockTransport(relate_handler)))
            app.state.openrouter = OpenRouterClient(api_key="k", client=httpx.AsyncClient(transport=httpx.MockTransport(or_handler)))
            app.state.agent_cache = AgentResponseCache(cache_path=tmp_path / f"c_{host}_{len(headers)}.json")
            codes = []
            async with await _client(app) as c:
                for i in range(3):
                    r = await c.post("/api/agent/query", json={"question": f"free form {i}"}, headers=headers)
                    codes.append(r.status_code)
            return codes

    assert 429 in await run("0.0.0.0", {})  # public host: flag ignored
    assert 429 in await run("127.0.0.1", {"CF-Connecting-IP": "9.9.9.9"})  # proxied: flag ignored
    assert 429 not in await run("127.0.0.1", {})


def test_cache_mode_atomic_and_preset_only(tmp_path):
    path = tmp_path / "priv" / "cache.json"
    cache = AgentResponseCache(cache_path=path)
    key = cache.make_key(PRESET_QUESTIONS[0]["question"], "m", "fp")
    cache.set(key, {"answer": "a"})
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
    assert not list(path.parent.glob("*.tmp"))
    # old free-form entries on disk are dropped on load, presets kept
    path.write_text(json.dumps({key: {"answer": "a"}, "v2::fp::m::some free form": {"answer": "x"}}))
    reloaded = AgentResponseCache(cache_path=path)
    assert reloaded.get(key) is not None and reloaded.get("v2::fp::m::some free form") is None


async def test_free_form_not_cached_preset_cached(tmp_path):
    from backend.openrouter_client import OpenRouterClient

    n = {"or": 0}

    def or_handler(request):
        n["or"] += 1
        return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": "ok"}}], "usage": {}})

    cfg = _cfg(tmp_path, openrouter_api_key="k", daily_agent_limit=10)
    app = create_app(cfg)
    async with app.router.lifespan_context(app):
        app.state.relate = RelateClient("http://r", client=httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"data": {"fields": ["x"], "values": [[1]]}}))))
        app.state.openrouter = OpenRouterClient(api_key="k", client=httpx.AsyncClient(transport=httpx.MockTransport(or_handler)))
        cache = AgentResponseCache(cache_path=tmp_path / "c.json")
        app.state.agent_cache = cache
        async with await _client(app) as c:
            for _ in range(2):
                r = await c.post("/api/agent/query", json={"question": "my own free form question"})
                assert r.status_code == 200 and not r.json().get("cached")
        assert cache._entries == {}


async def test_security_headers_docs_and_health_hygiene(tmp_path, monkeypatch):
    monkeypatch.delenv("ENABLE_API_DOCS", raising=False)
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<html></html>")
    app = create_app(_cfg(tmp_path))
    async with app.router.lifespan_context(app):
        async with await _client(app) as c:
            r = await c.get("/api/models")
            assert r.headers["x-content-type-options"] == "nosniff"
            assert r.headers["referrer-policy"] == "strict-origin-when-cross-origin"
            assert "frame-ancestors 'self'" in r.headers["content-security-policy"]
            for path in ("/docs", "/redoc", "/openapi.json"):
                assert (await c.get(path)).status_code == 404
            h = (await c.get("/api/health")).text
            assert "8006" not in h and "mcp_url" not in h
    monkeypatch.setenv("ENABLE_API_DOCS", "1")
    app2 = create_app(_cfg(tmp_path))
    async with await _client(app2) as c:
        assert (await c.get("/openapi.json")).status_code == 200


# ---- C1 -------------------------------------------------------------------
def test_recall_hydration_orders_before_collect():
    src = (Path(__file__).resolve().parent.parent / "backend" / "graph_builder.py").read_text()
    i = src.index("collect(DISTINCT e)[0] AS e")
    window = src[i - 400 : i]
    assert "ORDER BY" in window and "days_from_483 ASC" in window and "i.id ASC" in window
