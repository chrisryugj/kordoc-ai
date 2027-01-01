import { describe, expect, it } from "vitest";
import { MAX_POINTS, actionablePoints, precheckTask, sentPoints, type PrecheckPoint } from "./precheck-task";

describe("결재 전 점검 → 편집기 AI 요청", () => {
  const items: PrecheckPoint[] = [
    { severity: "error", rule: "DATE_NO_SPACE", category: "날짜 표기", message: "날짜는 연·월·일 온점 뒤를 한 칸씩 띄웁니다.", excerpt: "2026.10.5", fix: { from: "2026.10.5", to: "2026. 10. 5." } },
    { severity: "warning", rule: "PLAIN_LANGUAGE", category: "쉬운 말", message: "더 쉬운 말로 바꿔 쓸 수 있습니다", excerpt: "금번", suggestion: "이번" },
    { severity: "info", rule: "COLON_SPACE", message: "참고만 할 것" },
    { severity: "error", rule: "DATE_NO_SPACE", category: "날짜 표기", message: "날짜는 연·월·일 온점 뒤를 한 칸씩 띄웁니다.", excerpt: "2026.10.5", fix: { from: "2026.10.5", to: "2026. 10. 5." } },
  ];
  // 사실을 확인해야 하는 지적: 요일·표 합계·한글 금액·빈칸·개인정보·항목 서식, 그리고 규칙 코드가 없는 K팀장·법령 지적
  const facts: PrecheckPoint[] = [
    { severity: "error", rule: "WEEKDAY_MISMATCH", category: "날짜와 요일", message: "날짜와 요일이 맞지 않습니다.", fix: { from: "(목)", to: "(금)" } },
    { severity: "error", rule: "SUM_MISMATCH", category: "표 합계", message: "합계가 맞지 않습니다", fix: { from: "1,500,000", to: "1,450,000" } },
    { severity: "error", rule: "MONEY_HANGUL_MISMATCH", category: "금액 표기", message: "괄호 안 한글 금액이 숫자와 다릅니다." },
    { severity: "warning", rule: "PLACEHOLDER", category: "빈 자리", message: "실제 내용으로 바꾸세요.", excerpt: "○○○" },
    { severity: "warning", rule: "EMPTY_FIELD", category: "빈칸 안내 글자", message: "칸을 채우지 않았습니다" },
    { severity: "warning", rule: "PRIVACY_PHONE", category: "개인정보", message: "휴대전화 번호가 있습니다", excerpt: "010-●●●●-6789" },
    // 쪽 나눔은 쪽 다듬기 몫 (넘친 줄의 본문을 AI 가 고쳐 쓰면 안 된다)
    { severity: "warning", rule: "PAGE_SPILL", category: "쪽 나눔", message: "2쪽에는 앞 쪽에서 넘어간 내용이 조금만 있습니다.", context: "39) 가온시는 문서 업무 시간을 줄이려고" },
    { severity: "warning", rule: "PRINT_PICTURE", category: "인쇄 상태", message: "300×200픽셀 그림을 15.9×10.6cm로 늘려 넣어 인쇄하면 흐리게 나옵니다(48dpi)." },
    { severity: "warning", rule: "PAGE_HEADING", category: "쪽 나눔", message: "1쪽 끝에 제목만 남고 내용은 다음 쪽에서 시작합니다.", context: "□ 추진 계획" },
    { severity: "warning", category: "AI 검토 · 숫자", message: "합계가 이상합니다" },
  ];

  it("표기 지적의 고칠 것·살필 것만, 같은 지적은 한 번, 사실 확인 지적은 넘기지 않음", () => {
    expect(actionablePoints([...items, ...facts]).map((x) => x.rule)).toEqual(["DATE_NO_SPACE", "PLAIN_LANGUAGE"]);
  });

  it("지적마다 원문·바르게 쓸 값·제안을 싣고, 내용은 바꾸지 말라고 한다", () => {
    const t = precheckTask([...items, ...facts]);
    // 같은 지적이 두 곳이면 한 번 싣되 몇 곳인지 알린다 (한 번만 넘기면 모델이 한 곳만 고쳤다, 42차 리뷰)
    expect(t).toContain('1. [고칠 것 · 날짜 표기] 날짜는 연·월·일 온점 뒤를 한 칸씩 띄웁니다. (같은 글이 2곳: 한 곳을 고칠 때마다 find_text 로 다시 찾아 자리마다 고칩니다)\n   원문: "2026.10.5"\n   바르게: "2026.10.5" → "2026. 10. 5."');
    expect(t).toContain('2. [살필 것 · 쉬운 말] 더 쉬운 말로 바꿔 쓸 수 있습니다\n   원문: "금번"\n   제안: 이번');
    expect(t).toMatch(/find_text/);
    expect(t).toMatch(/날짜·금액·이름·번호 같은 내용은 바꾸지 않습니다/);
    for (const f of ["참고만 할 것", "(금)", "1,450,000", "●"]) expect(t).not.toContain(f);
    expect(t).not.toMatch(/[—–]/);
  });

  it(`한 번에 ${MAX_POINTS}건까지, 남은 수를 알린다`, () => {
    const many = Array.from({ length: MAX_POINTS + 5 }, (_, i): PrecheckPoint => ({ severity: "warning", rule: "PLAIN_LANGUAGE", message: `지적 ${i}`, excerpt: `원문 ${i}` }));
    expect(sentPoints(many)).toHaveLength(MAX_POINTS);
    const t = precheckTask(many);
    expect(t).toContain(`${MAX_POINTS}. [살필 것] 지적 ${MAX_POINTS - 1}`);
    expect(t).not.toContain(`지적 ${MAX_POINTS}\n`);
    expect(t).toContain("표기 지적이 5건 더 있습니다");
  });

  it("같은 낱말도 자리(앞뒤 글)가 다르면 따로 싣고, 낱말뿐인 원문에는 앞뒤 글을 같이 준다", () => {
    const two: PrecheckPoint[] = [
      { severity: "warning", rule: "PLAIN_LANGUAGE", category: "쉬운 말", message: "더 쉬운 말로", excerpt: "금번", context: "금번 행사는 시청에서" },
      { severity: "warning", rule: "PLAIN_LANGUAGE", category: "쉬운 말", message: "더 쉬운 말로", excerpt: "금번", context: "금번 예산은 줄여" },
    ];
    expect(actionablePoints(two)).toHaveLength(2);
    const text = precheckTask(two);
    expect(text).toContain('앞뒤: "금번 행사는 시청에서"');
    expect(text).toContain('앞뒤: "금번 예산은 줄여"');
    expect(text).toMatch(/occurrence/);
  });
});
