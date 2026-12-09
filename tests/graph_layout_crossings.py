#!/usr/bin/env python3
"""Measure edge crossings and edge-through-card hits: Classic vs Clean layout.

Runs the real renderer in a headless browser (page opened with ?graphstats=1,
which exposes window.__relateGraphStats) on the FEI graph of one establishment
and on each of the 7 preset answers, and asserts that Clean is never worse than
Classic and never draws an edge through a card.

    AUDIT_TRAIL_URL=http://127.0.0.1:8484/ python tests/graph_layout_crossings.py
"""

from __future__ import annotations

import json
import os
import sys
import urllib.request

from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("AUDIT_TRAIL_URL", os.environ.get("OPAQUE_URL", "http://127.0.0.1:8484/")).rstrip("/") + "/"
FEI = os.environ.get("AUDIT_TRAIL_FEI", os.environ.get("OPAQUE_FEI", "2128643"))
PRESETS = [
    "fastest_escalations",
    "data_integrity",
    "top_cfr_escalated",
    "sterile_aseptic",
    "repeat_offenders",
    "oai_escalated_recall",
    "action_after_483",
]


def _get(path: str) -> dict:
    with urllib.request.urlopen(BASE_URL.rstrip("/") + path, timeout=120) as r:
        return json.load(r)


def _post(path: str, body: dict) -> dict:
    req = urllib.request.Request(
        BASE_URL.rstrip("/") + path,
        data=json.dumps(body).encode(),
        headers={"content-type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=180) as r:
        return json.load(r)


def collect_graphs() -> dict[str, dict]:
    graphs = {f"FEI {FEI}": _get(f"/api/graph/establishment/{FEI}")}
    for pid in PRESETS:
        graphs[pid] = _post("/api/agent/query", {"question": pid})["graph"]
    return graphs


def main() -> int:
    graphs = collect_graphs()
    rows = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1600, "height": 900})
        page.goto(BASE_URL + "?graphstats=1", wait_until="networkidle")
        page.wait_for_function("window.__relateGraphStats !== undefined")
        for name, payload in graphs.items():
            stats = {}
            for label, mode, opts in (
                ("classic", "classic", {}),
                ("clean", "clean", {"style": "ortho"}),
                ("curved", "clean", {"style": "curved"}),
                ("clean_nocollapse", "clean", {"collapse": False, "style": "ortho"}),
            ):
                stats[label] = page.evaluate(
                    "([g, m, o]) => window.__relateGraphStats.measure(g, m, o)",
                    [payload, mode, opts],
                )
            rows.append((name, stats))
        browser.close()

    hdr = (
        f"{'graph':<24}{'nodes':>6}{'edges':>6} | "
        f"{'legacy X':>9}{'thru':>5} | {'CLASSIC X':>9}{'thru':>5}{'nodes':>6}{'edges':>6}"
        f" | {'CURVED X':>9}{'thru':>5}"
        f" | {'clean(no collapse) X':>21}{'thru':>5}"
    )
    print(hdr)
    print("-" * len(hdr))
    failures = []
    for name, st in rows:
        c, k, n = st["classic"], st["clean"], st["clean_nocollapse"]
        v = st["curved"]
        print(
            f"{name:<24}{c['nodes']:>6}{c['edges']:>6} | "
            f"{c['crossings']:>9}{c['throughCard']:>5} | "
            f"{k['crossings']:>8}{k['throughCard']:>5}{k['nodes']:>6}{k['edges']:>6} | "
            f"{v['crossings']:>9}{v['throughCard']:>5} | "
            f"{n['crossings']:>21}{n['throughCard']:>5}"
        )
        if k["crossings"] > c["crossings"]:
            failures.append(f"{name}: clean crossings {k['crossings']} > classic {c['crossings']}")
        if k["throughCard"] != 0:
            failures.append(f"{name}: Classic view (clean+ortho) edge-through-card = {k['throughCard']}")
        if v["throughCard"] != 0:
            failures.append(f"{name}: Curved view (clean+curved) edge-through-card = {v['throughCard']}")
        if v["crossings"] > c["crossings"]:
            failures.append(f"{name}: curved crossings {v['crossings']} > classic {c['crossings']}")
    tot = lambda key, m: sum(st[key][m] for _, st in rows)  # noqa: E731
    print(
        f"{'TOTAL':<24}{'':>12} | {tot('classic', 'crossings'):>9}{tot('classic', 'throughCard'):>5}"
        f" | {tot('clean', 'crossings'):>8}{tot('clean', 'throughCard'):>5}{'':>12}"
        f" | {tot('curved', 'crossings'):>9}{tot('curved', 'throughCard'):>5}"
    )
    if failures:
        print("FAIL:\n  " + "\n  ".join(failures))
        return 1
    print("OK: Classic view and Curved view <= legacy-layout crossings, 0 edge-through-card in both views")
    return 0


if __name__ == "__main__":
    sys.exit(main())
