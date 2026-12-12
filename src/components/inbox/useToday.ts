/** 오늘 날짜 (YYYY-MM-DD) — 자정이 지나면 바뀐다. 앱을 켜 둔 채 밤을 넘겨도 기한 배지(D-day)가 하루 밀려 보이지 않게 */

import { useEffect, useState } from "react";
import { todayIso } from "./dday";

/** 자정 확인 타이머의 가장 긴 간격: PC 시계를 뒤로·앞으로 돌려도 이 안에 날짜를 다시 본다 */
const MAX_WAIT = 60 * 60_000;

export function useToday(): string {
  const [today, setToday] = useState(() => todayIso());
  useEffect(() => {
    const check = () => setToday(todayIso());
    // 타이머는 날짜가 바뀌었든 아니든 늘 다시 건다. 날짜가 바뀔 때만 다시 걸면, 시계를 뒤로 돌린 PC 에서
    // 자정 타이머가 같은 날짜에 울려 그 뒤로 타이머가 없어 날짜가 멈췄다
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      const midnight = new Date();
      midnight.setHours(24, 0, 1, 0);
      timer = setTimeout(() => { check(); arm(); }, Math.min(MAX_WAIT, Math.max(1000, midnight.getTime() - Date.now())));
    };
    arm();
    // 절전에서 깨어나면 타이머가 늦게 온다 → 창으로 돌아올 때도 본다
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  return today;
}
