#!/usr/bin/env python3
"""
나만의 DART - GitHub Pages 정적 사이트 빌더
- data/dashboard_data.json과 data/briefings.json을 결합해 정적 번들(site/data/dashboard_bundle.json)을 생성합니다.
- --fetch 옵션을 주면 OpenDART 실적 및 네이버 주가를 최신화합니다.
- --with-briefings 옵션을 주면 각 관심 기업의 최근 분기 실적 브리핑을 사전에 생성해 캐싱합니다.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import shutil
import sys
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
STATIC_DIR = BASE_DIR / "static"
DASHBOARD_FILE = DATA_DIR / "dashboard_data.json"

import briefing as briefing_mod
import fetch_dart
import fetch_industry_trade
import fetch_krx_dart


ICON_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <rect width="128" height="128" fill="#10203a"/>
  <rect x="16" y="76" width="18" height="32" fill="#4f74ab"/>
  <rect x="44" y="56" width="18" height="52" fill="#7fa2d6"/>
  <rect x="72" y="38" width="18" height="70" fill="#ffffff"/>
  <rect x="100" y="22" width="12" height="86" fill="#d63a26"/>
</svg>
"""


def prebuild_briefings(dashboard: dict[str, Any], recent_quarters: int = 2) -> None:
    """정적 웹에서 바로 볼 수 있도록 기업별 최근 N개 분기 브리핑을 사전 생성합니다."""
    companies = dashboard.get("companies") or {}
    order = dashboard.get("companies_order") or list(companies.keys())

    for code in order:
        comp = companies.get(code)
        if not comp:
            continue
        name = (comp.get("company") or {}).get("name") or code
        quarters = comp.get("quarters") or []
        q12 = comp.get("quarters_12") or []
        if not q12:
            continue

        by_period = {r["period"]: r for r in quarters}
        targets = q12[-recent_quarters:]
        for cur in targets:
            period = cur["period"]
            y, q = int(cur["year"]), int(cur["quarter"])
            prev = by_period.get(f"{y - 1}Q{q}")
            qoq_p = f"{y - 1}Q4" if q == 1 else f"{y}Q{q - 1}"
            qoq = by_period.get(qoq_p)
            try:
                briefing_mod.get_or_create_briefing(
                    stock_code=code,
                    company_name=name,
                    cur_row=cur,
                    prev_row=prev,
                    qoq_row=qoq,
                    force=False,
                )
            except Exception as exc:
                print(f"[브리핑 경고] {name}({code}) {period}: {exc}", file=sys.stderr)


def build_bundle(repo_slug: str = "") -> dict[str, Any]:
    cfg = fetch_dart.load_config()
    if DASHBOARD_FILE.exists():
        payload = json.loads(DASHBOARD_FILE.read_text(encoding="utf-8"))
    else:
        payload = {
            "app_name": cfg.get("app_name", "나만의 DART"),
            "brand_label": cfg.get("brand_label", "MY DART"),
            "updated_at": dt.datetime.now().isoformat(timespec="seconds"),
            "has_dart_data": False,
            "companies_order": [c["stock_code"] for c in cfg["companies"]],
            "companies": {
                c["stock_code"]: {
                    "company": c,
                    "quarters": [],
                    "quarters_12": [],
                    "earnings_dates": {},
                    "prices": [],
                }
                for c in cfg["companies"]
            },
        }

    # config.json에 현재 등록된 기업만 번들에 포함
    active_codes = [c["stock_code"] for c in cfg.get("companies", [])]
    active_set = set(active_codes)
    companies_all = payload.get("companies") or {}
    payload["companies_order"] = [c for c in active_codes if c in companies_all]
    payload["companies"] = {c: companies_all[c] for c in payload["companies_order"]}
    payload["has_dart_data"] = any(
        bool((v or {}).get("quarters_12")) for v in payload["companies"].values()
    )

    briefings_all = briefing_mod.load_briefings_cache()
    payload["briefings_cache"] = {
        k: v
        for k, v in briefings_all.items()
        if any(k.startswith(f"{code}_") for code in active_set)
    }
    payload["industry_reports_pool"] = payload.get("industry_reports_pool") or []
    # 번들 크기 절감을 위해 hs_trade_cache 중복 제거 (각 기업 trade_data에 이미 포함됨)
    payload.pop("hs_trade_cache", None)
    payload["has_api_key"] = bool(payload["has_dart_data"])
    payload["refresh_in_progress"] = False
    payload["last_refresh_error"] = ""
    payload["last_refresh_at"] = payload.get("updated_at", "")
    payload["static_mode"] = True
    if repo_slug:
        payload["repo_url"] = f"https://github.com/{repo_slug}"
        payload["config_edit_url"] = f"https://github.com/{repo_slug}/edit/main/config.json"
        payload["actions_url"] = f"https://github.com/{repo_slug}/actions"
    return payload


def build_site(out_dir: Path, repo_slug: str = "") -> None:
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "data").mkdir(parents=True, exist_ok=True)

    # 정적 에셋 복사
    for fname in ("index.html", "styles.css", "charts.js", "app.js"):
        src = STATIC_DIR / fname
        if src.exists():
            shutil.copy2(src, out_dir / fname)

    # PWA 매니페스트 & 아이콘
    (out_dir / "icon.svg").write_text(ICON_SVG, encoding="utf-8")
    manifest = {
        "name": "나만의 DART · MY DART",
        "short_name": "MY DART",
        "description": "관심 기업 분기 연결실적 · 주가 · 브리핑 대시보드",
        "start_url": "./",
        "display": "standalone",
        "background_color": "#f2f2f0",
        "theme_color": "#10203a",
        "icons": [
            {
                "src": "./icon.svg",
                "sizes": "any",
                "type": "image/svg+xml",
                "purpose": "any",
            }
        ],
    }
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    (out_dir / ".nojekyll").write_text("", encoding="utf-8")

    bundle = build_bundle(repo_slug=repo_slug)
    (out_dir / "data" / "dashboard_bundle.json").write_text(
        json.dumps(bundle, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    krx_ok = fetch_krx_dart.export_krx_static_shards(out_dir / "data")
    print(
        f"[빌드 완료] {out_dir} (관심기업 {len(bundle['companies_order'])}개, "
        f"브리핑 {len(bundle['briefings_cache'])}건, 전종목 DART 인덱스: {'OK' if krx_ok else '없음'})"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="나만의 DART 정적 사이트 빌더")
    parser.add_argument("--fetch", action="store_true", help="OpenDART 및 네이버 주가 최신화")
    parser.add_argument(
        "--fetch-krx",
        action="store_true",
        help="코스피·코스닥 전 종목 OpenDART 배치 수집",
    )
    parser.add_argument(
        "--with-briefings",
        action="store_true",
        help="기업별 최근 분기 실적 브리핑 사전 생성",
    )
    parser.add_argument(
        "--briefing-quarters",
        type=int,
        default=2,
        help="사전 생성할 기업별 최근 분기 수 (기본 2)",
    )
    parser.add_argument("--out", default="site", help="출력 디렉터리 (기본 site)")
    parser.add_argument(
        "--repo",
        default=os.environ.get("GITHUB_REPOSITORY", ""),
        help="GitHub 저장소 (owner/repo)",
    )
    args = parser.parse_args()

    if args.fetch:
        api_key = fetch_dart.load_env_key("DART_API_KEY")
        try:
            if api_key:
                fetch_dart.fetch_all(force_prices_only=False)
            else:
                print("[안내] DART_API_KEY가 없어 주가만 갱신합니다.", file=sys.stderr)
                fetch_dart.fetch_all(force_prices_only=True)
        except Exception as exc:
            if DASHBOARD_FILE.exists():
                print(
                    f"[경고] 데이터 수집 중 오류가 발생해 기존 캐시 데이터로 계속 빌드합니다: {exc}",
                    file=sys.stderr,
                )
            else:
                raise

    if args.fetch_krx or (args.fetch and not fetch_krx_dart.has_krx_cache() and fetch_dart.load_env_key("DART_API_KEY")):
        try:
            fetch_krx_dart.collect_all_krx_dart()
        except Exception as exc:
            if fetch_krx_dart.has_krx_cache():
                print(
                    f"[경고] 전 종목 OpenDART 수집 오류({exc}) — 기존 전 종목 캐시 유지",
                    file=sys.stderr,
                )
            else:
                print(f"[경고] 전 종목 OpenDART 수집 실패: {exc}", file=sys.stderr)
    elif args.fetch and fetch_krx_dart.has_krx_cache():
        try:
            fetch_krx_dart.refresh_krx_prices()
        except Exception as exc:
            print(f"[경고] 전 종목 시세 갱신 오류({exc}) — 기존 시세 캐시 유지", file=sys.stderr)

    if args.with_briefings and DASHBOARD_FILE.exists():
        dashboard = json.loads(DASHBOARD_FILE.read_text(encoding="utf-8"))
        prebuild_briefings(dashboard, recent_quarters=args.briefing_quarters)

    if DASHBOARD_FILE.exists():
        dash_cur = json.loads(DASHBOARD_FILE.read_text(encoding="utf-8"))
        needs_enrich = args.fetch or not dash_cur.get("industry_reports_pool")
        if needs_enrich:
            try:
                fetch_industry_trade.enrich_dashboard(dash_cur, fetch_trade=bool(args.fetch))
                DASHBOARD_FILE.write_text(json.dumps(dash_cur, ensure_ascii=False, indent=2), encoding="utf-8")
            except Exception as exc:
                print(f"[경고] 산업 리포트/수출입동향 갱신 오류({exc}) — 기존 캐시 유지", file=sys.stderr)

    out_dir = (BASE_DIR / args.out).resolve()
    build_site(out_dir=out_dir, repo_slug=args.repo)


if __name__ == "__main__":
    main()
