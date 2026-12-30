#!/usr/bin/env python3
"""
나만의 DART - 1단계 데이터 수집기 (OpenDART 연결 분기 실적 + 잠정실적 공시일 + 네이버 증권 주간 주가)
- 외부 패키지 없이 Python 표준 라이브러리만으로 동작합니다.
- 인증키(DART_API_KEY)는 이 폴더의 .env, 환경변수, ~/.zshrc 순서로 읽으며 절대 화면/로그에 출력하지 않습니다.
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

# OpenDART 보고서 코드: Q1=11013, Q2(반기)=11012, Q3=11014, 사업보고서(연간)=11011
REPRT_CODES = {
    1: "11013",
    2: "11012",
    3: "11014",
    4: "11011",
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

    # macOS 사용자 쉘 설정에서 안전하게 조회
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


def http_get(url: str, params: dict[str, Any] | None = None, timeout: int = 30) -> bytes:
    if params:
        qs = urllib.parse.urlencode(params)
        sep = "&" if "?" in url else "?"
        url = f"{url}{sep}{qs}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    ctx = _ssl_ctx()
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
        return resp.read()


def dart_get_json(endpoint: str, api_key: str, params: dict[str, Any], timeout: int = 12) -> dict[str, Any]:
    full_params = dict(params)
    full_params["crtfc_key"] = api_key
    raw = http_get(f"{DART_API_BASE}/{endpoint}", full_params, timeout=timeout)
    return json.loads(raw.decode("utf-8", errors="replace"))


def check_dart_reachable(api_key: str, sample_corp_code: str = "00126380") -> bool:
    """OpenDART API가 현재 네트워크에서 응답하는지 빠르게 확인합니다."""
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


def norm_label(s: str) -> str:
    return re.sub(r"[\s\(\)\[\]ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ\.\-_,·:]+", "", (s or "").lower())


METRIC_RULES: dict[str, dict[str, Any]] = {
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
        "exclude": ["지배기업", "비지배", "기타포괄", "총포괄", "계속영업", "중단영업", "주당"],
    },
}


def extract_is_metrics(rows: list[dict[str, Any]], use_prev: bool = False) -> dict[str, dict[str, int | None]]:
    is_rows = [r for r in rows if r.get("sj_div") in ("IS", "CIS")]
    if not is_rows:
        return {}
    is_rows.sort(key=lambda r: (0 if r.get("sj_div") == "IS" else 1, int(r.get("ord") or 9999)))

    result: dict[str, dict[str, int | None]] = {}
    for metric, rule in METRIC_RULES.items():
        ids_norm = {x.lower() for x in rule["ids"]}
        names_norm = [norm_label(x) for x in rule["names"]]
        excludes_norm = [norm_label(x) for x in rule["exclude"]]

        matched = None
        for r in is_rows:
            aid = (r.get("account_id") or "").strip().lower()
            anm = norm_label(r.get("account_nm") or "")
            if aid in ids_norm:
                if any(ex in anm for ex in excludes_norm) and metric not in ("sga",):
                    continue
                matched = r
                break

        if matched is None:
            for r in is_rows:
                anm = norm_label(r.get("account_nm") or "")
                if anm in names_norm:
                    matched = r
                    break

        if matched is None:
            for target in names_norm:
                for r in is_rows:
                    anm = norm_label(r.get("account_nm") or "")
                    if target and target in anm and not any(ex in anm for ex in excludes_norm):
                        matched = r
                        break
                if matched is not None:
                    break

        if matched is None:
            result[metric] = {"standalone": None, "cum": None}
            continue

        if use_prev:
            standalone = parse_amount(matched.get("frmtrm_amount"))
            cum = parse_amount(matched.get("frmtrm_add_amount"))
            if cum is None and standalone is not None:
                cum = standalone
        else:
            standalone = parse_amount(matched.get("thstrm_amount"))
            cum = parse_amount(matched.get("thstrm_add_amount"))
            if cum is None and standalone is not None:
                cum = standalone

        result[metric] = {"standalone": standalone, "cum": cum}
    return result


def fetch_single_report(
    api_key: str,
    corp_code: str,
    year: int,
    quarter: int,
    cache_dir: Path,
) -> dict[str, Any]:
    reprt_code = REPRT_CODES[quarter]
    cur_year = dt.date.today().year

    # 연결(CFS) 우선 조회 -> 없으면 별도/개별(OFS) 자동 대체 (종속회사 없는 코스닥 기업 대응)
    for fs_div in ("CFS", "OFS"):
        cache_file = cache_dir / f"{corp_code}_{year}_{reprt_code}_{fs_div}.json"
        legacy_file = cache_dir / f"{corp_code}_{year}_{reprt_code}.json" if fs_div == "CFS" else None
        if year < cur_year - 1:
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


def fetch_earnings_dates(api_key: str, corp_code: str, bgn_de: str) -> dict[str, str]:
    end_de = dt.date.today().strftime("%Y%m%d")
    found: dict[str, list[str]] = {}
    page_no = 1
    while page_no <= 5:
        try:
            res = dart_get_json(
                "list.json",
                api_key,
                {
                    "corp_code": corp_code,
                    "bgn_de": bgn_de,
                    "end_de": end_de,
                    "pblntf_ty": "I",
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
            nm = (it.get("report_nm") or "").replace(" ", "")
            rcept_dt = (it.get("rcept_dt") or "").strip()
            if len(rcept_dt) != 8:
                continue
            if "잠정실적" in nm or ("연결재무제표" in nm and "잠정" in nm):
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
                    continue
                found.setdefault(q_key, []).append(d.isoformat())
        total_page = int(res.get("total_page") or 1)
        if page_no >= total_page:
            break
        page_no += 1

    return {k: min(v) for k, v in found.items()}


def fetch_naver_weekly_prices(stock_code: str, years: int = 3) -> list[dict[str, Any]]:
    end_d = dt.date.today()
    start_d = end_d - dt.timedelta(days=365 * years + 30)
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
        d_str, _o, _h, _l, c_str, v_str = m.groups()
        iso = f"{d_str[:4]}-{d_str[4:6]}-{d_str[6:8]}"
        prices.append({"date": iso, "close": int(c_str), "volume": int(v_str)})
    return prices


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

    start_year = today.year - 4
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

    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = [pool.submit(_fetch_one, yq) for yq in targets]
        for fut in as_completed(futs):
            yq, res = fut.result()
            if res is not None:
                raw_reports[yq] = res

    cur_data: dict[tuple[int, int], dict[str, dict[str, int | None]]] = {}
    rcept_map: dict[tuple[int, int], str] = {}
    fs_div_map: dict[tuple[int, int], str] = {}
    for (y, q), res in raw_reports.items():
        rows = res.get("list") or []
        cur_data[(y, q)] = extract_is_metrics(rows, use_prev=False)
        rcept_map[(y, q)] = str(rows[0].get("rcept_no") or "")
        fs_div_map[(y, q)] = str(res.get("_fs_div") or "CFS")

    # 소급 수정 반영: 가장 최근 보고서의 전기 비교값으로 덮어쓰기 (동일 fs_div 기준)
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

    # 주가는 실적 유무와 관계없이 항상 수집
    try:
        prices = fetch_naver_weekly_prices(stock_code, years=3)
    except Exception as e:
        print(f"[주가 오류] {name} ({stock_code}): {e}", file=sys.stderr, flush=True)
        prices = []

    metric_keys = ["revenue", "cogs", "sga", "op_expenses", "operating_profit", "ebt", "net_income"]
    quarters_out: list[dict[str, Any]] = []
    available_periods = sorted(cur_data.keys())
    if not available_periods:
        return {
            "company": company,
            "quarters": [],
            "quarters_12": [],
            "earnings_dates": {},
            "prices": prices,
            "updated_at": dt.datetime.now().isoformat(timespec="seconds"),
        }

    for (y, q) in available_periods:
        d = cur_data[(y, q)]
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

        for mk in metric_keys:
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
            if val is None and mk != "op_expenses":
                missing_fields.append(mk)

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

        row["missing_fields"] = ",".join(missing_fields)
        row["reconcile_note"] = reconcile_row(row)
        quarters_out.append(row)

    earnings_dates = fetch_earnings_dates(api_key, corp_code, f"{today.year - 3}0101")
    for row in quarters_out:
        row["announcement_date"] = earnings_dates.get(row["period"], "")

    return {
        "company": company,
        "quarters": quarters_out[-16:],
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
    all_rows_12: list[dict[str, Any]] = []
    companies_payload: dict[str, Any] = {}

    for comp in cfg["companies"]:
        sc = comp["stock_code"]
        if not comp.get("corp_code") and sc in corp_map:
            comp["corp_code"] = corp_map[sc]

        if force_prices_only:
            print(f"[주가 갱신] {comp['name']} ({sc}) 조회 중...", flush=True)
            try:
                prices = fetch_naver_weekly_prices(sc, years=3)
            except Exception:
                prices = []
            prev = (existing.get("companies") or {}).get(sc, {})
            prev["company"] = comp
            if prices:
                prev["prices"] = prices
            else:
                prev.setdefault("prices", [])
            prev.setdefault("quarters", [])
            prev.setdefault("quarters_12", [])
            prev.setdefault("earnings_dates", {})
            prev["updated_at"] = dt.datetime.now().isoformat(timespec="seconds")
            companies_payload[sc] = prev
            (DATA_DIR / f"stock_prices_{sc}.json").write_text(
                json.dumps(prev["prices"], ensure_ascii=False, indent=2), encoding="utf-8"
            )
            continue

        print(f"[수집] {comp['name']} ({sc}) 연결 재무제표·잠정실적·주가 조회 중...", flush=True)
        payload = collect_company(api_key, comp, cache_dir)
        prev_existing = (existing.get("companies") or {}).get(sc, {})
        if not payload.get("quarters_12") and prev_existing.get("quarters_12"):
            print(f"[보존] {comp['name']} ({sc}) DART 응답 없음 — 기존 실적 유지", file=sys.stderr, flush=True)
            payload["quarters"] = prev_existing.get("quarters", [])
            payload["quarters_12"] = prev_existing.get("quarters_12", [])
            payload["earnings_dates"] = prev_existing.get("earnings_dates", {})
        if not payload.get("prices") and prev_existing.get("prices"):
            payload["prices"] = prev_existing.get("prices", [])
        companies_payload[sc] = payload
        all_rows_12.extend(payload["quarters_12"])
        save_csv(DATA_DIR / f"financials_{sc}.csv", payload["quarters_12"])
        (DATA_DIR / f"stock_prices_{sc}.json").write_text(
            json.dumps(payload["prices"], ensure_ascii=False, indent=2), encoding="utf-8"
        )

    if not force_prices_only:
        save_csv(DATA_DIR / "quarterly_financials.csv", all_rows_12)

    out = {
        "app_name": cfg.get("app_name", "나만의 DART"),
        "brand_label": cfg.get("brand_label", "MY DART"),
        "updated_at": dt.datetime.now().isoformat(timespec="seconds"),
        "has_dart_data": any(bool(v.get("quarters_12")) for v in companies_payload.values()),
        "companies_order": [c["stock_code"] for c in cfg["companies"]],
        "companies": companies_payload,
    }
    dashboard_path.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    return out


if __name__ == "__main__":
    prices_only = "--prices-only" in sys.argv
    try:
        res = fetch_all(force_prices_only=prices_only)
        print(f"완료: {len(res['companies'])}개 기업 저장 ({DATA_DIR})")
        for sc in res["companies_order"]:
            q12 = res["companies"][sc].get("quarters_12", [])
            pr = res["companies"][sc].get("prices", [])
            print(f"  - {res['companies'][sc]['company']['name']} ({sc}): 분기 {len(q12)}건, 주가(주봉) {len(pr)}건")
    except Exception as e:
        print(f"[오류] {e}", file=sys.stderr)
        sys.exit(1)
