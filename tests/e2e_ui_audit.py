#!/usr/bin/env python3
"""Reusable Playwright E2E UI & regression audit for Audit Trail.

Run against a running Audit Trail instance (default http://127.0.0.1:8484/):
    AUDIT_TRAIL_URL=http://127.0.0.1:8494/ python tests/e2e_ui_audit.py
"""

from __future__ import annotations

import json
import os
import re
import sys
from typing import Any
from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("AUDIT_TRAIL_URL", os.environ.get("OPAQUE_URL", "http://127.0.0.1:8484/"))


def main() -> int:
    results: dict[str, Any] = {"checks": {}, "errors": []}
    console_errors: list[str] = []
    page_errors: list[str] = []

    def check(name: str, ok: bool, detail: str = "") -> None:
        results["checks"][name] = {"ok": bool(ok), "detail": detail}
        if not ok:
            results["errors"].append(f"{name}: {detail}")

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()

        page.on(
            "console",
            lambda msg: console_errors.append(msg.text)
            if msg.type == "error"
            else None,
        )
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        page.goto(BASE_URL, wait_until="networkidle")
        page.wait_for_timeout(500)

        # 1. Tab Title
        title = page.title()
        check("tab_title_audit-trail", title == "Audit Trail", f"title={title!r}")

        # 2. Landing Hero: placeholder + zero layout shift on Chat <-> Search + Light mode dark glow
        chat_input = page.locator("#workspace-main input[type='text']")
        chat_ph = chat_input.get_attribute("placeholder") or ""
        check(
            "landing_chat_placeholder",
            chat_ph == "Where should we start?",
            f"placeholder={chat_ph!r}",
        )

        h2_box_chat = page.locator("#workspace-main h2").bounding_box()
        form_box_chat = page.locator("#workspace-main form").bounding_box()
        tabs_box_chat = page.locator("[aria-label='Choose workspace mode']").bounding_box()

        page.locator("#landing-mode-search").click()
        page.wait_for_timeout(150)

        search_ph = chat_input.get_attribute("placeholder") or ""
        check(
            "landing_search_placeholder",
            search_ph == "Where should we start?",
            f"placeholder={search_ph!r}",
        )

        h2_box_search = page.locator("#workspace-main h2").bounding_box()
        form_box_search = page.locator("#workspace-main form").bounding_box()
        tabs_box_search = page.locator("[aria-label='Choose workspace mode']").bounding_box()

        max_shift = max(
            abs((h2_box_chat["y"] if h2_box_chat else 0) - (h2_box_search["y"] if h2_box_search else 0)),
            abs((form_box_chat["y"] if form_box_chat else 0) - (form_box_search["y"] if form_box_search else 0)),
            abs((tabs_box_chat["y"] if tabs_box_chat else 0) - (tabs_box_search["y"] if tabs_box_search else 0)),
        )
        check(
            "landing_no_vertical_jump",
            max_shift <= 2.0,
            f"max_y_shift={max_shift:.2f}px",
        )

        # Toggle Light Mode & verify dark glow animation
        theme_btn = page.locator("header button[aria-label*='theme' i]").first
        theme_btn.click()
        page.wait_for_timeout(250)
        light_theme = page.evaluate("document.documentElement.getAttribute('data-theme')")
        light_anim = page.evaluate(
            "getComputedStyle(document.querySelector('.mono-pulse-boost')).animationName"
        )
        check(
            "light_mode_dark_glow",
            light_theme == "light" and "monoPulseLight" in (light_anim or ""),
            f"theme={light_theme!r}, anim={light_anim!r}",
        )

        # Toggle back to Dark Mode
        theme_btn.click()
        page.wait_for_timeout(250)
        dark_theme = page.evaluate("document.documentElement.getAttribute('data-theme')")
        check("dark_mode_restored", dark_theme == "dark", f"theme={dark_theme!r}")

        # Switch back to Chat and click first suggestion
        page.locator("#landing-mode-chat").click()
        page.wait_for_timeout(150)
        page.locator("#workspace-main button", has_text="Fastest Form 483").click()

        # Wait for completed turn (cached preset returns quickly)
        page.locator("article .agent-markdown").first.wait_for(state="visible", timeout=30000)
        page.wait_for_timeout(500)

        # 3. Verify LIVE GRAPHRAG / CACHED PRESET removed, Orb S5 present, Active Graph label
        body_text = page.locator("body").inner_text()
        check(
            "no_live_graphrag_badge",
            "LIVE GRAPHRAG" not in body_text and "CACHED PRESET" not in body_text,
            "Checked absence of LIVE GRAPHRAG and CACHED PRESET",
        )
        check(
            "no_turn_subgraph_label",
            "Turn Subgraph" not in body_text and "Active Graph" in body_text,
            "Active Graph present, Turn Subgraph absent",
        )

        s5_orbs = page.locator("[data-variant='S5']").count()
        check("orb_s5_present", s5_orbs >= 2, f"s5_orb_count={s5_orbs}")

        # 4. ScrollIndex tracks user questions
        scroll_items = page.locator("[data-scroll-item='true']").count()
        scroll_ticks = page.locator("nav[aria-label='Sections'] button").count()
        check(
            "scroll_index_tracks_questions",
            scroll_items >= 1 and scroll_ticks >= 1,
            f"scroll_items={scroll_items}, scroll_ticks={scroll_ticks}",
        )

        # 5. AIToolCalls expanded row uses AICSS CodeBlock
        tool_summary_btn = page.locator("article button", has_text="tool").first
        if tool_summary_btn.count() == 0:
            tool_summary_btn = page.locator("article button", has_text="Ran").first
        if tool_summary_btn.count() == 0:
            tool_summary_btn = page.locator("article button", has_text="Queried").first
        if tool_summary_btn.count() > 0:
            tool_summary_btn.click()
            page.wait_for_timeout(300)
            row_btn = page.locator("article ol li div[role='button']").first
            if row_btn.count() > 0:
                row_btn.click()
                page.wait_for_timeout(300)
                code_copy_btn = page.locator("article ol li button", has_text="Copy").first
                code_lines = page.locator("article ol li code")
                code_text = " ".join(code_lines.all_inner_texts()) if code_lines.count() > 0 else ""
                check(
                    "aitoolcalls_codeblock_cypher",
                    code_copy_btn.count() > 0 and len(code_text.strip()) > 10,
                    f"copy_btn={code_copy_btn.count()}, code_lines={code_lines.count()}, code_len={len(code_text.strip())}",
                )
            else:
                check("aitoolcalls_codeblock_cypher", False, "No expandable tool row found")
        else:
            check("aitoolcalls_codeblock_cypher", False, "No AIToolCalls toggle found")

        # 6. Per-section Fullscreen: Chat & RelateGraph
        page.locator("button[aria-label='Fullscreen Chat pane']").click()
        page.wait_for_timeout(200)
        graph_hidden = not page.locator("section[aria-label='RelateGraph Canvas']").is_visible()
        page.keyboard.press("Escape")
        page.wait_for_timeout(200)
        graph_restored = page.locator("section[aria-label='RelateGraph Canvas']").is_visible()
        check(
            "fullscreen_chat_and_esc",
            graph_hidden and graph_restored,
            f"graph_hidden={graph_hidden}, graph_restored={graph_restored}",
        )

        page.locator("button[aria-label='Fullscreen RelateGraph pane']").click()
        page.wait_for_timeout(200)
        chat_hidden = not page.locator("section[aria-label='Agent Console']").is_visible()
        page.keyboard.press("Escape")
        page.wait_for_timeout(200)
        chat_restored = page.locator("section[aria-label='Agent Console']").is_visible()
        check(
            "fullscreen_graph_and_esc",
            chat_hidden and chat_restored,
            f"chat_hidden={chat_hidden}, chat_restored={chat_restored}",
        )

        # 7. Switch to Search and test Form 483, Warning Letter, and Recall in Inspector + PDF controls
        page.locator("#mode-tab-search").click()
        page.wait_for_timeout(300)

        active_search = page.locator("div[role='tabpanel'][aria-labelledby='mode-tab-search']")
        search_input = active_search.locator("input[type='search']")
        search_input.fill("sterile")
        active_search.locator("button[type='submit']").click()
        page.wait_for_timeout(1200)

        # Open first Form 483 / Observation result
        active_search.locator("label[for='search-scope-483_docs']").click()
        page.wait_for_timeout(1200)
        # Prefer a hit whose PDF is available locally (it shows an "Open PDF" chip) so the
        # PDF toolbar (fullscreen / close) is exercised; fall back to the first hit otherwise.
        pdf_hit = active_search.locator("article:has(button[title^='Open PDF']) button", has_text="Inspect").first
        first_483 = (
            pdf_hit
            if pdf_hit.count() > 0
            else active_search.locator("article button", has_text="Inspect").first
        )
        if first_483.count() > 0:
            first_483.click()
            page.wait_for_timeout(900)
            inspector = page.locator("section[aria-label='Inspector and PDF Evidence']")
            check("inspector_opened_483", inspector.count() == 1, "Inspector opened for 483")

            # Test Inspector Fullscreen
            inspector.locator("button[aria-label='Fullscreen Inspector pane']").click()
            page.wait_for_timeout(200)
            graph_hidden_insp = not page.locator("section[aria-label='RelateGraph Canvas']").is_visible()
            page.keyboard.press("Escape")
            page.wait_for_timeout(200)
            check("fullscreen_inspector_and_esc", graph_hidden_insp, f"graph_hidden={graph_hidden_insp}")

            # Test Hide Record Details & Restore
            hide_details_btn = inspector.locator("button[aria-label='Close record details section']")
            if hide_details_btn.count() > 0:
                hide_details_btn.click()
                page.wait_for_timeout(200)
                show_details_btn = inspector.locator("button", has_text="Show details")
                check("inspector_hide_top_details", show_details_btn.count() == 1, "Show details restore pill visible")
                show_details_btn.click()
                page.wait_for_timeout(200)
            else:
                check("inspector_hide_top_details", False, "Hide details button not found")

            # Test PDF Fullscreen & Close PDF
            pdf_fs_btn = inspector.locator("button[aria-label='Fullscreen PDF viewer']")
            if pdf_fs_btn.count() > 0:
                pdf_fs_btn.click()
                page.wait_for_timeout(200)
                exit_pdf_fs = inspector.locator("button[aria-label='Exit PDF fullscreen']")
                check("fullscreen_pdf_and_esc", exit_pdf_fs.count() == 1, "PDF fullscreen active")
                page.keyboard.press("Escape")
                page.wait_for_timeout(200)
            else:
                check("fullscreen_pdf_and_esc", False, "Fullscreen PDF button not found")

            close_pdf_btn = inspector.locator("button[aria-label='Close PDF viewer']")
            if close_pdf_btn.count() > 0:
                close_pdf_btn.click()
                page.wait_for_timeout(200)
                show_pdf_btn = inspector.locator("button", has_text="Show PDF")
                check("inspector_close_pdf_only", show_pdf_btn.count() == 1, "Show PDF restore pill visible")
                show_pdf_btn.click()
                page.wait_for_timeout(200)
            else:
                check("inspector_close_pdf_only", False, "Close PDF button not found")
        else:
            check("inspector_opened_483", False, "No 483 search hits found")

        # FDA Data Dashboard enrichment: classification filter -> OAI badge + official citation chip
        active_search.locator("label[for='search-scope-483_docs']").click()
        page.wait_for_timeout(300)
        filters_btn = active_search.locator("button[aria-expanded]", has_text="Filters").first
        if filters_btn.count() > 0 and filters_btn.get_attribute("aria-expanded") != "true":
            filters_btn.click()
            page.wait_for_timeout(200)
        cls_select = active_search.locator("select[title*='classification' i]").first
        if cls_select.count() > 0:
            cls_select.select_option("OAI")
            page.wait_for_timeout(1500)
            oai_hit = active_search.locator("article", has=page.locator("[data-classification='OAI']")).locator(
                "button", has_text="Inspect"
            ).first
            if oai_hit.count() > 0:
                oai_hit.click()
                page.wait_for_timeout(1200)
                inspector = page.locator("section[aria-label='Inspector and PDF Evidence']")
                badge = inspector.locator("[data-testid='classification-badge'][data-classification='OAI']")
                check(
                    "inspector_oai_classification_badge",
                    badge.count() >= 1 and badge.first.is_visible(),
                    f"badge_count={badge.count()} title={(badge.first.get_attribute('title') or '')[:80] if badge.count() else ''!r}",
                )
                chip = inspector.locator("[data-testid='official-citation-chip']")
                chip_text = chip.first.inner_text() if chip.count() > 0 else ""
                check(
                    "inspector_official_citation_chip",
                    chip.count() >= 1 and chip.first.is_visible() and ("CFR" in chip_text or "FDCA" in chip_text),
                    f"chip_count={chip.count()} text={chip_text!r}",
                )
            else:
                check("inspector_oai_classification_badge", False, "No OAI 483 hit with Inspect button")
                check("inspector_official_citation_chip", False, "No OAI 483 hit with Inspect button")
            cls_select.select_option("")
            page.wait_for_timeout(600)
        else:
            check("inspector_oai_classification_badge", False, "Classification filter select not found")
            check("inspector_official_citation_chip", False, "Classification filter select not found")

        # Warning Letter scope + standardized Download PDF
        active_search.locator("label[for='search-scope-warning_letters']").click()
        page.wait_for_timeout(1200)
        first_wl = active_search.locator("article button", has_text="Inspect").first
        if first_wl.count() > 0:
            first_wl.click()
            page.wait_for_timeout(900)
            insp_text = page.locator("section[aria-label='Inspector and PDF Evidence']").inner_text()
            dl_wl = page.locator("section[aria-label='Inspector and PDF Evidence'] a", has_text="Download PDF").count()
            check(
                "wl_download_pdf_standardized",
                dl_wl >= 1 and "Download WL PDF" not in insp_text,
                f"dl_links={dl_wl}",
            )
        else:
            check("wl_download_pdf_standardized", False, "No WL search hits found")

        # Recall scope + standardized Download PDF
        active_search.locator("label[for='search-scope-recalls']").click()
        page.wait_for_timeout(1200)
        first_recall = active_search.locator("article button", has_text="Inspect").first
        if first_recall.count() > 0:
            first_recall.click()
            page.wait_for_timeout(900)
            insp_text = page.locator("section[aria-label='Inspector and PDF Evidence']").inner_text()
            dl_rec = page.locator("section[aria-label='Inspector and PDF Evidence'] a", has_text="Download PDF").count()
            check(
                "recall_download_pdf_standardized",
                dl_rec >= 1 and "Download Recall PDF" not in insp_text,
                f"dl_links={dl_rec}",
            )
        else:
            check("recall_download_pdf_standardized", False, "No Recall search hits found")

        # 8. Graph layout toggle (Clean/Classic) + fan-out collapse/expand on the FEI graph
        active_search.locator("label[for='search-scope-483_docs']").click()
        page.wait_for_timeout(300)
        search_input.fill("H & P Industries")
        active_search.locator("button[type='submit']").click()
        page.wait_for_timeout(1500)
        fei_btn = active_search.locator("button[aria-label^='View FEI Graph for H']").first
        canvas = page.locator("section[aria-label='RelateGraph Canvas'] canvas")
        toggle = page.locator("[data-testid='graph-layout-toggle']")
        if fei_btn.count() > 0:
            fei_btn.click()
            page.wait_for_timeout(2500)
            ds = lambda name: canvas.evaluate(f"el => el.dataset.{name}")  # noqa: E731
            check(
                "graph_layout_toggle_default_clean",
                toggle.get_attribute("data-layout-mode") == "clean" and ds("layoutMode") == "clean",
                f"toggle={toggle.get_attribute('data-layout-mode')!r} canvas={ds('layoutMode')!r}",
            )
            n_raw = int(re.search(r"with (\d+) nodes", canvas.get_attribute("aria-label") or "").group(1))
            n_collapsed = int(ds("viewNodes"))
            collapsed = int(ds("collapsedStacks"))
            centers = json.loads(ds("stackCenters"))
            check(
                "graph_clean_collapses_fanout",
                collapsed >= 1 and len(centers) >= 1 and n_collapsed < n_raw,
                f"raw_nodes={n_raw} view_nodes={n_collapsed} collapsed_stacks={collapsed}",
            )
            # Click the first stack card: it expands; click its header again: it collapses.
            rect = canvas.bounding_box()
            first = centers[0]
            page.mouse.click(rect["x"] + first["x"], rect["y"] + first["y"])
            page.wait_for_timeout(1500)
            n_expanded = int(ds("viewNodes"))
            collapsed_after = int(ds("collapsedStacks"))
            centers2 = {c["key"]: c for c in json.loads(ds("stackCenters"))}
            header = centers2.get(first["key"])
            page.mouse.click(rect["x"] + header["x"], rect["y"] + header["y"]) if header else None
            page.wait_for_timeout(1500)
            n_recollapsed = int(ds("viewNodes"))
            check(
                "graph_stack_expand_collapse",
                n_expanded > n_collapsed
                and collapsed_after == collapsed - 1
                and header is not None
                and n_recollapsed == n_collapsed,
                f"collapsed={n_collapsed} expanded={n_expanded} recollapsed={n_recollapsed}",
            )
            # Edge-style toggle in Clean mode: Curved <-> Ortho, layout must not move.
            edge_btn = page.locator("button[data-edge-style]")
            before_style = edge_btn.get_attribute("data-edge-style")
            centers_before = ds("stackCenters")
            edge_btn.click()
            page.wait_for_timeout(800)
            after_style = edge_btn.get_attribute("data-edge-style")
            centers_after = ds("stackCenters")
            check(
                "graph_edge_style_toggle_clean",
                before_style == "curved"
                and after_style == "ortho"
                and ds("edgeStyle") == "ortho"
                and ds("layoutMode") == "clean"
                and centers_before == centers_after,
                f"{before_style!r}->{after_style!r} canvas={ds('edgeStyle')!r} layout_moved={centers_before != centers_after}",
            )
            edge_btn.click()
            page.wait_for_timeout(500)
            toggle.click()
            page.wait_for_timeout(1200)
            stored = page.evaluate("localStorage.getItem('audit-trail.graphLayoutMode')")
            check(
                "graph_layout_toggle_classic",
                toggle.get_attribute("data-layout-mode") == "classic"
                and ds("layoutMode") == "classic"
                and int(ds("viewNodes")) == n_raw
                and int(ds("stackCount")) == 0
                and stored == "classic",
                f"mode={ds('layoutMode')!r} view_nodes={ds('viewNodes')} stored={stored!r}",
            )
            toggle.click()
            page.wait_for_timeout(1200)
        else:
            check("graph_layout_toggle_default_clean", False, "H & P FEI Graph button not found")
            check("graph_clean_collapses_fanout", False, "H & P FEI Graph button not found")
            check("graph_stack_expand_collapse", False, "H & P FEI Graph button not found")
            check("graph_layout_toggle_classic", False, "H & P FEI Graph button not found")

        check("zero_console_errors", len(console_errors) == 0, f"console_errors={console_errors}")
        check("zero_page_errors", len(page_errors) == 0, f"page_errors={page_errors}")

        browser.close()

    passed = sum(1 for v in results["checks"].values() if v["ok"])
    total = len(results["checks"])
    results["summary"] = f"{passed}/{total} checks passed"
    print(json.dumps(results, indent=2))
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(main())
