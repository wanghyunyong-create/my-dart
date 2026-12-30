# 나만의 DART (MY DART)

관심 상장기업의 최근 12개 분기 연결 실적, 주간 주가, 잠정실적 공시일, 손익계산서 및 영업이익 증감 요인(폭포 차트), 실적 브리핑을 한눈에 보는 대시보드입니다.

- **웹 상시 접속 (GitHub Pages)**: https://wanghyunyong-create.github.io/my-dart/
- **자동 업데이트**: GitHub Actions가 매일 오전 7:30(KST) 및 평일 오후 6:30(KST)에 OpenDART·네이버 주가·최신 분기 브리핑을 자동 수집해 배포합니다.
- **관심 종목 변경**: [`config.json`](./config.json)에 종목을 추가/삭제하고 커밋하면 GitHub Actions가 자동으로 데이터를 수집해 웹에 반영합니다.
- **로컬 실행**: `python3 server.py` (로컬에서는 웹 UI에서 실시간 종목 추가/삭제·새로고침·과거 분기 브리핑 조회 가능)
