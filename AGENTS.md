# MY DART (나만의 DART) — Agent Guide

이 저장소는 국내 상장기업(관심기업 5개년 풀 분석 + 코스피·코스닥 2,581개 전 종목 OpenDART 공식 재무)을 **GitHub Pages + GitHub Actions**로 상시 제공하는 Butler 스타일 4-Zone 투자 워크스페이스입니다.

- **라이브 웹**: https://wanghyunyong-create.github.io/my-dart/
- **저장소**: `wanghyunyong-create/my-dart`

## 핵심 구조

| 파일 / 경로 | 역할 |
| --- | --- |
| `config.json` | 관심기업 목록 및 선택적 오버라이드 (`hs_codes`, `factories`, `industry_categories`, `industry_keywords`) |
| `fetch_dart.py` | 관심기업 5개년(20분기) OpenDART `IS·BS·CF`, 기업개요, 주식총수·자사주, 최근 공시 30건 + 네이버 시세/주봉/리포트/5대 지수 수집 |
| `fetch_krx_dart.py` | 코스피·코스닥 전 종목(~2,581개) 100% OpenDART(`list.json` + `fnlttMultiAcnt.json`) 배치 수집 → `data/krx_all_dart.json.gz` |
| `fetch_industry_trade.py` | 네이버 산업 리포트(~600건) 업종·키워드 매칭 + DART `document.xml` 국내 공장 자동 추출 + 관세청 공식 API 2종(전국 `nitemtrade` + 시군구 `sigunguperprlstperacrs`) |
| `briefing.py` | 분기 실적 브리핑 요약 및 발표일 이후 뉴스 링크 검증 |
| `build_site.py` | 정적 배포 번들(`site/data/dashboard_bundle.json`, `krx_index.json`, `krx_details/00..99.json`) 생성 |
| `server.py` | 로컬 실행용 Python 표준 라이브러리 HTTP 서버 (`/api/*` + 실시간 종목 추가/삭제) |
| `static/` | 프론트엔드 (`index.html`, `styles.css`, `charts.js`, `app.js`, `manifest.json`, `icon.svg`) |
| `.github/workflows/deploy.yml` | 매일 07:30 KST / 평일 18:30 KST 자동 수집 및 GitHub Pages 배포 |

## 환경 변수 (절대 코드·로그에 하드코딩/출력 금지)

- `DART_API_KEY`: OpenDART 공식 인증키
- `DATA_GO_KR_API_KEY`: 공공데이터포털 관세청 수출입 API 인증키 (`nitemtrade` 및 `sigunguperprlstperacrs`)

> Antigravity Remote Agents에서는 **Project Settings > Environment > Environment variables** 또는 CLI `/credentials`에 등록하고, GitHub Actions에서는 **Repository Secrets**에 등록된 값을 사용합니다.

## 개발·검증 규칙

1. **외부 패키지 금지**: 모든 Python 스크립트는 표준 라이브러리만으로 동작해야 합니다. 프론트엔드도 빌드 번들러 없는 순수 HTML/CSS/JS + SVG 차트로 유지합니다.
2. **수출입동향 지역 기준**: 관세청 수출 통계(`sigunguperprlstperacrs`)는 **제조장소 우편번호(공장 소재지)** 기준입니다. 본사(HQ)가 아니라 DART 보고서 `공장 현황` / `생산설비의 현황` 기준 실제 국내 공장(연구소·외주생산 구분)을 사용하세요.
3. **한국 증시 색상 관례**: 상승/양수/개선은 빨간색(`--kr-up`), 하락/음수/악화는 파란색(`--kr-down`)을 사용합니다.
4. **로컬/정적 듀얼 모드 유지**: `static/app.js`는 `localhost`/`127.0.0.1`의 `/api/data`가 있으면 로컬 모드, 그렇지 않으면 정적 번들(`./data/dashboard_bundle.json`)을 로드합니다.
5. **변경 후 검증 명령**:
   ```bash
   python3 -m py_compile fetch_dart.py fetch_krx_dart.py fetch_industry_trade.py briefing.py build_site.py server.py
   python3 build_site.py --out site --repo wanghyunyong-create/my-dart
   ```
6. **배포 최적화**: UI/문서만 수정한 경우 GitHub Actions `deploy.yml`을 `workflow_dispatch` (`skip_fetch=true`)로 실행하면 수십 초 내에 GitHub Pages에 반영됩니다. 해외 러너에서 전 종목 OpenDART 재수집이 느리므로 `data/krx_all_dart.json.gz`를 기본 캐시로 재사용합니다.
