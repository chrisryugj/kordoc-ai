/** 문서 엔진이 준비되지 않았을 때 화면마다 같은 안내: 켜는 중이면 한 줄, 끝내 못 켰으면 까닭과 다시 켜기.
 *  홈·접수함은 엔진이 멈춘 뒤에도 "켜는 중"만 보였고, 왼쪽 메뉴는 "멈춤", 까닭과 할 일은 설정 화면에만 있었다 */

import { Note } from "./Status";
import { Button } from "../ui/Button";
import { useApp } from "../../state/app";

/** 엔진 오류 문장이 이미 "문서 엔진…"으로 시작하면 앞머리를 또 붙이지 않는다 */
export const engineErrorText = (error: string) => (error.startsWith("문서 엔진") ? error : `문서 엔진이 멈췄습니다${error ? `: ${error}` : "."}`);

/** 안내 상자의 글 전체: 까닭 끝에 마침표를 맞추고, 까닭에 할 일("…하세요")이 이미 있으면 할 일을 또 붙이지 않는다
 *  ("멈췄습니다 다시 켜도"처럼 마침표가 빠지거나, 엔진 쪽 문장의 "다시 설치하세요"가 두 번 나왔다) */
export function engineNoteText(error: string): string {
  const why = engineErrorText(error.trim());
  if (why.includes("하세요")) return why;
  return `${/[.?!]$/.test(why) ? why : `${why}.`} 다시 켜도 안 되면 앱을 끝냈다 다시 켜고, 계속되면 앱을 다시 설치하세요.`;
}

/** starting: 켜는 중일 때 보일 한 줄 (없으면 아무것도 안 보인다). 준비됐으면 아무것도 안 보인다 */
export function EngineNote({ starting }: { starting?: string }) {
  const { ready, engine } = useApp();
  if (ready) return null;
  // 멈춘 뒤 화면이 스스로 다시 켜는 동안(오류 글이 남은 켜는 중)도 같은 안내 상자를 둔다: 상자가 내려갔다 다시 뜨면
  // role=alert 가 다시 켤 때마다(0·10·30초) 새로 읽혔다. 사용자가 다시 켜기를 누르면 오류 글을 비워 그 결과는 다시 알린다
  if (engine.status === "error" || (engine.status === "starting" && engine.error)) {
    return (
      <Note tone="err">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>{engineNoteText(engine.error)}</span>
          <Button size="sm" variant="secondary" onClick={engine.restart}>다시 켜기</Button>
        </div>
      </Note>
    );
  }
  return starting ? <p className="kd-text kd-muted py-3">{starting}</p> : null;
}
