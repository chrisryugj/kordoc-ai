/** 칸 글의 선택 상자(□·☐ 빈 상자, ■·☑·▣ 고른 상자) */
const BOXES = /[□☐■☑▣]/g;
const CHECKED = /[■☑▣]/;

/** "□예 □아니오" → ["예", "아니오"] (상자 뒤 글) */
export const choicesOf = (v: string): string[] => [...v.matchAll(/[□☐■☑▣]\s*([^□☐■☑▣]*)/g)].map((m) => m[1].trim());

/** 상자마다 골랐는지 */
export const marksOf = (v: string): boolean[] => [...v.matchAll(BOXES)].map((m) => CHECKED.test(m[0]));

/** i 번째 상자만 on 으로 바꾼 칸 글 전체 (나머지 상자는 그대로, 고른 상자는 ☑ · 빈 상자는 □) */
export function toggleChoice(v: string, i: number, on: boolean): string {
  const marks = marksOf(v);
  let k = -1;
  return v.replace(BOXES, () => { k++; return (k === i ? on : marks[k]) ? "☑" : "□"; });
}
