#!/usr/bin/env python3
"""
나만의 DART - 산업 리포트 & 관세청 수출입동향 수집 모듈
1. 산업 리포트: 네이버 증권 산업분석 리포트 공개 JSON API (최근 ~600건 수집 후 기업별 업종·키워드 매칭)
2. 수출입동향: 공공데이터포털 관세청(1220000/nitemtrade/getNitemtradeList) 품목×국가별 월간 수출입 공식 API
   - 인증키(DATA_GO_KR_API_KEY)는 .env -> os.environ -> ~/.zshrc 순으로 읽으며 절대 출력하지 않습니다.
"""

from __future__ import annotations

import datetime as dt
import json
import sys
import urllib.parse
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

import fetch_dart

NAVER_INDUSTRY_URL = "https://m.stock.naver.com/api/research/industry"
CUSTOMS_NITEM_URL = "https://apis.data.go.kr/1220000/nitemtrade/getNitemtradeList"

# 관심기업별 정밀 업종·키워드·HS코드 매핑 (config.json에 직접 지정 시 config 우선)
COMPANY_SECTOR_OVERRIDES: dict[str, dict[str, Any]] = {
    "089790": {
        "industry_label": "반도체·검사장비",
        "categories": ["반도체"],
        "keywords": ["반도체", "검사장비", "후공정", "테스트", "번인", "HBM", "메모리", "소부장", "반도체장비"],
        "hs_codes": [
            {"code": "903082", "label": "반도체 웨이퍼·디바이스 검사기기"},
            {"code": "848640", "label": "반도체·디스플레이 제조·조립장비"},
        ],
        "trade_note": "관세청 공식 전국 HS 코드 기준입니다. 반도체 후공정 검사장비(번인소터·테스트핸들러) 업황 참고용으로 제공합니다.",
    },
    "265560": {
        "industry_label": "자동차부품·전장",
        "categories": ["자동차"],
        "keywords": ["자동차", "부품", "전장", "전기차", "하이브리드", "현대차", "기아", "모비스", "수소차", "타이어"],
        "hs_codes": [
            {"code": "853710", "label": "1,000V 이하 전기제어·배전반 (정션박스·PCDU)", "focus_countries": ["US", "MX", "CN"]},
            {"code": "850440", "label": "정지형 전력변환기·컨버터", "focus_countries": ["US", "MX", "CN"]},
        ],
        "trade_note": "관세청 전국 HS 8537.10(1,000V 이하 전기제어·배전반)·8504.40(전력변환기) 월간 수출입입니다. (충남 아산시 등 시군구별 세부 통계는 관세청 API 미제공)",
    },
    "035900": {
        "industry_label": "엔터테인먼트·미디어",
        "categories": ["미디어"],
        "keywords": ["엔터", "음반", "케이팝", "k-pop", "콘서트", "기획사", "jyp", "하이브", "스트레이", "트와이스", "엔터테인먼트"],
        "hs_codes": [
            {"code": "852349", "label": "기록된 광학매체 (CD·음반 등)", "focus_countries": ["JP", "US", "CN"]},
        ],
        "trade_note": "실물 음반(CD 등) 기준 전국 HS 8523.49 통계입니다. 음원 스트리밍·콘서트·IP 로열티 등 서비스 수출은 상품통계에 포함되지 않습니다.",
    },
    "260970": {
        "industry_label": "음식료·식품소재",
        "categories": ["음식료"],
        "keywords": ["음식료", "식품", "라면", "소스", "조미료", "스프", "불닭", "K-푸드", "삼양", "소재"],
        "hs_codes": [
            {"code": "210390", "label": "소스·혼합조미료·시즈닝", "focus_countries": ["US", "CN", "JP"]},
        ],
        "trade_note": "라면 스프·액상/분말 조미소재 업황 파악을 위한 관세청 전국 HS 2103.90 월간 수출입입니다.",
    },
    "271560": {
        "industry_label": "음식료·제과",
        "categories": ["음식료"],
        "keywords": ["음식료", "제과", "과자", "스낵", "초코파이", "식품", "K-푸드", "오리온", "중국", "베트남"],
        "hs_codes": [
            {"code": "190590", "label": "비스킷·스낵·과자류", "focus_countries": ["US", "JP", "CN", "VN"]},
        ],
        "trade_note": "관세청 전국 HS 1905.90(과자·스낵류) 수출입입니다. 해외 법인(중국·베트남·러시아) 현지 생산·판매 매출은 국내 수출통계에 반영되지 않습니다.",
    },
    "138040": {
        "industry_label": "금융·보험·지주",
        "categories": ["보험", "증권", "금융", "지주회사"],
        "keywords": ["금융", "보험", "손해보험", "증권", "지주", "밸류업", "자사주", "주주환원", "메리츠"],
        "hs_codes": [],
        "trade_note": "금융·보험·지주업은 물리적 상품 무역(HS 코드) 비대상 업종입니다. 관련 산업 리포트를 중심으로 제공합니다.",
    },
    "039490": {
        "industry_label": "증권·금융",
        "categories": ["증권", "금융"],
        "keywords": ["증권", "브로커리지", "거래대금", "IB", "리테일", "밸류업", "금융", "키움", "증시"],
        "hs_codes": [],
        "trade_note": "증권·금융업은 물리적 상품 무역(HS 코드) 비대상 업종입니다. 관련 산업 리포트를 중심으로 제공합니다.",
    },
}

# 신규 추가 종목용 OpenDART 표준산업분류(KSIC) 앞 2자리 폴백 매핑
KSIC_FALLBACK: dict[str, dict[str, Any]] = {
    "10": {"industry_label": "음식료", "categories": ["음식료"], "keywords": ["음식료", "식품", "라면", "K-푸드"], "hs_codes": [{"code": "210390", "label": "소스·조미료"}]},
    "11": {"industry_label": "음료", "categories": ["음식료"], "keywords": ["음식료", "음료", "주류"], "hs_codes": []},
    "20": {"industry_label": "화학·화장품", "categories": ["화장품", "석유화학"], "keywords": ["화장품", "뷰티", "화학", "석유화학"], "hs_codes": [{"code": "330499", "label": "기초·색조 화장품"}]},
    "21": {"industry_label": "제약·바이오", "categories": ["제약", "바이오"], "keywords": ["제약", "바이오", "신약", "헬스케어"], "hs_codes": [{"code": "300490", "label": "완제의약품"}]},
    "26": {"industry_label": "반도체·전자부품", "categories": ["반도체", "전기전자", "IT"], "keywords": ["반도체", "전자", "디스플레이", "PCB", "부품"], "hs_codes": [{"code": "854231", "label": "반도체 집적회로"}]},
    "28": {"industry_label": "전기장비·이차전지", "categories": ["전기전자", "에너지"], "keywords": ["전력", "변압기", "배터리", "이차전지", "전기장비"], "hs_codes": [{"code": "850440", "label": "정지형 전력변환기"}]},
    "29": {"industry_label": "기계·장비", "categories": ["건설", "조선"], "keywords": ["기계", "로봇", "장비", "방산"], "hs_codes": []},
    "30": {"industry_label": "자동차·부품", "categories": ["자동차"], "keywords": ["자동차", "부품", "전기차", "현대차", "기아"], "hs_codes": [{"code": "870899", "label": "자동차 기타 부품"}]},
    "58": {"industry_label": "소프트웨어·게임", "categories": ["게임", "IT", "인터넷포탈"], "keywords": ["게임", "소프트웨어", "AI", "플랫폼"], "hs_codes": []},
    "59": {"industry_label": "미디어·엔터", "categories": ["미디어"], "keywords": ["미디어", "콘텐츠", "엔터", "음반", "영상"], "hs_codes": []},
    "61": {"industry_label": "통신", "categories": ["통신"], "keywords": ["통신", "5G", "AI데이터센터"], "hs_codes": []},
    "62": {"industry_label": "IT서비스", "categories": ["IT", "인터넷포탈"], "keywords": ["IT", "클라우드", "AI", "SI"], "hs_codes": []},
    "63": {"industry_label": "인터넷·플랫폼", "categories": ["인터넷포탈", "IT"], "keywords": ["인터넷", "플랫폼", "커머스", "광고"], "hs_codes": []},
    "64": {"industry_label": "금융·지주", "categories": ["금융", "은행", "지주회사"], "keywords": ["금융", "은행", "지주", "밸류업"], "hs_codes": []},
    "65": {"industry_label": "보험", "categories": ["보험", "금융"], "keywords": ["보험", "손해보험", "생명보험", "밸류업"], "hs_codes": []},
    "66": {"industry_label": "증권·금융지원", "categories": ["증권", "금융"], "keywords": ["증권", "브로커리지", "IB", "밸류업"], "hs_codes": []},
    "90": {"industry_label": "엔터테인먼트", "categories": ["미디어"], "keywords": ["엔터", "콘서트", "음반", "K-POP"], "hs_codes": []},
}


def resolve_sector_profile(company_cfg: dict[str, Any], profile: dict[str, Any] | None = None) -> dict[str, Any]:
    sc = str(company_cfg.get("stock_code") or "").strip()
    base = COMPANY_SECTOR_OVERRIDES.get(sc)
    if not base:
        ind_code = str((profile or {}).get("induty_code") or "")
        base = KSIC_FALLBACK.get(ind_code[:2]) or {
            "industry_label": company_cfg.get("sector") or (profile or {}).get("sector_name") or "일반",
            "categories": [],
            "keywords": [company_cfg.get("name", "")] if company_cfg.get("name") else [],
            "hs_codes": [],
            "trade_note": "config.json에 hs_codes를 지정하면 해당 품목의 관세청 수출입동향을 자동으로 수집합니다.",
        }

    out = {
        "industry_label": company_cfg.get("industry_label") or base.get("industry_label", ""),
        "categories": list(company_cfg.get("industry_categories") or base.get("categories") or []),
        "keywords": list(company_cfg.get("industry_keywords") or base.get("keywords") or []),
        "hs_codes": list(company_cfg.get("hs_codes") if company_cfg.get("hs_codes") is not None else (base.get("hs_codes") or [])),
        "trade_note": company_cfg.get("trade_note") or base.get("trade_note", ""),
    }
    return out


def fetch_industry_reports_pool(pages: int = 6, page_size: int = 100) -> list[dict[str, Any]]:
    """네이버 증권 산업분석 리포트 최근 ~600건 수집."""
    seen: set[int] = set()
    pool: list[dict[str, Any]] = []

    def _get_page(p: int) -> list[dict[str, Any]]:
        try:
            raw = fetch_dart.http_get(
                NAVER_INDUSTRY_URL,
                {"page": str(p), "pageSize": str(page_size)},
                timeout=10,
            ).decode("utf-8", errors="replace")
            data = json.loads(raw)
            return data if isinstance(data, list) else []
        except Exception:
            return []

    with ThreadPoolExecutor(max_workers=4) as pool_exec:
        futs = [pool_exec.submit(_get_page, p) for p in range(1, pages + 1)]
        for fut in as_completed(futs):
            for it in fut.result():
                rid = it.get("researchId")
                if not rid or rid in seen:
                    continue
                seen.add(int(rid))
                title = (it.get("title") or "").strip()
                if not title:
                    continue
                pool.append(
                    {
                        "id": int(rid),
                        "title": title,
                        "category": (it.get("category") or "기타").strip(),
                        "broker": (it.get("brokerName") or "").strip(),
                        "date": (it.get("writeDate") or "").strip(),
                        "views": fetch_dart.parse_amount(it.get("readCount")) or 0,
                        "url": it.get("endUrl") or f"https://m.stock.naver.com/research/industry/{rid}",
                    }
                )

    pool.sort(key=lambda r: (r["date"], r["id"]), reverse=True)
    return pool


def match_industry_reports(
    pool: list[dict[str, Any]],
    sector_profile: dict[str, Any],
    max_items: int = 20,
) -> list[dict[str, Any]]:
    cats = set(sector_profile.get("categories") or [])
    kws = [k.lower() for k in (sector_profile.get("keywords") or []) if k]
    if not cats and not kws:
        return []

    scored: list[tuple[int, str, int, dict[str, Any]]] = []
    for r in pool:
        cat = r.get("category", "")
        tl = r.get("title", "").lower()
        score = 0
        if cat in cats:
            score += 2
        if any(kw in tl for kw in kws):
            score += 1
        if score > 0:
            # 카테고리 직접 일치를 우선, 같은 점수면 최신순
            scored.append((score, r.get("date", ""), r.get("id", 0), r))

    scored.sort(key=lambda x: (x[0], x[1], x[2]), reverse=True)
    return [x[3] for x in scored[:max_items]]


def _shift_ym(ym: str, delta_months: int) -> str:
    y, m = int(ym[:4]), int(ym[4:6])
    total = y * 12 + (m - 1) + delta_months
    ny, nm = total // 12, (total % 12) + 1
    return f"{ny:04d}{nm:02d}"


def _fetch_nitem_window(api_key: str, hs_code: str, strt_yymm: str, end_yymm: str) -> list[dict[str, Any]]:
    """관세청 품목×국가 월간 수출입 XML 조회 (12개월 단위)."""
    params = {
        "serviceKey": api_key,
        "strtYymm": strt_yymm,
        "endYymm": end_yymm,
        "hsSgn": hs_code,
    }
    raw = fetch_dart.http_get(CUSTOMS_NITEM_URL, params, timeout=22).decode("utf-8", errors="replace")
    root = ET.fromstring(raw)
    rc = root.findtext(".//resultCode") or ""
    if rc != "00":
        raise RuntimeError(f"관세청 API 오류 ({hs_code}): {rc} {root.findtext('.//resultMsg')}")
    rows: list[dict[str, Any]] = []
    for it in root.findall(".//item"):
        ym_raw = (it.findtext("year") or "").strip()
        if not ym_raw.startswith("20") or "." not in ym_raw:
            continue
        ym = ym_raw.replace(".", "")  # YYYYMM
        rows.append(
            {
                "ym": ym,
                "label": f"{ym[2:4]}.{ym[4:6]}",
                "cc": (it.findtext("statCd") or "").strip(),
                "cname": (it.findtext("statCdCntnKor1") or "").strip(),
                "exp_dlr": int(float(it.findtext("expDlr") or 0)),
                "imp_dlr": int(float(it.findtext("impDlr") or 0)),
                "bal_dlr": int(float(it.findtext("balPayments") or 0)),
                "exp_wgt": int(float(it.findtext("expWgt") or 0)),
                "imp_wgt": int(float(it.findtext("impWgt") or 0)),
                "stat_kor": (it.findtext("statKor") or "").strip(),
            }
        )
    return rows


def fetch_hs_trade_series(
    api_key: str,
    hs_code: str,
    label: str = "",
    focus_countries: list[str] | None = None,
    today: dt.date | None = None,
) -> dict[str, Any]:
    """
    특정 HS 코드의 최근 24개월(12개월×2구간) 전국 월간 수출입·무역수지·YoY%·상위 수출국 비중을 집계합니다.
    관세청 잠정치는 보통 전월분까지 집계되므로 end_ym은 전월(today - 1개월) 기준입니다.
    """
    today = today or dt.date.today()
    cur_ym = f"{today.year:04d}{today.month:02d}"
    end_ym = _shift_ym(cur_ym, -1)
    mid_start = _shift_ym(end_ym, -11)
    prev_end = _shift_ym(mid_start, -1)
    prev_start = _shift_ym(prev_end, -11)

    rows_all: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(_fetch_nitem_window, api_key, hs_code, prev_start, prev_end)
        f2 = pool.submit(_fetch_nitem_window, api_key, hs_code, mid_start, end_ym)
        rows_all.extend(f1.result())
        rows_all.extend(f2.result())

    # 1) 월별 전국 합계 집계
    monthly_agg: dict[str, dict[str, Any]] = {}
    country_ym_exp: dict[str, dict[str, int]] = {}
    country_names: dict[str, str] = {}
    stat_desc = ""

    for r in rows_all:
        ym = r["ym"]
        if not stat_desc and r["stat_kor"]:
            stat_desc = r["stat_kor"]
        m = monthly_agg.setdefault(
            ym,
            {"ym": ym, "label": r["label"], "exp_dlr": 0, "imp_dlr": 0, "bal_dlr": 0, "exp_wgt": 0, "imp_wgt": 0},
        )
        m["exp_dlr"] += r["exp_dlr"]
        m["imp_dlr"] += r["imp_dlr"]
        m["bal_dlr"] += r["bal_dlr"]
        m["exp_wgt"] += r["exp_wgt"]
        m["imp_wgt"] += r["imp_wgt"]

        cc = r["cc"]
        if cc and cc != "-":
            country_names[cc] = r["cname"] or cc
            cm = country_ym_exp.setdefault(cc, {})
            cm[ym] = cm.get(ym, 0) + r["exp_dlr"]

    months_sorted = sorted(monthly_agg.keys())
    if not months_sorted:
        return {}

    def _yoy(cur_v: int, prev_v: int | None) -> float | None:
        if prev_v is None or prev_v <= 0:
            return None
        return round((cur_v - prev_v) / prev_v * 100.0, 1)

    monthly_list: list[dict[str, Any]] = []
    for ym in months_sorted:
        cur = monthly_agg[ym]
        prev = monthly_agg.get(_shift_ym(ym, -12))
        monthly_list.append(
            {
                "ym": ym,
                "label": cur["label"],
                "exp_dlr": cur["exp_dlr"],
                "imp_dlr": cur["imp_dlr"],
                "bal_dlr": cur["bal_dlr"],
                "exp_wgt": cur["exp_wgt"],
                "imp_wgt": cur["imp_wgt"],
                "exp_yoy": _yoy(cur["exp_dlr"], prev["exp_dlr"] if prev else None),
                "imp_yoy": _yoy(cur["imp_dlr"], prev["imp_dlr"] if prev else None),
                "unit_price": round(cur["exp_dlr"] / cur["exp_wgt"], 2) if cur["exp_wgt"] > 0 else None,
            }
        )

    # 2) 최근 12개월 누적 vs 직전 12개월 누적
    recent_12_yms = months_sorted[-12:]
    prev_12_yms = [_shift_ym(ym, -12) for ym in recent_12_yms]
    rec12_exp = sum(monthly_agg[ym]["exp_dlr"] for ym in recent_12_yms)
    rec12_imp = sum(monthly_agg[ym]["imp_dlr"] for ym in recent_12_yms)
    prev12_has = all(ym in monthly_agg for ym in prev_12_yms)
    prev12_exp = sum(monthly_agg[ym]["exp_dlr"] for ym in prev_12_yms) if prev12_has else None

    # 3) 주요 수출국 (최근 12개월 누적 기준 Top 6 + 관심 국가 보장)
    latest_ym = months_sorted[-1]
    c_totals: list[tuple[str, int]] = []
    for cc, ym_map in country_ym_exp.items():
        tot = sum(ym_map.get(ym, 0) for ym in recent_12_yms)
        if tot > 0:
            c_totals.append((cc, tot))
    c_totals.sort(key=lambda x: x[1], reverse=True)

    picked_ccs = [cc for cc, _ in c_totals[:6]]
    for fc in (focus_countries or []):
        if fc in country_ym_exp and fc not in picked_ccs:
            picked_ccs.append(fc)

    top_countries: list[dict[str, Any]] = []
    for cc in picked_ccs:
        ym_map = country_ym_exp.get(cc, {})
        tot_12 = sum(ym_map.get(ym, 0) for ym in recent_12_yms)
        prev_12 = sum(ym_map.get(ym, 0) for ym in prev_12_yms) if prev12_has else None
        lat_v = ym_map.get(latest_ym, 0)
        lat_prev = ym_map.get(_shift_ym(latest_ym, -12))
        top_countries.append(
            {
                "code": cc,
                "name": country_names.get(cc, cc),
                "exp_12m": tot_12,
                "share_pct": round(tot_12 / rec12_exp * 100.0, 1) if rec12_exp > 0 else 0.0,
                "exp_12m_yoy": _yoy(tot_12, prev_12),
                "latest_exp": lat_v,
                "latest_yoy": _yoy(lat_v, lat_prev if lat_prev is not None else None),
            }
        )

    # 최근월 상위국 정렬 유지(focus 포함 시 비중순)
    top_countries.sort(key=lambda x: x["exp_12m"], reverse=True)

    return {
        "hs_code": hs_code,
        "label": label or stat_desc or hs_code,
        "hs_desc": stat_desc,
        "updated_at": dt.datetime.now().isoformat(timespec="seconds"),
        "latest_ym": latest_ym,
        "rec12_exp": rec12_exp,
        "rec12_imp": rec12_imp,
        "rec12_bal": rec12_exp - rec12_imp,
        "rec12_exp_yoy": _yoy(rec12_exp, prev12_exp),
        "monthly": monthly_list,
        "top_countries": top_countries[:8],
    }


def enrich_dashboard(dashboard: dict[str, Any], fetch_trade: bool = True) -> dict[str, Any]:
    """
    dashboard_data.json 객체에 다음을 주입합니다:
    - dashboard['industry_reports_pool']: 최근 네이버 산업 리포트 상위 120건 (전 종목 매칭용)
    - 각 기업별: sector_profile, industry_reports, trade_data (HS 코드별 24개월 수출입동향)
    """
    companies = dashboard.get("companies") or {}
    order = dashboard.get("companies_order") or list(companies.keys())

    # 1. 산업 리포트 수집
    print("[산업 리포트] 네이버 증권 산업분석 리포트 수집 중...", flush=True)
    pool = fetch_industry_reports_pool(pages=6, page_size=100)
    if pool:
        dashboard["industry_reports_pool"] = pool[:150]
        print(f"[산업 리포트] 총 {len(pool)}건 수집 완료 (최신 {pool[0]['date']})", flush=True)
    else:
        pool = dashboard.get("industry_reports_pool") or []
        print("[산업 리포트] 신규 수집 실패 — 기존 캐시 유지", file=sys.stderr, flush=True)

    # 2. 관심기업별 업종 프로필 & 산업 리포트 매칭 & 필요 HS 코드 수집
    unique_hs_specs: dict[str, dict[str, Any]] = {}
    for code in order:
        c_obj = companies.get(code)
        if not c_obj:
            continue
        sp = resolve_sector_profile(c_obj.get("company") or {}, c_obj.get("profile") or {})
        c_obj["sector_profile"] = sp
        matched = match_industry_reports(pool, sp, max_items=20)
        if matched or not c_obj.get("industry_reports"):
            c_obj["industry_reports"] = matched
        for hs_spec in sp.get("hs_codes") or []:
            hc = str(hs_spec.get("code") or "").strip()
            if not hc:
                continue
            prev_spec = unique_hs_specs.get(hc)
            if not prev_spec:
                unique_hs_specs[hc] = {
                    "code": hc,
                    "label": hs_spec.get("label", hc),
                    "focus_countries": list(hs_spec.get("focus_countries") or []),
                }
            else:
                for fc in hs_spec.get("focus_countries") or []:
                    if fc not in prev_spec["focus_countries"]:
                        prev_spec["focus_countries"].append(fc)

    # 3. 관세청 수출입동향 수집
    trade_cache: dict[str, Any] = dict(dashboard.get("hs_trade_cache") or {})
    if fetch_trade and unique_hs_specs:
        data_key = fetch_dart.load_env_key("DATA_GO_KR_API_KEY")
        if data_key:
            print(f"[수출입동향] 관세청 nitemtrade API 조회 중 ({len(unique_hs_specs)}개 HS 품목)...", flush=True)
            def _run_hs(spec: dict[str, Any]) -> tuple[str, dict[str, Any] | None]:
                try:
                    res = fetch_hs_trade_series(
                        data_key,
                        spec["code"],
                        label=spec["label"],
                        focus_countries=spec["focus_countries"],
                    )
                    return spec["code"], res
                except Exception as exc:
                    print(f"[수출입동향 경고] HS {spec['code']}: {exc}", file=sys.stderr, flush=True)
                    return spec["code"], None

            with ThreadPoolExecutor(max_workers=3) as exec_pool:
                futs = [exec_pool.submit(_run_hs, s) for s in unique_hs_specs.values()]
                for fut in as_completed(futs):
                    hc, data = fut.result()
                    if data and data.get("monthly"):
                        trade_cache[hc] = data
                        print(
                            f"  - HS {hc} ({data['label']}): {len(data['monthly'])}개월, "
                            f"최근월 {data['latest_ym']} 수출 ${data['monthly'][-1]['exp_dlr']/1e6:.1f}M",
                            flush=True,
                        )
        else:
            print("[수출입동향] DATA_GO_KR_API_KEY 없음 — 기존 캐시 유지", file=sys.stderr, flush=True)

    dashboard["hs_trade_cache"] = trade_cache

    # 각 기업 객체에 trade_data 연결 (정적 번들에서도 바로 읽도록)
    for code in order:
        c_obj = companies.get(code)
        if not c_obj:
            continue
        sp = c_obj.get("sector_profile") or {}
        t_items = []
        for hs_spec in sp.get("hs_codes") or []:
            hc = str(hs_spec.get("code") or "").strip()
            if hc and hc in trade_cache:
                entry = dict(trade_cache[hc])
                if hs_spec.get("label"):
                    entry["label"] = hs_spec["label"]
                t_items.append(entry)
        c_obj["trade_data"] = t_items

    return dashboard


if __name__ == "__main__":
    dash_path = Path(__file__).resolve().parent / "data" / "dashboard_data.json"
    if not dash_path.exists():
        print("dashboard_data.json 없음", file=sys.stderr)
        sys.exit(1)
    dash = json.loads(dash_path.read_text(encoding="utf-8"))
    enrich_dashboard(dash, fetch_trade="--no-trade" not in sys.argv)
    dash_path.write_text(json.dumps(dash, ensure_ascii=False, indent=2), encoding="utf-8")
    print("완료: dashboard_data.json 업데이트")
    for sc in dash.get("companies_order", []):
        c = dash["companies"][sc]
        print(
            f"  - {c['company']['name']} ({sc}): "
            f"산업리포트 {len(c.get('industry_reports') or [])}건, "
            f"수출입 HS {len(c.get('trade_data') or [])}개"
        )
