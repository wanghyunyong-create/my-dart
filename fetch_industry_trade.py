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
            {"code": "903082", "label": "반도체 웨이퍼·디바이스 검사기기", "focus_countries": ["TW", "CN", "SG", "MY", "IN", "US"]},
            {"code": "848640", "label": "반도체·디스플레이 제조·조립장비", "focus_countries": ["TW", "CN", "US"]},
        ],
        "factories": [
            {"sido_cd": "44", "sgg_match": "천안시", "label": "충남 천안시", "role": "제이티 본사·출하 거점"},
            {"sido_cd": "44", "sgg_match": "아산시", "label": "충남 아산시", "role": "최대고객 삼성전자 온양/아산"},
        ],
        "export_profile": {
            "export_share_pct": 24.2,
            "prev_export_share_pct": 26.9,
            "export_type": "domestic_main",
            "export_type_label": "내수 75.8% · 해외 24.2% (메모리 3사 직공급)",
            "is_high_export": False,
            "basis": "2026.09 분기보고서 연결 기준 (수출 118억 / 총매출 486억, 삼성전자 69% · 해외 24%)",
            "note": "글로벌 메모리 3사 번인소터 직공급 구조입니다. 충남 후공정 클러스터(천안 제이티 본사 + 아산 삼성 온양) HS 9030.82와 해외 메모리 거점(대만·동남아/인도·중국)을 쪼개어 추적합니다.",
        },
        "trade_model": {
            "title": "충남 후공정 클러스터(천안·아산) + 글로벌 메모리 3사 거점 분해 모델",
            "subtitle": "DART 2026.09 기준 내수 75.8%(삼성전자 69%·SK하이닉스)와 해외 24.2%(마이크론 해외법인 등)를 반영해, 충남 후공정 거점(천안 본사·아산 삼성 온양)과 해외 메모리 3사 거점(대만·동남아/인도·중국)으로 쪼개어 산출합니다.",
            "composite": {
                "id": "jt_chungnam_cluster",
                "label": "충남 후공정 클러스터 (천안 본사 + 아산 삼성)",
                "detail": "충남 천안시(제이티 본사) + 충남 아산시(삼성 온양/아산) HS 9030.82 합산",
                "hs_code": "903082",
                "include_ids": ["jt_cheonan_9030", "jt_asan_9030"],
                "formula_note": "천안시 + 아산시 반도체 검사기기(HS 9030.82) 합산 ($M)",
            },
            "channels": [
                {
                    "id": "jt_cheonan_9030",
                    "group": "충남 후공정 거점",
                    "label": "충남 천안시 · 검사기기",
                    "detail": "제이티 본사·출하 거점 (자가 토지/건물 152억)",
                    "hs_code": "903082",
                    "source": "sigungu",
                    "sido_cd": "44",
                    "sgg_match": "천안시",
                    "role_badge": "본사 출하",
                },
                {
                    "id": "jt_asan_9030",
                    "group": "충남 후공정 거점",
                    "label": "충남 아산시 · 검사기기",
                    "detail": "최대고객 삼성전자 온양·아산 후공정 (매출 69% 연동)",
                    "hs_code": "903082",
                    "source": "sigungu",
                    "sido_cd": "44",
                    "sgg_match": "아산시",
                    "role_badge": "핵심 고객",
                },
                {
                    "id": "jt_icheon_9030",
                    "group": "국내 고객 거점",
                    "label": "경기 이천시 · 검사기기",
                    "detail": "SK하이닉스 이천 P&T 후공정 거점 (12/24 46.8억 수주)",
                    "hs_code": "903082",
                    "source": "sigungu",
                    "sido_cd": "41",
                    "sgg_match": "이천시",
                    "role_badge": "SK 거점",
                },
                {
                    "id": "jt_tw_9030",
                    "group": "해외 메모리 3사",
                    "label": "대만향 · 검사기기 (TW)",
                    "detail": "마이크론 대만 AATT 후공정 거점향 수출",
                    "hs_code": "903082",
                    "source": "country",
                    "countries": ["TW"],
                    "role_badge": "마이크론",
                },
                {
                    "id": "jt_sea_in_9030",
                    "group": "해외 메모리 3사",
                    "label": "동남아·인도향 · 검사기기 (SG·MY·IN)",
                    "detail": "마이크론 인도(10/16 56.8억 수주)·싱가포르·페낭 증설 거점",
                    "hs_code": "903082",
                    "source": "country",
                    "countries": ["SG", "MY", "IN"],
                    "role_badge": "신규 증설",
                },
                {
                    "id": "jt_cn_9030",
                    "group": "해외 메모리 3사",
                    "label": "중국향 · 검사기기 (CN)",
                    "detail": "삼성 쑤저우(SESS)·SK 우시/충칭·마이크론 시안",
                    "hs_code": "903082",
                    "source": "country",
                    "countries": ["CN"],
                    "role_badge": "중국 거점",
                },
                {
                    "id": "jt_cheonan_8486",
                    "group": "핸들러·조립 보조",
                    "label": "충남 천안시 · 조립·핸들링장비",
                    "detail": "테스트 핸들러·자동화 설비 보조지표 (HS 8486.40)",
                    "hs_code": "848640",
                    "source": "sigungu",
                    "sido_cd": "44",
                    "sgg_match": "천안시",
                    "role_badge": "보조 품목",
                },
            ],
        },
        "factory_note": "DART 2026.09 기준 충남 천안시 자가 사업장(토지·건물 152억)을 중심으로 조립·출하하며, 최대 고객 삼성전자(69%)의 충남 아산 온양 후공정 거점과 해외 메모리 3사 거점(대만·동남아/인도·중국)을 분리 추적합니다.",
        "trade_note": "관세청 공식 API 2종(시군구×품목 + 전국 품목×국가)으로 충남 천안·아산 후공정 클러스터와 해외 메모리 3사 거점별 수출 추이를 세분화해 제공합니다.",
    },
    "265560": {
        "industry_label": "자동차부품·전장",
        "categories": ["자동차"],
        "keywords": ["자동차", "부품", "전장", "전기차", "하이브리드", "현대차", "기아", "모비스", "수소차", "타이어"],
        "hs_codes": [
            {"code": "853710", "label": "1,000V 이하 전기제어·배전반 (정션박스·BDU)", "focus_countries": ["US", "MX", "CN"]},
            {"code": "850440", "label": "정지형 전력변환기·컨버터 (OBC·PDU)", "focus_countries": ["US", "MX", "CN"]},
        ],
        "factories": [
            {"sido_cd": "44", "sgg_match": "아산시", "label": "충남 아산시", "role": "아산 본사·신규 2공장"},
        ],
        "export_profile": {
            "export_share_pct": 61.9,
            "prev_export_share_pct": 79.3,
            "export_type": "direct_high",
            "export_type_label": "고수출 직접제조 (GM 북미 78.5%)",
            "is_high_export": True,
            "basis": "2026.09 분기보고서 연결 기준 (수출 539억 / 총매출 871억, 고객1 GM 78.5%)",
            "note": "국내 아산 1·2공장 직접수출과 북미 GM(미국·멕시코 몬테레이 법인), 중국 심양 법인 수요를 거점·품목(정션박스 8537.10 vs 전력변환기 8504.40)별로 쪼개어 추적합니다.",
        },
        "trade_model": {
            "title": "국내 아산 1·2공장 직접통관 + GM 북미(US·MX)·중국 심양 거점 분해 모델",
            "subtitle": "DART 2026.09 기준 수출 61.9%(2025년 79.3%, 고객1 GM 78.5%)를 ① 아산 본사·2공장 직접통관, ② 북미 GM(미국·멕시코 몬테레이) 정션박스·전력변환기, ③ 중국 심양 법인 거점으로 쪼개어 산출합니다.",
            "composite": {
                "id": "yh_core3_8537",
                "label": "핵심 3국 정션박스·BDU (미국+멕시코+중국)",
                "detail": "GM 북미(US+MX) + 중국 심양법인(CN) HS 8537.10 합산",
                "hs_code": "853710",
                "include_ids": ["yh_us_8537", "yh_mx_8537", "yh_cn_8537"],
                "formula_note": "미국(US) + 멕시코(MX) + 중국(CN) 정션박스·배전반(HS 8537.10) 합산 ($M)",
            },
            "channels": [
                {
                    "id": "yh_asan_8537",
                    "group": "국내 아산공장",
                    "label": "충남 아산시 · 정션박스·BDU",
                    "detail": "아산 본사공장 + 2026 신규 취득 아산 2공장 직접통관",
                    "hs_code": "853710",
                    "source": "sigungu",
                    "sido_cd": "44",
                    "sgg_match": "아산시",
                    "role_badge": "직접 통관",
                },
                {
                    "id": "yh_asan_8504",
                    "group": "국내 아산공장",
                    "label": "충남 아산시 · 전력변환기",
                    "detail": "아산공장 OBC·컨버터·PDU 직접통관",
                    "hs_code": "850440",
                    "source": "sigungu",
                    "sido_cd": "44",
                    "sgg_match": "아산시",
                    "role_badge": "직접 통관",
                },
                {
                    "id": "yh_us_8537",
                    "group": "GM 북미 거점",
                    "label": "미국향 · 정션박스·BDU (US)",
                    "detail": "북미 GM 완성차 공장 UEC·REC·BDU 직납 연동",
                    "hs_code": "853710",
                    "source": "country",
                    "countries": ["US"],
                    "role_badge": "GM 주력",
                },
                {
                    "id": "yh_mx_8537",
                    "group": "GM 북미 거점",
                    "label": "멕시코향 · 정션박스·BDU (MX)",
                    "detail": "멕시코 몬테레이 법인·GM 북미 조립공장 공급 연동",
                    "hs_code": "853710",
                    "source": "country",
                    "countries": ["MX"],
                    "role_badge": "멕시코법인",
                },
                {
                    "id": "yh_na_8504",
                    "group": "전기차 전력변환",
                    "label": "북미향 · 전력변환기·OBC (US+MX)",
                    "detail": "전기차 컨버터·FDC·OBC·PDU 북미 수요",
                    "hs_code": "850440",
                    "source": "country",
                    "countries": ["US", "MX"],
                    "role_badge": "EV 전장",
                },
                {
                    "id": "yh_cn_8537",
                    "group": "중국 심양법인",
                    "label": "중국향 · 정션박스·전장 (CN)",
                    "detail": "중국 심양공장·현지 완성차 전장 수요 연동",
                    "hs_code": "853710",
                    "source": "country",
                    "countries": ["CN"],
                    "role_badge": "중국법인",
                },
            ],
        },
        "factory_note": "DART 2026.09 '생산설비의 현황' 기준 국내 제조공장은 충남 아산시(둔포면 본사공장 + 2026년 신규 취득 아산 2공장)입니다. 용인 기흥·아산밸리로140은 기술연구소이므로 제외했습니다. (해외: 중국 심양, 멕시코 몬테레이)",
        "trade_note": "아산 1·2공장 직접통관(시군구 API)과 핵심 해외 거점(미국·멕시코 GM, 중국 심양)별 수출입을 품목 단위로 쪼개어 제공합니다.",
    },
    "035900": {
        "industry_label": "엔터테인먼트·미디어",
        "categories": ["미디어"],
        "keywords": ["엔터", "음반", "케이팝", "k-pop", "콘서트", "기획사", "jyp", "하이브", "스트레이", "트와이스", "엔터테인먼트"],
        "hs_codes": [
            {"code": "852349", "label": "기록된 광학매체 (CD·실물 음반)", "focus_countries": ["JP", "US", "CN", "TW"]},
        ],
        "factories": [],
        "export_profile": {
            "export_share_pct": 57.7,
            "prev_export_share_pct": 57.2,
            "export_type": "service_mix",
            "export_type_label": "고수출 (음반 31.5% · MD 25.6% · 콘서트 19.5%)",
            "is_high_export": True,
            "basis": "2026.09 분기보고서 연결 기준 (해외 3,674억 / 총매출 6,366억 · 실물음반+음원 31.5%)",
            "note": "콘서트(19.5%)·MD(25.6%)·광고/기타(23.3%) 등 비통관/서비스 비중이 68.5%에 달하므로, 실물 CD(HS 8523.49)를 일본(Sony Music)·미국(Republic)·중국(TME) 유통 권역별로 쪼개어 확인합니다.",
        },
        "trade_model": {
            "title": "글로벌 3대 유통사 권역별 실물 음반(CD) 분해 모델",
            "subtitle": "DART 2026.09 매출 구성(음반/음원 31.5% · MD 25.6% · 콘서트 19.5% · 광고/출연/기타 23.3%) 중 실물 통관 대상인 CD(HS 8523.49)를 핵심 3대 해외 유통사 권역별로 쪼개어 산출합니다.",
            "composite": {
                "id": "jyp_core3_cd",
                "label": "핵심 3대 유통국 실물 음반 합계 (JP+US+CN)",
                "detail": "일본(Sony Music) + 미국(Republic Records) + 중국(TME) HS 8523.49 합산",
                "hs_code": "852349",
                "include_ids": ["jyp_jp_cd", "jyp_us_cd", "jyp_cn_cd"],
                "formula_note": "일본(JP) + 미국(US) + 중국(CN) 실물 음반 CD(HS 8523.49) 합산 ($M)",
            },
            "channels": [
                {
                    "id": "jyp_jp_cd",
                    "group": "글로벌 음반 유통",
                    "label": "일본향 · 실물 음반 CD (JP)",
                    "detail": "Sony Music Japan 유통 · TWICE·Stray Kids·NiziU 핵심 팬덤 시장",
                    "hs_code": "852349",
                    "source": "country",
                    "countries": ["JP"],
                    "role_badge": "핵심 정합",
                },
                {
                    "id": "jyp_us_cd",
                    "group": "글로벌 음반 유통",
                    "label": "미국향 · 실물 음반 CD (US)",
                    "detail": "Republic Records 유통 · 북미 스타디움 투어·MD 동반",
                    "hs_code": "852349",
                    "source": "country",
                    "countries": ["US"],
                    "role_badge": "북미 유통",
                },
                {
                    "id": "jyp_cn_cd",
                    "group": "글로벌 음반 유통",
                    "label": "중국향 · 실물 음반 CD (CN)",
                    "detail": "TME 유통 · 중화권 음반 공구 및 출하 추세",
                    "hs_code": "852349",
                    "source": "country",
                    "countries": ["CN"],
                    "role_badge": "중화권",
                },
            ],
        },
        "factory_note": "음반 제조는 외주·유통(드림어스컴퍼니·Republic Records·Sony Music·TME) 구조이며, 콘서트·음원·MD 등 비통관 매출 비중이 커 실물 CD(HS 8523.49)를 핵심 3개 수출국별로 분해해 제공합니다.",
        "trade_note": "실물 음반(CD 등) 기준 HS 8523.49의 핵심 3국(일본·미국·중국)별 수출입 분해 통계입니다. 음원 스트리밍·콘서트·IP 로열티는 상품통계에 포함되지 않습니다.",
    },
    "260970": {
        "industry_label": "음식료·식품소재",
        "categories": ["음식료"],
        "keywords": ["음식료", "식품", "라면", "소스", "조미료", "스프", "불닭", "K-푸드", "삼양", "소재"],
        "hs_codes": [
            {"code": "190230", "label": "라면·인스턴트 면류 (삼양 4개 거점 간접수출)", "focus_countries": ["US", "CN", "JP", "NL"]},
            {"code": "210390", "label": "소스·혼합조미료·시즈닝 (원주→중국 등 해외)", "focus_countries": ["CN", "US", "JP"]},
        ],
        "factories": [
            {"sido_cd": "48", "sgg_match": "밀양시", "label": "경남 밀양시", "role": "삼양 밀양 1·2공장 (라면)"},
            {"sido_cd": "51", "sgg_match": "원주시", "label": "강원 원주시", "role": "삼양 원주공장 (라면+중국향 소스)"},
            {"sido_cd": "52", "sgg_match": "익산시", "label": "전북 익산시", "role": "삼양 익산공장 (라면)"},
            {"sido_cd": "11", "sgg_match": "성북구", "label": "서울 성북구", "role": "삼양 본사 통관분 (라면)"},
            {"sido_cd": "43", "sgg_match": "청주시", "label": "충북 청주시", "role": "에스앤디 오송공장 (직접수출 참고)"},
        ],
        "export_profile": {
            "export_share_pct": 0.0,
            "indirect_high": True,
            "export_type": "indirect_high",
            "export_type_label": "간접수출 고비중 (삼양 국내 라면 + 원주→중국 소스)",
            "is_high_export": True,
            "basis": "DART 2026.09 국내 직판 100% + 12/30 삼양식품 IR 확인 (국내 4거점 라면 + 원주공장 경유 중국 자싱 소스 납품)",
            "note": "에스앤디(청주 오송) 원료가 ① 삼양식품 국내 4개 거점(밀양·원주·익산·성북) 라면 수출(HS 1902.30)과 ② 삼양 원주공장 소스 제조→중국 자싱 공장 등 해외 수출(HS 2103.90)로 이어지므로, 두 경로를 쪼개어 합산 산출합니다.",
        },
        "trade_model": {
            "title": "삼양식품 국내 4개 거점 라면 + 원주공장 해외(중국) 소스 분해 모델",
            "subtitle": "12/30 삼양식품 IR 교차검증 반영: 에스앤디(오송) 원료 납품 경로를 ① 삼양 국내 4개 거점 라면 수출(밀양·원주·익산·성북 HS 1902.30)과 ② 삼양 원주공장→중국 자싱 공장 등 소스 수출(원주 HS 2103.90)로 쪼개어 합산 선행지표를 산출합니다.",
            "composite": {
                "id": "snd_composite_model",
                "label": "★ 복합 선행모델 (4거점 라면 + 원주 소스)",
                "detail": "삼양 4개 거점 라면(밀양·원주·익산·성북 HS 1902.30) + 원주 해외 소스(HS 2103.90) 합산",
                "hs_code": "190230+210390",
                "include_ids": ["snd_miryang_1902", "snd_wonju_1902", "snd_iksan_1902", "snd_seongbuk_1902", "snd_wonju_2103"],
                "formula_note": "4개 거점 라면(HS 1902.30) + 원주 소스(HS 2103.90) 단순 합산 ($M)",
            },
            "subtotals": [
                {
                    "id": "snd_4hubs_ramen",
                    "group": "국내 라면 납품 (소계)",
                    "label": "삼양 국내 라면 4개 거점 소계",
                    "detail": "밀양·원주·익산·성북구 HS 1902.30 합산 (국내생산 라면 납품분)",
                    "hs_code": "190230",
                    "include_ids": ["snd_miryang_1902", "snd_wonju_1902", "snd_iksan_1902", "snd_seongbuk_1902"],
                    "role_badge": "라면 소계",
                },
            ],
            "channels": [
                {
                    "id": "snd_miryang_1902",
                    "group": "국내 라면 납품 (삼양)",
                    "label": "경남 밀양시 · 라면",
                    "detail": "삼양 밀양 1·2공장 (불닭 글로벌 수출 핵심 거점)",
                    "hs_code": "190230",
                    "source": "sigungu",
                    "sido_cd": "48",
                    "sgg_match": "밀양시",
                    "role_badge": "수출 주력",
                },
                {
                    "id": "snd_wonju_1902",
                    "group": "국내 라면 납품 (삼양)",
                    "label": "강원 원주시 · 라면",
                    "detail": "삼양 원주공장 면류 수출 (가동률 101%)",
                    "hs_code": "190230",
                    "source": "sigungu",
                    "sido_cd": "51",
                    "sgg_match": "원주시",
                    "role_badge": "국내 면류",
                },
                {
                    "id": "snd_iksan_1902",
                    "group": "국내 라면 납품 (삼양)",
                    "label": "전북 익산시 · 라면",
                    "detail": "삼양 익산공장 면류 수출 (가동률 119%)",
                    "hs_code": "190230",
                    "source": "sigungu",
                    "sido_cd": "52",
                    "sgg_match": "익산시",
                    "role_badge": "국내 면류",
                },
                {
                    "id": "snd_seongbuk_1902",
                    "group": "국내 라면 납품 (삼양)",
                    "label": "서울 성북구 · 라면",
                    "detail": "삼양식품 본사 통관분 (HS 1902.30)",
                    "hs_code": "190230",
                    "source": "sigungu",
                    "sido_cd": "11",
                    "sgg_match": "성북구",
                    "role_badge": "본사 통관",
                },
                {
                    "id": "snd_wonju_2103",
                    "group": "중국 등 해외 소스 납품",
                    "label": "강원 원주시 · 소스 (중국향 핵심)",
                    "detail": "에스앤디 원료→삼양 원주공장 소스 제조→중국 자싱 공장 등 해외 수출",
                    "hs_code": "210390",
                    "source": "sigungu",
                    "sido_cd": "51",
                    "sgg_match": "원주시",
                    "role_badge": "중국 자싱",
                },
                {
                    "id": "snd_cheongju_2103",
                    "group": "자체 직접수출 참고",
                    "label": "충북 청주시 · 소스",
                    "detail": "에스앤디 오송 본사·공장 직접통관 (국내 직판 100%라 극소수)",
                    "hs_code": "210390",
                    "source": "sigungu",
                    "sido_cd": "43",
                    "sgg_match": "청주시",
                    "role_badge": "직수출 참고",
                },
            ],
        },
        "default_scope": "national",
        "factory_note": "에스앤디(충북 청주 오송)는 국내 직판 100% 구조이며, 12/30 삼양식품 IR 확인에 따라 ① 국내 라면 4개 거점(밀양·원주·익산·성북 HS 1902.30)과 ② 원주공장→중국 자싱 등 해외 소스(원주 HS 2103.90)를 분리 추적·합산합니다.",
        "trade_note": "삼양식품 4개 라면 수출 거점(HS 1902.30)과 원주 소스 해외수출(HS 2103.90)을 관세청 시군구 공식 API로 매월 자동 분해·합산합니다.",
    },
    "271560": {
        "industry_label": "음식료·제과",
        "categories": ["음식료"],
        "keywords": ["음식료", "제과", "과자", "스낵", "초코파이", "식품", "K-푸드", "오리온", "중국", "베트남"],
        "hs_codes": [
            {"code": "190590", "label": "비스킷·스낵·과자류 (주력 제과)", "focus_countries": ["US", "CN", "JP", "VN", "RU"]},
            {"code": "200520", "label": "감자스낵·감자칩 (포카칩 등)", "focus_countries": ["US", "JP", "CN"]},
            {"code": "180690", "label": "초콜릿과자·파이류 (초코파이 업황)", "focus_countries": ["US", "CN", "JP", "RU"]},
        ],
        "factories": [
            {"sido_cd": "43", "sgg_match": "청주시", "label": "충북 청주시", "role": "청주 4·5공장 (국내 수출 98.6%)"},
            {"sido_cd": "52", "sgg_match": "익산시", "label": "전북 익산시", "role": "익산 2·3공장"},
            {"sido_cd": "41", "sgg_match": "안산시", "label": "경기 안산시", "role": "안산공장"},
        ],
        "export_profile": {
            "export_share_pct": 65.0,
            "direct_export_share_pct": 7.3,
            "export_type": "overseas_mix",
            "export_type_label": "해외 현지생산 65% + 국내 청주공장 수출 7.3%",
            "is_high_export": True,
            "basis": "DART 2026.09 연결 해외법인 ~65%(중국·베트남·러시아) / 국내 별도 수출 712억(스낵 49%·파이 25%·비스킷 19%)",
            "note": "국내 직접수출의 98.6%가 충북 청주 4·5공장에서 발생하며, 연결 실적의 핵심인 해외 법인 권역(베트남·러시아·미국·중국)별 K-제과 수요를 분리해 함께 점검합니다.",
        },
        "trade_model": {
            "title": "국내 3개 공장별 직접수출 + 해외 법인 권역(VN·RU·US·CN) 분해 모델",
            "subtitle": "DART 2026.09 기준 국내 별도 수출(712억: 스낵 49%·파이 25%·비스킷 19%)은 청주 4·5공장이 98.6%를 담당합니다. 국내 공장별 통관과 해외 법인 권역(베트남·러시아·미국·중국) 수요를 쪼개어 산출합니다.",
            "composite": {
                "id": "or_kr3_190590",
                "label": "국내 3개 공장 직접수출 합계 (청주+익산+안산)",
                "detail": "청주 4·5공장 + 익산 2·3공장 + 안산공장 HS 1905.90 합산 (전국의 9.3%)",
                "hs_code": "190590",
                "include_ids": ["or_cj_190590", "or_ik_190590", "or_as_190590"],
                "formula_note": "청주 + 익산 + 안산 국내 3개 공장 제과(HS 1905.90) 합산 ($M)",
            },
            "channels": [
                {
                    "id": "or_cj_190590",
                    "group": "국내 공장 수출",
                    "label": "충북 청주 4·5공장 · 스낵·파이",
                    "detail": "오리온 국내 수출의 98.6% 핵심 거점 (HS 1905.90)",
                    "hs_code": "190590",
                    "source": "sigungu",
                    "sido_cd": "43",
                    "sgg_match": "청주시",
                    "role_badge": "수출 98.6%",
                },
                {
                    "id": "or_cj_200520",
                    "group": "국내 공장 수출",
                    "label": "충북 청주 4·5공장 · 감자스낵",
                    "detail": "포카칩 등 감자스낵 직접수출 (HS 2005.20)",
                    "hs_code": "200520",
                    "source": "sigungu",
                    "sido_cd": "43",
                    "sgg_match": "청주시",
                    "role_badge": "감자스낵",
                },
                {
                    "id": "or_ik_190590",
                    "group": "국내 공장 수출",
                    "label": "전북 익산 2·3공장 · 스낵·비스킷",
                    "detail": "익산공장 (내수 생산 중심, 소규모 직접수출)",
                    "hs_code": "190590",
                    "source": "sigungu",
                    "sido_cd": "52",
                    "sgg_match": "익산시",
                    "role_badge": "내수 중심",
                },
                {
                    "id": "or_as_190590",
                    "group": "국내 공장 수출",
                    "label": "경기 안산공장 · 스낵·파이",
                    "detail": "안산공장 (내수 생산 중심, 소규모 직접수출)",
                    "hs_code": "190590",
                    "source": "sigungu",
                    "sido_cd": "41",
                    "sgg_match": "안산시",
                    "role_badge": "내수 중심",
                },
                {
                    "id": "or_vnru_190590",
                    "group": "해외 법인 권역",
                    "label": "베트남·러시아향 · 스낵·과자 (VN+RU)",
                    "detail": "호치민·하노이·트베르·노보시비르스크 법인 권역 수요",
                    "hs_code": "190590",
                    "source": "country",
                    "countries": ["VN", "RU"],
                    "role_badge": "고성장 권역",
                },
                {
                    "id": "or_us_190590",
                    "group": "해외 법인 권역",
                    "label": "미국향 · 스낵·과자 (US)",
                    "detail": "북미 코스트코·K-스낵 주력 수출시장",
                    "hs_code": "190590",
                    "source": "country",
                    "countries": ["US"],
                    "role_badge": "북미 K-스낵",
                },
                {
                    "id": "or_cn_190590",
                    "group": "해외 법인 권역",
                    "label": "중국향 · 스낵·과자 (CN)",
                    "detail": "중국 4개 법인 현지생산 중심 (춘절 계절성 유의)",
                    "hs_code": "190590",
                    "source": "country",
                    "countries": ["CN"],
                    "role_badge": "현지 생산",
                },
                {
                    "id": "or_kr_180690",
                    "group": "품목 업황 참고",
                    "label": "전국 · 초콜릿과자·파이류",
                    "detail": "초코파이·초콜릿 코팅 제과 업황 (HS 1806.90)",
                    "hs_code": "180690",
                    "source": "national",
                    "role_badge": "파이 업황",
                },
            ],
        },
        "factory_note": "DART 2026.09 '공장 현황' 기준 국내 제조공장 3개 지역(청주 4·5공장, 익산 2·3공장, 안산공장)으로 분류했습니다. 국내 직접수출의 98.6%가 청주공장에 집중되어 있으며, 중국·베트남·러시아 8개 해외공장 현지생산분은 권역별 수요 지표로 보조 추적합니다.",
        "trade_note": "국내 3개 공장별 직접통관(청주·익산·안산)과 해외 핵심 법인 권역(베트남·러시아·미국·중국)별 수출을 쪼개어 제공합니다.",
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
        "trade_model": company_cfg.get("trade_model") or base.get("trade_model") or None,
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
    country_monthly: dict[str, dict[str, int]] = {}
    for cc in picked_ccs:
        ym_map = country_ym_exp.get(cc, {})
        country_monthly[cc] = {ym: int(ym_map.get(ym, 0)) for ym in months_sorted if ym_map.get(ym, 0) > 0}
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
        "country_monthly": country_monthly,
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

    # 선형 회귀 선행 추정 모델 (레벨 상관 r >= 0.70 & 5분기 이상 매칭 시 자동 산출)
    regression: dict[str, Any] | None = None
    if len(matched_qs) >= 5 and pearson_r is not None and pearson_r >= 0.70:
        rx = [full_q_exp[p] / 1e6 for p in matched_qs]  # $M
        ry = [q_rev[p] / 1e8 for p in matched_qs]       # 억 원
        mx = sum(rx) / len(rx)
        my = sum(ry) / len(ry)
        var_x = sum((x - mx) ** 2 for x in rx)
        if var_x > 0:
            slope = sum((x - mx) * (y - my) for x, y in zip(rx, ry)) / var_x
            intercept = my - slope * mx
            ape_list = [abs(y - (slope * x + intercept)) / abs(y) * 100.0 for x, y in zip(rx, ry) if y != 0]
            mape_pct = round(sum(ape_list) / len(ape_list), 2) if ape_list else None
            r2 = round(pearson_r * pearson_r, 3)
            est_q_exp_musd: float | None = None
            est_rev_eok: float | None = None
            est_rev_qoq: float | None = None
            if leading_signal and leading_signal.get("months_count"):
                mc = int(leading_signal["months_count"])
                est_q_exp_musd = round((float(leading_signal["exp_dlr"]) / mc * 3.0) / 1e6, 1)
                est_rev_eok = round(slope * est_q_exp_musd + intercept, 1)
                last_rev_eok = q_rev.get(last_reported_p, 0) / 1e8 if last_reported_p else 0
                if last_rev_eok > 0:
                    est_rev_qoq = round((est_rev_eok - last_rev_eok) / last_rev_eok * 100.0, 1)
            regression = {
                "slope": round(slope, 3),
                "intercept": round(intercept, 1),
                "r2": r2,
                "mape_pct": mape_pct,
                "est_q_exp_musd": est_q_exp_musd,
                "est_rev_eok": est_rev_eok,
                "est_rev_qoq": est_rev_qoq,
            }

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
        "regression": regression,
        "quarterly_rows": rows,
    }


def _summarize_monthly_channel(
    monthly_list: list[dict[str, Any]],
    quarters: list[dict[str, Any]],
) -> dict[str, Any]:
    """월별 수출 시계열에서 최근 12M 합계·YoY·최신월·QoQ 정합성을 표준 포맷으로 요약합니다."""
    if not monthly_list:
        return {}
    by_ym = {m["ym"]: m for m in monthly_list}
    months = sorted(by_ym.keys())[-24:]
    norm_monthly: list[dict[str, Any]] = []
    for ym in months:
        cur = by_ym[ym]
        prev = by_ym.get(_shift_ym(ym, -12))
        row: dict[str, Any] = {
            "ym": ym,
            "label": cur.get("label") or f"{ym[2:4]}.{ym[4:6]}",
            "exp_dlr": int(cur.get("exp_dlr") or 0),
            "imp_dlr": int(cur.get("imp_dlr") or 0),
            "bal_dlr": int(cur.get("bal_dlr") if cur.get("bal_dlr") is not None else (int(cur.get("exp_dlr") or 0) - int(cur.get("imp_dlr") or 0))),
            "exp_yoy": _yoy(int(cur.get("exp_dlr") or 0), int(prev.get("exp_dlr") or 0) if prev else None),
        }
        if cur.get("exp_cnt") is not None:
            row["exp_cnt"] = int(cur.get("exp_cnt") or 0)
        norm_monthly.append(row)

    rec12 = months[-12:]
    prev12 = [_shift_ym(ym, -12) for ym in rec12]
    rec12_exp = sum(int(by_ym[ym].get("exp_dlr") or 0) for ym in rec12)
    rec12_imp = sum(int(by_ym[ym].get("imp_dlr") or 0) for ym in rec12)
    rec12_cnt = sum(int(by_ym[ym].get("exp_cnt") or 0) for ym in rec12) if any(by_ym[ym].get("exp_cnt") is not None for ym in rec12) else None
    has_prev12 = any(ym in by_ym for ym in prev12)
    prev12_exp = sum(int((by_ym.get(ym) or {}).get("exp_dlr") or 0) for ym in prev12) if has_prev12 else None
    latest = norm_monthly[-1]
    return {
        "latest_ym": latest["ym"],
        "latest_label": latest["label"],
        "latest_exp": latest["exp_dlr"],
        "latest_yoy": latest.get("exp_yoy"),
        "latest_cnt": latest.get("exp_cnt"),
        "rec12_exp": rec12_exp,
        "rec12_imp": rec12_imp,
        "rec12_bal": rec12_exp - rec12_imp,
        "rec12_cnt": rec12_cnt,
        "rec12_exp_yoy": _yoy(rec12_exp, prev12_exp),
        "monthly": norm_monthly,
        "alignment": compute_trade_revenue_alignment(norm_monthly, quarters),
    }


def _sum_channel_monthlies(series_list: list[list[dict[str, Any]]]) -> list[dict[str, Any]]:
    agg: dict[str, dict[str, Any]] = {}
    has_cnt = any(any(m.get("exp_cnt") is not None for m in lst) for lst in series_list)
    for lst in series_list:
        for m in lst:
            ym = m["ym"]
            slot = agg.setdefault(
                ym,
                {
                    "ym": ym,
                    "label": m.get("label") or f"{ym[2:4]}.{ym[4:6]}",
                    "exp_dlr": 0,
                    "imp_dlr": 0,
                    "bal_dlr": 0,
                    **({"exp_cnt": 0} if has_cnt else {}),
                },
            )
            slot["exp_dlr"] += int(m.get("exp_dlr") or 0)
            slot["imp_dlr"] += int(m.get("imp_dlr") or 0)
            slot["bal_dlr"] += int(m.get("bal_dlr") or 0)
            if has_cnt:
                slot["exp_cnt"] = slot.get("exp_cnt", 0) + int(m.get("exp_cnt") or 0)
    return [agg[ym] for ym in sorted(agg.keys())]


def build_company_trade_model(
    model_spec: dict[str, Any],
    trade_cache: dict[str, Any],
    sido_hs_data: dict[tuple[str, str], dict[str, dict[str, dict[str, Any]]]],
    quarters: list[dict[str, Any]],
    prev_model: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    """기업별 세부 수출입 공급망 분해 모델(개별 채널·소계·복합 선행지표)을 조립합니다."""
    if not model_spec or not model_spec.get("channels"):
        return None

    prev_ch_by_id: dict[str, dict[str, Any]] = {}
    if prev_model:
        for ch in prev_model.get("channels") or []:
            if ch.get("id"):
                prev_ch_by_id[ch["id"]] = ch

    built_channels: list[dict[str, Any]] = []
    ch_by_id: dict[str, dict[str, Any]] = {}

    for spec in model_spec.get("channels") or []:
        cid = spec["id"]
        hc = str(spec.get("hs_code") or "").strip()
        src = spec.get("source", "national")
        raw_monthly: list[dict[str, Any]] = []

        if src == "sigungu":
            sido_cd = str(spec.get("sido_cd") or "").strip()
            sgg_match = str(spec.get("sgg_match") or "").strip()
            by_sgg = sido_hs_data.get((sido_cd, hc)) or {}
            nat_months = [m["ym"] for m in (trade_cache.get(hc, {}).get("monthly") or [])]
            agg_ym: dict[str, dict[str, Any]] = {}
            matched_sggs: list[str] = []
            for sgg_nm, ym_map in by_sgg.items():
                if sgg_match and sgg_match in sgg_nm:
                    matched_sggs.append(sgg_nm)
                    for ym, v in ym_map.items():
                        slot = agg_ym.setdefault(
                            ym,
                            {"ym": ym, "label": v["label"], "exp_dlr": 0, "imp_dlr": 0, "bal_dlr": 0, "exp_cnt": 0},
                        )
                        slot["exp_dlr"] += int(v.get("exp_dlr") or 0)
                        slot["imp_dlr"] += int(v.get("imp_dlr") or 0)
                        slot["bal_dlr"] += int(v.get("bal_dlr") or 0)
                        slot["exp_cnt"] += int(v.get("exp_cnt") or 0)
            if agg_ym:
                all_yms = sorted(set(nat_months) | set(agg_ym.keys()))[-24:]
                raw_monthly = [
                    agg_ym.get(ym) or {"ym": ym, "label": f"{ym[2:4]}.{ym[4:6]}", "exp_dlr": 0, "imp_dlr": 0, "bal_dlr": 0, "exp_cnt": 0}
                    for ym in all_yms
                ]
            elif cid in prev_ch_by_id and prev_ch_by_id[cid].get("monthly"):
                raw_monthly = prev_ch_by_id[cid]["monthly"]

        elif src == "country":
            ccs = list(spec.get("countries") or [])
            hc_data = trade_cache.get(hc) or {}
            cm = hc_data.get("country_monthly") or {}
            nat_months = [m["ym"] for m in (hc_data.get("monthly") or [])]
            if nat_months and any(cc in cm for cc in ccs):
                for ym in nat_months[-24:]:
                    exp_sum = sum(int((cm.get(cc) or {}).get(ym, 0)) for cc in ccs)
                    raw_monthly.append(
                        {"ym": ym, "label": f"{ym[2:4]}.{ym[4:6]}", "exp_dlr": exp_sum, "imp_dlr": 0, "bal_dlr": exp_sum}
                    )
            elif cid in prev_ch_by_id and prev_ch_by_id[cid].get("monthly"):
                raw_monthly = prev_ch_by_id[cid]["monthly"]

        elif src == "national":
            hc_data = trade_cache.get(hc) or {}
            if hc_data.get("monthly"):
                raw_monthly = hc_data["monthly"]
            elif cid in prev_ch_by_id and prev_ch_by_id[cid].get("monthly"):
                raw_monthly = prev_ch_by_id[cid]["monthly"]

        if not raw_monthly:
            continue

        summary = _summarize_monthly_channel(raw_monthly, quarters)
        ch_obj = {
            "id": cid,
            "kind": "channel",
            "group": spec.get("group", ""),
            "label": spec.get("label", cid),
            "detail": spec.get("detail", ""),
            "hs_code": hc,
            "source": src,
            "role_badge": spec.get("role_badge", ""),
            "countries": spec.get("countries") or [],
            **summary,
        }
        built_channels.append(ch_obj)
        ch_by_id[cid] = ch_obj

    if not built_channels:
        return None

    # 소계(subtotals) 조립
    built_subtotals: list[dict[str, Any]] = []
    for sub in model_spec.get("subtotals") or []:
        inc_series = [ch_by_id[i]["monthly"] for i in (sub.get("include_ids") or []) if i in ch_by_id]
        if not inc_series:
            continue
        summed = _sum_channel_monthlies(inc_series)
        summary = _summarize_monthly_channel(summed, quarters)
        sub_obj = {
            "id": sub["id"],
            "kind": "subtotal",
            "group": sub.get("group", "소계"),
            "label": sub.get("label", sub["id"]),
            "detail": sub.get("detail", ""),
            "hs_code": sub.get("hs_code", ""),
            "source": "composite",
            "role_badge": sub.get("role_badge", "소계"),
            "include_ids": list(sub.get("include_ids") or []),
            **summary,
        }
        built_subtotals.append(sub_obj)
        ch_by_id[sub["id"]] = sub_obj

    # 복합 선행지표(composite) 조립
    composite_obj: dict[str, Any] | None = None
    comp_spec = model_spec.get("composite")
    if comp_spec:
        inc_ids = list(comp_spec.get("include_ids") or [])
        inc_series = [ch_by_id[i]["monthly"] for i in inc_ids if i in ch_by_id]
        if inc_series:
            summed = _sum_channel_monthlies(inc_series)
            summary = _summarize_monthly_channel(summed, quarters)
            composite_obj = {
                "id": comp_spec.get("id", "composite"),
                "kind": "composite",
                "group": "복합 선행지표",
                "label": comp_spec.get("label", "복합 선행지표"),
                "detail": comp_spec.get("detail", ""),
                "hs_code": comp_spec.get("hs_code", ""),
                "source": "composite",
                "role_badge": "복합 모델",
                "formula_note": comp_spec.get("formula_note", ""),
                "include_ids": inc_ids,
                **summary,
            }
            comp_12m = composite_obj.get("rec12_exp") or 0
            if comp_12m > 0:
                for ch in built_channels + built_subtotals:
                    if ch["id"] in inc_ids or (ch.get("kind") == "subtotal"):
                        ch["share_of_model_pct"] = round((ch.get("rec12_exp") or 0) / comp_12m * 100.0, 1)

    return {
        "title": model_spec.get("title", "세부 수출입 공급망 분해 모델"),
        "subtitle": model_spec.get("subtitle", ""),
        "composite": composite_obj,
        "subtotals": built_subtotals,
        "channels": built_channels,
    }


def enrich_dashboard(dashboard: dict[str, Any], fetch_trade: bool = True) -> dict[str, Any]:
    """
    dashboard_data.json에 산업 리포트 풀, 기업별 업종/공장 프로필, 전국 + 공장 시군구별 수출입동향 및 세부 공급망 분해 모델을 주입합니다.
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

    # 2. 기업별 업종·공장 프로필 & 산업 리포트 매칭 & 필요한 (HS코드, 시도코드, 국가코드) 목록 수집
    unique_hs_specs: dict[str, dict[str, Any]] = {}
    unique_sido_hs: set[tuple[str, str]] = set()
    needed_country_by_hs: dict[str, set[str]] = {}

    def _register_hs(hc: str, label: str = "", countries: list[str] | None = None) -> None:
        if not hc:
            return
        prev_spec = unique_hs_specs.get(hc)
        if not prev_spec:
            unique_hs_specs[hc] = {
                "code": hc,
                "label": label or hc,
                "focus_countries": list(countries or []),
            }
        else:
            for fc in countries or []:
                if fc not in prev_spec["focus_countries"]:
                    prev_spec["focus_countries"].append(fc)

    for code in order:
        c_obj = companies.get(code)
        if not c_obj:
            continue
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
            _register_hs(hc, hs_spec.get("label", hc), hs_spec.get("focus_countries"))
            if not hs_spec.get("national_only"):
                for fac in sp.get("factories") or []:
                    sido_cd = str(fac.get("sido_cd") or "").strip()
                    if sido_cd:
                        unique_sido_hs.add((sido_cd, hc))

        tm_spec = sp.get("trade_model") or {}
        for ch in tm_spec.get("channels") or []:
            hc = str(ch.get("hs_code") or "").strip()
            ccs = list(ch.get("countries") or [])
            _register_hs(hc, ch.get("label", hc), ccs)
            if ch.get("source") == "sigungu":
                sido_cd = str(ch.get("sido_cd") or "").strip()
                if sido_cd and hc:
                    unique_sido_hs.add((sido_cd, hc))
            elif ch.get("source") == "country" and hc:
                needed_country_by_hs.setdefault(hc, set()).update(ccs)

    # 3. 관세청 전국 + 시군구별 수출입동향 수집
    trade_cache: dict[str, Any] = dict(dashboard.get("hs_trade_cache") or {})
    sido_hs_data: dict[tuple[str, str], dict[str, dict[str, dict[str, Any]]]] = {}

    if fetch_trade and unique_hs_specs:
        data_key = fetch_dart.load_env_key("DATA_GO_KR_API_KEY")
        if data_key:
            print(
                f"[수출입동향] 관세청 API 조회 중 — 전국 {len(unique_hs_specs)}개 HS품목, "
                f"공장·거점 시군구 {len(unique_sido_hs)}개 (시도×HS)...",
                flush=True,
            )

            today_prefix = dt.date.today().isoformat()
            need_hs: list[dict[str, Any]] = []
            for s in unique_hs_specs.values():
                hc = s["code"]
                cached_entry = trade_cache.get(hc)
                cm = (cached_entry or {}).get("country_monthly") or {}
                req_ccs = needed_country_by_hs.get(hc) or set()
                has_needed_cc = all(cc in cm for cc in req_ccs)
                is_fresh = (
                    cached_entry is not None
                    and (cached_entry.get("updated_at") or "").startswith(today_prefix)
                    and len(cached_entry.get("monthly") or []) >= 24
                    and has_needed_cc
                )
                if not is_fresh:
                    need_hs.append(s)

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

            # 3B. 공장·거점 시도×HS 시군구별 수출입실적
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

    def _qoq_score(al: dict[str, Any]) -> float:
        qr = al.get("qoq_corr_r")
        qp = al.get("qoq_match_pct")
        pr = al.get("pearson_r")
        return (
            (0.55 * float(qr) if qr is not None else -0.5)
            + (0.55 * (float(qp) / 100.0) if qp is not None else 0.0)
            + (0.30 * float(pr) if pr is not None else 0.0)
        )

    # 4. 기업별 trade_data + trade_model 조립 및 QoQ 정합성 산출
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
            entry = {k: v for k, v in trade_cache[hc].items() if k != "country_monthly"}
            if hs_spec.get("label"):
                entry["label"] = hs_spec["label"]

            nat_map = {m["ym"]: m for m in (entry.get("monthly") or [])}
            nat_align = compute_trade_revenue_alignment(entry.get("monthly") or [], quarters)
            entry["alignment"] = nat_align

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
                    preserved = prev_trade_by_hs[hc]["regional"]
                    for reg in preserved:
                        reg["alignment"] = compute_trade_revenue_alignment(reg.get("monthly") or [], quarters)
                    entry["regional"] = preserved

                for reg in entry.get("regional") or []:
                    ra = reg.get("alignment") or {}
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

        # 4B. 기업별 세부 공급망 분해 모델(trade_model) 조립
        tm_spec = sp.get("trade_model")
        built_tm = build_company_trade_model(
            tm_spec,
            trade_cache,
            sido_hs_data,
            quarters,
            prev_model=c_obj.get("trade_model"),
        ) if tm_spec else None
        if built_tm:
            c_obj["trade_model"] = built_tm
            # 세부 분해 모델의 복합지표 및 유의미 채널(연 $5M 이상)을 최우선 평가
            model_best: tuple[float, dict[str, Any]] | None = None
            comp_ch = built_tm.get("composite")
            if comp_ch and comp_ch.get("alignment"):
                ca = comp_ch["alignment"]
                c_score = _qoq_score(ca) + (0.18 if ca.get("grade") == "높음" else 0.05)
                model_best = (
                    c_score,
                    {
                        "hs_code": comp_ch.get("hs_code", ""),
                        "hs_label": comp_ch.get("label", ""),
                        "scope": "model",
                        "channel_id": comp_ch.get("id", ""),
                        "region_label": comp_ch.get("label", ""),
                        "months_count": len(comp_ch.get("monthly") or []),
                        "rec12_exp": comp_ch.get("rec12_exp"),
                        "rec12_exp_yoy": comp_ch.get("rec12_exp_yoy"),
                        "alignment": ca,
                    },
                )
            for ch in built_tm.get("channels") or []:
                if (ch.get("rec12_exp") or 0) < 5_000_000:
                    continue
                cha = ch.get("alignment") or {}
                ch_score = _qoq_score(cha)
                if model_best is None or ch_score > model_best[0]:
                    model_best = (
                        ch_score,
                        {
                            "hs_code": ch.get("hs_code", ""),
                            "hs_label": ch.get("label", ""),
                            "scope": "model",
                            "channel_id": ch.get("id", ""),
                            "region_label": ch.get("label", ""),
                            "months_count": len(ch.get("monthly") or []),
                            "rec12_exp": ch.get("rec12_exp"),
                            "rec12_exp_yoy": ch.get("rec12_exp_yoy"),
                            "alignment": cha,
                        },
                    )
            if model_best is not None:
                best_candidate = model_best
                built_tm["default_channel_id"] = model_best[1].get("channel_id") or (comp_ch.get("id") if comp_ch else "")
        else:
            c_obj.pop("trade_model", None)

        # 기업별 수출입동향 점검 요약 (trade_audit — 세부 모델 + QoQ 중심)
        ep = sp.get("export_profile") or {}
        if not (sp.get("hs_codes") or []):
            c_obj["trade_audit"] = {
                "status": "non_trade",
                "status_label": "비대상 (금융·서비스)",
                "hs_count": 0,
                "channel_count": 0,
                "export_profile": ep,
            }
        elif not t_items:
            c_obj["trade_audit"] = {
                "status": "missing",
                "status_label": "미수집",
                "hs_count": 0,
                "channel_count": 0,
                "export_profile": ep,
            }
        else:
            best = best_candidate[1] if best_candidate else {}
            ba = best.get("alignment") or {}
            ch_cnt = len((built_tm or {}).get("channels") or [])
            c_obj["trade_audit"] = {
                "status": "ok",
                "status_label": "정상 반영",
                "hs_count": len(t_items),
                "channel_count": ch_cnt,
                "model_title": (built_tm or {}).get("title", ""),
                "has_regional": any(bool(t.get("regional")) for t in t_items),
                "best_hs_code": best.get("hs_code", ""),
                "best_hs_label": best.get("hs_label", ""),
                "best_scope": best.get("scope", "national"),
                "best_channel_id": best.get("channel_id", ""),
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
                "regression": ba.get("regression"),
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
