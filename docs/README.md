# 문서 목록

KorDoc AI v2 의 현행 문서. 앱 소개·설치는 레포 루트 [README.md](../README.md), 개발 규칙(RPC 계약·허용 목록·번들 함정)은 [CLAUDE.md](../CLAUDE.md).

| 문서 | 내용 |
| --- | --- |
| [deploy-policy.md](./deploy-policy.md) | 기관 배포: `policy.json` 기본값·고정, 우클릭 메뉴 일괄 설치(`kordoc-ai.exe --shell-menu`), 공유 폴더(UNC) 제한, PC 준비(PDF 내보내기용 Edge·Chrome, 내장 AI 모델 파일) |
| [security-review.md](./security-review.md) | 보안성 검토 자료: 통신 대상, PC 에 남는 것(앱 데이터 파일 표·작업 흔적 지우기), 실행하는 프로그램, 외부 AI 보호, 입력 방어, 공급망, 한계 |
| [manual/](./manual/00-start.md) | 사용자 설명서(앱의 도움말이 읽는 글, 장마다 한 파일) |
| [challenge/README.md](./challenge/README.md) | AI실험실 챌린지 출품 준비(작업 문서): 심사 기준 대응, 실측 수치와 출처, 수요조사서 초안, 3분 시연 |
| [challenge/benchmark.md](./challenge/benchmark.md) | 한글 공문서 작성 도구 비교 측정(2026-10-10, 비교 도구 익명) |
| [archive/](./archive/README.md) | 현행 아님: v1 기획 문서(PRD·ROADMAP·SPEC, 2026-04) |

라이선스: [LICENSE](../LICENSE)(MIT). 제3자 고지 요약은 [NOTICE](../NOTICE), 패키지별 이름·버전·라이선스 전문은 [THIRD_PARTY_NOTICES.txt](../THIRD_PARTY_NOTICES.txt)(`node scripts/third-party-notices.mjs` 로 만듦).
