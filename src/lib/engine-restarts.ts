/** 엔진 다시 켜기 셈. 화면이 엔진을 다시 켜는 두 길(3초 상태 확인 `useSidecar`, 죽은 엔진에 보낸 읽기 호출 `lib/rpc`)이 함께 쓴다.
 *  켜진 뒤(ready) 곧 다시 죽는 고리에서 ready 를 볼 때마다 셈을 0 으로 돌려 끝없이 다시 켰다(2분에 21번).
 *  셈은 ready 가 STEADY_MS 동안 이어진 뒤에만 0 으로 돌리고, 다시 켜는 사이는 점점 늘린다 */

const MAX = 3;
const STEADY_MS = 60_000;
/** n 번째(0부터) 다시 켜기는 앞 다시 켜기에서 이만큼 지난 뒤에 */
const GAPS = [0, 10_000, 30_000];
/** 이 안에 겹쳐 온 다시 켜기는 하나로 친다 (엔진이 죽으면 기다리던 읽기 호출마다 다시 켜기를 부른다. Rust 도 2초 안에 켠 엔진은 그대로 쓴다) */
const SAME_MS = 2_000;

let count = 0;
let lastAt = Number.NEGATIVE_INFINITY;
let readySince: number | null = null;

/** 상태 확인이 ready 를 봤다 */
export function noteEngineReady(now = Date.now()): void {
  if (readySince === null) readySince = now;
  else if (now - readySince >= STEADY_MS) count = 0;
}

/** 상태 확인이 멈춘 엔진을 봤다 */
export function noteEngineDown(): void {
  readySince = null;
}

/** 지금 다시 켜도 되면 true (센다). 세 번을 채웠거나 앞 다시 켜기에서 덜 지났으면 false */
export function claimEngineRestart(now = Date.now()): boolean {
  if (now - lastAt < SAME_MS) return true;
  if (count >= MAX || now - lastAt < GAPS[count]) return false;
  count++;
  lastAt = now;
  readySince = null;
  return true;
}

/** 사용자가 직접 다시 켰다: 셈을 처음부터 */
export function resetEngineRestarts(): void {
  count = 0;
  lastAt = Number.NEGATIVE_INFINITY;
  readySince = null;
}
