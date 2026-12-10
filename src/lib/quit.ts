/** 완전 종료 전 묻기 — 트레이 "완전 종료"가 오면 등록된 곳마다 저장 안 한 것을 묻고, 모두 괜찮을 때만 앱을 끈다 */

type Guard = () => Promise<boolean>;
const guards = new Set<Guard>();

/** 끄기 전에 물을 곳 등록 (true = 꺼도 됨). 돌려준 함수로 뗀다 */
export function onQuitGuard(g: Guard): () => void {
  guards.add(g);
  return () => { guards.delete(g); };
}

export async function canQuit(): Promise<boolean> {
  for (const g of [...guards]) if (!(await g().catch(() => false))) return false;
  return true;
}

/** 도는 일: useTask 의 작업과 화면 밖 일(모델 받기·맡긴 AI)이 도는 동안 이름을 적어 둔다.
 *  본창의 공용 물음(App.tsx)이 완전 종료 때 이 이름들을 한 상자에 묻는다 */
const work = new Map<number, string>();
let seq = 0;

/** 일을 시작할 때 부르고, 끝나면 돌려준 함수를 부른다 */
export function markWork(name: string): () => void {
  const id = ++seq;
  work.set(id, name);
  return () => { work.delete(id); };
}

/** 지금 도는 일의 이름 (같은 이름은 한 번) */
export function runningWork(): string[] {
  return [...new Set(work.values())];
}
