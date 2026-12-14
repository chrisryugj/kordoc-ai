/** 받은 공문 기한 알림: 탐색 배지(기한이 지났거나 3근무일 안인 할 일 수) + 하루 한 번 시스템 알림.
 *  App 셸에서 한 번 부른다. 받은 공문 화면을 열지 않아도 앱을 켜면 배지가 보인다 */

import { useEffect } from "react";
import { useApp } from "../../state/app";
import { rpc } from "../../lib/rpc";
import { notifySystem } from "../../lib/native";
import { offDaysOf, todayIso, urgentCount } from "./dday";

const NOTIFIED_KEY = "kordoc-inbox-notified";
const CHECK_EVERY = 30 * 60_000;

function notifiedOn(): string {
  try { return localStorage.getItem(NOTIFIED_KEY) ?? ""; } catch { return ""; }
}

function markNotified(day: string) {
  try { localStorage.setItem(NOTIFIED_KEY, day); } catch { /* 저장소를 못 쓰면 이번 실행 동안만 */ }
}

export function useInboxReminder(): void {
  const { ready, setBadge } = useApp();

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    /** 알림을 보내는 중 (30분 확인과 공문 넣기 알림이 겹쳐 두 번 보내지 않게) */
    let sending = false;
    const check = async () => {
      let list;
      try { list = await rpc("inbox_list", {}); } catch { return; /* 다음 확인 때 다시 */ }
      if (!alive) return;
      const today = todayIso();
      const n = urgentCount(list.items, today, offDaysOf(list.holidays));
      setBadge("inbox", n ? String(n) : undefined);
      // 창을 보고 있으면 배지로 충분하다. 가려져 있을 때 하루 한 번만 알린다
      // 보낸 뒤에만 그날 보냄으로 적는다: 먼저 적으면 못 보낸 날(권한 없음·창이 앞에 있음·실패)은 그날 다시 보내지 않았다
      if (!n || document.hasFocus() || notifiedOn() === today || sending) return;
      sending = true;
      try {
        if (await notifySystem("KorDoc AI: 접수함", `기한이 가까운 공문 ${n}건`)) markNotified(today);
      } finally {
        sending = false;
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), CHECK_EVERY);
    const onAdded = () => void check();
    window.addEventListener("kordoc:inbox", onAdded);
    return () => { alive = false; window.clearInterval(timer); window.removeEventListener("kordoc:inbox", onAdded); };
  }, [ready, setBadge]);
}
