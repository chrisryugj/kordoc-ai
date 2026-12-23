/** 화면 말 사전 — 화면에 쓰지 않는 말(내부 부품 이름·옛 이름·기술 말)과 대신 쓸 말.
 *  시험(terms.test.ts)이 src/components 의 화면 글(한글이 든 글자열·JSX 글)과 도움말 설명서(docs/manual)에서 찾는다. 새 이름으로 바꾸면 옛 이름을 여기 더한다 */
export interface Term { word: RegExp; use: string; why: string }

export const BANNED_TERMS: Term[] = [
  { word: /K팀장/, use: "AI 검토", why: "옛 이름" },
  // 윈도 "명령 프롬프트"는 프로그램 이름이라 둔다
  { word: /(?<!명령 )프롬프트/, use: "저장한 문장", why: "기술 말" },
  { word: /(?<!모든 기능 )전체 화면/, use: "모든 기능 화면", why: "옛 이름 (창을 크게 하는 전체 화면과 헷갈림)" },
  // 구독 연결 안내(ChatGPT Plus·Pro 로 로그인한 Codex)는 상품 이름 그대로 써야 해서, 비유로 쓰는 "ChatGPT 같은" 만 막는다
  { word: /(?:ChatGPT|챗GPT)\s*같은/, use: "AI", why: "남의 상품 이름을 빗대 쓰지 않음" },
  { word: /\brhwp\b/i, use: "한글 편집기", why: "내부 부품 이름" },
  { word: /사이드카|sidecar/i, use: "문서 엔진", why: "내부 말" },
  { word: /\bWASM\b|웹어셈블리/i, use: "(쓰지 않음)", why: "내부 말" },
  { word: /\bRPC\b/, use: "(쓰지 않음)", why: "내부 말" },
  { word: /lineseg|linesegarray/i, use: "줄 배치 정보", why: "내부 말" },
  { word: /폴백|fallback/i, use: "대신", why: "기술 말" },
  { word: /[—–]/, use: "쌍점(:)·가운뎃점(·)·마침표", why: "화면 글 줄표 금지" },
  // 설정 화면의 칸 이름은 "저장 위치" 하나다 (PDF 작업·합치기 창만 "설정의 저장 폴더"라 불러 설정에서 그 이름을 찾게 했다)
  { word: /설정의 저장 폴더/, use: "설정의 저장 위치", why: "설정 칸 이름과 다름" },
  // 왼쪽 메뉴·화면 제목은 "문서 보기" 하나다 (단추·안내만 "문서 화면에서 보기"라 불러 설명서의 문서 보기와 다른 기능으로 읽혔다)
  { word: /문서 화면/, use: "문서 보기", why: "왼쪽 메뉴·화면 제목과 다름" },
  // 내장 한글 편집기 메뉴·PDF 작업·눌러 고치기가 모두 "되돌리기"다 (새로 쓰기 편집 단계의 단추와 안내만 "실행 취소"였다)
  { word: /실행 취소/, use: "되돌리기", why: "한글 편집기 메뉴·다른 화면과 다름" },
];
