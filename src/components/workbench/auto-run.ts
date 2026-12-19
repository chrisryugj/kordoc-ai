/** 다른 화면에서 온 "바로 시작" 요청(요약·결재 전 점검·가리기 미리보기)은 한 번만 받는다. 요청 번호는 앱이 켜진 동안 늘기만 한다(state/app intent).
 *  도구 안 ref 로 기억하면, 열린 파일이 바뀌어(편집기·한글 저장, 동기화 프로그램) 문서 정보를 다시 읽을 때 도구가 새로 그려지며
 *  같은 요청을 처음 보는 것으로 여겨 점검·요약을 다시 돌리고 문서를 외부 AI 로 또 보냈다 */
const taken = new Set<number>();

export function takeAutoRun(nonce: number | undefined): boolean {
  if (!nonce || taken.has(nonce)) return false;
  taken.add(nonce);
  return true;
}
