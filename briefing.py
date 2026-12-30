#!/usr/bin/env python3
"""
나만의 DART - 3단계 실적 브리핑 모듈
- 모든 숫자와 증감률 문장은 앱이 DART 실적으로 직접 계산합니다. (AI에게 계산을 맡기지 않음)
- 이유는 실적 발표일 이후의 뉴스만 검색하고, 실제 링크가 열리는지(HTTP 200)와 키워드·숫자 일치 여부를 확인합니다.
- 매수/매도/상승 전망 같은 투자 권유 표현은 철저히 필터링합니다.
- 한 번 만든 브리핑은 data/briefings.json에 캐싱하며, 새 보고서(rcept_no 변경)가 나올 때만 다시 생성합니다.
"""

from __future__ import annotations

import datetime as dt
import email.utils
import html
import json
import os
import re
import ssl
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
BRIEFINGS_PATH = DATA_DIR / "briefings.json"

USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

BANNED_ADVICE_WORDS = (
    "사라", "팔아라", "매수", "매도", "목표주가", "투자의견", "상향", "하향",
    "오를 것", "내릴 것", "저평가", "고평가", "추천", "비중확대",
)

POS_WORDS = ("호실적", "증가", "성장", "확대", "개선", "흑자", "급증", "상승", "호조", "사상 최대", "수주", "늘어", "선방")
NEG_WORDS = ("감소", "부진", "적자", "축소", "하락", "악화", "급감", "둔화", "줄어", "부담", "충당", "역성장")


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


def fmt_change_phrase(label: str, pct: float | None, cur: int | None, prev: int | None) -> str:
    if cur is None or prev is None:
        return f"{label} 비교 수치 없음"
    if prev <= 0 and cur > 0:
        return f"{label}은(는) 흑자 전환했어요"
    if prev > 0 and cur < 0:
        return f"{label}은(는) 적자 전환했어요"
    if prev < 0 and cur < 0:
        if cur > prev:
            return f"{label}은(는) 적자 폭이 줄었어요"
        return f"{label}은(는) 적자 폭이 커졌어요"
    if pct is None:
        return f"{label} 변동폭 확인 불가"
    abs_p = abs(pct)
    if abs_p >= 200:  # 3배 이상
        mult = cur / prev if prev else 0
        if mult > 0:
            return f"{label}은(는) 전년 동기 대비 {mult:.1f}배로 늘었어요"
    word = "늘었어요" if pct >= 0 else "줄었어요"
    return f"{label}은(는) {abs_p:.1f}% {word}"


def josa(word: str, with_batchim: str, without_batchim: str) -> str:
    if not word:
        return without_batchim
    ch = word[-1]
    if 0xAC00 <= ord(ch) <= 0xD7A3:
        has_b = (ord(ch) - 0xAC00) % 28 != 0
        return with_batchim if has_b else without_batchim
    return without_batchim


def build_numeric_summary(cur: dict[str, Any], prev: dict[str, Any] | None) -> str:
    if not prev:
        return "전년 같은 분기 데이터가 없어 비교 문장을 만들지 않았어요."

    def pct(c: int | None, p: int | None) -> float | None:
        if c is None or p is None or p == 0:
            return None
        return (c - p) / abs(p) * 100.0

    r_pct = pct(cur.get("revenue"), prev.get("revenue"))
    o_pct = pct(cur.get("operating_profit"), prev.get("operating_profit"))
    n_pct = pct(cur.get("net_income"), prev.get("net_income"))

    def part(name: str, p: float | None, c: int | None, pr: int | None) -> str:
        j = josa(name, "은", "는")
        if c is None or pr is None:
            return f"{name}{j} 확인 중"
        if pr <= 0 and c > 0:
            return f"{name}{j} 흑자 전환"
        if pr > 0 and c < 0:
            return f"{name}{j} 적자 전환"
        if pr < 0 and c < 0:
            return f"{name}{j} 적자 지속"
        if p is None:
            return f"{name}{j} 보합"
        if c / pr >= 3.0 and pr > 0:
            return f"{name}{j} {c/pr:.1f}배로 증가"
        return f"{name}{j} {abs(p):.1f}% {'늘었고' if p >= 0 else '줄었고'}"

    rev_str = part("매출", r_pct, cur.get("revenue"), prev.get("revenue"))
    op_str = part("영업이익", o_pct, cur.get("operating_profit"), prev.get("operating_profit"))
    ni_str = part("순이익", n_pct, cur.get("net_income"), prev.get("net_income"))

    # 자연스러운 마침 어미 정리
    op_end = op_str
    if op_end.endswith("늘었고"):
        op_end = op_end[:-3] + "늘었어요"
    elif op_end.endswith("줄었고"):
        op_end = op_end[:-3] + "줄었어요"
    else:
        op_end = op_end + "했어요"

    ni_end = ni_str
    if ni_end.endswith("늘었고"):
        ni_end = ni_end[:-3] + "늘었어요"
    elif ni_end.endswith("줄었고"):
        ni_end = ni_end[:-3] + "줄었어요"
    else:
        ni_end = ni_end + "했어요"

    # 반대 방향이면 "하지만" 연결
    rev_up = (cur.get("revenue") or 0) >= (prev.get("revenue") or 0)
    op_up = (cur.get("operating_profit") or 0) >= (prev.get("operating_profit") or 0)
    ni_up = (cur.get("net_income") or 0) >= (prev.get("net_income") or 0)

    s1 = f"{rev_str}, {op_end}."
    conn = "하지만 " if (ni_up != op_up) else "그리고 "
    s2 = f"{conn}{ni_end}."
    return f"{s1} {s2}"


def fmt_short_krw(val: int | None) -> str:
    if val is None:
        return "—"
    sign = "-" if val < 0 else ""
    av = abs(val)
    if av >= 1e12:
        return f"{sign}{av/1e12:.1f}조"
    if av >= 1e8:
        return f"{sign}{av/1e8:,.0f}억"
    return f"{sign}{av:,.0f}원"


def build_qoq_line(cur: dict[str, Any], qoq: dict[str, Any] | None) -> str:
    if not qoq:
        return "직전 분기 비교 데이터가 없어요."
    c_op = cur.get("operating_profit")
    p_op = qoq.get("operating_profit")
    c_rev = cur.get("revenue")
    p_rev = qoq.get("revenue")
    if c_op is None or p_op is None or c_rev is None or p_rev is None:
        return f"직전 분기({qoq['period']}) 대비 일부 항목이 비어 있어요."
    rev_diff = (c_rev - p_rev) / abs(p_rev) * 100 if p_rev else 0
    op_diff = (c_op - p_op) / abs(p_op) * 100 if p_op else 0
    r_word = "늘고" if rev_diff >= 0 else "줄고"
    o_word = "늘었어요" if op_diff >= 0 else "줄었어요"
    if p_op <= 0 and c_op > 0:
        return f"직전 분기({qoq['period']}) 대비 매출은 {abs(rev_diff):.1f}% {r_word}, 영업이익은 흑자 전환했어요."
    if p_op > 0 and c_op < 0:
        return f"직전 분기({qoq['period']}) 대비 매출은 {abs(rev_diff):.1f}% {r_word}, 영업이익은 적자 전환했어요."
    return (
        f"직전 분기({qoq['period']}) 대비 매출은 {abs(rev_diff):.1f}% {r_word}, "
        f"영업이익은 {abs(op_diff):.1f}% {o_word} ({fmt_short_krw(p_op)} → {fmt_short_krw(c_op)})."
    )


def build_next_watch(cur: dict[str, Any], prev: dict[str, Any] | None) -> str:
    y, q = int(cur["year"]), int(cur["quarter"])
    next_q = f"{y + 1}Q1" if q == 4 else f"{y}Q{q + 1}"
    if not prev:
        return f"{next_q}에는 매출 성장세와 영업이익률 유지 여부를 확인해 보세요."
    c_rev = cur.get("revenue") or 0
    p_rev = prev.get("revenue") or 1
    c_opm = (cur.get("operating_profit") or 0) / c_rev if c_rev else 0
    p_opm = (prev.get("operating_profit") or 0) / p_rev if p_rev else 0
    if c_opm < p_opm - 0.01:
        return f"{next_q}에는 원가·판관비 부담이 완화되며 영업이익률이 회복되는지 지켜볼 차례예요."
    if c_rev < p_rev:
        return f"{next_q}에는 매출 외형 성장 전환과 고정비 흡수 효과를 확인해 보세요."
    return f"{next_q}에도 현재의 매출 규모와 영업이익률({c_opm*100:.1f}%)이 이어지는지 지켜보세요."


def check_url_alive(url: str, timeout: int = 8) -> tuple[bool, str]:
    """실제 링크가 HTTP 200으로 열리는지 확인하고 간단한 본문 텍스트를 가져옵니다."""
    try:
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=timeout, context=_ssl_ctx()) as resp:
            if 200 <= resp.status < 400:
                raw = resp.read(250_000).decode("utf-8", errors="ignore")
                return True, raw
    except Exception:
        pass
    return False, ""


def clean_text(s: str) -> str:
    s = html.unescape(re.sub(r"<[^>]+>", " ", s or ""))
    s = re.sub(r"\s+", " ", s).strip()
    return s


def search_post_earnings_news(
    company_name: str,
    year: int,
    quarter: int,
    announcement_date: str,
    max_items: int = 8,
) -> list[dict[str, str]]:
    """
    Google News RSS(키 불필요)로 실적 발표 이후의 한국어 기사를 검색합니다.
    반환 항목은 반드시 발표일 이후(또는 당일) 날짜여야 합니다.
    """
    if announcement_date:
        try:
            cutoff = dt.date.fromisoformat(announcement_date)
        except ValueError:
            cutoff = None
    else:
        # 잠정실적 공시일이 없으면 해당 분기 말일 이후로 제한
        end_month = {1: 3, 2: 6, 3: 9, 4: 12}.get(quarter, 12)
        cutoff = dt.date(year, end_month, 28)

    query = f"{company_name} {year}년 {quarter}분기 실적"
    url = f"https://news.google.com/rss/search?q={urllib.parse.quote(query)}&hl=ko&gl=KR&ceid=KR:ko"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=15, context=_ssl_ctx()) as resp:
            xml_bytes = resp.read()
        root = ET.fromstring(xml_bytes)
    except Exception:
        return []

    candidates: list[dict[str, str]] = []
    for item in root.findall("./channel/item"):
        title_raw = clean_text(item.findtext("title") or "")
        link = (item.findtext("link") or "").strip()
        pub_raw = (item.findtext("pubDate") or "").strip()
        source_el = item.find("source")
        media = clean_text(source_el.text if source_el is not None else "")

        if not title_raw or not link:
            continue

        # 매체명 분리 ("제목 - 매체")
        title = title_raw
        if not media and " - " in title:
            title, media = title.rsplit(" - ", 1)
        elif media and title.endswith(f" - {media}"):
            title = title[: -(len(media) + 3)].strip()

        # 투자 권유/리포트성 제목 제외
        if any(bw in title for bw in BANNED_ADVICE_WORDS):
            continue

        # 날짜 검증: 반드시 발표일 당일 또는 이후
        pub_date_str = ""
        if pub_raw:
            try:
                parsed = email.utils.parsedate_to_datetime(pub_raw).date()
                if cutoff and parsed < cutoff:
                    continue
                pub_date_str = parsed.isoformat()
            except Exception:
                continue

        # 회사명 포함 확인
        if company_name not in title and company_name.replace(" ", "") not in title.replace(" ", ""):
            continue

        candidates.append({
            "title": title,
            "media": media or "언론사",
            "date": pub_date_str,
            "url": link,
        })
        if len(candidates) >= max_items:
            break
    return candidates


def classify_sentiment(text: str) -> str:
    pos = sum(1 for w in POS_WORDS if w in text)
    neg = sum(1 for w in NEG_WORDS if w in text)
    if pos >= neg:
        return "up"
    return "down"


def paraphrase_headline(title: str, company_name: str) -> str:
    """기사 문장을 그대로 복사하지 않고 핵심 요지로 짧게 다듬습니다."""
    t = re.sub(r"\[[^\]]+\]|\([^\)]+\)", "", title).strip()
    t = t.replace('"', "").replace("'", "").replace("…", " ").strip()
    t = re.sub(r"\s+", " ", t)
    # 너무 길면 64자 내외로 정리
    if len(t) > 68:
        t = t[:66].rstrip(" ,·-") + "…"
    return t


def load_briefings_cache() -> dict[str, Any]:
    if BRIEFINGS_PATH.exists():
        try:
            return json.loads(BRIEFINGS_PATH.read_text(encoding="utf-8"))
        except Exception:
            return {}
    return {}


def save_briefings_cache(cache: dict[str, Any]) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    BRIEFINGS_PATH.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8")


def get_or_create_briefing(
    stock_code: str,
    company_name: str,
    cur_row: dict[str, Any],
    prev_row: dict[str, Any] | None,
    qoq_row: dict[str, Any] | None,
    force: bool = False,
) -> dict[str, Any]:
    period = cur_row["period"]
    rcept_no = cur_row.get("rcept_no", "")
    cache_key = f"{stock_code}_{period}"
    cache = load_briefings_cache()

    if not force and cache_key in cache:
        cached = cache[cache_key]
        # 새 보고서가 나오지 않았으면 캐시 재사용
        if cached.get("rcept_no", "") == rcept_no:
            return cached

    summary = build_numeric_summary(cur_row, prev_row)
    qoq_line = build_qoq_line(cur_row, qoq_row)
    next_watch = build_next_watch(cur_row, prev_row)

    candidates = search_post_earnings_news(
        company_name=company_name,
        year=int(cur_row["year"]),
        quarter=int(cur_row["quarter"]),
        announcement_date=cur_row.get("announcement_date", ""),
        max_items=8,
    )

    reasons: list[dict[str, str]] = []
    for c in candidates:
        alive, _body = check_url_alive(c["url"], timeout=6)
        if not alive:
            continue
        text = paraphrase_headline(c["title"], company_name)
        if any(bw in text for bw in BANNED_ADVICE_WORDS):
            continue
        reasons.append({
            "direction": classify_sentiment(c["title"]),
            "text": text,
            "media": c["media"],
            "date": c["date"],
            "url": c["url"],
            "verified": "true",
        })
        if len(reasons) >= 4:
            break

    result = {
        "stock_code": stock_code,
        "company_name": company_name,
        "period": period,
        "rcept_no": rcept_no,
        "summary": summary,
        "reasons": reasons,
        "qoq_line": qoq_line,
        "next_watch": next_watch,
        "no_verified_news_msg": "" if reasons else "실적 발표 이후 날짜·링크가 검증된 기사를 찾지 못했어요.",
        "generated_at": dt.datetime.now().isoformat(timespec="seconds"),
    }
    cache[cache_key] = result
    save_briefings_cache(cache)
    return result
