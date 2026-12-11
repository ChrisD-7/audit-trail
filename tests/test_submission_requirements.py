"""Checks the repository against the Relate by Neo4j hackathon submission rules.

Rules: https://relate.devpost.com/rules (fetched 2026-12-09, last updated 2026-11-27).
Optional checks:
  AUDIT_TRAIL_VIDEO=/path/to/video.mp4  checks the video is at most 2 minutes (needs ffprobe)
  CHECK_GITHUB=1                         checks the GitHub repo is public and tagged `relate` (needs gh)
"""

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
README = (ROOT / "README.md").read_text(encoding="utf-8")
GITHUB_REPO = "ChrisD-7/audit-trail"
VIDEO_LIMIT_SECONDS = 120.0
GITHUB_FILE_LIMIT_BYTES = 100 * 1024 * 1024

SECRET_PATTERNS = {
    "openrouter": re.compile("sk-" + "or-v1-" + r"[0-9a-f]{20,}"),  # split so the pre-commit guard does not flag this file
    "openai": re.compile(r"\bsk-(?:proj-)?[A-Za-z0-9]{32,}"),
    "anthropic": re.compile(r"sk-ant-[A-Za-z0-9_-]{20,}"),
    "google": re.compile(r"AIza[0-9A-Za-z_-]{35}"),
    "github": re.compile(r"\b(?:ghp|gho|ghs|ghu)_[A-Za-z0-9]{36}\b|github_pat_[A-Za-z0-9_]{40,}"),
    "aws": re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    "private_key": re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"),
}


def _tracked_files():
    out = subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True, check=True)
    return [ROOT / p for p in out.stdout.splitlines()]


def test_license_is_agpl_v3():
    text = (ROOT / "LICENSE").read_text(encoding="utf-8")
    assert "GNU AFFERO GENERAL PUBLIC LICENSE" in text.splitlines()[0]
    assert "Version 3, 19 November 2007" in text


@pytest.mark.parametrize(
    "heading",
    ["## Use case", "## How it uses Relate", "## Setup and run", "### For judges: API key", "## Disclosures"],
)
def test_readme_has_required_section(heading):
    assert re.search(rf"^{re.escape(heading)}\s*$", README, re.M), f"README is missing '{heading}'"


def test_readme_states_llm_provider_models_and_key_location():
    assert "**Provider:** OpenRouter" in README
    assert re.search(r"\*\*Chat model[^*]*:\*\* `[^`]+`", README)
    assert re.search(r"\*\*Embedding model:\*\* `[^`]+`", README)
    assert "OPENROUTER_API_KEY" in README and ".env" in README


@pytest.mark.parametrize(
    "fragment",
    [
        "**Prior work:**",
        "Built during the contest period",
        "**AI tools used to build it:**",
        "Claude Code",
        "Antigravity",
        "Gemini",
        "**Third-party software:**",
        "Not affiliated with or endorsed by Neo4j",
        "public U.S. FDA records only",
    ],
)
def test_disclosures_cover(fragment):
    section = README.split("## Disclosures", 1)[1]
    assert fragment in section, f"Disclosures do not mention '{fragment}'"


def test_readme_links_video_and_live_demo():
    assert re.search(r"https://(?:youtu\.be|www\.youtube\.com)/\S+", README), "README has no YouTube video link"
    assert re.search(r"\*\*Live demo[^*]*:\*\* https://\S+", README), "README has no live demo link"


def test_readme_documents_meaningful_relate_use():
    section = README.split("## How it uses Relate", 1)[1].split("\n## ", 1)[0]
    for fragment in ("relate serve", "MCP", "--read-only", ".rl"):
        assert fragment in section, f"'How it uses Relate' does not mention '{fragment}'"


def test_env_example_holds_placeholders_only():
    for line in (ROOT / ".env.example").read_text(encoding="utf-8").splitlines():
        if line.startswith("OPENROUTER_API_KEY="):
            value = line.split("=", 1)[1].strip().strip("'\"")
            assert value == "" or not value.startswith("sk-"), ".env.example holds a real-looking key"


def test_env_file_is_gitignored_and_untracked():
    ignore = (ROOT / ".gitignore").read_text(encoding="utf-8").splitlines()
    assert any(line.strip() in (".env", "/.env", ".env*") for line in ignore)
    tracked = {p.relative_to(ROOT).as_posix() for p in _tracked_files()}
    assert ".env" not in tracked


def test_no_secrets_in_tracked_text_files():
    hits = []
    for path in _tracked_files():
        if not path.is_file() or path.stat().st_size > 5 * 1024 * 1024:
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
        for name, pattern in SECRET_PATTERNS.items():
            if pattern.search(text):
                hits.append(f"{path.relative_to(ROOT)}: {name}")
    assert not hits, "Possible secrets (values not shown): " + ", ".join(hits)


def test_tracked_files_fit_github_limit():
    big = [p.relative_to(ROOT).as_posix() for p in _tracked_files() if p.is_file() and p.stat().st_size >= GITHUB_FILE_LIMIT_BYTES]
    assert not big, f"Files at or over GitHub's 100 MB limit: {big}"


def test_bundled_store_present():
    assert (ROOT / "data" / "fda483_demo.rl").is_file()


@pytest.mark.skipif(not os.environ.get("AUDIT_TRAIL_VIDEO"), reason="set AUDIT_TRAIL_VIDEO to check the video length")
def test_video_is_at_most_two_minutes():
    if not shutil.which("ffprobe"):
        pytest.skip("ffprobe is not installed")
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", os.environ["AUDIT_TRAIL_VIDEO"]],
        capture_output=True, text=True, check=True,
    )
    assert float(out.stdout.strip()) <= VIDEO_LIMIT_SECONDS


@pytest.mark.skipif(os.environ.get("CHECK_GITHUB") != "1", reason="set CHECK_GITHUB=1 to check the GitHub repo")
def test_github_repo_is_public_and_tagged_relate():
    if not shutil.which("gh"):
        pytest.skip("gh is not installed")
    out = subprocess.run(
        ["gh", "repo", "view", GITHUB_REPO, "--json", "visibility,repositoryTopics"],
        capture_output=True, text=True, check=True,
    )
    info = json.loads(out.stdout)
    assert info["visibility"] == "PUBLIC", "The rules require a public repository"
    topics = {t["name"] for t in (info.get("repositoryTopics") or [])}
    assert "relate" in topics, "The rules require the `relate` topic"
