#!/usr/bin/env python3
"""
나만의 DART - 코스피·코스닥 전 상장기업 100% OpenDART 배치 수집기
- OpenDART list.json (corp_cls=Y 코스피, corp_cls=K 코스닥 정기공시)으로 현역 전 상장기업 목록 확보
- OpenDART fnlttMultiAcnt.json (100개 기업 배치 주요계정 API)으로
  최근 3개년 연간 + 최근 최대 7개 분기 연결/별도 재무제표(IS·BS)를 약 150~180회 호출로 일괄 수집
- 산출물: data/krx_all_dart.json (build_site.py가 krx_index.json + krx_details/00..99.json으로 분할 빌드)
"""

from __future__ import annotations

import datetime as dt
import gzip
import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

import fetch_dart

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
KRX_CACHE_PATH = DATA_DIR / "krx_all_dart.json"
KRX_GZ_PATH = DATA_DIR / "krx_all_dart.json.gz"


def has_krx_cache() -> bool:
    return KRX_CACHE_PATH.exists() or KRX_GZ_PATH.exists()


def load_krx_cache() -> dict[str, Any] | None:
    if KRX_CACHE_PATH.exists():
        try:
            return json.loads(KRX_CACHE_PATH.read_text(encoding="utf-8"))
        except Exception:
            pass
    if KRX_GZ_PATH.exists():
        try:
            with gzip.open(KRX_GZ_PATH, "rt", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return None

INDEX_COLS = [
    "sc",   # 0: stock_code
    "cc",   # 1: corp_code
    "nm",   # 2: corp_name
    "mk",   # 3: market ("KOSPI" | "KOSDAQ")
    "rev",  # 4: TTM or latest annual revenue (KRW)
    "op",   # 5: TTM or latest annual operating profit
    "ni",   # 6: TTM or latest annual net income
    "eq",   # 7: latest equity
    "as",   # 8: latest assets
    "li",   # 9: latest liabilities
    "opm",  # 10: operating margin (%)
    "roe",  # 11: ROE (%)
    "dr",   # 12: debt ratio (%)
    "ry",   # 13: revenue YoY (%)
    "oy",   # 14: operating profit YoY (%)
    "lp",   # 15: latest period label (e.g. "2026Q3" or "2025")
    "rn",   # 16: latest regular report rcept_no
    "rd",   # 17: latest regular report date (YYYY-MM-DD)
    "fs",   # 18: "CFS" | "OFS"
    "pr",   # 19: latest close price (KRW)
    "cg",   # 20: change vs previous close (KRW)
    "cp",   # 21: change percentage (%)
    "mc",   # 22: market cap (KRW)
]


def discover_krx_companies(api_key: str, today: dt.date | None = None) -> dict[str, dict[str, Any]]:
    """
    OpenDART list.json 정기공시(pblntf_ty=A) 최근 270일(90일씩 3구간) 조회로
    12월/3월/6월/9월 결산 코스피(Y)·코스닥(K) 현역 상장법인 전수를 확보합니다.
    """
    today = today or dt.date.today()
    windows: list[tuple[str, str]] = []
    for i in range(3):
        end_d = today - dt.timedelta(days=89 * i)
        bgn_d = end_d - dt.timedelta(days=88)
        windows.append((bgn_d.strftime("%Y%m%d"), end_d.strftime("%Y%m%d")))

    tasks_first: list[tuple[str, str, str, str]] = []
    for cls_code, market_label in (("Y", "KOSPI"), ("K", "KOSDAQ")):
        for bgn_de, end_de in windows:
            tasks_first.append((cls_code, market_label, bgn_de, end_de))

    companies: dict[str, dict[str, Any]] = {}

    def _ingest_items(items: list[dict[str, Any]], market_label: str) -> None:
        for it in items:
            sc = (it.get("stock_code") or "").strip()
            cc = (it.get("corp_code") or "").strip()
            nm = (it.get("corp_name") or "").strip()
            if len(sc) != 6 or not sc.isdigit() or not cc or not nm:
                continue
            rcept_dt = (it.get("rcept_dt") or "").strip()
            iso_dt = f"{rcept_dt[:4]}-{rcept_dt[4:6]}-{rcept_dt[6:8]}" if len(rcept_dt) == 8 else rcept_dt
            rcept_no = (it.get("rcept_no") or "").strip()
            rep_nm = (it.get("report_nm") or "").strip()

            prev = companies.get(sc)
            if not prev or iso_dt > prev.get("rcept_dt", ""):
                companies[sc] = {
                    "stock_code": sc,
                    "corp_code": cc,
                    "name": nm,
                    "market": market_label,
                    "latest_report": rep_nm,
                    "rcept_no": rcept_no,
                    "rcept_dt": iso_dt,
                }

    page_jobs: list[tuple[str, str, str, str, int]] = []

    def _fetch_page(cls_code: str, bgn_de: str, end_de: str, page_no: int) -> dict[str, Any]:
        try:
            return fetch_dart.dart_get_json(
                "list.json",
                api_key,
                {
                    "bgn_de": bgn_de,
                    "end_de": end_de,
                    "corp_cls": cls_code,
                    "pblntf_ty": "A",
                    "page_no": str(page_no),
                    "page_count": "100",
                },
                timeout=15,
            )
        except Exception:
            return {}

    with ThreadPoolExecutor(max_workers=6) as pool:
        futs = {
            pool.submit(_fetch_page, cls_code, bgn_de, end_de, 1): (cls_code, mkt, bgn_de, end_de)
            for cls_code, mkt, bgn_de, end_de in tasks_first
        }
        for fut in as_completed(futs):
            cls_code, mkt, bgn_de, end_de = futs[fut]
            res = fut.result()
            if res.get("status") == "000":
                _ingest_items(res.get("list") or [], mkt)
                tp = int(res.get("total_page") or 1)
                for p in range(2, min(tp + 1, 45)):
                    page_jobs.append((cls_code, mkt, bgn_de, end_de, p))

    if page_jobs:
        with ThreadPoolExecutor(max_workers=8) as pool:
            futs = {
                pool.submit(_fetch_page, cls_code, bgn_de, end_de, p): mkt
                for cls_code, mkt, bgn_de, end_de, p in page_jobs
            }
            for fut in as_completed(futs):
                mkt = futs[fut]
                res = fut.result()
                if res.get("status") == "000":
                    _ingest_items(res.get("list") or [], mkt)

    return companies


def _extract_multi_accounts(rows: list[dict[str, Any]]) -> dict[str, dict[str, dict[str, int | None]]]:
    """
    fnlttMultiAcnt 응답 행들을 corp_code별로 묶어 CFS 우선(없으면 OFS) 주요 계정만 추출합니다.
    각 계정별로 thstrm(당기), thstrm_add(당기누적), frmtrm(전기), frmtrm_add(전기누적), bfefrmtrm(전전기)를 반환.
    """
    grouped: dict[str, dict[str, list[dict[str, Any]]]] = {}
    for r in rows:
        cc = (r.get("corp_code") or "").strip()
        fs = (r.get("fs_div") or "OFS").strip()
        if cc:
            grouped.setdefault(cc, {}).setdefault(fs, []).append(r)

    result: dict[str, dict[str, dict[str, int | None]]] = {}
    for cc, fs_map in grouped.items():
        fs_chosen = "CFS" if "CFS" in fs_map else ("OFS" if "OFS" in fs_map else next(iter(fs_map)))
        c_rows = fs_map[fs_chosen]
        extracted: dict[str, Any] = {"_fs_div": fs_chosen}

        def _put(key: str, row: dict[str, Any]) -> None:
            if key in extracted:
                return
            extracted[key] = {
                "th": fetch_dart.parse_amount(row.get("thstrm_amount")),
                "th_add": fetch_dart.parse_amount(row.get("thstrm_add_amount")),
                "fr": fetch_dart.parse_amount(row.get("frmtrm_amount")),
                "fr_add": fetch_dart.parse_amount(row.get("frmtrm_add_amount")),
                "bf": fetch_dart.parse_amount(row.get("bfefrmtrm_amount")),
            }

        for r in c_rows:
            sj = (r.get("sj_div") or "").strip()
            nm = (r.get("account_nm") or "").replace(" ", "").strip()
            if sj == "IS":
                if nm in ("매출액", "영업수익", "수익(매출액)"):
                    _put("revenue", r)
                elif nm in ("이자수익",) and "revenue" not in extracted:
                    _put("revenue_alt", r)
                elif nm in ("영업이익", "영업이익(손실)"):
                    _put("operating_profit", r)
                elif "법인세차감전" in nm:
                    _put("ebt", r)
                elif nm in ("당기순이익", "당기순이익(손실)", "분기순이익", "분기순이익(손실)", "반기순이익", "반기순이익(손실)"):
                    _put("net_income", r)
            elif sj == "BS":
                if nm == "자산총계":
                    _put("assets", r)
                elif nm == "유동자산":
                    _put("current_assets", r)
                elif nm == "부채총계":
                    _put("liabilities", r)
                elif nm == "유동부채":
                    _put("current_liabilities", r)
                elif nm == "자본총계":
                    _put("equity", r)
                elif nm == "이익잉여금":
                    _put("retained_earnings", r)

        if "revenue" not in extracted and "revenue_alt" in extracted:
            extracted["revenue"] = extracted.pop("revenue_alt")
        else:
            extracted.pop("revenue_alt", None)

        result[cc] = extracted
    return result


def fetch_multi_periods_parallel(
    api_key: str,
    corp_codes: list[str],
    period_specs: list[tuple[str, int, str]],
) -> dict[str, dict[str, dict[str, Any]]]:
    """여러 시점(연간 + 분기들)의 100개 기업 배치를 단일 스레드풀(14 workers)로 고속 병렬 수집합니다."""
    batches = [corp_codes[i : i + 100] for i in range(0, len(corp_codes), 100)]
    results: dict[str, dict[str, dict[str, Any]]] = {tag: {} for tag, _, _ in period_specs}
    jobs = [(tag, yr, rc, b) for tag, yr, rc in period_specs for b in batches]

    def _run_job(tag: str, yr: int, rc: str, batch: list[str]) -> tuple[str, dict[str, dict[str, Any]]]:
        try:
            res = fetch_dart.dart_get_json(
                "fnlttMultiAcnt.json",
                api_key,
                {
                    "corp_code": ",".join(batch),
                    "bsns_year": str(yr),
                    "reprt_code": rc,
                },
                timeout=16,
            )
            if res.get("status") == "000" and res.get("list"):
                return tag, _extract_multi_accounts(res["list"])
        except Exception:
            pass
        return tag, {}

    done = 0
    total = len(jobs)
    with ThreadPoolExecutor(max_workers=14) as pool:
        futs = [pool.submit(_run_job, tag, yr, rc, b) for tag, yr, rc, b in jobs]
        for fut in as_completed(futs):
            tag, parsed = fut.result()
            results[tag].update(parsed)
            done += 1
            if done % 25 == 0 or done == total:
                print(f"[KRX-DART] 배치 진행 {done}/{total} 완료", flush=True)
    return results


def _safe_pct(num: float | None, den: float | None) -> float | None:
    if num is None or den is None or den == 0:
        return None
    return round((num / den) * 100.0, 1)


def _safe_yoy(cur: float | None, prev: float | None) -> float | None:
    if cur is None or prev is None or prev <= 0:
        return None
    return round(((cur - prev) / abs(prev)) * 100.0, 1)


def collect_all_krx_dart(today: dt.date | None = None) -> dict[str, Any]:
    today = today or dt.date.today()
    api_key = fetch_dart.load_env_key("DART_API_KEY")
    if not api_key:
        raise RuntimeError("DART_API_KEY가 필요합니다.")

    t0 = time.time()
    print("[KRX-DART] 1/3 코스피·코스닥 현역 상장법인 목록 조회 중 (OpenDART list.json)...", flush=True)
    companies = discover_krx_companies(api_key, today=today)
    corp_codes = [c["corp_code"] for c in companies.values()]
    print(
        f"[KRX-DART] 상장법인 {len(companies)}개 확보 "
        f"(KOSPI {sum(1 for c in companies.values() if c['market']=='KOSPI')}, "
        f"KOSDAQ {sum(1 for c in companies.values() if c['market']=='KOSDAQ')}) — {time.time()-t0:.1f}s",
        flush=True,
    )

    # 현재 월 기준으로 이미 제출 완료된 최신 연간 및 분기 보고서 결정
    # 1~3월에는 직전연도 사업보고서 미제출 기업이 많으므로 base_year = today.year - 2, 그 외에는 today.year - 1
    if today.month < 4:
        ann_year = today.year - 2
        q_year = today.year - 1
        q_targets = [(1, "11013"), (2, "11012"), (3, "11014")]
    else:
        ann_year = today.year - 1
        q_year = today.year
        q_targets = []
        if today.month >= 5:
            q_targets.append((1, "11013"))
        if today.month >= 8:
            q_targets.append((2, "11012"))
        if today.month >= 11:
            q_targets.append((3, "11014"))
        if not q_targets:
            q_year = today.year - 1
            q_targets = [(1, "11013"), (2, "11012"), (3, "11014")]

    print(
        f"[KRX-DART] 2/3 전 종목 다중회사 주요계정 통합 병렬 수집 중 "
        f"(연간 {ann_year} [3개년] + {q_year} 분기 {[q for q,_ in q_targets]})...",
        flush=True,
    )
    period_specs: list[tuple[str, int, str]] = [("annual", ann_year, "11011")]
    for q_num, rc in q_targets:
        period_specs.append((f"q{q_num}", q_year, rc))

    all_batches = fetch_multi_periods_parallel(api_key, corp_codes, period_specs)
    annual_batch = all_batches.get("annual") or {}
    q_batches: dict[int, dict[str, dict[str, Any]]] = {
        q_num: (all_batches.get(f"q{q_num}") or {}) for q_num, _ in q_targets
    }

    print(f"[KRX-DART] 3/3 전 종목 시계열(연간 3개년 + 최대 7개 분기 + TTM) 집계 중...", flush=True)

    is_keys = ("revenue", "operating_profit", "ebt", "net_income")
    bs_keys = ("assets", "current_assets", "liabilities", "current_liabilities", "equity", "retained_earnings")

    details_map: dict[str, dict[str, Any]] = {}
    index_rows: list[list[Any]] = []

    for sc, meta in companies.items():
        cc = meta["corp_code"]
        ann_raw = annual_batch.get(cc) or {}
        fs_div = ann_raw.get("_fs_div") or ""

        # 1) 3개년 연간 (ann_year - 2, ann_year - 1, ann_year)
        annual_rows: list[dict[str, Any]] = []
        for yr_offset, slot in ((-2, "bf"), (-1, "fr"), (0, "th")):
            yr = ann_year + yr_offset
            row: dict[str, Any] = {"year": yr, "period": str(yr), "fs_div": fs_div}
            has_any = False
            for k in is_keys + bs_keys:
                val = (ann_raw.get(k) or {}).get(slot)
                row[k] = val
                if val is not None:
                    has_any = True
            if has_any:
                if row["liabilities"] is None and row["assets"] is not None and row["equity"] is not None:
                    row["liabilities"] = row["assets"] - row["equity"]
                annual_rows.append(row)

        # 2) 최근 최대 7개 분기 (q_year-1 Q1..Q4, q_year Q1..Q3)
        q_map: dict[tuple[int, int], dict[str, Any]] = {}
        for q_num, q_batch in q_batches.items():
            q_raw = q_batch.get(cc)
            if not q_raw:
                continue
            q_fs = q_raw.get("_fs_div") or fs_div or "OFS"
            if not fs_div:
                fs_div = q_fs

            # 당해 분기 (q_year, q_num)
            cur_r: dict[str, Any] = {
                "year": q_year,
                "quarter": q_num,
                "period": f"{q_year}Q{q_num}",
                "fs_div": q_fs,
            }
            has_cur = False
            for k in is_keys:
                v = (q_raw.get(k) or {}).get("th")
                cur_r[k] = v
                if v is not None:
                    has_cur = True
            for k in bs_keys:
                v = (q_raw.get(k) or {}).get("th")
                cur_r[k] = v
                if v is not None:
                    has_cur = True
            if has_cur:
                if cur_r["liabilities"] is None and cur_r["assets"] is not None and cur_r["equity"] is not None:
                    cur_r["liabilities"] = cur_r["assets"] - cur_r["equity"]
                q_map[(q_year, q_num)] = cur_r

            # 전년 동기 분기 (q_year - 1, q_num) — 손익 fr + 재무상태는 ann_year BS는 연말이므로 IS만 채움
            prev_r: dict[str, Any] = {
                "year": q_year - 1,
                "quarter": q_num,
                "period": f"{q_year - 1}Q{q_num}",
                "fs_div": q_fs,
            }
            has_prev = False
            for k in is_keys:
                v = (q_raw.get(k) or {}).get("fr")
                prev_r[k] = v
                if v is not None:
                    has_prev = True
            for k in bs_keys:
                prev_r[k] = None
            if has_prev:
                q_map[(q_year - 1, q_num)] = prev_r

        # 직전 연도 Q4 단독 역산: ann_year 연간 - q_year Q3의 전년 9개월 누적(fr_add)
        if q_year - 1 == ann_year and 3 in q_batches and cc in q_batches[3] and ann_raw:
            q3_raw = q_batches[3][cc]
            q4_r: dict[str, Any] = {
                "year": ann_year,
                "quarter": 4,
                "period": f"{ann_year}Q4",
                "fs_div": ann_raw.get("_fs_div") or fs_div or "OFS",
                "is_derived_q4": True,
            }
            has_q4 = False
            for k in is_keys:
                ann_v = (ann_raw.get(k) or {}).get("th")
                q3_prev_cum = (q3_raw.get(k) or {}).get("fr_add")
                if ann_v is not None and q3_prev_cum is not None:
                    q4_r[k] = ann_v - q3_prev_cum
                    has_q4 = True
                else:
                    q4_r[k] = None
            for k in bs_keys:
                q4_r[k] = (ann_raw.get(k) or {}).get("th")
            if has_q4:
                if q4_r["liabilities"] is None and q4_r["assets"] is not None and q4_r["equity"] is not None:
                    q4_r["liabilities"] = q4_r["assets"] - q4_r["equity"]
                q_map[(ann_year, 4)] = q4_r

        quarters_sorted = [q_map[k] for k in sorted(q_map.keys())]

        # 3) 요약 지표 산출 (연속 4분기 TTM 우선, 없으면 최신 연간)
        ttm_rev = ttm_op = ttm_ni = None
        latest_bs: dict[str, Any] = {}
        latest_period = ""
        rev_yoy = op_yoy = None

        if len(quarters_sorted) >= 4:
            last4 = quarters_sorted[-4:]
            # 연속 4분기 여부 확인
            idxs = [r["year"] * 4 + r["quarter"] for r in last4]
            if idxs[3] - idxs[0] == 3:
                def _sum4(k: str) -> int | None:
                    vs = [r.get(k) for r in last4]
                    return sum(vs) if all(v is not None for v in vs) else None

                ttm_rev = _sum4("revenue")
                ttm_op = _sum4("operating_profit")
                ttm_ni = _sum4("net_income")
                latest_bs = last4[-1]
                latest_period = last4[-1]["period"]
                # 최근 분기 YoY
                cur_q = last4[-1]
                prev_q = q_map.get((cur_q["year"] - 1, cur_q["quarter"]))
                if prev_q:
                    rev_yoy = _safe_yoy(cur_q.get("revenue"), prev_q.get("revenue"))
                    op_yoy = _safe_yoy(cur_q.get("operating_profit"), prev_q.get("operating_profit"))

        if ttm_rev is None and ttm_op is None and annual_rows:
            last_ann = annual_rows[-1]
            ttm_rev = last_ann.get("revenue")
            ttm_op = last_ann.get("operating_profit")
            ttm_ni = last_ann.get("net_income")
            latest_bs = last_ann
            latest_period = last_ann["period"]
            if len(annual_rows) >= 2:
                prev_ann = annual_rows[-2]
                rev_yoy = _safe_yoy(ttm_rev, prev_ann.get("revenue"))
                op_yoy = _safe_yoy(ttm_op, prev_ann.get("operating_profit"))

        if not latest_bs and quarters_sorted:
            latest_bs = quarters_sorted[-1]
            latest_period = latest_bs["period"]

        eq = latest_bs.get("equity")
        asst = latest_bs.get("assets")
        liab = latest_bs.get("liabilities")
        if eq is None and annual_rows:
            eq = annual_rows[-1].get("equity")
            asst = annual_rows[-1].get("assets")
            liab = annual_rows[-1].get("liabilities")

        opm = _safe_pct(ttm_op, ttm_rev)
        roe = _safe_pct(ttm_ni, eq) if (eq and eq > 0) else None
        debt_ratio = _safe_pct(liab, eq) if (eq and eq > 0) else None

        details_map[sc] = {
            "stock_code": sc,
            "corp_code": cc,
            "name": meta["name"],
            "market": meta["market"],
            "latest_report": meta["latest_report"],
            "rcept_no": meta["rcept_no"],
            "rcept_dt": meta["rcept_dt"],
            "fs_div": fs_div or "OFS",
            "annual": annual_rows,
            "quarters": quarters_sorted,
        }

        index_rows.append(
            [
                sc,
                cc,
                meta["name"],
                meta["market"],
                ttm_rev,
                ttm_op,
                ttm_ni,
                eq,
                asst,
                liab,
                opm,
                roe,
                debt_ratio,
                rev_yoy,
                op_yoy,
                latest_period,
                meta["rcept_no"],
                meta["rcept_dt"],
                fs_div or "OFS",
                None,
                None,
                None,
                None,
            ]
        )

    # 전 종목 현재가·전일대비·등락률·시가총액 결합 (네이버 증권 공개 API)
    prices_updated_at = ""
    try:
        price_map = fetch_krx_market_prices()
        if price_map:
            _apply_prices_to_rows(index_rows, price_map)
            prices_updated_at = dt.datetime.now().isoformat(timespec="seconds")
    except Exception as exc:
        print(f"[KRX-시세 경고] 전 종목 시세 수집 생략: {exc}", file=sys.stderr, flush=True)

    # 기본 정렬: 시가총액 내림차순 (없으면 매출액, 자본총계 내림차순)
    index_rows.sort(key=lambda r: (r[22] is not None, r[22] or 0, r[4] or 0, r[7] or 0), reverse=True)

    payload = {
        "updated_at": dt.datetime.now().isoformat(timespec="seconds"),
        "prices_updated_at": prices_updated_at,
        "source": "OpenDART 공식 전자공시 (list.json + fnlttMultiAcnt.json) + 네이버 시세",
        "total_count": len(index_rows),
        "kospi_count": sum(1 for r in index_rows if r[3] == "KOSPI"),
        "kosdaq_count": sum(1 for r in index_rows if r[3] == "KOSDAQ"),
        "cols": INDEX_COLS,
        "rows": index_rows,
        "details": details_map,
    }

    _save_krx_cache(payload)
    print(
        f"[KRX-DART] 완료! 총 {payload['total_count']}개 기업 "
        f"(KOSPI {payload['kospi_count']}, KOSDAQ {payload['kosdaq_count']}), "
        f"재무보유 {sum(1 for r in index_rows if r[4] is not None or r[7] is not None)}개, "
        f"시세보유 {sum(1 for r in index_rows if len(r) > 19 and r[19] is not None)}개 — {time.time()-t0:.1f}s",
        flush=True,
    )
    return payload


def _parse_num_int(val: Any) -> int | None:
    if val is None:
        return None
    s = str(val).replace(",", "").strip()
    if not s or s in ("-", "N/A"):
        return None
    try:
        return int(float(s))
    except Exception:
        return None


def _parse_num_float(val: Any) -> float | None:
    if val is None:
        return None
    s = str(val).replace(",", "").replace("%", "").strip()
    if not s or s in ("-", "N/A"):
        return None
    try:
        return round(float(s), 2)
    except Exception:
        return None


def _extract_market_value_items(stocks: list[dict[str, Any]], out: dict[str, tuple[int | None, int | None, float | None, int | None]]) -> None:
    for st in stocks:
        sc = str(st.get("itemCode") or "").strip()
        if len(sc) != 6 or not sc.isdigit():
            continue
        pr = _parse_num_int(st.get("closePriceRaw") if st.get("closePriceRaw") is not None else st.get("closePrice"))
        cg = _parse_num_int(
            st.get("compareToPreviousClosePriceRaw")
            if st.get("compareToPreviousClosePriceRaw") is not None
            else st.get("compareToPreviousClosePrice")
        )
        cp = _parse_num_float(st.get("fluctuationsRatio"))
        mc_raw = _parse_num_int(st.get("marketValueRaw"))
        if mc_raw is not None:
            mc = mc_raw
        else:
            mv_eok = _parse_num_int(st.get("marketValue"))
            mc = mv_eok * 100_000_000 if mv_eok is not None else None
        out[sc] = (pr, cg, cp, mc)


def fetch_krx_market_prices(max_workers: int = 8) -> dict[str, tuple[int | None, int | None, float | None, int | None]]:
    """
    네이버 증권 시가총액 공개 API로 코스피·코스닥 전 종목 현재가·전일대비·등락률·시가총액을 일괄 수집합니다 (~10초).
    반환: { stock_code: (close_krw, change_krw, change_pct, market_cap_krw) }
    """
    t0 = time.time()
    out: dict[str, tuple[int | None, int | None, float | None, int | None]] = {}

    def _fetch_page(mkt: str, page: int) -> dict[str, Any]:
        raw = fetch_dart.http_get(
            f"https://m.stock.naver.com/api/stocks/marketValue/{mkt}",
            {"page": str(page), "pageSize": "100"},
            timeout=10,
        ).decode("utf-8", errors="replace")
        return json.loads(raw)

    jobs: list[tuple[str, int]] = []
    for mkt in ("KOSPI", "KOSDAQ"):
        first = _fetch_page(mkt, 1)
        _extract_market_value_items(first.get("stocks") or [], out)
        total = int(first.get("totalCount") or 0)
        pages = (total + 99) // 100
        for p in range(2, pages + 1):
            jobs.append((mkt, p))

    if jobs:
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            futs = [pool.submit(_fetch_page, mkt, p) for mkt, p in jobs]
            for fut in as_completed(futs):
                try:
                    obj = fut.result()
                    _extract_market_value_items(obj.get("stocks") or [], out)
                except Exception:
                    pass

    print(f"[KRX-시세] 코스피·코스닥 {len(out)}개 종목 시세 수집 완료 ({time.time() - t0:.1f}s)", flush=True)
    return out


def _apply_prices_to_rows(
    rows: list[list[Any]],
    price_map: dict[str, tuple[int | None, int | None, float | None, int | None]],
) -> int:
    matched = 0
    for idx, row in enumerate(rows):
        base = list(row[:19])
        if len(base) < 19:
            base.extend([None] * (19 - len(base)))
        sc = str(base[0] or "")
        pinfo = price_map.get(sc)
        if pinfo and pinfo[0] is not None:
            matched += 1
            rows[idx] = base + [pinfo[0], pinfo[1], pinfo[2], pinfo[3]]
        else:
            prev_extra = list(row[19:23]) if len(row) > 19 else []
            if len(prev_extra) < 4:
                prev_extra.extend([None] * (4 - len(prev_extra)))
            rows[idx] = base + prev_extra
    return matched


def _save_krx_cache(payload: dict[str, Any]) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    raw_text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    KRX_CACHE_PATH.write_text(raw_text, encoding="utf-8")
    with gzip.open(KRX_GZ_PATH, "wt", encoding="utf-8", compresslevel=9) as gf:
        gf.write(raw_text)


def refresh_krx_prices(payload: dict[str, Any] | None = None) -> dict[str, Any] | None:
    """기존 data/krx_all_dart.json(.gz) 재무 캐시를 유지한 채 전 종목 현재가·등락률·시가총액만 빠르게 갱신합니다."""
    if payload is None:
        payload = load_krx_cache()
        if payload is None:
            return None
    price_map = fetch_krx_market_prices()
    if not price_map:
        return payload
    rows = payload.get("rows") or []
    matched = _apply_prices_to_rows(rows, price_map)
    payload["cols"] = INDEX_COLS
    payload["rows"] = rows
    payload["prices_updated_at"] = dt.datetime.now().isoformat(timespec="seconds")
    _save_krx_cache(payload)
    print(f"[KRX-시세] 전 종목 캐시 반영 완료: {matched} / {len(rows)}개 매칭", flush=True)
    return payload


def export_krx_static_shards(out_data_dir: Path, payload: dict[str, Any] | None = None) -> bool:
    """data/krx_all_dart.json(.gz)을 krx_index.json + krx_details/00..99.json 샤드로 출력합니다."""
    if payload is None:
        payload = load_krx_cache()
        if payload is None:
            return False

    out_data_dir.mkdir(parents=True, exist_ok=True)
    shards_dir = out_data_dir / "krx_details"
    shards_dir.mkdir(parents=True, exist_ok=True)

    index_obj = {
        "updated_at": payload.get("updated_at", ""),
        "prices_updated_at": payload.get("prices_updated_at", ""),
        "source": payload.get("source", "OpenDART"),
        "total_count": payload.get("total_count", 0),
        "kospi_count": payload.get("kospi_count", 0),
        "kosdaq_count": payload.get("kosdaq_count", 0),
        "cols": payload.get("cols", INDEX_COLS),
        "rows": payload.get("rows", []),
    }
    (out_data_dir / "krx_index.json").write_text(
        json.dumps(index_obj, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    buckets: dict[str, dict[str, Any]] = {}
    for sc, detail in (payload.get("details") or {}).items():
        b_key = sc[-3:-1] if len(sc) >= 3 else "00"
        buckets.setdefault(b_key, {})[sc] = detail

    for b_key, b_data in buckets.items():
        (shards_dir / f"{b_key}.json").write_text(
            json.dumps(b_data, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
    return True


if __name__ == "__main__":
    if "--prices-only" in sys.argv:
        refresh_krx_prices()
    else:
        collect_all_krx_dart()
