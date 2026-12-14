/** 서식함에서 다른 서식을 골라도 숨겨 두고 살려 둘 서식. 잃을 것(편집기로 넘기지 않은 칸·AI 부탁 글·AI 가 쓴 결과·도는 일)이 있는 서식만이다.
 *  모두 살려 두면 다시 고를 때 새로 읽던 것(못 읽은 칸 목록, 오늘 날짜, 설정에서 고친 내 기관 정보)이 앱을 끌 때까지 처음 값으로 남았다 */

import { createContext, useContext, useEffect } from "react";

/** 이 서식에 잃을 것이 생기면 true, 없어지면 false (한 서식 안의 여러 곳이 저마다 부른다). 서식함 밖(편집 보조)은 null */
export const KeepTemplate = createContext<((on: boolean) => void) | null>(null);

export function useKeepTemplate(on: boolean): void {
  const keep = useContext(KeepTemplate);
  useEffect(() => {
    if (!on || !keep) return;
    keep(true);
    return () => keep(false);
  }, [on, keep]);
}
