#!/usr/bin/env python3
"""
나만의 DART (Butler Edition) - 데이터 수집기
- 최근 5년(20분기, YoY/TTM 계산용 최대 24분기 보관) 연결/별도 재무제표(IS + BS + CF) 수집
- OpenDART 기업개요(company.json), 주식총수·자사주 현황(stockTotqySttus.json), 최근 공시(list.json) 수집
- 네이버 금융 시세·시가총액·PER/PBR/배당·목표주가 컨센서스·증권사 리포트·주간 5년 주가(OHLCV) 및 5대 시장 지수 수집
- 외부 패키지 없이 Python 표준 라이브러리만으로 동작하며, DART_API_KEY는 절대 출력하지 않습니다.
"""

from __future__ import annotations

import csv
import datetime as dt
import io
import json
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
CONFIG_PATH = BASE_DIR / "config.json"

DART_API_BASE = "https://opendart.fss.or.kr/api"
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

REPRT_CODES = {
    1: "11013",
    2: "11012",
    3: "11014",
    4: "11011",
}

INDUTY_NAMES_PREFIX = {
    "10": "식료품 제조업",
    "11": "음료 제조업",
    "20": "화학물질·화장품 제조업",
    "21": "의약품·바이오",
    "26": "반도체·전자부품 제조업",
    "27": "의료·정밀·광학기기",
    "28": "전기장비 제조업",
    "29": "기타 기계·장비 제조업",
    "30": "자동차·전장부품 제조업",
    "58": "소프트웨어·출판",
    "59": "영상·오디오·엔터테인먼트",
    "61": "통신업",
    "62": "IT서비스·프로그래밍",
    "63": "플랫폼·정보서비스",
    "64": "금융·지주회사",
    "65": "보험·연금업",
    "66": "증권·금융지원 서비스업",
    "90": "창작·예술·엔터테인먼트",
}


def load_env_key(key_name: str) -> str:
    """키 값을 출력하지 않고 .env -> os.environ -> ~/.zshrc 순서로 읽습니다."""
    env_file = BASE_DIR / ".env"
    if env_file.exists():
        try:
            for raw in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
                line = raw.strip()
                if not line or line.startswith("#"):
                    continue
                if line.startswith("export "):
                    line = line[7:].strip()
                if "=" in line:
                    k, v = line.split("=", 1)
                    if k.strip() == key_name:
                        val = v.strip().strip('"').strip("'")
                        if val:
                            return val
        except OSError:
            pass

    val = os.environ.get(key_name, "").strip()
    if val:
        return val

    for rc_name in (".zshrc", ".zprofile", ".bash_profile", ".bashrc"):
        rc_path = Path.home() / rc_name
        if not rc_path.exists():
            continue
        try:
            text = rc_path.read_text(encoding="utf-8", errors="ignore")
            m = re.search(
                rf'^\s*(?:export\s+)?{re.escape(key_name)}\s*=\s*["\']?([^"\'\s#]+)["\']?',
                text,
                re.MULTILINE,
            )
            if m and m.group(1):
                return m.group(1).strip()
        except OSError:
            continue
    return ""


def _ssl_ctx() -> ssl.SSLContext:
    try:
        import certifi  # type: ignore

        return ssl.create_default_context(cafile=certifi.where())
    except Exception:
        pass
    for ca_path in ("/etc/ssl/cert.pem", "/private/etc/ssl/cert.pem"):
        if os.path.exists(ca_path):
            return ssl.create_default_context(cafile=ca_path)
    return ssl.create_default_context()


def http_get(url: str, params: dict[str, Any] | None = None, timeout: int = 20) -> bytes:
    if params:
        qs = urllib.parse.urlencode(params)
        sep = "&" if "?" in url else "?"
        url = f"{url}{sep}{qs}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    ctx = _ssl_ctx()
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
        return resp.read()


def dart_get_json(endpoint: str, api_key: str, params: dict[str, Any], timeout: int = 14) -> dict[str, Any]:
    full_params = dict(params)
    full_params["crtfc_key"] = api_key
    raw = http_get(f"{DART_API_BASE}/{endpoint}", full_params, timeout=timeout)
    return json.loads(raw.decode("utf-8", errors="replace"))


def check_dart_reachable(api_key: str, sample_corp_code: str = "00126380") -> bool:
    try:
        res = dart_get_json("company.json", api_key, {"corp_code": sample_corp_code}, timeout=8)
        return isinstance(res, dict) and "status" in res
    except Exception as exc:
        print(f"[경고] OpenDART 연결 확인 실패({exc}) — 기존 실적 캐시를 유지합니다.", file=sys.stderr, flush=True)
        return False


def load_config() -> dict[str, Any]:
    return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))


def get_corp_code_map(api_key: str, force: bool = False) -> dict[str, str]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    cache_path = DATA_DIR / "corp_code_map.json"
    list_path = DATA_DIR / "corp_list.json"
    if cache_path.exists() and list_path.exists() and not force:
        try:
            if time.time() - cache_path.stat().st_mtime < 86400 * 7:
                return json.loads(cache_path.read_text(encoding="utf-8"))
        except Exception:
            pass

    if not api_key:
        if cache_path.exists():
            return json.loads(cache_path.read_text(encoding="utf-8"))
        return {}

    try:
        zip_bytes = http_get(f"{DART_API_BASE}/corpCode.xml", {"crtfc_key": api_key}, timeout=60)
        mapping: dict[str, str] = {}
        corp_list: list[dict[str, str]] = []
        with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
            xml_name = zf.namelist()[0]
            root = ET.fromstring(zf.read(xml_name))
            for item in root.findall("list"):
                sc = (item.findtext("stock_code") or "").strip()
                cc = (item.findtext("corp_code") or "").strip()
                nm = (item.findtext("corp_name") or "").strip()
                if sc and cc:
                    mapping[sc] = cc
                    if nm:
                        corp_list.append({"name": nm, "stock_code": sc, "corp_code": cc})
        cache_path.write_text(json.dumps(mapping, ensure_ascii=False), encoding="utf-8")
        list_path.write_text(json.dumps(corp_list, ensure_ascii=False), encoding="utf-8")
        return mapping
    except Exception:
        if cache_path.exists():
            return json.loads(cache_path.read_text(encoding="utf-8"))
        return {}


def get_corp_list(api_key: str) -> list[dict[str, str]]:
    list_path = DATA_DIR / "corp_list.json"
    if not list_path.exists() and api_key:
        get_corp_code_map(api_key, force=True)
    if list_path.exists():
        try:
            return json.loads(list_path.read_text(encoding="utf-8"))
        except Exception:
            pass
    return []


def parse_amount(raw: Any) -> int | None:
    if raw is None:
        return None
    s = str(raw).strip().replace(",", "")
    if not s or s in ("-", "—", "N/A"):
        return None
    neg = False
    if s.startswith("(") and s.endswith(")"):
        neg = True
        s = s[1:-1].strip()
    try:
        val = int(round(float(s)))
        return -val if neg else val
    except ValueError:
        return None


def parse_float_num(raw: Any) -> float | None:
    if raw is None:
        return None
    s = str(raw).strip().replace(",", "")
    for suffix in ("배", "%", "원", "주"):
        s = s.replace(suffix, "")
    s = s.strip()
    if not s or s in ("-", "—", "N/A"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def parse_korean_market_cap(raw: str) -> int | None:
    """'23조 1,609억' 또는 '681억' 형식을 원 단위 정수로 변환합니다."""
    if not raw:
        return None
    s = raw.replace(",", "").replace("원", "").strip()
    total = 0
    matched = False
    m_jo = re.search(r"(\d+(?:\.\d+)?)\s*조", s)
    if m_jo:
        total += int(round(float(m_jo.group(1)) * 1_0000_0000_0000))
        matched = True
    m_eok = re.search(r"(\d+(?:\.\d+)?)\s*억", s)
    if m_eok:
        total += int(round(float(m_eok.group(1)) * 1_0000_0000))
        matched = True
    return total if matched else None


def norm_label(s: str) -> str:
    return re.sub(r"[\s\(\)\[\]ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ\.\-_,·:]+", "", (s or "").lower())


IS_METRIC_RULES: dict[str, dict[str, Any]] = {
    "revenue": {
        "ids": ["ifrs-full_Revenue", "ifrs_Revenue", "dart_OperatingRevenue"],
        "names": ["매출액", "영업수익", "수익(매출액)", "매출"],
        "exclude": ["매출총이익", "매출원가", "매출채권", "금융수익", "기타수익", "영업외수익"],
    },
    "cogs": {
        "ids": ["ifrs-full_CostOfSales", "ifrs_CostOfSales"],
        "names": ["매출원가"],
        "exclude": ["매출총이익"],
    },
    "sga": {
        "ids": [
            "dart_TotalSellingGeneralAdministrativeExpenses",
            "ifrs-full_SellingGeneralAndAdministrativeExpense",
        ],
        "names": ["판매비와관리비", "판관비", "판매비와일반관리비"],
        "exclude": ["판매비", "관리비"],
    },
    "op_expenses": {
        "ids": ["dart_TotalOperatingExpenses", "ifrs-full_OperatingExpenses"],
        "names": ["영업비용", "총영업비용", "영업비용합계"],
        "exclude": ["영업외비용", "기타영업비용"],
    },
    "operating_profit": {
        "ids": ["dart_OperatingIncomeLoss", "ifrs-full_ProfitLossFromOperatingActivities"],
        "names": ["영업이익", "영업이익(손실)"],
        "exclude": ["계속영업", "중단영업", "영업외"],
    },
    "ebt": {
        "ids": [
            "ifrs-full_ProfitLossBeforeTax",
            "ifrs_ProfitLossBeforeTax",
            "dart_ProfitLossBeforeTaxFromContinuingOperations",
        ],
        "names": [
            "법인세비용차감전순이익",
            "법인세비용차감전순이익(손실)",
            "법인세차감전순이익",
            "법인세차감전이익",
            "법인세비용차감전계속영업이익",
            "법인세비용차감전계속사업이익",
        ],
        "exclude": [],
    },
    "net_income": {
        "ids": ["ifrs-full_ProfitLoss", "ifrs_ProfitLoss"],
        "names": [
            "당기순이익",
            "당기순이익(손실)",
            "분기순이익",
            "분기순이익(손실)",
            "반기순이익",
            "반기순이익(손실)",
            "연결당기순이익",
            "연결분기순이익",
            "연결반기순이익",
        ],
        "exclude": ["지배기업", "지배주주", "비지배", "기타포괄", "총포괄", "계속영업", "중단영업", "주당"],
    },
    "net_income_ctrl": {
        "ids": [
            "ifrs-full_ProfitLossAttributableToOwnersOfParent",
            "ifrs_ProfitLossAttributableToOwnersOfParent",
        ],
        "names": [
            "지배기업의소유주에게귀속되는당기순이익",
            "지배기업의소유주귀속당기순이익",
            "지배기업소유주지분순이익",
            "지배주주순이익",
        ],
        "exclude": ["비지배", "포괄", "주당"],
    },
}

BS_METRIC_RULES: dict[str, dict[str, Any]] = {
    "assets": {
        "ids": ["ifrs-full_Assets", "ifrs_Assets"],
        "names": ["자산총계"],
        "exclude": ["유동자산", "비유동자산", "부채"],
    },
    "current_assets": {
        "ids": ["ifrs-full_CurrentAssets", "ifrs_CurrentAssets"],
        "names": ["유동자산"],
        "exclude": ["비유동", "기타유동"],
    },
    "cash": {
        "ids": [
            "ifrs-full_CashAndCashEquivalents",
            "ifrs_CashAndCashEquivalents",
            "dart_CashAndDuefromBanks",
        ],
        "names": ["현금및현금성자산", "현금및예치금"],
        "exclude": ["기초", "기말", "제한"],
    },
    "liabilities": {
        "ids": ["ifrs-full_Liabilities", "ifrs_Liabilities"],
        "names": ["부채총계"],
        "exclude": ["자본과부채", "부채와자본", "유동부채", "비유동부채"],
    },
    "current_liabilities": {
        "ids": ["ifrs-full_CurrentLiabilities", "ifrs_CurrentLiabilities"],
        "names": ["유동부채"],
        "exclude": ["비유동", "기타유동"],
    },
    "equity": {
        "ids": ["ifrs-full_Equity", "ifrs_Equity"],
        "names": ["자본총계"],
        "exclude": ["자본과부채", "부채와자본", "기초자본", "기말자본"],
    },
    "equity_ctrl": {
        "ids": [
            "ifrs-full_EquityAttributableToOwnersOfParent",
            "ifrs_EquityAttributableToOwnersOfParent",
        ],
        "names": [
            "지배기업의소유주에게귀속되는자본",
            "지배기업소유주지분",
            "지배주주지분",
        ],
        "exclude": ["비지배"],
    },
}

CF_METRIC_RULES: dict[str, dict[str, Any]] = {
    "ocf": {
        "ids": [
            "ifrs-full_CashFlowsFromUsedInOperatingActivities",
            "ifrs_CashFlowsFromUsedInOperatingActivities",
        ],
        "names": [
            "영업활동현금흐름",
            "영업활동으로인한현금흐름",
            "영업활동순현금흐름",
            "영업활동으로인한순현금흐름",
        ],
        "exclude": ["이자", "법인세", "자산부채의변동", "유입", "유출"],
    },
    "icf": {
        "ids": [
            "ifrs-full_CashFlowsFromUsedInInvestingActivities",
            "ifrs_CashFlowsFromUsedInInvestingActivities",
        ],
        "names": [
            "투자활동현금흐름",
            "투자활동으로인한현금흐름",
            "투자활동순현금흐름",
            "투자활동으로인한순현금흐름",
        ],
        "exclude": ["유입", "유출"],
    },
    "fcf_fin": {
        "ids": [
            "ifrs-full_CashFlowsFromUsedInFinancingActivities",
            "ifrs_CashFlowsFromUsedInFinancingActivities",
        ],
        "names": [
            "재무활동현금흐름",
            "재무활동으로인한현금흐름",
            "재무활동순현금흐름",
            "재무활동으로인한순현금흐름",
        ],
        "exclude": ["유입", "유출"],
    },
    "ppe_acq": {
        "ids": [
            "ifrs-full_PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities",
            "dart_PurchaseOfPropertyPlantAndEquipment",
        ],
        "names": ["유형자산의취득", "유형자산취득"],
        "exclude": ["처분", "무형"],
    },
    "intang_acq": {
        "ids": [
            "ifrs-full_PurchaseOfIntangibleAssetsClassifiedAsInvestingActivities",
            "dart_PurchaseOfIntangibleAssets",
        ],
        "names": ["무형자산의취득", "무형자산취득"],
        "exclude": ["처분", "유형"],
    },
    "dividends_paid": {
        "ids": [
            "ifrs-full_DividendsPaidClassifiedAsFinancingActivities",
            "ifrs-full_DividendsPaid",
        ],
        "names": ["배당금지급", "배당금의지급", "현금배당금의지급"],
        "exclude": ["수취", "신종자본", "종속기업"],
    },
}


def _match_rule_row(rows: list[dict[str, Any]], metric: str, rule: dict[str, Any]) -> dict[str, Any] | None:
    ids_norm = {x.lower() for x in rule["ids"]}
    names_norm = [norm_label(x) for x in rule["names"]]
    excludes_norm = [norm_label(x) for x in rule["exclude"]]

    for r in rows:
        aid = (r.get("account_id") or "").strip().lower()
        anm = norm_label(r.get("account_nm") or "")
        if aid in ids_norm:
            if any(ex in anm for ex in excludes_norm) and metric not in ("sga", "net_income_ctrl", "equity_ctrl"):
                continue
            return r

    for r in rows:
        aid = (r.get("account_id") or "").strip().lower()
        if metric == "net_income_ctrl" and "comprehensiveincome" in aid:
            continue
        anm = norm_label(r.get("account_nm") or "")
        if anm in names_norm:
            return r

    for target in names_norm:
        for r in rows:
            aid = (r.get("account_id") or "").strip().lower()
            if metric == "net_income_ctrl" and "comprehensiveincome" in aid:
                continue
            anm = norm_label(r.get("account_nm") or "")
            if target and target in anm and not any(ex in anm for ex in excludes_norm):
                return r

    # 표준코드 미사용 지배주주 순이익 특수 매칭
    if metric == "net_income_ctrl":
        for r in rows:
            aid = (r.get("account_id") or "").strip().lower()
            if "comprehensiveincome" in aid:
                continue
            anm = norm_label(r.get("account_nm") or "")
            if "지배" in anm and "비지배" not in anm and "포괄" not in anm and ("순이익" in anm or "순손익" in anm):
                return r
    return None


def extract_is_metrics(rows: list[dict[str, Any]], use_prev: bool = False) -> dict[str, dict[str, int | None]]:
    is_rows = [r for r in rows if r.get("sj_div") in ("IS", "CIS")]
    if not is_rows:
        return {}
    is_rows.sort(key=lambda r: (0 if r.get("sj_div") == "IS" else 1, int(r.get("ord") or 9999)))

    result: dict[str, dict[str, int | None]] = {}
    for metric, rule in IS_METRIC_RULES.items():
        matched = _match_rule_row(is_rows, metric, rule)
        if matched is None:
            result[metric] = {"standalone": None, "cum": None}
            continue
        if use_prev:
            standalone = parse_amount(matched.get("frmtrm_amount"))
            cum = parse_amount(matched.get("frmtrm_add_amount"))
        else:
            standalone = parse_amount(matched.get("thstrm_amount"))
            cum = parse_amount(matched.get("thstrm_add_amount"))
        if cum is None and standalone is not None:
            cum = standalone
        result[metric] = {"standalone": standalone, "cum": cum}
    return result


def extract_bs_metrics(rows: list[dict[str, Any]]) -> dict[str, int | None]:
    bs_rows = [r for r in rows if r.get("sj_div") == "BS"]
    bs_rows.sort(key=lambda r: int(r.get("ord") or 9999))
    out: dict[str, int | None] = {}
    for metric, rule in BS_METRIC_RULES.items():
        matched = _match_rule_row(bs_rows, metric, rule)
        out[metric] = parse_amount(matched.get("thstrm_amount")) if matched else None

    if out.get("liabilities") is None and out.get("assets") is not None and out.get("equity") is not None:
        out["liabilities"] = out["assets"] - out["equity"]
    if out.get("equity_ctrl") is None and out.get("equity") is not None:
        out["equity_ctrl"] = out["equity"]
    return out


def extract_cf_cum_metrics(rows: list[dict[str, Any]]) -> dict[str, int | None]:
    cf_rows = [r for r in rows if r.get("sj_div") == "CF"]
    cf_rows.sort(key=lambda r: int(r.get("ord") or 9999))
    out: dict[str, int | None] = {}
    for metric, rule in CF_METRIC_RULES.items():
        matched = _match_rule_row(cf_rows, metric, rule)
        val = parse_amount(matched.get("thstrm_amount")) if matched else None
        if val is None and matched:
            val = parse_amount(matched.get("thstrm_add_amount"))
        out[metric] = val
    return out


def fetch_single_report(
    api_key: str,
    corp_code: str,
    year: int,
    quarter: int,
    cache_dir: Path,
) -> dict[str, Any]:
    reprt_code = REPRT_CODES[quarter]
    cur_year = dt.date.today().year

    for fs_div in ("CFS", "OFS"):
        cache_file = cache_dir / f"{corp_code}_{year}_{reprt_code}_{fs_div}.json"
        legacy_file = cache_dir / f"{corp_code}_{year}_{reprt_code}.json" if fs_div == "CFS" else None
        is_settled_past = (year < cur_year - 1) or (year == cur_year - 1 and quarter in (1, 2, 3))
        if is_settled_past:
            for cf in (cache_file, legacy_file):
                if cf and cf.exists():
                    try:
                        cached = json.loads(cf.read_text(encoding="utf-8"))
                        if cached.get("status") == "000" and cached.get("list"):
                            cached["_fs_div"] = fs_div
                            return cached
                    except Exception:
                        pass

        data = dart_get_json(
            "fnlttSinglAcntAll.json",
            api_key,
            {
                "corp_code": corp_code,
                "bsns_year": str(year),
                "reprt_code": reprt_code,
                "fs_div": fs_div,
            },
        )
        if data.get("status") == "000" and data.get("list"):
            data["_fs_div"] = fs_div
            cache_dir.mkdir(parents=True, exist_ok=True)
            cache_file.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            return data

    return {"status": "013", "message": "조회된 데이터가 없습니다."}


def fetch_company_profile(api_key: str, corp_code: str, cache_dir: Path) -> dict[str, Any]:
    cache_file = cache_dir / f"{corp_code}_company.json"
    if cache_file.exists():
        try:
            if time.time() - cache_file.stat().st_mtime < 86400 * 14:
                return json.loads(cache_file.read_text(encoding="utf-8"))
        except Exception:
            pass
    if not api_key:
        return {}
    try:
        res = dart_get_json("company.json", api_key, {"corp_code": corp_code})
        if res.get("status") != "000":
            return {}
        cls_map = {"Y": "KOSPI", "K": "KOSDAQ", "N": "KONEX", "E": "기타"}
        ind_code = str(res.get("induty_code") or "").strip()
        sector_guess = INDUTY_NAMES_PREFIX.get(ind_code[:2], "")
        est = str(res.get("est_dt") or "").strip()
        est_fmt = f"{est[:4]}.{est[4:6]}.{est[6:8]}" if len(est) == 8 else est
        hm = str(res.get("hm_url") or "").strip()
        if hm and not hm.startswith("http"):
            hm = f"https://{hm}"
        ir = str(res.get("ir_url") or "").strip()
        if ir and not ir.startswith("http"):
            ir = f"https://{ir}"
        profile = {
            "corp_name": (res.get("corp_name") or "").strip(),
            "corp_name_eng": (res.get("corp_name_eng") or "").strip(),
            "stock_name": (res.get("stock_name") or "").strip(),
            "ceo_nm": (res.get("ceo_nm") or "").strip(),
            "market": cls_map.get(res.get("corp_cls", ""), ""),
            "jurir_no": (res.get("jurir_no") or "").strip(),
            "bizr_no": (res.get("bizr_no") or "").strip(),
            "adres": (res.get("adres") or "").strip(),
            "hm_url": hm,
            "ir_url": ir,
            "phn_no": (res.get("phn_no") or "").strip(),
            "fax_no": (res.get("fax_no") or "").strip(),
            "induty_code": ind_code,
            "sector_name": sector_guess,
            "est_dt": est_fmt,
            "acc_mt": f"{res.get('acc_mt')}월" if res.get("acc_mt") else "",
        }
        cache_dir.mkdir(parents=True, exist_ok=True)
        cache_file.write_text(json.dumps(profile, ensure_ascii=False), encoding="utf-8")
        return profile
    except Exception:
        return {}


def fetch_share_counts(
    api_key: str,
    corp_code: str,
    candidates: list[tuple[int, int]],
    cache_dir: Path,
) -> dict[str, Any]:
    """가장 최근 보고서 기준 발행주식총수·자기주식수·유통주식수를 조회합니다."""
    if not api_key:
        return {}
    for year, quarter in reversed(candidates[-4:]):
        rc = REPRT_CODES[quarter]
        cache_file = cache_dir / f"{corp_code}_{year}_{rc}_shares.json"
        data = None
        if cache_file.exists():
            try:
                data = json.loads(cache_file.read_text(encoding="utf-8"))
            except Exception:
                data = None
        if not data:
            try:
                res = dart_get_json(
                    "stockTotqySttus.json",
                    api_key,
                    {"corp_code": corp_code, "bsns_year": str(year), "reprt_code": rc},
                )
                if res.get("status") == "000" and res.get("list"):
                    data = res
                    cache_dir.mkdir(parents=True, exist_ok=True)
                    cache_file.write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
            except Exception:
                continue
        if not data or not data.get("list"):
            continue

        target_row = None
        for se_pref in ("보통주", "합계"):
            for r in data["list"]:
                if (r.get("se") or "").strip() == se_pref:
                    target_row = r
                    break
            if target_row:
                break
        if not target_row:
            continue
        issued = parse_amount(target_row.get("istc_totqy")) or 0
        treasury = parse_amount(target_row.get("tesstk_co")) or 0
        floating = parse_amount(target_row.get("distb_stock_co")) or max(0, issued - treasury)
        if issued > 0:
            return {
                "period": f"{year}Q{quarter}",
                "issued_shares": issued,
                "treasury_shares": treasury,
                "floating_shares": floating if floating > 0 else issued,
                "treasury_ratio": round(treasury / issued * 100.0, 2),
            }
    return {}


def fetch_dividends_history(
    api_key: str,
    corp_code: str,
    candidates: list[tuple[int, int]],
    cache_dir: Path,
) -> list[dict[str, Any]]:
    """OpenDART alotMatter.json(배당에 관한 사항)에서 최근 6개 사업연도의 공식 연간 배당 이력을 수집합니다."""
    if not api_key or not candidates:
        return []
    annual_years = sorted({y for y, q in candidates if q == 4})
    if not annual_years:
        max_y = max(y for y, _ in candidates)
        annual_years = [max_y - 1]
    latest_ann = annual_years[-1]
    query_years = [latest_ann]
    if latest_ann - 3 >= annual_years[0] - 2:
        query_years.append(latest_ann - 3)

    by_year: dict[int, dict[str, Any]] = {}

    def _slot_val(row: dict[str, Any], slot: str, is_float: bool = False) -> float | int | None:
        raw = str(row.get(slot) or "").strip()
        if not raw or raw in ("-", "—", "N/A"):
            return None
        return parse_float_num(raw) if is_float else parse_amount(raw)

    # 오래된 사업보고서 -> 최신 사업보고서 순으로 병합해 최신 정정 수치가 우선되도록 함
    for bsns_y in sorted(set(query_years)):
        cache_file = cache_dir / f"{corp_code}_{bsns_y}_11011_alot.json"
        data = None
        if cache_file.exists():
            try:
                data = json.loads(cache_file.read_text(encoding="utf-8"))
            except Exception:
                data = None
        if not data:
            try:
                res = dart_get_json(
                    "alotMatter.json",
                    api_key,
                    {"corp_code": corp_code, "bsns_year": str(bsns_y), "reprt_code": "11011"},
                )
                if res.get("status") == "000" and res.get("list"):
                    data = res
                    cache_dir.mkdir(parents=True, exist_ok=True)
                    cache_file.write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
            except Exception:
                continue
        if not data or not data.get("list"):
            continue

        slots = (("lwfr", bsns_y - 2), ("frmtrm", bsns_y - 1), ("thstrm", bsns_y))
        for r in data["list"]:
            se = (r.get("se") or "").strip()
            se_n = se.replace(" ", "")
            sk = (r.get("stock_knd") or "").strip()

            if "현금배당금총액" in se_n:
                mult = 1_000_000 if "백만원" in se_n else 1_000 if "천원" in se_n else 100_000_000 if "억원" in se_n else 1
                for slot, yr in slots:
                    v = _slot_val(r, slot, is_float=False)
                    if v is not None:
                        rec = by_year.setdefault(yr, {"year": yr, "period": str(yr)})
                        rec["cash_dividend_total"] = int(v) * mult
            elif "주당현금배당금" in se_n:
                is_common = "보통주" in sk or (sk in ("", "-") and "우선주" not in sk)
                is_pref = "우선주" in sk
                for slot, yr in slots:
                    v = _slot_val(r, slot, is_float=False)
                    if v is None:
                        continue
                    rec = by_year.setdefault(yr, {"year": yr, "period": str(yr)})
                    if is_common:
                        if "보통주" in sk or rec.get("dps") is None:
                            rec["dps"] = int(v)
                    elif is_pref:
                        rec["dps_pref"] = int(v)
            elif "현금배당수익률" in se_n:
                is_common = "보통주" in sk or (sk in ("", "-") and "우선주" not in sk)
                if not is_common:
                    continue
                for slot, yr in slots:
                    v = _slot_val(r, slot, is_float=True)
                    if v is not None:
                        rec = by_year.setdefault(yr, {"year": yr, "period": str(yr)})
                        if "보통주" in sk or rec.get("div_yield") is None:
                            rec["div_yield"] = round(float(v), 2)
            elif "현금배당성향" in se_n:
                is_cfs = "연결" in se_n
                for slot, yr in slots:
                    v = _slot_val(r, slot, is_float=True)
                    if v is not None:
                        rec = by_year.setdefault(yr, {"year": yr, "period": str(yr)})
                        if is_cfs or rec.get("payout_ratio") is None:
                            rec["payout_ratio"] = round(float(v), 2)

    out: list[dict[str, Any]] = []
    for yr in sorted(by_year.keys()):
        rec = by_year[yr]
        if any(rec.get(k) is not None for k in ("cash_dividend_total", "dps", "div_yield", "payout_ratio")):
            out.append(
                {
                    "year": yr,
                    "period": str(yr),
                    "cash_dividend_total": rec.get("cash_dividend_total"),
                    "dps": rec.get("dps"),
                    "dps_pref": rec.get("dps_pref"),
                    "div_yield": rec.get("div_yield"),
                    "payout_ratio": rec.get("payout_ratio"),
                }
            )
    return out[-6:]


def classify_disclosure(title: str) -> str:
    t = title.replace(" ", "")
    if any(k in t for k in ("사업보고서", "반기보고서", "분기보고서", "잠정실적", "매출액또는손익구조")):
        return "실적·정기"
    if any(k in t for k in ("특정증권등소유상황", "대량보유상황", "최대주주변동", "주식등의대량보유")):
        return "지분·내부자"
    if any(k in t for k in ("단일판매", "공급계약", "수주", "신규시설투자", "타법인주식")):
        return "수주·투자"
    if any(k in t for k in ("배당", "자기주식", "무상증자", "유상증자", "소각", "주주총회")):
        return "주주환원·자본"
    return "기타공시"


def fetch_recent_disclosures(
    api_key: str,
    corp_code: str,
    years: int = 3,
    max_items: int = 30,
) -> tuple[list[dict[str, Any]], dict[str, str]]:
    """최근 공시 목록과 잠정실적 공시일 매핑을 동시에 수집합니다."""
    if not api_key:
        return [], {}
    end_d = dt.date.today()
    bgn_de = (end_d - dt.timedelta(days=365 * years)).strftime("%Y%m%d")
    end_de = end_d.strftime("%Y%m%d")

    disclosures: list[dict[str, Any]] = []
    earnings_found: dict[str, list[str]] = {}

    for page_no in range(1, 5):
        try:
            res = dart_get_json(
                "list.json",
                api_key,
                {
                    "corp_code": corp_code,
                    "bgn_de": bgn_de,
                    "end_de": end_de,
                    "page_no": str(page_no),
                    "page_count": "100",
                },
            )
        except Exception:
            break
        if res.get("status") != "000":
            break
        items = res.get("list") or []
        for it in items:
            raw_nm = re.sub(r"\s+", " ", (it.get("report_nm") or "").strip())
            rcept_dt = (it.get("rcept_dt") or "").strip()
            rcept_no = (it.get("rcept_no") or "").strip()
            if len(rcept_dt) != 8 or not rcept_no:
                continue
            iso_dt = f"{rcept_dt[:4]}-{rcept_dt[4:6]}-{rcept_dt[6:8]}"

            if len(disclosures) < max_items:
                disclosures.append(
                    {
                        "title": raw_nm,
                        "date": iso_dt,
                        "flr_nm": (it.get("flr_nm") or "").strip(),
                        "rcept_no": rcept_no,
                        "category": classify_disclosure(raw_nm),
                        "rm": (it.get("rm") or "").strip(),
                        "url": f"https://dart.fss.or.kr/dsaf001/main.do?rcpNo={rcept_no}",
                    }
                )

            nm_compact = raw_nm.replace(" ", "")
            if "잠정실적" in nm_compact or ("연결재무제표" in nm_compact and "잠정" in nm_compact):
                d = dt.datetime.strptime(rcept_dt, "%Y%m%d").date()
                if d.month in (1, 2):
                    q_key = f"{d.year - 1}Q4"
                elif d.month in (4, 5):
                    q_key = f"{d.year}Q1"
                elif d.month in (7, 8):
                    q_key = f"{d.year}Q2"
                elif d.month in (10, 11):
                    q_key = f"{d.year}Q3"
                else:
                    q_key = ""
                if q_key:
                    earnings_found.setdefault(q_key, []).append(iso_dt)

        total_page = int(res.get("total_page") or 1)
        if page_no >= total_page:
            break

    earnings_dates = {k: min(v) for k, v in earnings_found.items()}
    return disclosures, earnings_dates


def fetch_naver_weekly_prices(stock_code: str, years: int = 5) -> list[dict[str, Any]]:
    end_d = dt.date.today()
    start_d = end_d - dt.timedelta(days=365 * years + 45)
    url = "https://api.finance.naver.com/siseJson.naver"
    params = {
        "symbol": stock_code,
        "requestType": "1",
        "startTime": start_d.strftime("%Y%m%d"),
        "endTime": end_d.strftime("%Y%m%d"),
        "timeframe": "week",
    }
    raw = http_get(url, params, timeout=20).decode("utf-8", errors="replace")
    prices: list[dict[str, Any]] = []
    for m in re.finditer(
        r'\[\s*["\'](\d{8})["\']\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)',
        raw,
    ):
        d_str, o_str, h_str, l_str, c_str, v_str = m.groups()
        iso = f"{d_str[:4]}-{d_str[4:6]}-{d_str[6:8]}"
        prices.append(
            {
                "date": iso,
                "open": int(o_str),
                "high": int(h_str),
                "low": int(l_str),
                "close": int(c_str),
                "volume": int(v_str),
            }
        )
    return prices


def fetch_naver_stock_market(stock_code: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    market: dict[str, Any] = {}
    researches: list[dict[str, Any]] = []
    try:
        basic = json.loads(
            http_get(f"https://m.stock.naver.com/api/stock/{stock_code}/basic", timeout=10).decode("utf-8")
        )
        exch = basic.get("stockExchangeType") or {}
        market["close"] = parse_amount(basic.get("closePrice"))
        market["change"] = parse_amount(basic.get("compareToPreviousClosePrice"))
        market["change_pct"] = parse_float_num(basic.get("fluctuationsRatio"))
        market["market_name"] = exch.get("name") or exch.get("nameKor") or ""
        market["logo_url"] = basic.get("itemLogoPngUrl") or basic.get("itemLogoUrl") or ""
    except Exception:
        pass

    try:
        integ = json.loads(
            http_get(f"https://m.stock.naver.com/api/stock/{stock_code}/integration", timeout=10).decode("utf-8")
        )
        info_map = {x.get("code"): x.get("value") for x in (integ.get("totalInfos") or []) if x.get("code")}
        mcap_str = str(info_map.get("marketValue") or "").strip()
        market["market_cap_str"] = mcap_str
        market["market_cap"] = parse_korean_market_cap(mcap_str)
        market["per"] = parse_float_num(info_map.get("per"))
        market["eps"] = parse_amount(str(info_map.get("eps") or "").replace("원", ""))
        market["f_per"] = parse_float_num(info_map.get("cnsPer"))
        market["f_eps"] = parse_amount(str(info_map.get("cnsEps") or "").replace("원", ""))
        market["pbr"] = parse_float_num(info_map.get("pbr"))
        market["bps"] = parse_amount(str(info_map.get("bps") or "").replace("원", ""))
        market["div_yield"] = parse_float_num(info_map.get("dividendYieldRatio"))
        market["dps"] = parse_amount(str(info_map.get("dividend") or "").replace("원", ""))
        market["foreign_rate"] = parse_float_num(info_map.get("foreignRate"))
        market["high_52w"] = parse_amount(info_map.get("highPriceOf52Weeks"))
        market["low_52w"] = parse_amount(info_map.get("lowPriceOf52Weeks"))

        cns = integ.get("consensusInfo") or {}
        if cns:
            market["target_price"] = parse_amount(cns.get("priceTargetMean"))
            market["recomm_mean"] = parse_float_num(cns.get("recommMean"))
            market["consensus_date"] = cns.get("createDate") or ""

        for r in (integ.get("researches") or [])[:15]:
            rid = r.get("id")
            wdt = str(r.get("wdt") or "")
            iso_wdt = f"{wdt[:4]}-{wdt[4:6]}-{wdt[6:8]}" if len(wdt) == 8 else wdt
            if rid and r.get("tit"):
                researches.append(
                    {
                        "id": rid,
                        "title": (r.get("tit") or "").strip(),
                        "broker": (r.get("bnm") or "").strip(),
                        "date": iso_wdt,
                        "views": parse_amount(r.get("rcnt")) or 0,
                        "url": f"https://m.stock.naver.com/investment/research/company/{rid}",
                    }
                )
    except Exception:
        pass
    return market, researches


def fetch_market_indices() -> list[dict[str, Any]]:
    specs = [
        ("KOSPI", "코스피", "https://m.stock.naver.com/api/index/KOSPI/basic"),
        ("KOSDAQ", "코스닥", "https://m.stock.naver.com/api/index/KOSDAQ/basic"),
        ("SPX", "S&P 500", "https://api.stock.naver.com/index/.INX/basic"),
        ("IXIC", "나스닥 종합", "https://api.stock.naver.com/index/.IXIC/basic"),
        ("DJI", "다우존스", "https://api.stock.naver.com/index/.DJI/basic"),
    ]
    results: list[dict[str, Any]] = []
    for code, label, url in specs:
        try:
            raw = json.loads(http_get(url, timeout=8).decode("utf-8"))
            results.append(
                {
                    "code": code,
                    "name": label,
                    "value": str(raw.get("closePrice") or "—"),
                    "change": str(raw.get("compareToPreviousClosePrice") or "0"),
                    "change_pct": parse_float_num(raw.get("fluctuationsRatio")) or 0.0,
                }
            )
        except Exception:
            continue
    return results


def reconcile_row(row: dict[str, Any]) -> str:
    rev = row.get("revenue")
    cogs = row.get("cogs")
    sga = row.get("sga")
    opex = row.get("op_expenses")
    op = row.get("operating_profit")
    if rev is None or op is None:
        return "매출 또는 영업이익 공시 누락"
    if cogs is not None and sga is not None:
        diff = op - (rev - cogs - sga)
        if abs(diff) <= max(1_000_000, abs(op) * 0.002):
            return ""
        return f"기타 영업손익/반올림 차이 {diff/1e8:+,.1f}억원"
    if opex is not None:
        diff = op - (rev - opex)
        if abs(diff) <= max(1_000_000, abs(op) * 0.002):
            return ""
        return f"영업비용 합산 차이 {diff/1e8:+,.1f}억원"
    return "매출원가·판관비 미분리 공시"


def collect_company(
    api_key: str,
    company: dict[str, Any],
    cache_dir: Path,
    today: dt.date | None = None,
) -> dict[str, Any]:
    today = today or dt.date.today()
    name = company["name"]
    stock_code = company["stock_code"]
    corp_code = company["corp_code"]

    # 최근 5년(20분기) + TTM/YoY 기준용 앞선 1년(4분기) = 최대 6개년 조회
    start_year = today.year - 6
    end_year = today.year

    raw_reports: dict[tuple[int, int], dict[str, Any]] = {}
    targets: list[tuple[int, int]] = []
    for y in range(start_year, end_year + 1):
        for q in (1, 2, 3, 4):
            if y == today.year:
                if q == 1 and today.month < 5:
                    continue
                if q == 2 and today.month < 8:
                    continue
                if q == 3 and today.month < 11:
                    continue
                if q == 4:
                    continue
            targets.append((y, q))

    def _fetch_one(yq: tuple[int, int]) -> tuple[tuple[int, int], dict[str, Any] | None]:
        y, q = yq
        try:
            res = fetch_single_report(api_key, corp_code, y, q, cache_dir)
            if res.get("status") == "000" and res.get("list"):
                return yq, res
        except Exception:
            pass
        return yq, None

    with ThreadPoolExecutor(max_workers=5) as pool:
        futs = [pool.submit(_fetch_one, yq) for yq in targets]
        for fut in as_completed(futs):
            yq, res = fut.result()
            if res is not None:
                raw_reports[yq] = res

    cur_data: dict[tuple[int, int], dict[str, dict[str, int | None]]] = {}
    bs_data: dict[tuple[int, int], dict[str, int | None]] = {}
    cf_cum_data: dict[tuple[int, int], dict[str, int | None]] = {}
    rcept_map: dict[tuple[int, int], str] = {}
    fs_div_map: dict[tuple[int, int], str] = {}

    for (y, q), res in raw_reports.items():
        rows = res.get("list") or []
        cur_data[(y, q)] = extract_is_metrics(rows, use_prev=False)
        bs_data[(y, q)] = extract_bs_metrics(rows)
        cf_cum_data[(y, q)] = extract_cf_cum_metrics(rows)
        rcept_map[(y, q)] = str(rows[0].get("rcept_no") or "")
        fs_div_map[(y, q)] = str(res.get("_fs_div") or "CFS")

    # 소급 수정 반영 (손익계산서)
    for (y, q), res in sorted(raw_reports.items()):
        prev_key = (y - 1, q)
        if prev_key not in cur_data:
            continue
        if fs_div_map.get(prev_key) != fs_div_map.get((y, q)):
            continue
        prev_metrics = extract_is_metrics(res.get("list") or [], use_prev=True)
        for mk, mv in prev_metrics.items():
            if mv.get("standalone") is not None:
                cur_data[prev_key].setdefault(mk, {"standalone": None, "cum": None})
                cur_data[prev_key][mk]["standalone"] = mv["standalone"]
            if mv.get("cum") is not None:
                cur_data[prev_key].setdefault(mk, {"standalone": None, "cum": None})
                cur_data[prev_key][mk]["cum"] = mv["cum"]

    # 시세·주봉·기업개요·공시 병렬 수집
    with ThreadPoolExecutor(max_workers=4) as pool:
        f_prices = pool.submit(fetch_naver_weekly_prices, stock_code, 5)
        f_market = pool.submit(fetch_naver_stock_market, stock_code)
        f_profile = pool.submit(fetch_company_profile, api_key, corp_code, cache_dir)
        f_disc = pool.submit(fetch_recent_disclosures, api_key, corp_code, 3, 30)

        try:
            prices = f_prices.result()
        except Exception as e:
            print(f"[주가 오류] {name} ({stock_code}): {e}", file=sys.stderr, flush=True)
            prices = []
        try:
            market, researches = f_market.result()
        except Exception:
            market, researches = {}, []
        try:
            profile = f_profile.result()
        except Exception:
            profile = {}
        try:
            disclosures, earnings_dates = f_disc.result()
        except Exception:
            disclosures, earnings_dates = [], {}

    available_periods = sorted(cur_data.keys())
    shares_info = fetch_share_counts(api_key, corp_code, available_periods, cache_dir) if available_periods else {}
    dividends_history = (
        fetch_dividends_history(api_key, corp_code, available_periods, cache_dir) if available_periods else []
    )

    # 네이버 시세에서 배당이 누락된 경우 최신 사업연도 OpenDART 공식 배당 정보로 보완
    latest_ann_y = max((y for y, q in available_periods if q == 4), default=0)
    if dividends_history:
        latest_div = dividends_history[-1]
        if latest_div.get("year", 0) >= latest_ann_y:
            if market.get("dps") is None and latest_div.get("dps") is not None and latest_div["dps"] > 0:
                market["dps"] = latest_div["dps"]
            if market.get("div_yield") is None:
                if market.get("dps") and market.get("close") and market["close"] > 0:
                    market["div_yield"] = round(market["dps"] / market["close"] * 100.0, 2)
                elif latest_div.get("div_yield") is not None:
                    market["div_yield"] = latest_div["div_yield"]

    # 시가총액/현재가 기반 주식수 폴백 보완
    if not shares_info.get("issued_shares") and market.get("market_cap") and market.get("close"):
        est_sh = int(round(market["market_cap"] / market["close"]))
        if est_sh > 0:
            shares_info = {
                "period": "",
                "issued_shares": est_sh,
                "treasury_shares": 0,
                "floating_shares": est_sh,
                "treasury_ratio": 0.0,
            }

    if not company.get("sector") and profile.get("sector_name"):
        company = dict(company)
        company["sector"] = profile["sector_name"]

    if not available_periods:
        return {
            "company": company,
            "profile": profile,
            "market": market,
            "shares": shares_info,
            "dividends": dividends_history,
            "disclosures": disclosures,
            "researches": researches,
            "quarters": [],
            "quarters_20": [],
            "quarters_12": [],
            "earnings_dates": earnings_dates,
            "prices": prices,
            "updated_at": dt.datetime.now().isoformat(timespec="seconds"),
        }

    is_keys = [
        "revenue",
        "cogs",
        "sga",
        "op_expenses",
        "operating_profit",
        "ebt",
        "net_income",
        "net_income_ctrl",
    ]
    quarters_out: list[dict[str, Any]] = []

    def _standalone_cf(y: int, q: int, cf_key: str, is_outflow_abs: bool = False) -> int | None:
        cur_v = (cf_cum_data.get((y, q)) or {}).get(cf_key)
        if cur_v is None:
            return None
        if is_outflow_abs:
            cur_v = abs(cur_v)
        if q == 1:
            return cur_v
        prev_cf = cf_cum_data.get((y, q - 1))
        prev_v = (prev_cf or {}).get(cf_key)
        if prev_v is None:
            # 직전 분기 현금흐름표가 존재하지만 해당 유출 항목(예: 1분기 배당금 지급 없음)이 미기재된 경우 0으로 처리
            if is_outflow_abs and prev_cf and any(v is not None for v in prev_cf.values()):
                prev_v = 0
            else:
                return None
        if is_outflow_abs:
            prev_v = abs(prev_v)
            # 일부 기업이 분기 CF에 이미 3개월 단독값을 기재해 누적 감소처럼 보이는 경우 방어
            if cur_v < prev_v * 0.85 and q in (2, 3):
                return cur_v
            return max(0, cur_v - prev_v)
        return cur_v - prev_v

    for (y, q) in available_periods:
        d = cur_data[(y, q)]
        bs = bs_data.get((y, q)) or {}
        row: dict[str, Any] = {
            "company": name,
            "stock_code": stock_code,
            "corp_code": corp_code,
            "year": y,
            "quarter": q,
            "period": f"{y}Q{q}",
            "rcept_no": rcept_map.get((y, q), ""),
            "fs_div": fs_div_map.get((y, q), "CFS"),
            "is_derived_q4": q == 4,
            "uses_op_expenses": False,
        }
        missing_fields: list[str] = []

        for mk in is_keys:
            val: int | None = None
            if q == 1:
                val = (d.get(mk) or {}).get("standalone")
                if val is None:
                    val = (d.get(mk) or {}).get("cum")
            elif q in (2, 3):
                val = (d.get(mk) or {}).get("standalone")
                prev_cum = (cur_data.get((y, q - 1), {}).get(mk) or {}).get("cum")
                cur_cum = (d.get(mk) or {}).get("cum")
                if val is None and cur_cum is not None and prev_cum is not None:
                    val = cur_cum - prev_cum
                if mk == "revenue" and val is not None and cur_cum is not None and val == cur_cum and prev_cum:
                    val = cur_cum - prev_cum
            elif q == 4:
                annual_val = (d.get(mk) or {}).get("cum")
                if annual_val is None:
                    annual_val = (d.get(mk) or {}).get("standalone")
                q3_cum = (cur_data.get((y, 3), {}).get(mk) or {}).get("cum")
                if annual_val is not None and q3_cum is not None:
                    val = annual_val - q3_cum
                else:
                    val = None

            row[mk] = val
            if val is None and mk not in ("op_expenses", "net_income_ctrl"):
                missing_fields.append(mk)

        if row.get("net_income_ctrl") is None and row.get("net_income") is not None:
            row["net_income_ctrl"] = row["net_income"]

        if (row.get("cogs") is None or row.get("sga") is None) and row.get("op_expenses") is not None:
            row["uses_op_expenses"] = True
            missing_fields = [m for m in missing_fields if m not in ("cogs", "sga")]
        elif (
            row.get("cogs") is None
            and row.get("sga") is None
            and row.get("revenue") is not None
            and row.get("operating_profit") is not None
        ):
            row["op_expenses"] = row["revenue"] - row["operating_profit"]
            row["uses_op_expenses"] = True
            missing_fields = [m for m in missing_fields if m not in ("cogs", "sga")]

        # BS 기말 잔액 병합
        for bk in ("assets", "current_assets", "cash", "liabilities", "current_liabilities", "equity", "equity_ctrl"):
            row[bk] = bs.get(bk)

        # CF 3개월 단독 역산 병합
        ocf = _standalone_cf(y, q, "ocf", is_outflow_abs=False)
        icf = _standalone_cf(y, q, "icf", is_outflow_abs=False)
        fcf_fin = _standalone_cf(y, q, "fcf_fin", is_outflow_abs=False)
        ppe = _standalone_cf(y, q, "ppe_acq", is_outflow_abs=True)
        intang = _standalone_cf(y, q, "intang_acq", is_outflow_abs=True)
        div_paid = _standalone_cf(y, q, "dividends_paid", is_outflow_abs=True)

        capex = (ppe or 0) + (intang or 0) if (ppe is not None or intang is not None) else None
        fcf = (ocf - (capex or 0)) if ocf is not None else None

        row["ocf"] = ocf
        row["icf"] = icf
        row["fcf_fin"] = fcf_fin
        row["capex"] = capex
        row["fcf"] = fcf
        row["dividends_paid"] = div_paid

        row["missing_fields"] = ",".join(missing_fields)
        row["reconcile_note"] = reconcile_row(row)
        row["announcement_date"] = earnings_dates.get(row["period"], "")
        quarters_out.append(row)

    return {
        "company": company,
        "profile": profile,
        "market": market,
        "shares": shares_info,
        "dividends": dividends_history,
        "disclosures": disclosures,
        "researches": researches,
        "quarters": quarters_out[-24:],
        "quarters_20": quarters_out[-20:],
        "quarters_12": quarters_out[-12:],
        "earnings_dates": earnings_dates,
        "prices": prices,
        "updated_at": dt.datetime.now().isoformat(timespec="seconds"),
    }


CSV_COLUMNS = [
    "company",
    "stock_code",
    "period",
    "year",
    "quarter",
    "revenue",
    "cogs",
    "sga",
    "op_expenses",
    "operating_profit",
    "ebt",
    "net_income",
    "net_income_ctrl",
    "assets",
    "liabilities",
    "equity",
    "equity_ctrl",
    "ocf",
    "capex",
    "fcf",
    "uses_op_expenses",
    "announcement_date",
    "rcept_no",
    "reconcile_note",
    "missing_fields",
]


def save_csv(path: Path, rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        for r in rows:
            writer.writerow({k: "" if r.get(k) is None else r.get(k) for k in CSV_COLUMNS})


def fetch_all(force_prices_only: bool = False) -> dict[str, Any]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    cfg = load_config()
    api_key = load_env_key("DART_API_KEY")
    cache_dir = DATA_DIR / "raw_dart"

    dashboard_path = DATA_DIR / "dashboard_data.json"
    existing: dict[str, Any] = {}
    if dashboard_path.exists():
        try:
            existing = json.loads(dashboard_path.read_text(encoding="utf-8"))
        except Exception:
            existing = {}

    if not api_key and not force_prices_only:
        raise RuntimeError(
            "DART_API_KEY를 찾지 못했습니다. 이 폴더의 .env 파일에 DART_API_KEY=발급받은키 형식으로 넣어 주세요."
        )

    if not force_prices_only and api_key:
        sample_cc = next((c.get("corp_code") for c in cfg["companies"] if c.get("corp_code")), "00126380")
        if not check_dart_reachable(api_key, sample_cc):
            force_prices_only = True

    needs_corp_map = any(not c.get("corp_code") for c in cfg["companies"])
    corp_map = get_corp_code_map(api_key) if (needs_corp_map and not force_prices_only) else {}
    all_rows_20: list[dict[str, Any]] = []
    companies_payload: dict[str, Any] = {}

    indices = fetch_market_indices()
    if not indices and existing.get("indices"):
        indices = existing["indices"]

    for comp in cfg["companies"]:
        sc = comp["stock_code"]
        if not comp.get("corp_code") and sc in corp_map:
            comp["corp_code"] = corp_map[sc]

        prev_existing = (existing.get("companies") or {}).get(sc, {})

        if force_prices_only:
            print(f"[시세 갱신] {comp['name']} ({sc}) 조회 중...", flush=True)
            try:
                prices = fetch_naver_weekly_prices(sc, years=5)
            except Exception:
                prices = []
            try:
                market, researches = fetch_naver_stock_market(sc)
            except Exception:
                market, researches = {}, []

            prev = dict(prev_existing)
            prev["company"] = comp
            if prices:
                prev["prices"] = prices
            else:
                prev.setdefault("prices", [])
            if market:
                prev["market"] = market
            if researches:
                prev["researches"] = researches
            prev.setdefault("quarters", [])
            prev.setdefault("quarters_20", prev.get("quarters", [])[-20:])
            prev.setdefault("quarters_12", prev.get("quarters", [])[-12:])
            prev.setdefault("earnings_dates", {})
            prev["updated_at"] = dt.datetime.now().isoformat(timespec="seconds")
            companies_payload[sc] = prev
            (DATA_DIR / f"stock_prices_{sc}.json").write_text(
                json.dumps(prev["prices"], ensure_ascii=False, indent=2), encoding="utf-8"
            )
            continue

        print(f"[수집] {comp['name']} ({sc}) 5개년 재무(IS·BS·CF)·공시·시세 조회 중...", flush=True)
        payload = collect_company(api_key, comp, cache_dir)
        if not payload.get("quarters_12") and prev_existing.get("quarters_12"):
            print(f"[보존] {comp['name']} ({sc}) DART 응답 없음 — 기존 실적 유지", file=sys.stderr, flush=True)
            for k in ("quarters", "quarters_20", "quarters_12", "earnings_dates", "profile", "shares", "disclosures"):
                if not payload.get(k) and prev_existing.get(k):
                    payload[k] = prev_existing[k]
        if not payload.get("prices") and prev_existing.get("prices"):
            payload["prices"] = prev_existing["prices"]
        if not payload.get("market") and prev_existing.get("market"):
            payload["market"] = prev_existing["market"]
        if not payload.get("researches") and prev_existing.get("researches"):
            payload["researches"] = prev_existing["researches"]

        companies_payload[sc] = payload
        all_rows_20.extend(payload.get("quarters_20") or payload.get("quarters_12") or [])
        save_csv(DATA_DIR / f"financials_{sc}.csv", payload.get("quarters_20") or [])
        (DATA_DIR / f"stock_prices_{sc}.json").write_text(
            json.dumps(payload["prices"], ensure_ascii=False, indent=2), encoding="utf-8"
        )

    if not force_prices_only:
        save_csv(DATA_DIR / "quarterly_financials.csv", all_rows_20)

    out = {
        "app_name": cfg.get("app_name", "나만의 DART"),
        "brand_label": cfg.get("brand_label", "MY DART"),
        "updated_at": dt.datetime.now().isoformat(timespec="seconds"),
        "has_dart_data": any(bool(v.get("quarters_12")) for v in companies_payload.values()),
        "indices": indices,
        "industry_reports_pool": existing.get("industry_reports_pool") or [],
        "hs_trade_cache": existing.get("hs_trade_cache") or {},
        "companies_order": [c["stock_code"] for c in cfg["companies"]],
        "companies": companies_payload,
    }
    # 기존 기업별 산업 리포트·업종 프로필·수출입 데이터 보존
    for sc, c_obj in companies_payload.items():
        prev_c = (existing.get("companies") or {}).get(sc) or {}
        for keep_k in ("sector_profile", "industry_reports", "trade_data"):
            if not c_obj.get(keep_k) and prev_c.get(keep_k):
                c_obj[keep_k] = prev_c[keep_k]
    dashboard_path.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    return out


if __name__ == "__main__":
    prices_only = "--prices-only" in sys.argv
    try:
        res = fetch_all(force_prices_only=prices_only)
        print(f"완료: {len(res['companies'])}개 기업, 지수 {len(res.get('indices', []))}건 저장 ({DATA_DIR})")
        for sc in res["companies_order"]:
            c_obj = res["companies"][sc]
            q20 = c_obj.get("quarters_20", [])
            pr = c_obj.get("prices", [])
            disc = c_obj.get("disclosures", [])
            mcap = (c_obj.get("market") or {}).get("market_cap_str") or "-"
            print(
                f"  - {c_obj['company']['name']} ({sc}): 분기 {len(q20)}건, 주봉 {len(pr)}건, "
                f"공시 {len(disc)}건, 시총 {mcap}"
            )
    except Exception as e:
        print(f"[오류] {e}", file=sys.stderr)
        sys.exit(1)
