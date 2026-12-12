/** 서식 채우기 미리보기의 칸 이름(data-kd-label 글자)을 누르면 그 입력 칸으로: 마우스 누르기와 키보드(Tab 으로 가서 Enter·Space).
 *  키보드로는 갈 수 없었다(62차). 입력 칸이 있는 칸 이름마다 첫 글자 하나만 Tab 차례에 둔다(글자마다 두면 Tab 이 글자 수만큼) */

import { useCallback, useEffect, type DependencyList, type KeyboardEvent, type RefObject, type SyntheticEvent } from "react";

const labelOf = (e: SyntheticEvent) => (e.target as Element).closest?.("[data-kd-label]")?.getAttribute("data-kd-label") ?? "";

/** deps: 쪽 그림·입력 칸 목록이 바뀌면 Tab 차례를 다시 붙인다. 돌려준 것을 미리보기 상자에 펼쳐 붙인다 */
export function usePreviewLabelKeys(box: RefObject<HTMLElement | null>, deps: DependencyList, jump: (label: string) => void, focus: (label: string) => void) {
  useEffect(() => {
    const root = box.current;
    if (!root) return;
    const fields = new Set([...document.querySelectorAll("[data-kd-field]")].map((el) => el.getAttribute("data-kd-field")));
    const seen = new Set<string>();
    for (const el of root.querySelectorAll<SVGTextElement>("text[data-kd-label]")) {
      const label = el.getAttribute("data-kd-label")!;
      if (seen.has(label) || !fields.has(label)) continue;
      seen.add(label);
      el.setAttribute("tabindex", "0");
      el.setAttribute("role", "button");
      el.setAttribute("aria-label", `${label}: 입력 칸으로 가기`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return {
    onClick: useCallback((e: SyntheticEvent) => jump(labelOf(e)), [jump]),
    onKeyDown: useCallback((e: KeyboardEvent) => {
      if ((e.key !== "Enter" && e.key !== " ") || !labelOf(e)) return;
      e.preventDefault();
      jump(labelOf(e));
    }, [jump]),
    // 초점이 오면 그 칸 이름을 칠해 어디인지 보인다
    onFocus: useCallback((e: SyntheticEvent) => { const l = labelOf(e); if (l) focus(l); }, [focus]),
  };
}
