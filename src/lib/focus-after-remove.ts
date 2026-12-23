import { useEffect, useRef } from "react";

/** 목록에서 줄을 뺀 뒤 초점. 누른 빼기 단추가 줄과 함께 사라지면 초점이 본문(body)으로 빠져 화면 읽기 사용자가 자리를 잃었다.
 *  다시 그린 뒤 부른다: at 번째 줄(그 자리에 온 다음 줄, 마지막 줄을 뺐으면 앞 줄)의 빼기 단추로, 줄이 하나도 없으면 empty(파일 고르기 등)로.
 *  그 줄의 빼기가 꺼져 있으면(더 뺄 수 없는 수) 그 줄의 다른 단추로 간다. verb: 줄의 단추 이름이 "… 빼기"가 아닐 때(대화 목록의 "… 지우기") */
export function focusAfterRemove(rows: ArrayLike<Element> | null | undefined, at: number, empty?: HTMLElement | null, verb = "빼기"): void {
  const list = Array.from(rows ?? []);
  const row = list[Math.min(at, list.length - 1)];
  const del = row?.querySelector<HTMLButtonElement>(`button[aria-label$=" ${verb}"]`);
  ((del?.disabled ? row?.querySelector<HTMLElement>("button:not(:disabled)") : del) ?? empty)?.focus();
}

/** 빼기 단추가 달린 목록이 같이 쓰는 꼴. 빼기를 누를 때 돌려받은 함수에 뺄 항목을 알리고 목록을 바꾸면,
 *  목록이 꼭 그 항목만 빠진 꼴로 다시 그려졌을 때 초점을 옮긴다 (rows: 줄들, empty: 다 빠졌을 때 갈 곳).
 *  줄 수만 견주면 안 된다: 빼기를 받지 않은 때(다른 창이 그 대화의 일을 하는 중) 적어 둔 자리가 남아,
 *  나중에 다른 까닭으로 목록이 줄 때(붙인 문서가 적은 다른 대화를 엶) 보던 곳의 초점을 가져갔다 */
export function useFocusAfterRemove<T>(items: readonly T[], rows: () => ArrayLike<Element> | null | undefined, empty?: () => HTMLElement | null | undefined, verb?: string): (item: T) => void {
  const pending = useRef<{ at: number; left: T[] } | null>(null);
  useEffect(() => {
    const p = pending.current;
    pending.current = null;
    if (p && p.left.length === items.length && p.left.every((x, i) => x === items[i])) focusAfterRemove(rows(), p.at, empty?.(), verb);
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps
  return (item) => { pending.current = { at: items.indexOf(item), left: items.filter((x) => x !== item) }; };
}
