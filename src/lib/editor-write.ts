/** 편집기 저장 한 번(editor_write)에서 엔진이 거절하는 두 경우를 화면이 푼다 (session.tsx saveTo).
 *
 * 1. 열 때 받은 표가 엔진에 없다(엔진이 다시 켜짐, 또는 다른 문서를 열어 원본 바이트를 놓음): 엔진 문장이 "편집기 엔진이 다시 시작돼" 로
 *    시작한다. 지금 디스크 파일로 새 표를 받아(reopen = editor_open expect_mtime_ms) 한 번 더 쓴다. 다시 켜질 때의 표 다시 받기가 한 번
 *    실패하면 그 뒤로 다시 받지 않아, HWPX 는 바깥에서 고친 판을 묻지 않고 덮고 HWP 는 "잠시 뒤 다시 저장하세요" 가 끝없이 났다.
 * 2. 연 뒤 다른 프로그램에서 고쳐 저장한 파일: 물어서(confirm, 취소면 confirm 이 던진다) 덮어쓰기를 고르면 force 로.
 */

import { errorText } from "./rpc";

export const TOKEN_GONE = /편집기 엔진이 다시 시작돼/;
export const CHANGED_OUTSIDE = /다른 프로그램에서 고쳐 저장한 파일/;

export async function writeWithToken<R>(o: {
  token?: string;
  write: (token: string | undefined, force: boolean) => Promise<R>;
  /** 새 표 (못 받으면 null: 처음 오류를 그대로 알린다) */
  reopen: () => Promise<string | null>;
  confirm: () => Promise<void>;
}): Promise<R> {
  let token = o.token;
  const first = async () => {
    try {
      return await o.write(token, false);
    } catch (e) {
      if (!token || !TOKEN_GONE.test(errorText(e))) throw e;
      const fresh = await o.reopen().catch(() => null);
      if (!fresh) throw e;
      token = fresh;
      return o.write(token, false);
    }
  };
  try {
    return await first();
  } catch (e) {
    if (!CHANGED_OUTSIDE.test(errorText(e))) throw e;
    await o.confirm();
    return o.write(token, true);
  }
}
