/**
 * 파일마다 엔진을 부르는 반복(여러 파일의 eachFile, 우클릭 쪽 번호·나누기, 서식함 등록)에서, 한 파일이 엔진을 죽인 뒤 다시 켜지기를 기다린다.
 * 기다리지 않으면 죽은 엔진이 바로 돌려주는 오류로 남은 파일이 몇 초 안에 모두 "실패"가 됐다(12개 가운데 9개, 엔진은 그 뒤에 다시 켜졌다).
 */

import { rpc, isAbort, isEngineDead } from "./rpc";

/** 이만큼 기다려도 안 켜지면 그만둔다 (다시 켜기는 세 번까지, 길면 30초 사이를 둔다: lib/engine-restarts) */
const LIMIT_MS = 60_000;
/** 멈춤 감시가 다시 켠 호출의 오류 (src-tauri hung.rs ENGINE_HUNG): 켜지는 사이에 보낸 다음 호출이 죽은 엔진 오류를 받는다 */
const HUNG = /문서 엔진이 멈춰 엔진을 다시 켰습니다/;

/** 앞 파일의 실패 e 가 엔진 때문이면 엔진이 답할 때까지 기다린다. 이어 해도 되면 true, 끝내 안 켜지면 false. 멈추면 AbortError.
 *  ping 은 읽기 호출이라 rpc 가 죽은 엔진을 다시 켠다(셈은 화면의 상태 확인과 같이 쓴다) */
export async function engineBack(e: unknown, signal?: AbortSignal): Promise<boolean> {
  if (!isEngineDead(e) && !HUNG.test(String(e))) return true;
  const until = Date.now() + LIMIT_MS;
  for (;;) {
    try { await rpc("ping", {}, { signal }); return true; } catch (err) { if (isAbort(err)) throw err; }
    if (Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** 엔진이 끝내 안 켜져 남은 파일을 하지 않고 그만뒀다 (부른 쪽이 된 파일의 줄을 살릴 수 있게 다른 오류와 가른다) */
export class EngineGone extends Error {}
/** 그때 하지 않은 파일의 까닭 */
export const NOT_DONE = "문서 엔진이 다시 켜지지 않아 하지 않았습니다. 앱을 다시 켠 뒤 다시 하세요.";
/** 엔진이 안 켜져 남은 파일을 하지 않았다는 알림 */
export const engineGone = (done: number, left: number) =>
  `${done ? `${done}개를 마친 뒤 ` : ""}문서 엔진이 다시 켜지지 않아 남은 ${left}개는 하지 않았습니다. 앱을 다시 켠 뒤 남은 파일만 다시 하세요.`;
