"""Environment-driven configuration for the FDA 483 Relate backend."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import warnings
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parent.parent
EMBEDDING_MODEL = "qwen/qwen3-embedding-8b"
EMBEDDING_DIMS = 2048
LOCKED_AGENT_MODEL = "deepseek/deepseek-v4.1-flash-1017:floor"


def _load_optional_env() -> None:
    """Load an optional local .env file without overriding explicit env vars."""
    env_override = os.environ.get("OPENROUTER_ENV_FILE", "").strip()
    if env_override:
        p = Path(env_override).expanduser()
        if p.is_file():
            load_dotenv(p, override=False)
    local_env = PROJECT_ROOT / ".env"
    if local_env.is_file():
        load_dotenv(local_env, override=False)


def _resolve_path(raw: str, default_rel: str) -> Path:
    val = (raw or default_rel).strip()
    p = Path(val).expanduser()
    if not p.is_absolute():
        p = PROJECT_ROOT / p
    return p.resolve()


def _resolve_optional_path(raw: Optional[str]) -> Optional[Path]:
    val = (raw or "").strip()
    if not val:
        return None
    p = Path(val).expanduser()
    if not p.is_absolute():
        p = PROJECT_ROOT / p
    return p.resolve()


def _parse_int(raw: Optional[str], default: int, minimum: int = 0) -> int:
    if raw is None or not raw.strip():
        return default
    try:
        return max(minimum, int(raw.strip()))
    except ValueError:
        return default


def parse_relate_mode(raw: Optional[str]) -> str:
    """Return 'embedded' (default) or 'http'; anything else warns and falls back to 'embedded'."""
    val = (raw or "").strip().lower()
    if not val or val == "embedded":
        return "embedded"
    if val == "http":
        return "http"
    warnings.warn(f"Invalid RELATE_MODE={raw!r}; expected 'embedded' or 'http'. Falling back to 'embedded'.", stacklevel=2)
    return "embedded"


def _detect_relate_version() -> Optional[str]:
    """Return e.g. '1.0.1' from `relate --version`, or None if the binary is unavailable."""
    explicit = os.environ.get("RELATE_VERSION", "").strip()
    if explicit:
        return explicit
    binary = os.environ.get("RELATE_BIN", "").strip() or shutil.which("relate")
    if not binary:
        return None
    try:
        out = subprocess.run(
            [binary, "--version"], capture_output=True, text=True, timeout=3, check=False
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    m = re.search(r"v?(\d+\.\d+\.\d+\S*)", out)
    return m.group(1) if m else None


@dataclass(frozen=True)
class Settings:
    """Runtime settings resolved from environment variables."""

    relate_http_url: str
    relate_mcp_url: str
    relate_database: str
    pdf_dir: Path
    fda_media_urls_path: Path
    frontend_dist_dir: Path
    openrouter_api_key: str
    openrouter_base_url: str
    port: int
    daily_agent_limit: int
    default_agent_model: str
    ip_burst_limit: int = 4
    global_daily_agent_limit: int = 300
    dev_unlimited_local: bool = False
    wl_json_dir: Optional[Path] = None
    wl_pdf_dir: Optional[Path] = None
    recall_json_dir: Optional[Path] = None
    embedding_model: str = EMBEDDING_MODEL
    embedding_dims: int = EMBEDDING_DIMS
    relate_store_path: Optional[Path] = None
    relate_version: Optional[str] = None
    relate_mode: str = "http"

    @property
    def relate_query_url(self) -> str:
        base = self.relate_http_url.rstrip("/")
        return f"{base}/db/{self.relate_database}/query/v2"

    @property
    def has_openrouter_key(self) -> bool:
        return bool(self.openrouter_api_key.strip())


def get_settings() -> Settings:
    """Load current settings from process environment and optional .env."""
    _load_optional_env()
    return Settings(
        relate_http_url=os.environ.get("RELATE_HTTP_URL", "http://127.0.0.1:7479").strip().rstrip("/"),
        relate_mcp_url=os.environ.get("RELATE_MCP_URL", "http://127.0.0.1:8005").strip().rstrip("/"),
        relate_database=os.environ.get("RELATE_DATABASE", "neo4j").strip() or "neo4j",
        pdf_dir=_resolve_path(os.environ.get("PDF_DIR", ""), "data/sample_pdfs"),
        fda_media_urls_path=_resolve_path(
            os.environ.get("FDA_MEDIA_URLS_PATH", ""), "data/fda_media_urls.json"
        ),
        frontend_dist_dir=_resolve_path(os.environ.get("FRONTEND_DIST_DIR", ""), "frontend/dist"),
        openrouter_api_key=os.environ.get("OPENROUTER_API_KEY", "").strip(),
        openrouter_base_url=os.environ.get("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1")
        .strip()
        .rstrip("/"),
        port=_parse_int(os.environ.get("PORT"), 8483, minimum=1),
        daily_agent_limit=_parse_int(os.environ.get("DAILY_AGENT_LIMIT"), 5, minimum=0),
        default_agent_model=LOCKED_AGENT_MODEL,
        ip_burst_limit=_parse_int(os.environ.get("IP_BURST_LIMIT"), 4, minimum=0),
        global_daily_agent_limit=_parse_int(os.environ.get("GLOBAL_DAILY_AGENT_LIMIT"), 300, minimum=0),
        dev_unlimited_local=os.environ.get("DEV_UNLIMITED_LOCAL", "").strip().lower() in ("1", "true", "yes"),
        wl_json_dir=_resolve_optional_path(os.environ.get("WL_JSON_DIR")),
        wl_pdf_dir=_resolve_optional_path(os.environ.get("WL_PDF_DIR")),
        recall_json_dir=_resolve_optional_path(os.environ.get("RECALL_JSON_DIR")),
        relate_store_path=_resolve_optional_path(
            os.environ.get("RELATE_DB_PATH") or os.environ.get("RELATE_STORE_PATH")
        ),
        relate_version=_detect_relate_version(),
        relate_mode=parse_relate_mode(os.environ.get("RELATE_MODE")),
    )
