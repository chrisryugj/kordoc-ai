/** 채운 뒤 남은 칸: 꼭 채울 칸(필수)·그 밖의 빈칸·직접 서명하거나 도장을 찍을 칸.
 *  저장 전에 무엇이 비었는지 한 줄로 보이고, 이름을 누르면 그 입력 칸으로 간다 */

/** 사람이 손으로 쓰거나 찍는 칸 이름: 앱이 값을 넣을 칸이 아니다 */
const SIGN = /서명|날인|도장|사인|\(인\)|（인）|^인$/;

export interface Remaining {
  /** 비어 있는 필수 칸 */
  required: string[];
  /** 그 밖의 빈칸 */
  empty: string[];
  /** 서명·날인 칸 (비어 있어도 앱으로 채우지 않는다) */
  sign: string[];
}

export function remainingOf(
  fields: Array<{ label: string; empty: boolean; required?: boolean; type: string; var?: string }>,
  values: Record<string, string>,
  skip: (label: string) => boolean = () => false,
): Remaining {
  const out: Remaining = { required: [], empty: [], sign: [] };
  const seen = new Set<string>();
  for (const f of fields) {
    if (seen.has(f.label) || skip(f.label)) continue;
    seen.add(f.label);
    if (SIGN.test(f.label.replace(/\s/g, ""))) {
      out.sign.push(f.label);
      continue;
    }
    // 체크 칸은 비워 두는 것도 답이다("해당 없음"). 비우면 빠지는 글(변수 조건)도 같다
    if (!f.empty || f.type === "checkbox" || f.var === "condition" || values[f.label]?.trim()) continue;
    (f.required ? out.required : out.empty).push(f.label);
  }
  return out;
}
