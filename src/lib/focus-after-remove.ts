/** 목록에서 줄을 뺀 뒤 초점. 누른 빼기 단추가 줄과 함께 사라지면 초점이 본문(body)으로 빠져 화면 읽기 사용자가 자리를 잃었다.
 *  다시 그린 뒤 부른다: at 번째 줄(그 자리에 온 다음 줄, 마지막 줄을 뺐으면 앞 줄)의 빼기 단추로, 줄이 하나도 없으면 empty(파일 고르기 등)로 */
export function focusAfterRemove(rows: ArrayLike<Element> | null | undefined, at: number, empty?: HTMLElement | null): void {
  const list = Array.from(rows ?? []);
  const row = list[Math.min(at, list.length - 1)];
  (row?.querySelector<HTMLElement>('button[aria-label$=" 빼기"]') ?? empty)?.focus();
}
