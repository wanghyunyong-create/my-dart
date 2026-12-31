#!/usr/bin/env python3
"""
나만의 DART - 로컬 대시보드 서버 (외부 패키지 불필요, Python 표준 라이브러리 사용)
- 단일 실행 보장: 이미 켜져 있으면 기존 브라우저 주소만 열어주고 종료합니다.
- 자동 종료: 브라우저 탭이 닫히면 일정 유예 시간(18초) 뒤 서버가 스스로 종료됩니다. (새로고침 시에는 종료되지 않음)
- 자동 갱신: 화면을 열 때 백그라운드에서 새 보고서 유무를 확인해 data/에 저장합니다.
"""

from __future__ import annotations

import datetime as dt
import json
import mimetypes
import os
import signal
import socket
import sys
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
STATIC_DIR = BASE_DIR / "static"
LOCK_FILE = DATA_DIR / "server.lock"
DASHBOARD_FILE = DATA_DIR / "dashboard_data.json"

import briefing as briefing_mod
import fetch_dart
import fetch_industry_trade
import fetch_krx_dart

_krx_mem_cache: dict[str, Any] | None = None
_krx_mem_mtime: float = 0.0
_on_demand_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_ON_DEMAND_TTL_SEC = 1800.0
_live_price_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_LIVE_PRICE_TTL_SEC = 60.0


def _load_krx_cache() -> dict[str, Any] | None:
    global _krx_mem_cache, _krx_mem_mtime
    p = fetch_krx_dart.KRX_CACHE_PATH if fetch_krx_dart.KRX_CACHE_PATH.exists() else fetch_krx_dart.KRX_GZ_PATH
    if not p.exists():
        return None
    mt = p.stat().st_mtime
    if _krx_mem_cache is None or mt != _krx_mem_mtime:
        _krx_mem_cache = fetch_krx_dart.load_krx_cache()
        _krx_mem_mtime = mt
    return _krx_mem_cache

HOST = "127.0.0.1"
_state_lock = threading.Lock()
_last_heartbeat = time.time()
_ever_connected = False
_refresh_in_progress = False
_last_refresh_error = ""
_last_refresh_at = ""
_server_ref: ThreadingHTTPServer | None = None
_active_port = 8765

IDLE_SHUTDOWN_AFTER_CONN_SEC = 18.0
INITIAL_WAIT_FOR_BROWSER_SEC = 45.0


def build_local_url(port: int, path: str = "/") -> str:
    return f"http://{HOST}:{port}{path}"


def find_free_port(preferred: int = 8765) -> int:
    for port in range(preferred, preferred + 30):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind((HOST, port))
                return port
            except OSError:
                continue
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind((HOST, 0))
        return int(s.getsockname()[1])


def is_server_alive(port: int) -> bool:
    try:
        with urllib.request.urlopen(build_local_url(port, "/api/ping"), timeout=1.2) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8", errors="ignore"))
                return data.get("app") == "my-dart"
    except Exception:
        return False
    return False


def check_existing_instance() -> int | None:
    if not LOCK_FILE.exists():
        return None
    try:
        info = json.loads(LOCK_FILE.read_text(encoding="utf-8"))
        port = int(info.get("port", 0))
        if port and is_server_alive(port):
            return port
    except Exception:
        pass
    try:
        LOCK_FILE.unlink(missing_ok=True)
    except OSError:
        pass
    return None


def write_lock(port: int) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    LOCK_FILE.write_text(
        json.dumps(
            {"pid": os.getpid(), "port": port, "started_at": dt.datetime.now().isoformat()},
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )


def remove_lock() -> None:
    try:
        if LOCK_FILE.exists():
            info = json.loads(LOCK_FILE.read_text(encoding="utf-8"))
            if int(info.get("pid", -1)) == os.getpid():
                LOCK_FILE.unlink(missing_ok=True)
    except Exception:
        pass


def load_dashboard_payload() -> dict[str, Any]:
    if DASHBOARD_FILE.exists():
        try:
            payload = json.loads(DASHBOARD_FILE.read_text(encoding="utf-8"))
        except Exception:
            payload = {}
    else:
        cfg = fetch_dart.load_config()
        payload = {
            "app_name": cfg.get("app_name", "나만의 DART"),
            "brand_label": cfg.get("brand_label", "MY DART"),
            "updated_at": "",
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

    payload["briefings_cache"] = briefing_mod.load_briefings_cache()
    payload["has_api_key"] = bool(fetch_dart.load_env_key("DART_API_KEY"))
    with _state_lock:
        payload["refresh_in_progress"] = _refresh_in_progress
        payload["last_refresh_error"] = _last_refresh_error
        payload["last_refresh_at"] = _last_refresh_at
    return payload


def run_background_refresh(force: bool = False) -> None:
    global _refresh_in_progress, _last_refresh_error, _last_refresh_at
    with _state_lock:
        if _refresh_in_progress:
            return
        _refresh_in_progress = True
        _last_refresh_error = ""

    try:
        api_key = fetch_dart.load_env_key("DART_API_KEY")
        if api_key:
            fetch_dart.fetch_all(force_prices_only=False)
        else:
            fetch_dart.fetch_all(force_prices_only=True)
            with _state_lock:
                _last_refresh_error = "DART_API_KEY를 찾지 못했습니다. .env 파일 또는 ~/.zshrc에 키를 설정한 뒤 새로고침해 주세요."
        if DASHBOARD_FILE.exists():
            try:
                dash_cur = json.loads(DASHBOARD_FILE.read_text(encoding="utf-8"))
                fetch_industry_trade.enrich_dashboard(dash_cur, fetch_trade=True)
                DASHBOARD_FILE.write_text(json.dumps(dash_cur, ensure_ascii=False, indent=2), encoding="utf-8")
            except Exception as exc:
                print(f"[산업리포트/수출입 경고] {exc}", file=sys.stderr, flush=True)
        with _state_lock:
            _last_refresh_at = dt.datetime.now().isoformat(timespec="seconds")
    except Exception as e:
        with _state_lock:
            _last_refresh_error = str(e)
    finally:
        with _state_lock:
            _refresh_in_progress = False


def get_quarter_rows(
    stock_code: str, period: str
) -> tuple[str, dict[str, Any] | None, dict[str, Any] | None, dict[str, Any] | None]:
    if not DASHBOARD_FILE.exists():
        return "", None, None, None
    data = json.loads(DASHBOARD_FILE.read_text(encoding="utf-8"))
    comp = (data.get("companies") or {}).get(stock_code)
    if not comp:
        return "", None, None, None
    name = comp["company"]["name"]
    qs = comp.get("quarters") or []
    by_period = {r["period"]: r for r in qs}
    cur = by_period.get(period)
    if not cur:
        return name, None, None, None
    y, q = int(cur["year"]), int(cur["quarter"])
    prev = by_period.get(f"{y - 1}Q{q}")
    qoq_p = f"{y - 1}Q4" if q == 1 else f"{y}Q{q - 1}"
    qoq = by_period.get(qoq_p)
    return name, cur, prev, qoq


class MyDartHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        return

    def _send_json(self, obj: Any, status: int = 200) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _serve_static(self, rel_path: str) -> None:
        if not rel_path or rel_path == "/":
            rel_path = "index.html"
        rel_path = rel_path.lstrip("/")
        target = (STATIC_DIR / rel_path).resolve()
        try:
            target.relative_to(STATIC_DIR.resolve())
        except ValueError:
            self.send_error(HTTPStatus.FORBIDDEN)
            return
        if not target.exists() or not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        ctype, _ = mimetypes.guess_type(str(target))
        if target.suffix == ".js":
            ctype = "application/javascript; charset=utf-8"
        elif target.suffix == ".css":
            ctype = "text/css; charset=utf-8"
        elif target.suffix == ".html":
            ctype = "text/html; charset=utf-8"
        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if path == "/api/ping":
            self._send_json({"app": "my-dart", "ok": True, "port": _active_port})
            return

        if path == "/api/data":
            self._send_json(load_dashboard_payload())
            return

        if path == "/api/status":
            with _state_lock:
                self._send_json({
                    "refresh_in_progress": _refresh_in_progress,
                    "last_refresh_error": _last_refresh_error,
                    "last_refresh_at": _last_refresh_at,
                })
            return

        if path == "/api/briefing":
            code = (qs.get("code") or [""])[0].strip()
            period = (qs.get("period") or [""])[0].strip()
            force = (qs.get("force") or ["0"])[0] == "1"
            if not code or not period:
                self._send_json({"error": "code와 period가 필요합니다."}, status=400)
                return
            name, cur, prev, qoq = get_quarter_rows(code, period)
            if not cur:
                self._send_json({"error": "해당 분기 실적이 없습니다."}, status=404)
                return
            res = briefing_mod.get_or_create_briefing(code, name, cur, prev, qoq, force=force)
            self._send_json(res)
            return

        if path == "/api/config":
            self._send_json(fetch_dart.load_config())
            return

        if path == "/api/krx/index":
            cache = _load_krx_cache()
            if not cache:
                self._send_json({"total_count": 0, "cols": fetch_krx_dart.INDEX_COLS, "rows": []})
                return
            self._send_json({
                "updated_at": cache.get("updated_at", ""),
                "prices_updated_at": cache.get("prices_updated_at", ""),
                "source": cache.get("source", "OpenDART"),
                "total_count": cache.get("total_count", 0),
                "kospi_count": cache.get("kospi_count", 0),
                "kosdaq_count": cache.get("kosdaq_count", 0),
                "cols": cache.get("cols", fetch_krx_dart.INDEX_COLS),
                "rows": cache.get("rows", []),
            })
            return

        if path == "/api/price":
            code = (qs.get("code") or [""])[0].strip()
            if len(code) != 6 or not code.isdigit():
                self._send_json({"error": "6자리 종목코드(code)가 필요합니다."}, status=400)
                return
            with _state_lock:
                cached = _live_price_cache.get(code)
                if cached and (time.time() - cached[0]) < _LIVE_PRICE_TTL_SEC:
                    self._send_json(cached[1])
                    return
            try:
                mkt_info, _ = fetch_dart.fetch_naver_stock_market(code)
                if not mkt_info or not mkt_info.get("close"):
                    self._send_json({"error": "주가 정보를 가져오지 못했습니다."}, status=404)
                    return
                with _state_lock:
                    _live_price_cache[code] = (time.time(), mkt_info)
                self._send_json(mkt_info)
            except Exception as exc:
                self._send_json({"error": f"실시간 시세 조회 오류: {exc}"}, status=502)
            return

        if path == "/api/krx/detail":
            code = (qs.get("code") or [""])[0].strip()
            cache = _load_krx_cache()
            detail = ((cache or {}).get("details") or {}).get(code)
            if not detail:
                self._send_json({"error": "종목 정보를 찾지 못했습니다."}, status=404)
                return
            self._send_json(detail)
            return

        if path == "/api/opendart/company":
            code = (qs.get("code") or [""])[0].strip()
            req_cc = (qs.get("corp_code") or [""])[0].strip()
            req_nm = (qs.get("name") or [""])[0].strip()
            force = (qs.get("force") or [""])[0].lower() in ("1", "true", "yes")
            if not code:
                self._send_json({"error": "6자리 종목코드(code)가 필요합니다."}, status=400)
                return

            if not force:
                with _state_lock:
                    cached = _on_demand_cache.get(code)
                    if cached and (time.time() - cached[0]) < _ON_DEMAND_TTL_SEC:
                        self._send_json(cached[1])
                        return

            api_key = fetch_dart.load_env_key("DART_API_KEY")
            if not api_key:
                self._send_json(
                    {"error": "DART_API_KEY 환경변수가 설정되지 않아 실시간 OpenDART 정밀조회를 실행할 수 없습니다."},
                    status=400,
                )
                return

            cc = req_cc
            nm = req_nm
            if not cc or not nm:
                krx_detail = ((_load_krx_cache() or {}).get("details") or {}).get(code) or {}
                cc = cc or str(krx_detail.get("corp_code") or "")
                nm = nm or str(krx_detail.get("name") or "")
            if not cc or not nm:
                try:
                    for it in fetch_dart.get_corp_list(api_key):
                        if it.get("stock_code") == code:
                            cc = cc or str(it.get("corp_code") or "")
                            nm = nm or str(it.get("name") or "")
                            break
                except Exception:
                    pass
            if not cc:
                try:
                    cc = str(fetch_dart.get_corp_code_map(api_key).get(code) or "")
                except Exception:
                    pass
            if not cc:
                self._send_json(
                    {"error": f"종목코드 {code}의 OpenDART 고유번호를 찾지 못했습니다."},
                    status=404,
                )
                return

            comp_spec = {"name": nm or code, "stock_code": code, "corp_code": cc, "sector": ""}
            try:
                payload = fetch_dart.collect_company(api_key, comp_spec, DATA_DIR / "raw_dart")
                payload["_isOnDemandFull"] = True
                payload["_isKrxLite"] = False
                with _state_lock:
                    _on_demand_cache[code] = (time.time(), payload)
                self._send_json(payload)
            except Exception as exc:
                self._send_json({"error": f"OpenDART 실시간 조회 중 오류: {exc}"}, status=502)
            return

        if path == "/api/search":
            q = (qs.get("q") or [""])[0].strip()
            if not q:
                self._send_json({"items": []})
                return
            api_key = fetch_dart.load_env_key("DART_API_KEY")
            items = fetch_dart.get_corp_list(api_key)
            ql = q.lower()
            matches = []
            for it in items:
                nm = it.get("name", "")
                sc = it.get("stock_code", "")
                if ql in nm.lower() or ql in sc:
                    score = 0 if (nm.lower() == ql or sc == ql) else 1 if (nm.lower().startswith(ql) or sc.startswith(ql)) else 2
                    matches.append((score, len(nm), it))
            matches.sort(key=lambda x: (x[0], x[1]))
            self._send_json({"items": [m[2] for m in matches[:10]]})
            return

        self._serve_static(path)

    def do_POST(self) -> None:
        global _last_heartbeat, _ever_connected
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        length = int(self.headers.get("Content-Length") or 0)
        raw_body = self.rfile.read(length) if length > 0 else b""
        body_json: dict[str, Any] = {}
        if raw_body:
            try:
                body_json = json.loads(raw_body.decode("utf-8", errors="ignore"))
            except Exception:
                body_json = {}

        if path == "/api/heartbeat":
            with _state_lock:
                _last_heartbeat = time.time()
                _ever_connected = True
            self._send_json({"ok": True})
            return

        if path == "/api/bye":
            self._send_json({"ok": True})
            return

        if path == "/api/refresh":
            t = threading.Thread(target=run_background_refresh, kwargs={"force": True}, daemon=True)
            t.start()
            self._send_json({"started": True})
            return

        if path == "/api/companies":
            sc = str(body_json.get("stock_code") or "").strip()
            nm = str(body_json.get("name") or "").strip()
            sector = str(body_json.get("sector") or "").strip()
            api_key = fetch_dart.load_env_key("DART_API_KEY")
            corp_list = fetch_dart.get_corp_list(api_key)
            corp_map = fetch_dart.get_corp_code_map(api_key)

            matched = None
            if sc:
                for it in corp_list:
                    if it.get("stock_code") == sc:
                        matched = it
                        break
                if not matched and sc in corp_map:
                    matched = {"name": nm or sc, "stock_code": sc, "corp_code": corp_map[sc]}
            elif nm:
                for it in corp_list:
                    if it.get("name", "").lower() == nm.lower():
                        matched = it
                        break
                if not matched:
                    for it in corp_list:
                        if nm.lower() in it.get("name", "").lower():
                            matched = it
                            break

            if not matched:
                self._send_json({"error": "상장기업을 찾지 못했습니다. 정확한 회사명이나 6자리 종목코드를 입력해 주세요."}, status=400)
                return

            sc = matched["stock_code"]
            cc = matched["corp_code"]
            nm = nm or matched["name"]

            cfg = fetch_dart.load_config()
            if any(c["stock_code"] == sc for c in cfg["companies"]):
                self._send_json({"error": f"{nm}({sc})는 이미 목록에 있습니다."}, status=409)
                return

            new_comp = {"name": nm, "stock_code": sc, "corp_code": cc, "sector": sector}
            cfg["companies"].append(new_comp)
            fetch_dart.CONFIG_PATH.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")

            try:
                if api_key:
                    c_payload = fetch_dart.collect_company(api_key, new_comp, DATA_DIR / "raw_dart")
                else:
                    prices = fetch_dart.fetch_naver_weekly_prices(sc, years=5)
                    market, researches = fetch_dart.fetch_naver_stock_market(sc)
                    c_payload = {
                        "company": new_comp,
                        "profile": {},
                        "market": market,
                        "shares": {},
                        "disclosures": [],
                        "researches": researches,
                        "quarters": [],
                        "quarters_20": [],
                        "quarters_12": [],
                        "earnings_dates": {},
                        "prices": prices,
                        "updated_at": dt.datetime.now().isoformat(timespec="seconds"),
                    }
                dash = json.loads(DASHBOARD_FILE.read_text(encoding="utf-8")) if DASHBOARD_FILE.exists() else {}
                dash.setdefault("companies", {})[sc] = c_payload
                dash["companies_order"] = [c["stock_code"] for c in cfg["companies"]]
                dash["has_dart_data"] = any(bool(v.get("quarters_12")) for v in dash["companies"].values())
                dash["updated_at"] = dt.datetime.now().isoformat(timespec="seconds")
                try:
                    fetch_industry_trade.enrich_dashboard(dash, fetch_trade=True)
                except Exception as exc:
                    print(f"[추가 수집 산업/무역 경고] {sc}: {exc}", file=sys.stderr, flush=True)
                DASHBOARD_FILE.write_text(json.dumps(dash, ensure_ascii=False, indent=2), encoding="utf-8")
                if c_payload.get("quarters_12"):
                    fetch_dart.save_csv(DATA_DIR / f"financials_{sc}.csv", c_payload["quarters_12"])
                (DATA_DIR / f"stock_prices_{sc}.json").write_text(
                    json.dumps(c_payload.get("prices", []), ensure_ascii=False, indent=2), encoding="utf-8"
                )
                all_rows = []
                for code_k in dash["companies_order"]:
                    all_rows.extend((dash["companies"].get(code_k) or {}).get("quarters_12") or [])
                fetch_dart.save_csv(DATA_DIR / "quarterly_financials.csv", all_rows)
            except Exception as e:
                print(f"[추가 수집 오류] {sc}: {e}", file=sys.stderr, flush=True)

            self._send_json({"ok": True, "stock_code": sc, "name": nm, "data": load_dashboard_payload()})
            return

        if path == "/api/companies/delete":
            sc = str(body_json.get("stock_code") or "").strip()
            if not sc:
                self._send_json({"error": "stock_code가 필요합니다."}, status=400)
                return
            cfg = fetch_dart.load_config()
            cfg["companies"] = [c for c in cfg["companies"] if c["stock_code"] != sc]
            fetch_dart.CONFIG_PATH.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
            if DASHBOARD_FILE.exists():
                dash = json.loads(DASHBOARD_FILE.read_text(encoding="utf-8"))
                dash.get("companies", {}).pop(sc, None)
                dash["companies_order"] = [c["stock_code"] for c in cfg["companies"]]
                dash["has_dart_data"] = any(bool(v.get("quarters_12")) for v in dash["companies"].values())
                dash["updated_at"] = dt.datetime.now().isoformat(timespec="seconds")
                try:
                    fetch_industry_trade.enrich_dashboard(dash, fetch_trade=True)
                except Exception as exc:
                    print(f"[추가 수집 산업/무역 경고] {sc}: {exc}", file=sys.stderr, flush=True)
                DASHBOARD_FILE.write_text(json.dumps(dash, ensure_ascii=False, indent=2), encoding="utf-8")
                all_rows = []
                for code_k in dash["companies_order"]:
                    all_rows.extend((dash["companies"].get(code_k) or {}).get("quarters_12") or [])
                fetch_dart.save_csv(DATA_DIR / "quarterly_financials.csv", all_rows)
            self._send_json({"ok": True, "data": load_dashboard_payload()})
            return

        self._send_json({"error": "not found"}, status=404)


def watchdog_loop() -> None:
    started = time.time()
    while True:
        time.sleep(2.0)
        with _state_lock:
            now = time.time()
            connected = _ever_connected
            idle = now - _last_heartbeat
            refreshing = _refresh_in_progress
        if refreshing:
            continue
        if connected and idle > IDLE_SHUTDOWN_AFTER_CONN_SEC:
            if _server_ref:
                _server_ref.shutdown()
            break
        if not connected and (now - started) > INITIAL_WAIT_FOR_BROWSER_SEC:
            if _server_ref:
                _server_ref.shutdown()
            break


def main() -> None:
    global _server_ref, _active_port, _last_heartbeat
    no_browser = "--no-browser" in sys.argv
    no_autoshutdown = "--no-autoshutdown" in sys.argv

    existing_port = check_existing_instance()
    if existing_port:
        if not no_browser:
            webbrowser.open(build_local_url(existing_port, "/"))
        return

    _active_port = find_free_port(8765)
    url = build_local_url(_active_port, "/")
    write_lock(_active_port)
    _last_heartbeat = time.time()

    server = ThreadingHTTPServer((HOST, _active_port), MyDartHandler)
    _server_ref = server

    def handle_sig(_signum: int, _frame: Any) -> None:
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, handle_sig)
    signal.signal(signal.SIGINT, handle_sig)

    threading.Thread(target=run_background_refresh, kwargs={"force": False}, daemon=True).start()

    if not no_autoshutdown:
        threading.Thread(target=watchdog_loop, daemon=True).start()

    if not no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()

    print(f"나만의 DART 실행 중: {url}")
    try:
        server.serve_forever()
    finally:
        server.server_close()
        remove_lock()


if __name__ == "__main__":
    main()
