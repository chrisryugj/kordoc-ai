/** 칸 글의 선택 상자: □·☐ 빈 상자, ■·☑·▣ 고른 상자, 대괄호 꼴 "[ ]" 빈 상자와 "[√]"·"[V]"·"[v]"·"[○]" 고른 상자(법령 별지 서식) */
const BOXES = /[□☐■☑▣]|\[[^\S\n]*[√✓✔Vv○]?[^\S\n]*\]/g;
const CHECKED = /^(?:[■☑▣]|\[[^\S\n]*[√✓✔Vv○][^\S\n]*\])$/;

/** "□예 □아니오"·"[ ] 책임 [ ] 참여" → 상자 뒤 글 ["예", "아니오"]·["책임", "참여"].
 *  상자가 글 뒤에 붙은 꼴("생태계교란 생물[ ]": 마지막 상자 뒤가 비고 첫 상자 앞에 글)은 상자 앞 글 */
export const choicesOf = (v: string): string[] => {
  const boxes = [...v.matchAll(BOXES)];
  // 위첨자로 적은 선택지("□<sup>예</sup>")의 첨자 표시는 화면 글에서 뺀다 ("<sup>예</sup>" 가 체크 옆에 글자로 보였다)
  const plain = (s: string) => s.replace(/<\/?su[bp]>/g, "").trim();
  const after = boxes.map((m, i) => plain(v.slice(m.index + m[0].length, boxes[i + 1]?.index ?? v.length)));
  const before = boxes.map((m, i) => plain(v.slice(i ? boxes[i - 1].index + boxes[i - 1][0].length : 0, m.index)));
  return after.length && !after[after.length - 1] && before[0] ? before : after;
};

/** 상자와 함께 지켜야 할 글이 있는 칸("□ 위 내용에 동의합니다"·"□예 □아니오"·"[ ]"): 상자가 하나여도 선택지로 보이고 칸 글 전체를 보낸다.
 *  상자 글자 하나뿐인 칸("□")만 "☑" 를 보낸다 (동의 문구가 든 칸에 "☑" 만 보내 무엇에 동의했는지가 문서에서 사라졌다) */
export const isChoiceCell = (v: string): boolean => {
  const c = choicesOf(v);
  return c.length >= 2 || c.some(Boolean) || /\[[^\S\n]*[√✓✔Vv○]?[^\S\n]*\]/.test(v);
};

/** 상자마다 골랐는지 */
export const marksOf = (v: string): boolean[] => [...v.matchAll(BOXES)].map((m) => CHECKED.test(m[0]));

/** i 번째 상자만 on 으로 바꾼 칸 글 전체 (나머지 상자는 그대로, □ 꼴은 고른 상자 ☑ · 빈 상자 □.
 *  [ ] 꼴은 바꾼 상자만 [√]·[ ] 로 쓰고 나머지는 원래 글 그대로) */
export function toggleChoice(v: string, i: number, on: boolean): string {
  let k = -1;
  return v.replace(BOXES, (box) => {
    k++;
    const was = CHECKED.test(box);
    const now = k === i ? on : was;
    if (box.startsWith("[")) return now === was ? box : now ? "[√]" : "[ ]";
    return now ? "☑" : "□";
  });
}

/** 명부 값("여")과 글이 같은 선택지를 고른 칸 글 전체. 같은 선택지가 없으면 null: 글을 그대로 보내면 선택지가 지워지고 체크를 눌러도 안 바뀐다.
 *  같은 글로 시작하는 선택지가 또 있어도 null: "본인 □예 □아니오 대리인 □예 □아니오" 는 어느 사람의 답인지 모른다.
 *  다른 선택지가 이미 표시된 칸(값이 든 양식 "☑ 남 □ 여")도 null: 하나를 더 켜면 둘 다 고른 문서가 된다 */
export function pickChoice(v: string, text: string): string | null {
  const key = (s: string) => s.replace(/\s+/g, "");
  const hits = choicesOf(v).flatMap((c, i) => (key(text) && key(c).startsWith(key(text)) ? [i] : []));
  return hits.length === 1 && key(choicesOf(v)[hits[0]]) === key(text) && !marksOf(v).some((on, i) => on && i !== hits[0]) ? toggleChoice(v, hits[0], true) : null;
}
