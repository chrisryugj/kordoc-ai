/**
 * 결재 전 점검 지적 → 편집기 AI 첫 요청 글.
 * 점검 결과에는 편집기 자리("구역.문단")가 없어서, 지적마다 원문을 주고 편집기 AI 가 find_text 로 찾아 고치게 한다.
 *
 * 편집기 AI 에는 글만 보고 고칠 수 있는 표기 지적만 넘긴다. 사실을 확인해야 하는 지적은 넘기지 않는다:
 * 날짜와 요일(요일이 틀렸는지 날짜가 틀렸는지 모름), 표 합계·비율과 증감·본문과 표 숫자(칸 값이 틀렸을 수도), 괄호 안 한글 금액,
 * 빈칸 안내 글자·채우지 않은 자리 ○○○(채울 값), 개인정보(원문이 이미 가려져 찾지 못하고 결재 문서의 연락처일 수 있음), 항목 서식,
 * 쪽 나눔(글을 고칠 일이 아니라 쪽 다듬기 몫: 넘친 줄의 본문이 원문으로 실리면 AI 가 본문을 고쳐 썼다), 인쇄 상태(그림·글자 크기),
 * 그리고 K팀장·법령 지적(규칙 코드 없음: 판단이 필요).
 */

export interface PrecheckPoint {
  severity: "error" | "warning" | "info";
  message: string;
  /** 점검 규칙 코드 (표기 점검에만 있다) */
  rule?: string;
  category?: string;
  /** 문서에서 찾을 원문 */
  excerpt?: string;
  context?: string;
  suggestion?: string;
  fix?: { from: string; to: string; shown?: { from: string; to: string } };
}

/** 고칠 값의 보일 글: 문서 글(from·to)에는 파싱한 글의 원문 글자 표기("\~")가 그대로 있어, 화면과 편집기 AI 에는 엔진이 푼 글(shown)을 쓴다 */
export const shownFix = (fix: { from: string; to: string; shown?: { from: string; to: string } }): { from: string; to: string } => fix.shown ?? fix;

/** 한 번에 넘기는 지적 수 (로컬 모델의 짧은 맥락을 넘지 않게) */
export const MAX_POINTS = 30;

const FACT_RULES = /^(WEEKDAY_|SUM_MISMATCH|RATIO_MISMATCH|NUMBER_CHECK|MONEY_HANGUL_MISMATCH|EMPTY_FIELD|PLACEHOLDER|PRIVACY_|STYLE_DEVIATION|PAGE_|PRINT_)/;
const LABEL = { error: "고칠 것", warning: "살필 것" } as const;

const keyOf = (x: PrecheckPoint) => `${x.message}\u0000${x.excerpt ?? ""}\u0000${x.context ?? ""}`;

/** 편집기 AI 가 글만 보고 고칠 수 있는 고칠 것·살필 것, 같은 지적은 한 번 (몇 곳인지는 placesOf) */
export function actionablePoints<T extends PrecheckPoint>(items: T[]): T[] {
  const seen = new Set<string>();
  // 바르게 쓸 값이 있는 다른 지적의 원문(from)에 든 값 없는 지적은 뺀다: "2026.11.05." 의 띄어쓰기를 고치면 "0 빼기" 지적의 원문이
  // 문서에서 사라져 AI 가 "찾지 못한 지적"으로 돌려보냈다
  const froms = items.filter((x) => x.fix?.from).map((x) => x.fix!.from);
  return items.filter((x) => {
    if (x.severity === "info" || !x.rule || FACT_RULES.test(x.rule)) return false;
    if (!x.fix && x.excerpt && froms.some((f) => f !== x.excerpt && f.includes(x.excerpt!))) return false;
    // 같은 낱말이라도 자리(앞뒤 글)가 다르면 다른 지적이다: 합치면 모델이 한 곳만 보고 문서 전체를 바꿨다
    const key = keyOf(x);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 같은 지적(글·앞뒤 글이 같음)이 문서에 몇 곳인지: 한 번만 넘기면 모델이 한 곳만 고쳤다(같은 문장이 1쪽·2쪽에) */
function placesOf(items: PrecheckPoint[]): Map<string, number> {
  const n = new Map<string, number>();
  for (const x of items) n.set(keyOf(x), (n.get(keyOf(x)) ?? 0) + 1);
  return n;
}

/** 이번 요청에 실을 지적 (앞에서부터 MAX_POINTS 개) */
export const sentPoints = <T extends PrecheckPoint>(items: T[]): T[] => actionablePoints(items).slice(0, MAX_POINTS);

export function precheckTask(items: PrecheckPoint[]): string {
  const points = sentPoints(items);
  const lines = [
    "결재 전 점검에서 나온 표기 지적입니다. 이 문서를 고쳐 주세요.",
    "- 지적마다 원문을 find_text 로 찾아 그 자리만 고칩니다. 같은 원문이 여러 곳이면 find_text 결과의 context(앞뒤 글)가 맞는 자리의 n 을 occurrence 로 주어 그 하나만 고치고, all 은 바르게 쓸 값이 적힌 지적에만 씁니다. 하나를 고치면 뒤 순번이 당겨질 수 있으니 occurrence 로 고치는 호출은 한 차례에 하나만 넣고 다음 차례에 find_text 로 다시 찾습니다.",
    "- 낱말 가운데를 바꾸지 않습니다(\"금일백만원\"의 \"금일\"은 지적 대상이 아닙니다).",
    "- 바르게 쓸 값이 적힌 지적은 그 값으로, 값이 없는 지적은 같은 뜻을 지키며 표기만 고칩니다.",
    "- 날짜·금액·이름·번호 같은 내용은 바꾸지 않습니다. 표기를 고치려면 내용을 바꿔야 하는 지적은 고치지 말고 끝에 알려 주세요.",
    "- 「」·『』·따옴표 안의 글(인용한 제목·진술)은 원문 그대로 두고, 그 안의 지적은 끝에 알려만 주세요.",
    "- 원문을 그대로 찾지 못하면 빈칸이 문서와 다를 수 있습니다(두 칸 띄움 등). 빈칸 없는 앞뒤 낱말로 줄여 다시 찾으세요.",
    "- 찾지 못한 지적도 끝에 알려 주세요.",
    "",
  ];
  const places = placesOf(items);
  points.forEach((p, i) => {
    const head = [LABEL[p.severity as "error" | "warning"], p.category].filter(Boolean).join(" · ");
    const many = places.get(keyOf(p)) ?? 1;
    lines.push(`${i + 1}. [${head}] ${p.message}${many > 1 ? ` (같은 글이 ${many}곳: 한 곳을 고칠 때마다 find_text 로 다시 찾아 자리마다 고칩니다)` : ""}`);
    const flat = (t: string) => t.replace(/\s+/g, " ").trim().slice(0, 160);
    const quote = p.excerpt ?? p.context;
    if (quote) lines.push(`   원문: "${flat(quote)}"`);
    // 원문이 낱말뿐이면 자리를 가를 앞뒤 글도 싣는다
    if (p.excerpt && p.context && flat(p.context) !== flat(p.excerpt)) lines.push(`   앞뒤: "${flat(p.context)}"`);
    // 편집기에서 찾을 글은 표기를 푼 글(shown): 문서 글의 "\~" 로는 찾지 못한다
    if (p.fix) lines.push(`   바르게: "${shownFix(p.fix).from}" → "${shownFix(p.fix).to}"`);
    else if (p.suggestion) lines.push(`   제안: ${p.suggestion}`);
  });
  const rest = actionablePoints(items).length - points.length;
  if (rest > 0) lines.push("", `(표기 지적이 ${rest}건 더 있습니다. 이번에 고친 뒤 다시 점검하면 이어서 볼 수 있습니다.)`);
  return lines.join("\n");
}
