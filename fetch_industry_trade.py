#!/usr/bin/env python3
"""
나만의 DART - 산업 리포트 & 관세청 수출입동향(전국 + 공장 소재지 시군구별) 수집 모듈
1. 산업 리포트: 네이버 증권 산업분석 리포트 공개 JSON API (최근 ~600건 수집 후 기업별 업종·키워드 매칭)
2. 공장 소재지 자동 파악: OpenDART 사업/분기보고서 원문(document.xml)의 '공장 현황'/'생산설비의 현황' 섹션에서
   국내 제조 공장(연구소·외주 구분 포함)의 시·도 / 시·군·구를 자동 추출
3. 수출입동향: 공공데이터포털 관세청 공식 API 2종 연동
   - 전국 품목×국가: 1220000/nitemtrade/getNitemtradeList
   - 공장 시군구×품목: 1220000/sigunguperprlstperacrs/getSigunguPerPrlstPerAcrs (수출: 제조장소 우편번호 기준)
   - 인증키(DATA_GO_KR_API_KEY)는 .env -> os.environ -> ~/.zshrc 순으로 읽으며 절대 출력하지 않습니다.
"""

from __future__ import annotations

import datetime as dt
import io
import json
import math
import re
import sys
import time
import xml.etree.ElementTree as ET
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

import fetch_dart

NAVER_INDUSTRY_URL = "https://m.stock.naver.com/api/research/industry"
CUSTOMS_NITEM_URL = "https://apis.data.go.kr/1220000/nitemtrade/getNitemtradeList"
CUSTOMS_SIGUNGU_URL = "https://apis.data.go.kr/1220000/sigunguperprlstperacrs/getSigunguPerPrlstPerAcrs"

BASE_DIR = Path(__file__).resolve().parent
RAW_CACHE_DIR = BASE_DIR / "data" / "raw_dart"

# 관세청 행정구역 시·도 코드 (2026 행정구역 체계 반영; 구코드 fallback 포함)
SIDO_NAME_TO_CODE: dict[str, tuple[str, str]] = {
    "서울": ("11", "서울특별시"),
    "부산": ("26", "부산광역시"),
    "대구": ("27", "대구광역시"),
    "인천": ("28", "인천광역시"),
    "광주": ("29", "광주광역시"),
    "대전": ("30", "대전광역시"),
    "울산": ("31", "울산광역시"),
    "세종": ("36", "세종특별자치시"),
    "경기": ("41", "경기도"),
    "강원": ("51", "강원특별자치도"),
    "충북": ("43", "충청북도"),
    "충청북": ("43", "충청북도"),
    "충남": ("44", "충청남도"),
    "충청남": ("44", "충청남도"),
    "전북": ("52", "전북특별자치도"),
    "전라북": ("52", "전북특별자치도"),
    "전남": ("46", "전라남도"),
    "전라남": ("46", "전라남도"),
    "경북": ("47", "경상북도"),
    "경상북": ("47", "경상북도"),
    "경남": ("48", "경상남도"),
    "경상남": ("48", "경상남도"),
    "제주": ("50", "제주특별자치도"),
}

# 구 행정코드 매핑 (2024~2025 과거월 조회 fallback용)
SIDO_LEGACY_CODE: dict[str, str] = {
    "52": "45",  # 전북특별자치도 출범 전
    "51": "42",  # 강원특별자치도 출범 전
}

# 관심기업별 정밀 업종·키워드·HS코드·공장 소재지 매핑
# (factories를 비워두거나 신규 종목이면 OpenDART document.xml에서 자동 탐색)
COMPANY_SECTOR_OVERRIDES: dict[str, dict[str, Any]] = {
    "089790": {
        "industry_label": "반도체·검사장비",
        "categories": ["반도체"],
        "keywords": ["반도체", "검사장비", "후공정", "테스트", "번인", "HBM", "메모리", "소부장", "반도체장비"],
        "hs_codes": [
            {"code": "903082", "label": "반도체 웨이퍼·디바이스 검사기기"},
            {"code": "848640", "label": "반도체·디스플레이 제조·조립장비"},
        ],
        "factories": [
            {"sido_cd": "44", "sgg_match": "천안시", "label": "충남 천안시", "role": "본사 (외주생산 참고)"},
        ],
        "export_profile": {
            "export_share_pct": 22.7,
            "prev_export_share_pct": 26.9,
            "export_type": "domestic_main",
            "export_type_label": "내수 중심 · 부분 직접수출",
            "is_high_export": False,
            "basis": "2026.09 분기보고서 연결 기준 (해외 111억 / 총매출 486억, 2025년 26.9%)",
            "note": "삼성전자·SK하이닉스 등 국내 비중(77%)이 높고 외주생산·장비 검수 시차(설치→검수→매출인식)가 있어 레벨 상관은 낮으며, 방향성 참고용으로 활용합니다.",
        },
        "factory_note": "사업보고서상 자체 생산설비 미보유(외주생산) 기업으로, 본사 소재지인 충남 천안시(외주생산 참고)와 전국 통계를 함께 제공합니다.",
        "trade_note": "관세청 공식 API 연동 (전국 품목×국가 + 시군구×품목). 수출 지역은 제조장소 우편번호 기준 집계입니다.",
    },
    "265560": {
        "industry_label": "자동차부품·전장",
        "categories": ["자동차"],
        "keywords": ["자동차", "부품", "전장", "전기차", "하이브리드", "현대차", "기아", "모비스", "수소차", "타이어"],
        "hs_codes": [
            {"code": "853710", "label": "1,000V 이하 전기제어·배전반 (정션박스·PCDU)", "focus_countries": ["US", "MX", "CN"]},
            {"code": "850440", "label": "정지형 전력변환기·컨버터", "focus_countries": ["US", "MX", "CN"]},
        ],
        "factories": [
            {"sido_cd": "44", "sgg_match": "아산시", "label": "충남 아산시", "role": "아산 본사공장"},
        ],
        "export_profile": {
            "export_share_pct": 61.9,
            "prev_export_share_pct": 79.3,
            "export_type": "direct_high",
            "export_type_label": "고수출 직접제조",
            "is_high_export": True,
            "basis": "2026.09 분기보고서 연결 기준 (수출 539억 / 총매출 871억, 2025년 79.3%)",
            "note": "수출 비중 60~80%의 핵심 수출 기업입니다. 아산 본사공장 직접수출과 해외법인(중국·멕시코) 동반 수요가 전국 HS 8537.10 수출 흐름과 강하게 동행합니다.",
        },
        "factory_note": "DART 사업보고서 '생산설비의 현황' 기준 국내 제조공장은 충남 아산시(둔포면 아산밸리로 132)입니다. 용인 기흥은 기술연구소이므로 제외했습니다. (해외: 중국 심양, 멕시코 몬테레이)",
        "trade_note": "관세청 시군구별 품목별 수출입실적 공식 API(수출: 제조장소 우편번호 기준)와 전국 HS 통계를 함께 제공합니다.",
    },
    "035900": {
        "industry_label": "엔터테인먼트·미디어",
        "categories": ["미디어"],
        "keywords": ["엔터", "음반", "케이팝", "k-pop", "콘서트", "기획사", "jyp", "하이브", "스트레이", "트와이스", "엔터테인먼트"],
        "hs_codes": [
            {"code": "852349", "label": "기록된 광학매체 (CD·음반 등)", "focus_countries": ["JP", "US", "CN"]},
        ],
        "factories": [],
        "export_profile": {
            "export_share_pct": 57.7,
            "prev_export_share_pct": 57.2,
            "export_type": "service_mix",
            "export_type_label": "고수출 (서비스·음반 복합)",
            "is_high_export": True,
            "basis": "2026.09 분기보고서 연결 기준 (수출 3,674억 / 총매출 6,366억, 2025년 57.2%)",
            "note": "해외 매출 비중은 57.7%로 높으나 콘서트·음원 스트리밍·MD 등 비통관/서비스 비중이 커, 실물 CD(HS 8523.49) 통계는 음반 출하 업황 보조지표로 해석해야 합니다.",
        },
        "factory_note": "음반 제조는 외주·유통 구조이며, 스트리밍·콘서트·IP 로열티 등 서비스 수출 비중이 높아 전국 HS 8523.49 통계를 중심으로 표시합니다.",
        "trade_note": "실물 음반(CD 등) 기준 전국 HS 8523.49 통계입니다. 음원 스트리밍·콘서트·IP 로열티 등 서비스 수출은 상품통계에 포함되지 않습니다.",
    },
    "260970": {
        "industry_label": "음식료·식품소재",
        "categories": ["음식료"],
        "keywords": ["음식료", "식품", "라면", "소스", "조미료", "스프", "불닭", "K-푸드", "삼양", "소재"],
        "hs_codes": [
            {"code": "190230", "label": "라면·인스턴트 면류 (간접수출 핵심지표)", "focus_countries": ["US", "CN", "JP", "NL"], "national_only": True},
            {"code": "210390", "label": "소스·혼합조미료·시즈닝", "focus_countries": ["US", "CN", "JP"]},
        ],
        "factories": [
            {"sido_cd": "43", "sgg_match": "청주시", "label": "충북 청주시", "role": "오송 본사·공장"},
        ],
        "export_profile": {
            "export_share_pct": 0.0,
            "indirect_high": True,
            "export_type": "indirect_high",
            "export_type_label": "간접수출 고비중 (국내직판 100%)",
            "is_high_export": True,
            "basis": "2026.09 분기보고서 기준 국내 직판 100% — 핵심 고객사(불닭볶음면 등 K-라면) 수출 연동",
            "note": "직접 수출(청주시 HS 2103.90, 연 $31만)은 미미하나, 국내 고객사에 납품한 스프·소스가 완제품 라면으로 수출되어 전국 라면 수출(HS 1902.30)과 매출 정합성이 매우 높습니다.",
        },
        "default_scope": "national",
        "factory_note": "에스앤디는 오송 본사·공장(충북 청주시)에서 국내 직판 100%로 고객사에 납품하므로 청주시 직접수출은 극소수이며, 고객사 완제품 기준 전국 라면(HS 1902.30)·소스(HS 2103.90) 수출이 실질 선행지표입니다.",
        "trade_note": "라면 스프·액상/분말 조미소재 간접수출 업황 파악을 위해 전국 HS 1902.30(라면·면류)과 HS 2103.90(소스·시즈닝, 전국+청주시)을 함께 제공합니다.",
    },
    "271560": {
        "industry_label": "음식료·제과",
        "categories": ["음식료"],
        "keywords": ["음식료", "제과", "과자", "스낵", "초코파이", "식품", "K-푸드", "오리온", "중국", "베트남"],
        "hs_codes": [
            {"code": "190590", "label": "비스킷·스낵·과자류", "focus_countries": ["US", "JP", "CN", "VN"]},
        ],
        "factories": [
            {"sido_cd": "52", "sgg_match": "익산시", "label": "전북 익산시", "role": "익산2·3공장"},
            {"sido_cd": "43", "sgg_match": "청주시", "label": "충북 청주시", "role": "청주4·5공장"},
            {"sido_cd": "41", "sgg_match": "안산시", "label": "경기 안산시", "role": "안산공장"},
        ],
        "export_profile": {
            "export_share_pct": 65.0,
            "direct_export_share_pct": 7.3,
            "export_type": "overseas_mix",
            "export_type_label": "해외 현지생산 중심 + 국내공장 수출",
            "is_high_export": True,
            "basis": "연결 해외법인(중국·베트남·러시아) 비중 ~65% / 국내 별도 직접수출 7.3%(712억)",
            "note": "국내 3개 공장(청주·익산·안산) 직접수출 비중은 전국 제과의 9.3%를 차지하며, K-스낵 글로벌 수요를 반영한 전국 HS 1905.90과 연결 매출 방향성이 높게 동행합니다.",
        },
        "factory_note": "본사(서울 강남구)가 아닌 DART 분기보고서 '공장 현황' 기준 실제 국내 제조공장 3개 지역(익산2·3공장, 청주4·5공장, 안산공장)으로 분류했습니다. (해외 법인 현지생산분은 국내 수출통계 미포함)",
        "trade_note": "관세청 시군구별 품목별 수출입실적 공식 API로 국내 3개 공장 소재지 합계 및 개별 지역 수출입을 제공합니다.",
    },
    "138040": {
        "industry_label": "금융·보험·지주",
        "categories": ["보험", "증권", "금융", "지주회사"],
        "keywords": ["금융", "보험", "손해보험", "증권", "지주", "밸류업", "자사주", "주주환원", "메리츠"],
        "hs_codes": [],
        "factories": [],
        "export_profile": {
            "export_share_pct": None,
            "export_type": "non_trade",
            "export_type_label": "상품 무역 비대상 (금융·보험)",
            "is_high_export": False,
            "basis": "금융·보험·지주업은 관세청 HS 상품 통관 대상 아님",
            "note": "물리적 상품 수출입 통계 비대상 업종으로, 산업 리포트와 재무·주주환원 지표 중심으로 점검합니다.",
        },
        "trade_note": "금융·보험·지주업은 물리적 상품 무역(HS 코드) 비대상 업종입니다. 관련 산업 리포트를 중심으로 제공합니다.",
    },
    "039490": {
        "industry_label": "증권·금융",
        "categories": ["증권", "금융"],
        "keywords": ["증권", "브로커리지", "거래대금", "IB", "리테일", "밸류업", "금융", "키움", "증시"],
        "hs_codes": [],
        "factories": [],
        "export_profile": {
            "export_share_pct": None,
            "export_type": "non_trade",
            "export_type_label": "상품 무역 비대상 (증권·금융)",
            "is_high_export": False,
            "basis": "증권·금융업은 관세청 HS 상품 통관 대상 아님",
            "note": "물리적 상품 수출입 통계 비대상 업종으로, 브로커리지 거래대금·산업 리포트 중심으로 점검합니다.",
        },
        "trade_note": "증권·금융업은 물리적 상품 무역(HS 코드) 비대상 업종입니다. 관련 산업 리포트를 중심으로 제공합니다.",
    },
}

KSIC_FALLBACK: dict[str, dict[str, Any]] = {
    "10": {"industry_label": "음식료", "categories": ["음식료"], "keywords": ["음식료", "식품", "라면", "K-푸드"], "hs_codes": [{"code": "210390", "label": "소스·조미료"}]},
    "11": {"industry_label": "음료", "categories": ["음식료"], "keywords": ["음식료", "음료", "주류"], "hs_codes": []},
    "20": {"industry_label": "화학·화장품", "categories": ["화장품", "석유화학"], "keywords": ["화장품", "뷰티", "화학", "석유화학"], "hs_codes": [{"code": "330499", "label": "기초·색조 화장품"}]},
    "21": {"industry_label": "제약·바이오", "categories": ["제약", "바이오"], "keywords": ["제약", "바이오", "신약", "헬스케어"], "hs_codes": [{"code": "300490", "label": "완제의약품"}]},
    "26": {"industry_label": "반도체·전자부품", "categories": ["반도체", "전기전자"], "keywords": ["반도체", "전자", "디스플레이", "PCB", "부품"], "hs_codes": [{"code": "854231", "label": "반도체 집적회로"}]},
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


def parse_korean_region(addr: str) -> dict[str, str] | None:
    """'충남 아산시 둔포면' / '충청북도 청주시 흥덕구' 등을 관세청 (sido_cd, sgg_match, label)로 변환."""
    if not addr:
        return None
    s = re.sub(r"\s+", " ", addr).strip()
    m = re.search(
        r"(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충청?북|충청?남|전라?북|전라?남|경상?북|경상?남|제주)"
        r"(?:특별시|광역시|특별자치시|특별자치도|도)?\s+([가-힣]{1,5}(?:시|군|구))",
        s,
    )
    if not m:
        return None
    sido_raw, sgg = m.group(1), m.group(2)
    sido_key = sido_raw.replace("청", "").replace("라", "").replace("상", "")
    info = SIDO_NAME_TO_CODE.get(sido_raw) or SIDO_NAME_TO_CODE.get(sido_key)
    if not info:
        return None
    sido_cd, sido_full = info
    short_sido = sido_raw[:2] if len(sido_raw) >= 2 else sido_raw
    if sido_raw in ("충청북",):
        short_sido = "충북"
    elif sido_raw in ("충청남",):
        short_sido = "충남"
    elif sido_raw in ("전라북",):
        short_sido = "전북"
    elif sido_raw in ("전라남",):
        short_sido = "전남"
    elif sido_raw in ("경상북",):
        short_sido = "경북"
    elif sido_raw in ("경상남",):
        short_sido = "경남"
    return {
        "sido_cd": sido_cd,
        "sido_nm": sido_full,
        "sgg_match": sgg,
        "label": f"{short_sido} {sgg}",
        "role": "공장 (DART 자동추출)",
    }


def discover_factories_from_dart(
    corp_code: str,
    rcept_no: str,
    api_key: str,
    fallback_hq_addr: str = "",
) -> tuple[list[dict[str, str]], str]:
    """
    신규 추가 기업의 최신 사업/분기보고서 원문(document.xml)에서 국내 공장 소재지를 자동 추출합니다.
    (연구소·사택·외주생산 구분 필터 포함; 결과는 data/raw_dart/{corp_code}_factories.json에 캐싱)
    """
    cache_file = RAW_CACHE_DIR / f"{corp_code}_factories.json"
    if cache_file.exists():
        try:
            cached = json.loads(cache_file.read_text(encoding="utf-8"))
            if cached.get("rcept_no") == rcept_no and "factories" in cached:
                return cached["factories"], cached.get("note", "")
        except Exception:
            pass

    factories: list[dict[str, str]] = []
    note = ""
    if api_key and rcept_no:
        try:
            zbytes = fetch_dart.http_get(
                "https://opendart.fss.or.kr/api/document.xml",
                {"crtfc_key": api_key, "rcept_no": rcept_no},
                timeout=22,
            )
            with zipfile.ZipFile(io.BytesIO(zbytes)) as zf:
                main_xml = sorted(zf.namelist(), key=len)[0]
                raw = zf.read(main_xml).decode("utf-8", "replace")
            txt = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", raw))

            is_outsourced = bool(re.search(r"자체\s*생산설비를?\s*(?:구비하지\s*않|보유하지\s*않).*외주", txt))
            seen_keys: set[tuple[str, str]] = set()
            for m in re.finditer(r"(공장\s*현황|생산설비의?\s*현황|주요\s*생산설비)", txt):
                chunk = txt[m.start() : m.start() + 2000]
                # 연구소 단독 표기 줄 제외를 위해 문맥 20자 앞뒤 확인
                for am in re.finditer(
                    r"(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충청?북|충청?남|전라?북|전라?남|경상?북|경상?남|제주)"
                    r"(?:특별시|광역시|특별자치시|특별자치도|도)?\s+[가-힣]{1,5}(?:시|군|구)",
                    chunk,
                ):
                    ctx = chunk[max(0, am.start() - 30) : am.end() + 20]
                    if any(skip in ctx for skip in ("연구소", "기술연구", "연구센터", "기숙사", "사택")):
                        continue
                    parsed = parse_korean_region(am.group(0))
                    if parsed:
                        key = (parsed["sido_cd"], parsed["sgg_match"])
                        if key not in seen_keys:
                            seen_keys.add(key)
                            factories.append(parsed)
                if factories:
                    break

            if is_outsourced and not factories and fallback_hq_addr:
                hq = parse_korean_region(fallback_hq_addr)
                if hq:
                    hq["role"] = "본사 (외주생산 참고)"
                    factories = [hq]
                    note = "DART 원문상 외주생산 구조로, 본사 소재지 시군구 통계를 참고용으로 표시합니다."
            elif factories:
                note = "DART 사업/분기보고서 '생산설비·공장 현황'에서 자동 추출한 국내 공장 소재지입니다."
        except Exception:
            pass

    if not factories and fallback_hq_addr:
        hq = parse_korean_region(fallback_hq_addr)
        if hq:
            hq["role"] = "본사 소재지 (공장 미확인)"
            factories = [hq]
            note = "보고서에서 공장 표를 찾지 못해 본사 소재지 기준으로 표시합니다. config.json의 factories 필드로 직접 지정할 수 있습니다."

    try:
        RAW_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        cache_file.write_text(
            json.dumps({"rcept_no": rcept_no, "factories": factories, "note": note}, ensure_ascii=False),
            encoding="utf-8",
        )
    except Exception:
        pass
    return factories, note


def resolve_sector_profile(
    company_cfg: dict[str, Any],
    profile: dict[str, Any] | None = None,
    latest_rcept_no: str = "",
    dart_api_key: str = "",
) -> dict[str, Any]:
    sc = str(company_cfg.get("stock_code") or "").strip()
    base = COMPANY_SECTOR_OVERRIDES.get(sc)
    if not base:
        ind_code = str((profile or {}).get("induty_code") or "")
        base = KSIC_FALLBACK.get(ind_code[:2]) or {
            "industry_label": company_cfg.get("sector") or (profile or {}).get("sector_name") or "일반",
            "categories": [],
            "keywords": [company_cfg.get("name", "")] if company_cfg.get("name") else [],
            "hs_codes": [],
            "factories": [],
            "trade_note": "config.json에 hs_codes와 factories를 지정하면 해당 품목·공장 지역의 관세청 수출입동향을 자동 수집합니다.",
        }

    hs_codes = list(
        company_cfg.get("hs_codes")
        if company_cfg.get("hs_codes") is not None
        else (base.get("hs_codes") or [])
    )

    if company_cfg.get("factories") is not None:
        factories = list(company_cfg["factories"])
        factory_note = company_cfg.get("factory_note", "")
    elif base.get("factories") is not None and sc in COMPANY_SECTOR_OVERRIDES:
        factories = list(base.get("factories") or [])
        factory_note = base.get("factory_note", "")
    elif hs_codes:
        factories, factory_note = discover_factories_from_dart(
            corp_code=str(company_cfg.get("corp_code") or ""),
            rcept_no=latest_rcept_no,
            api_key=dart_api_key,
            fallback_hq_addr=str((profile or {}).get("adres") or ""),
        )
    else:
        factories = []
        factory_note = ""

    return {
        "industry_label": company_cfg.get("industry_label") or base.get("industry_label", ""),
        "categories": list(company_cfg.get("industry_categories") or base.get("categories") or []),
        "keywords": list(company_cfg.get("industry_keywords") or base.get("keywords") or []),
        "hs_codes": hs_codes,
        "factories": factories,
        "factory_note": factory_note,
        "trade_note": company_cfg.get("trade_note") or base.get("trade_note", ""),
        "export_profile": company_cfg.get("export_profile") or base.get("export_profile") or {},
        "default_scope": company_cfg.get("default_scope") or base.get("default_scope") or "",
    }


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
            scored.append((score, r.get("date", ""), r.get("id", 0), r))

    scored.sort(key=lambda x: (x[0], x[1], x[2]), reverse=True)
    return [x[3] for x in scored[:max_items]]


def _shift_ym(ym: str, delta_months: int) -> str:
    y, m = int(ym[:4]), int(ym[4:6])
    total = y * 12 + (m - 1) + delta_months
    ny, nm = total // 12, (total % 12) + 1
    return f"{ny:04d}{nm:02d}"


def _parse_int_clean(raw: str | None) -> int:
    if not raw:
        return 0
    s = raw.replace(",", "").strip()
    if not s or s == "-":
        return 0
    try:
        return int(round(float(s)))
    except ValueError:
        return 0


def _yoy(cur_v: int, prev_v: int | None) -> float | None:
    if prev_v is None or prev_v <= 0:
        return None
    return round((cur_v - prev_v) / prev_v * 100.0, 1)


def _fetch_nitem_window(api_key: str, hs_code: str, strt_yymm: str, end_yymm: str) -> list[dict[str, Any]]:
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
        raise RuntimeError(f"관세청 전국 API 오류 ({hs_code}): {rc} {root.findtext('.//resultMsg')}")
    rows: list[dict[str, Any]] = []
    for it in root.findall(".//item"):
        ym_raw = (it.findtext("year") or "").strip()
        if not ym_raw.startswith("20") or "." not in ym_raw:
            continue
        ym = ym_raw.replace(".", "")
        rows.append(
            {
                "ym": ym,
                "label": f"{ym[2:4]}.{ym[4:6]}",
                "cc": (it.findtext("statCd") or "").strip(),
                "cname": (it.findtext("statCdCntnKor1") or "").strip(),
                "exp_dlr": _parse_int_clean(it.findtext("expDlr")),
                "imp_dlr": _parse_int_clean(it.findtext("impDlr")),
                "bal_dlr": _parse_int_clean(it.findtext("balPayments")),
                "exp_wgt": _parse_int_clean(it.findtext("expWgt")),
                "imp_wgt": _parse_int_clean(it.findtext("impWgt")),
                "stat_kor": (it.findtext("statKor") or "").strip(),
            }
        )
    return rows


def _fetch_sigungu_window(
    api_key: str,
    sido_cd: str,
    hs_code: str,
    strt_yymm: str,
    end_yymm: str,
) -> list[dict[str, Any]]:
    """관세청 시군구별 품목별 수출입실적 (12개월 단위, 금액 단위 천 달러 -> USD ×1000 변환)."""
    def _call(code: str) -> list[dict[str, Any]]:
        params = {
            "serviceKey": api_key,
            "strtYymm": strt_yymm,
            "endYymm": end_yymm,
            "hsSgn": hs_code,
            "sidoCd": code,
            "numOfRows": "1000",
            "pageNo": "1",
        }
        raw = fetch_dart.http_get(CUSTOMS_SIGUNGU_URL, params, timeout=20).decode("utf-8", errors="replace")
        root = ET.fromstring(raw)
        if (root.findtext(".//resultCode") or "") != "00":
            return []
        out: list[dict[str, Any]] = []
        for it in root.findall(".//item"):
            ym_raw = (it.findtext("priodTitle") or "").strip()
            if not ym_raw.startswith("20") or "." not in ym_raw:
                continue
            ym = ym_raw.replace(".", "")
            # expUsdAmt, impUsdAmt, cmtrBlncAmt 단위 = 천 달러($1,000)
            exp_usd = _parse_int_clean(it.findtext("expUsdAmt")) * 1000
            imp_usd = _parse_int_clean(it.findtext("impUsdAmt")) * 1000
            bal_usd = _parse_int_clean(it.findtext("cmtrBlncAmt")) * 1000
            out.append(
                {
                    "ym": ym,
                    "label": f"{ym[2:4]}.{ym[4:6]}",
                    "sgg_nm": (it.findtext("sggNm") or "").strip(),
                    "exp_dlr": exp_usd,
                    "imp_dlr": imp_usd,
                    "bal_dlr": bal_usd if bal_usd != 0 or (exp_usd == 0 and imp_usd == 0) else (exp_usd - imp_usd),
                    "exp_cnt": _parse_int_clean(it.findtext("expCnt")),
                    "imp_cnt": _parse_int_clean(it.findtext("impCnt")),
                }
            )
        return out

    rows = _call(sido_cd)
    if not rows and sido_cd in SIDO_LEGACY_CODE:
        rows = _call(SIDO_LEGACY_CODE[sido_cd])
    return rows


def fetch_sido_hs_cache(
    api_key: str,
    sido_cd: str,
    hs_code: str,
    today: dt.date | None = None,
) -> dict[str, dict[str, dict[str, Any]]]:
    """한 (시도코드, HS코드)의 최근 24개월 모든 시군구 월별 데이터를 2회 호출로 수집."""
    today = today or dt.date.today()
    cur_ym = f"{today.year:04d}{today.month:02d}"
    end_ym = _shift_ym(cur_ym, -1)
    mid_start = _shift_ym(end_ym, -11)
    prev_end = _shift_ym(mid_start, -1)
    prev_start = _shift_ym(prev_end, -11)

    rows_all: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(_fetch_sigungu_window, api_key, sido_cd, hs_code, prev_start, prev_end)
        f2 = pool.submit(_fetch_sigungu_window, api_key, sido_cd, hs_code, mid_start, end_ym)
        rows_all.extend(f1.result())
        rows_all.extend(f2.result())

    by_sgg: dict[str, dict[str, dict[str, Any]]] = {}
    for r in rows_all:
        sgg = r["sgg_nm"]
        ym = r["ym"]
        slot = by_sgg.setdefault(sgg, {}).setdefault(
            ym,
            {"ym": ym, "label": r["label"], "exp_dlr": 0, "imp_dlr": 0, "bal_dlr": 0, "exp_cnt": 0, "imp_cnt": 0},
        )
        slot["exp_dlr"] += r["exp_dlr"]
        slot["imp_dlr"] += r["imp_dlr"]
        slot["bal_dlr"] += r["bal_dlr"]
        slot["exp_cnt"] += r["exp_cnt"]
        slot["imp_cnt"] += r["imp_cnt"]
    return by_sgg


def build_regional_series(
    sgg_ym_map: dict[str, dict[str, Any]],
    national_monthly_map: dict[str, dict[str, Any]],
    label: str,
    role: str = "",
    sgg_full_nm: str = "",
) -> dict[str, Any]:
    months = sorted(set(national_monthly_map.keys()) | set(sgg_ym_map.keys()))[-24:]
    if not months:
        return {}

    monthly_list: list[dict[str, Any]] = []
    for ym in months:
        cur = sgg_ym_map.get(ym) or {"exp_dlr": 0, "imp_dlr": 0, "bal_dlr": 0, "exp_cnt": 0, "imp_cnt": 0}
        prev = sgg_ym_map.get(_shift_ym(ym, -12))
        nat = national_monthly_map.get(ym)
        share_kr = round(cur["exp_dlr"] / nat["exp_dlr"] * 100.0, 2) if (nat and nat["exp_dlr"] > 0) else None
        monthly_list.append(
            {
                "ym": ym,
                "label": f"{ym[2:4]}.{ym[4:6]}",
                "exp_dlr": cur["exp_dlr"],
                "imp_dlr": cur["imp_dlr"],
                "bal_dlr": cur["bal_dlr"],
                "exp_cnt": cur["exp_cnt"],
                "imp_cnt": cur["imp_cnt"],
                "exp_yoy": _yoy(cur["exp_dlr"], prev["exp_dlr"] if prev else None),
                "imp_yoy": _yoy(cur["imp_dlr"], prev["imp_dlr"] if prev else None),
                "share_kr_pct": share_kr,
            }
        )

    rec12 = months[-12:]
    prev12 = [_shift_ym(ym, -12) for ym in rec12]
    rec12_exp = sum((sgg_ym_map.get(ym) or {}).get("exp_dlr", 0) for ym in rec12)
    rec12_imp = sum((sgg_ym_map.get(ym) or {}).get("imp_dlr", 0) for ym in rec12)
    rec12_cnt = sum((sgg_ym_map.get(ym) or {}).get("exp_cnt", 0) for ym in rec12)
    has_prev12 = any(ym in sgg_ym_map for ym in prev12)
    prev12_exp = sum((sgg_ym_map.get(ym) or {}).get("exp_dlr", 0) for ym in prev12) if has_prev12 else None
    nat12_exp = sum((national_monthly_map.get(ym) or {}).get("exp_dlr", 0) for ym in rec12)

    return {
        "label": label,
        "role": role,
        "sgg_nm": sgg_full_nm or label,
        "latest_ym": months[-1],
        "rec12_exp": rec12_exp,
        "rec12_imp": rec12_imp,
        "rec12_bal": rec12_exp - rec12_imp,
        "rec12_cnt": rec12_cnt,
        "rec12_exp_yoy": _yoy(rec12_exp, prev12_exp),
        "share_kr_12m_pct": round(rec12_exp / nat12_exp * 100.0, 2) if nat12_exp > 0 else None,
        "monthly": monthly_list,
    }


def fetch_hs_trade_series(
    api_key: str,
    hs_code: str,
    label: str = "",
    focus_countries: list[str] | None = None,
    today: dt.date | None = None,
) -> dict[str, Any]:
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

    recent_12_yms = months_sorted[-12:]
    prev_12_yms = [_shift_ym(ym, -12) for ym in recent_12_yms]
    rec12_exp = sum(monthly_agg[ym]["exp_dlr"] for ym in recent_12_yms)
    rec12_imp = sum(monthly_agg[ym]["imp_dlr"] for ym in recent_12_yms)
    prev12_has = all(ym in monthly_agg for ym in prev_12_yms)
    prev12_exp = sum(monthly_agg[ym]["exp_dlr"] for ym in prev_12_yms) if prev12_has else None

    latest_ym = months_sorted[-1]
    c_totals = [
        (cc, sum(ym_map.get(ym, 0) for ym in recent_12_yms))
        for cc, ym_map in country_ym_exp.items()
    ]
    c_totals = [(cc, tot) for cc, tot in c_totals if tot > 0]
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


def _pearson_corr(xs: list[float], ys: list[float]) -> float | None:
    n = len(xs)
    if n < 3:
        return None
    mx = sum(xs) / n
    my = sum(ys) / n
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    dx = math.sqrt(sum((x - mx) ** 2 for x in xs))
    dy = math.sqrt(sum((y - my) ** 2 for y in ys))
    if dx == 0 or dy == 0:
        return None
    return round(num / (dx * dy), 3)


def _prev_ym(ym: str) -> str:
    y, m = int(ym[:4]), int(ym[4:6])
    if m == 1:
        return f"{y - 1}12"
    return f"{y}{m - 1:02d}"


def compute_trade_revenue_alignment(
    monthly_list: list[dict[str, Any]],
    quarters: list[dict[str, Any]],
) -> dict[str, Any]:
    """
    관세청 월간 수출입 시리즈를 분기 단위로 합산해 OpenDART 분기 매출액과의 정합성을 산출합니다.
    - 동행 상관계수(r), 1개월 선행 상관계수(r_lead1)
    - YoY / QoQ 방향 일치율
    - 미공시 최신 분기(예: 10~11월 누적) 전년 동기간 대비 선행 시그널
    """
    if not monthly_list:
        return {}

    m_by_ym: dict[str, dict[str, Any]] = {}
    q_months: dict[str, list[dict[str, Any]]] = {}
    for m in monthly_list:
        ym = str(m.get("ym") or "")
        if len(ym) != 6:
            continue
        m_by_ym[ym] = m
        y, mo = int(ym[:4]), int(ym[4:6])
        qp = f"{y}Q{(mo - 1) // 3 + 1}"
        q_months.setdefault(qp, []).append(m)

    q_rev: dict[str, int] = {}
    for q in quarters or []:
        p = str(q.get("period") or "")
        rv = q.get("revenue")
        if p and rv is not None:
            q_rev[p] = int(rv)

    full_q_exp: dict[str, int] = {}
    for qp, mlist in q_months.items():
        if len(mlist) == 3:
            full_q_exp[qp] = sum(int(x.get("exp_dlr") or 0) for x in mlist)

    matched_qs = sorted(p for p in full_q_exp if p in q_rev)

    xs = [float(full_q_exp[p]) for p in matched_qs]
    ys = [float(q_rev[p]) for p in matched_qs]
    pearson_r = _pearson_corr(xs, ys)

    # 1개월 선행 상관: 각 분기(m1, m2, m3)의 1개월 전(m0, m1, m2) 합계 vs 당분기 매출
    lead_xs: list[float] = []
    lead_ys: list[float] = []
    for p in matched_qs:
        y, qn = int(p[:4]), int(p[5])
        first_m = (qn - 1) * 3 + 1
        yms = [
            _prev_ym(f"{y}{first_m:02d}"),
            f"{y}{first_m:02d}",
            f"{y}{first_m + 1:02d}",
        ]
        if all(ym in m_by_ym for ym in yms):
            lead_xs.append(float(sum(int(m_by_ym[ym].get("exp_dlr") or 0) for ym in yms)))
            lead_ys.append(float(q_rev[p]))
    pearson_r_lead1 = _pearson_corr(lead_xs, lead_ys)

    rows: list[dict[str, Any]] = []
    yoy_match = 0
    yoy_total = 0
    qoq_match = 0
    qoq_total = 0

    for idx, p in enumerate(matched_qs):
        y, qn = int(p[:4]), int(p[5])
        prev_yoy_p = f"{y - 1}Q{qn}"
        prev_qoq_p = matched_qs[idx - 1] if idx > 0 else ""

        exp_v = full_q_exp[p]
        rev_v = q_rev[p]
        exp_yoy = _yoy(exp_v, full_q_exp[prev_yoy_p]) if prev_yoy_p in full_q_exp else None
        rev_yoy = _yoy(rev_v, q_rev[prev_yoy_p]) if prev_yoy_p in q_rev else None
        exp_qoq = _yoy(exp_v, full_q_exp[prev_qoq_p]) if prev_qoq_p else None
        rev_qoq = _yoy(rev_v, q_rev[prev_qoq_p]) if prev_qoq_p else None

        yoy_ok: bool | None = None
        if exp_yoy is not None and rev_yoy is not None and exp_yoy != 0 and rev_yoy != 0:
            yoy_total += 1
            yoy_ok = (exp_yoy > 0) == (rev_yoy > 0)
            if yoy_ok:
                yoy_match += 1

        qoq_ok: bool | None = None
        if exp_qoq is not None and rev_qoq is not None and exp_qoq != 0 and rev_qoq != 0:
            qoq_total += 1
            qoq_ok = (exp_qoq > 0) == (rev_qoq > 0)
            if qoq_ok:
                qoq_match += 1

        rows.append(
            {
                "period": p,
                "label": f"{str(y)[2:]}.Q{qn}",
                "fullLabel": f"{y}년 {qn}분기",
                "months_count": 3,
                "is_partial": False,
                "exp_dlr": exp_v,
                "exp_yoy": exp_yoy,
                "exp_qoq": exp_qoq,
                "revenue": rev_v,
                "rev_yoy": rev_yoy,
                "rev_qoq": rev_qoq,
                "yoy_match": yoy_ok,
                "qoq_match": qoq_ok,
            }
        )

    # 미공시 최신 분기 (예: 2026Q4 10~11월 2개월 잠정) 선행 시그널 계산 (직전 분기 월평균 대비 QoQ 기준)
    leading_signal: dict[str, Any] | None = None
    last_reported_p = matched_qs[-1] if matched_qs else (max(q_rev.keys()) if q_rev else "")
    future_qs = sorted(p for p in q_months if p > last_reported_p)
    if future_qs:
        fp = future_qs[-1]
        fmlist = sorted(q_months[fp], key=lambda x: x["ym"])
        f_exp = sum(int(x.get("exp_dlr") or 0) for x in fmlist)
        prev_yms = [f"{int(x['ym'][:4]) - 1}{x['ym'][4:6]}" for x in fmlist]
        prev_exp = (
            sum(int(m_by_ym[pym].get("exp_dlr") or 0) for pym in prev_yms)
            if all(pym in m_by_ym for pym in prev_yms)
            else None
        )
        f_yoy = _yoy(f_exp, prev_exp) if prev_exp is not None else None
        # 직전 완결 분기 월평균 대비 당분기 잠정 월평균 QoQ (%)
        prev_q_exp = full_q_exp.get(last_reported_p) if last_reported_p else None
        f_qoq: float | None = None
        if prev_q_exp and prev_q_exp > 0 and fmlist:
            cur_m_avg = f_exp / len(fmlist)
            prev_m_avg = prev_q_exp / 3.0
            f_qoq = round((cur_m_avg - prev_m_avg) / prev_m_avg * 100.0, 1)
        first_m_lbl = fmlist[0]["label"]
        last_m_lbl = fmlist[-1]["label"]
        m_range_lbl = first_m_lbl if len(fmlist) == 1 else f"{first_m_lbl}~{last_m_lbl[-2:]}"
        fy, fqn = int(fp[:4]), int(fp[5])
        leading_signal = {
            "period": fp,
            "label": f"{str(fy)[2:]}.Q{fqn}*",
            "months_count": len(fmlist),
            "months_label": f"{m_range_lbl} ({len(fmlist)}개월)",
            "exp_dlr": f_exp,
            "prev_exp_dlr": prev_exp,
            "exp_yoy": f_yoy,
            "exp_qoq": f_qoq,
            "prev_q_period": last_reported_p,
        }
        rows.append(
            {
                "period": fp,
                "label": f"{str(fy)[2:]}.Q{fqn}*",
                "fullLabel": f"{fy}년 {fqn}분기 잠정 ({m_range_lbl} 월평균 QoQ)",
                "months_count": len(fmlist),
                "months_label": f"{m_range_lbl} ({len(fmlist)}개월)",
                "is_partial": True,
                "exp_dlr": f_exp,
                "exp_yoy": f_yoy,
                "exp_qoq": f_qoq,
                "revenue": None,
                "rev_yoy": None,
                "rev_qoq": None,
                "yoy_match": None,
                "qoq_match": None,
            }
        )

    qoq_xs = [float(r["exp_qoq"]) for r in rows if not r["is_partial"] and r.get("exp_qoq") is not None and r.get("rev_qoq") is not None]
    qoq_ys = [float(r["rev_qoq"]) for r in rows if not r["is_partial"] and r.get("exp_qoq") is not None and r.get("rev_qoq") is not None]
    qoq_corr_r = _pearson_corr(qoq_xs, qoq_ys)

    yoy_match_pct = round(yoy_match / yoy_total * 100.0, 1) if yoy_total > 0 else None
    qoq_match_pct = round(qoq_match / qoq_total * 100.0, 1) if qoq_total > 0 else None

    if (
        ((qoq_match_pct or 0) >= 66.0 and ((qoq_corr_r is not None and qoq_corr_r >= 0.45) or (pearson_r is not None and pearson_r >= 0.65)))
        or ((qoq_match_pct or 0) >= 80.0 and (qoq_corr_r is not None and qoq_corr_r >= 0.25))
    ):
        grade = "높음"
    elif (
        (qoq_match_pct or 0) >= 60.0
        or (qoq_corr_r is not None and qoq_corr_r >= 0.30)
        or (pearson_r is not None and pearson_r >= 0.50)
    ):
        grade = "보통"
    else:
        grade = "참고"

    return {
        "quarters_count": len(matched_qs),
        "pearson_r": pearson_r,
        "pearson_r_lead1": pearson_r_lead1,
        "qoq_corr_r": qoq_corr_r,
        "yoy_match_count": yoy_match,
        "yoy_total": yoy_total,
        "yoy_match_pct": yoy_match_pct,
        "qoq_match_count": qoq_match,
        "qoq_total": qoq_total,
        "qoq_match_pct": qoq_match_pct,
        "grade": grade,
        "leading_signal": leading_signal,
        "quarterly_rows": rows,
    }


def enrich_dashboard(dashboard: dict[str, Any], fetch_trade: bool = True) -> dict[str, Any]:
    """
    dashboard_data.json에 산업 리포트 풀, 기업별 업종/공장 프로필, 전국 + 공장 시군구별 수출입동향을 주입합니다.
    """
    companies = dashboard.get("companies") or {}
    order = dashboard.get("companies_order") or list(companies.keys())
    dart_key = fetch_dart.load_env_key("DART_API_KEY")

    # 1. 산업 리포트 수집
    print("[산업 리포트] 네이버 증권 산업분석 리포트 수집 중...", flush=True)
    pool = fetch_industry_reports_pool(pages=6, page_size=100)
    if pool:
        dashboard["industry_reports_pool"] = pool[:150]
        print(f"[산업 리포트] 총 {len(pool)}건 수집 완료 (최신 {pool[0]['date']})", flush=True)
    else:
        pool = dashboard.get("industry_reports_pool") or []
        print("[산업 리포트] 신규 수집 실패 — 기존 캐시 유지", file=sys.stderr, flush=True)

    # 2. 기업별 업종·공장 프로필 & 산업 리포트 매칭 & 필요한 (HS코드, 시도코드) 목록 수집
    unique_hs_specs: dict[str, dict[str, Any]] = {}
    unique_sido_hs: set[tuple[str, str]] = set()

    for code in order:
        c_obj = companies.get(code)
        if not c_obj:
            continue
        # 최신 사업보고서(없으면 최신 정기보고서) 접수번호 확보 (자동 공장 탐색용)
        discs = c_obj.get("disclosures") or []
        ann_disc = next((d.get("rcept_no", "") for d in discs if "사업보고서" in (d.get("title") or "")), "")
        q_rcept = (c_obj.get("quarters") or [{}])[-1].get("rcept_no", "") if c_obj.get("quarters") else ""
        latest_rcept = ann_disc or q_rcept

        sp = resolve_sector_profile(
            c_obj.get("company") or {},
            c_obj.get("profile") or {},
            latest_rcept_no=latest_rcept,
            dart_api_key=dart_key,
        )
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

            if not hs_spec.get("national_only"):
                for fac in sp.get("factories") or []:
                    sido_cd = str(fac.get("sido_cd") or "").strip()
                    if sido_cd:
                        unique_sido_hs.add((sido_cd, hc))

    # 3. 관세청 전국 + 시군구별 수출입동향 수집
    trade_cache: dict[str, Any] = dict(dashboard.get("hs_trade_cache") or {})
    sido_hs_data: dict[tuple[str, str], dict[str, dict[str, dict[str, Any]]]] = {}

    if fetch_trade and unique_hs_specs:
        data_key = fetch_dart.load_env_key("DATA_GO_KR_API_KEY")
        if data_key:
            print(
                f"[수출입동향] 관세청 API 조회 중 — 전국 {len(unique_hs_specs)}개 HS품목, "
                f"공장 시군구 {len(unique_sido_hs)}개 (시도×HS)...",
                flush=True,
            )

            # 3A. 전국 품목×국가 (기존 캐시가 오늘 갱신되었고 월수가 24개월이면 재사용 가능)
            today_prefix = dt.date.today().isoformat()
            need_hs = [
                s for s in unique_hs_specs.values()
                if not (
                    s["code"] in trade_cache
                    and (trade_cache[s["code"]].get("updated_at") or "").startswith(today_prefix)
                    and len(trade_cache[s["code"]].get("monthly") or []) >= 24
                )
            ]
            if need_hs:
                with ThreadPoolExecutor(max_workers=3) as exec_pool:
                    futs = {
                        exec_pool.submit(
                            fetch_hs_trade_series,
                            data_key,
                            s["code"],
                            s["label"],
                            s["focus_countries"],
                        ): s["code"]
                        for s in need_hs
                    }
                    for fut in as_completed(futs):
                        hc = futs[fut]
                        try:
                            data = fut.result()
                            if data and data.get("monthly"):
                                trade_cache[hc] = data
                        except Exception as exc:
                            print(f"[수출입동향 경고] 전국 HS {hc}: {exc}", file=sys.stderr, flush=True)

            # 3B. 공장 소재지 시도×HS 시군구별 수출입실적
            with ThreadPoolExecutor(max_workers=4) as exec_pool:
                futs = {
                    exec_pool.submit(fetch_sido_hs_cache, data_key, sido_cd, hc): (sido_cd, hc)
                    for sido_cd, hc in sorted(unique_sido_hs)
                }
                for fut in as_completed(futs):
                    key_pair = futs[fut]
                    try:
                        res = fut.result()
                        if res:
                            sido_hs_data[key_pair] = res
                            print(f"  - 시군구 수집 OK: 시도 {key_pair[0]} × HS {key_pair[1]} ({len(res)}개 시군구)", flush=True)
                    except Exception as exc:
                        print(f"[시군구 경고] 시도 {key_pair[0]} × HS {key_pair[1]}: {exc}", file=sys.stderr, flush=True)
        else:
            print("[수출입동향] DATA_GO_KR_API_KEY 없음 — 기존 캐시 유지", file=sys.stderr, flush=True)

    dashboard["hs_trade_cache"] = trade_cache

    # 4. 기업별 trade_data 조립 (전국 + 공장 시군구 개별 + 국내공장 합계 + 분기 매출 정합성 계산)
    for code in order:
        c_obj = companies.get(code)
        if not c_obj:
            continue
        sp = c_obj.get("sector_profile") or {}
        factories = sp.get("factories") or []
        quarters = c_obj.get("quarters") or []
        prev_trade_by_hs = {t["hs_code"]: t for t in (c_obj.get("trade_data") or []) if t.get("hs_code")}

        t_items = []
        best_candidate: tuple[float, dict[str, Any]] | None = None

        for hs_spec in sp.get("hs_codes") or []:
            hc = str(hs_spec.get("code") or "").strip()
            if not hc or hc not in trade_cache:
                continue
            entry = dict(trade_cache[hc])
            if hs_spec.get("label"):
                entry["label"] = hs_spec["label"]

            nat_map = {m["ym"]: m for m in (entry.get("monthly") or [])}
            nat_align = compute_trade_revenue_alignment(entry.get("monthly") or [], quarters)
            entry["alignment"] = nat_align

            def _qoq_score(al: dict[str, Any]) -> float:
                qr = al.get("qoq_corr_r")
                qp = al.get("qoq_match_pct")
                pr = al.get("pearson_r")
                return (
                    (0.55 * float(qr) if qr is not None else -0.5)
                    + (0.55 * (float(qp) / 100.0) if qp is not None else 0.0)
                    + (0.30 * float(pr) if pr is not None else 0.0)
                )

            nat_score = _qoq_score(nat_align)
            cand_nat = {
                "hs_code": hc,
                "hs_label": entry["label"],
                "scope": "national",
                "region_label": "전국",
                "months_count": len(entry.get("monthly") or []),
                "rec12_exp": entry.get("rec12_exp"),
                "rec12_exp_yoy": entry.get("rec12_exp_yoy"),
                "alignment": nat_align,
            }
            if best_candidate is None or nat_score > best_candidate[0]:
                best_candidate = (nat_score, cand_nat)

            regional_list: list[dict[str, Any]] = []
            combined_ym: dict[str, dict[str, Any]] = {}

            if not hs_spec.get("national_only"):
                for fac in factories:
                    sido_cd = str(fac.get("sido_cd") or "").strip()
                    sgg_match = str(fac.get("sgg_match") or "").strip()
                    by_sgg = sido_hs_data.get((sido_cd, hc))
                    if not by_sgg or not sgg_match:
                        continue
                    # 일치하는 시군구 찾기 (예: "천안시" -> "충청남도 천안시", "아산시" -> "충청남도 아산시")
                    matched_key = next((k for k in by_sgg if sgg_match in k), None)
                    if not matched_key:
                        continue
                    ym_map = by_sgg[matched_key]
                    reg = build_regional_series(
                        ym_map,
                        nat_map,
                        label=fac.get("label") or matched_key,
                        role=fac.get("role") or "",
                        sgg_full_nm=matched_key,
                    )
                    if reg:
                        reg["alignment"] = compute_trade_revenue_alignment(reg.get("monthly") or [], quarters)
                        regional_list.append(reg)
                        for ym, v in ym_map.items():
                            cs = combined_ym.setdefault(
                                ym, {"ym": ym, "label": v["label"], "exp_dlr": 0, "imp_dlr": 0, "bal_dlr": 0, "exp_cnt": 0, "imp_cnt": 0}
                            )
                            cs["exp_dlr"] += v["exp_dlr"]
                            cs["imp_dlr"] += v["imp_dlr"]
                            cs["bal_dlr"] += v["bal_dlr"]
                            cs["exp_cnt"] += v["exp_cnt"]
                            cs["imp_cnt"] += v["imp_cnt"]

                if len(regional_list) > 1 and combined_ym:
                    combo = build_regional_series(
                        combined_ym,
                        nat_map,
                        label=f"국내 공장 합계 ({len(regional_list)}개 지역)",
                        role=" + ".join(r["label"] for r in regional_list),
                        sgg_full_nm=" / ".join(r["sgg_nm"] for r in regional_list),
                    )
                    if combo:
                        combo["is_combined"] = True
                        combo["alignment"] = compute_trade_revenue_alignment(combo.get("monthly") or [], quarters)
                        regional_list.insert(0, combo)

                if regional_list:
                    entry["regional"] = regional_list
                elif prev_trade_by_hs.get(hc, {}).get("regional"):
                    # 시군구 호출이 일시 실패/생략된 경우 기존 지역 캐시 보존 + 정합성 재계산
                    preserved = prev_trade_by_hs[hc]["regional"]
                    for reg in preserved:
                        reg["alignment"] = compute_trade_revenue_alignment(reg.get("monthly") or [], quarters)
                    entry["regional"] = preserved

                for reg in entry.get("regional") or []:
                    ra = reg.get("alignment") or {}
                    # 전국 비중이 0.5% 이상인 유의미한 지역만 최적 후보로 고려
                    if (reg.get("share_kr_12m_pct") or 0) >= 0.5:
                        reg_score = _qoq_score(ra)
                        if best_candidate is None or reg_score > best_candidate[0]:
                            best_candidate = (
                                reg_score,
                                {
                                    "hs_code": hc,
                                    "hs_label": entry["label"],
                                    "scope": "regional",
                                    "region_label": reg.get("label") or "",
                                    "months_count": len(reg.get("monthly") or []),
                                    "rec12_exp": reg.get("rec12_exp"),
                                    "rec12_exp_yoy": reg.get("rec12_exp_yoy"),
                                    "alignment": ra,
                                },
                            )

            t_items.append(entry)

        c_obj["trade_data"] = t_items

        # 기업별 수출입동향 점검 요약 (trade_audit — QoQ 중심)
        ep = sp.get("export_profile") or {}
        if not (sp.get("hs_codes") or []):
            c_obj["trade_audit"] = {
                "status": "non_trade",
                "status_label": "비대상 (금융·서비스)",
                "hs_count": 0,
                "export_profile": ep,
            }
        elif not t_items:
            c_obj["trade_audit"] = {
                "status": "missing",
                "status_label": "미수집",
                "hs_count": 0,
                "export_profile": ep,
            }
        else:
            best = best_candidate[1] if best_candidate else {}
            ba = best.get("alignment") or {}
            c_obj["trade_audit"] = {
                "status": "ok",
                "status_label": "정상 반영",
                "hs_count": len(t_items),
                "has_regional": any(bool(t.get("regional")) for t in t_items),
                "best_hs_code": best.get("hs_code", ""),
                "best_hs_label": best.get("hs_label", ""),
                "best_scope": best.get("scope", "national"),
                "best_region_label": best.get("region_label", "전국"),
                "months_count": best.get("months_count", 0),
                "rec12_exp": best.get("rec12_exp"),
                "rec12_exp_yoy": best.get("rec12_exp_yoy"),
                "pearson_r": ba.get("pearson_r"),
                "pearson_r_lead1": ba.get("pearson_r_lead1"),
                "qoq_corr_r": ba.get("qoq_corr_r"),
                "yoy_match_count": ba.get("yoy_match_count"),
                "yoy_total": ba.get("yoy_total"),
                "yoy_match_pct": ba.get("yoy_match_pct"),
                "qoq_match_count": ba.get("qoq_match_count"),
                "qoq_total": ba.get("qoq_total"),
                "qoq_match_pct": ba.get("qoq_match_pct"),
                "grade": ba.get("grade", "참고"),
                "leading_signal": ba.get("leading_signal"),
                "export_profile": ep,
            }

    return dashboard


if __name__ == "__main__":
    dash_path = BASE_DIR / "data" / "dashboard_data.json"
    if not dash_path.exists():
        print("dashboard_data.json 없음", file=sys.stderr)
        sys.exit(1)
    dash = json.loads(dash_path.read_text(encoding="utf-8"))
    enrich_dashboard(dash, fetch_trade="--no-trade" not in sys.argv)
    dash_path.write_text(json.dumps(dash, ensure_ascii=False, indent=2), encoding="utf-8")
    print("완료: dashboard_data.json 업데이트")
    for sc in dash.get("companies_order", []):
        c = dash["companies"][sc]
        regs = [
            f"{t['hs_code']}:[{', '.join(r['label'] for r in (t.get('regional') or []))}]"
            for t in (c.get("trade_data") or [])
        ]
        print(f"  - {c['company']['name']} ({sc}): 지역무역 {', '.join(regs) if regs else '없음'}")
