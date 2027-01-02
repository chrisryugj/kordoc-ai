/** 암호 문서: 아직 암호를 받지 못하는 도구의 안내와, 암호를 푼 사본을 만들어 여는 일 */

import { useEffect, useRef } from "react";
import type { DocInfo } from "../../lib/contract";
import { useApp, type OpenDoc } from "../../state/app";
import { baseName } from "../../lib/format";
import { errorText, isAbort, rpc } from "../../lib/rpc";
import { useTask } from "../../hooks/useTask";

/** 앱이 암호를 걸고 풀 수 있는 형식 (엔진 lock_doc·unlock_doc 과 같다) */
export const canUnlock = (f: DocInfo["format"]) => f === "hwpx" || f === "hwp" || f === "hwp3";

/** 암호 문서에서 할 일. 한글 문서는 머리의 단추로 사본을 만들고, PDF 등은 앱이 풀지 못해 다른 프로그램에서 풀어 온다 */
export const lockedTodo = (format: DocInfo["format"]) => (canUnlock(format) ? "위의 “암호를 푼 사본 열기” 단추를 누르세요" : "암호를 푼 사본을 저장해 여세요");

/** 암호를 푼 사본을 저장하고 연다 (머리의 주 행동과 내보내기 탭이 같이 쓴다) */
export function useUnlock() {
  const { openDocs, toast, screen, activePath } = useApp();
  const at = useRef({ screen, activePath });
  useEffect(() => { at.current = { screen, activePath }; });
  const task = useTask<void>({ name: "암호를 푼 사본 저장" });
  const unlock = (doc: OpenDoc) => void task.run(async ({ signal }) => {
    try {
      const r = await rpc("unlock_doc", { path: doc.path, password: doc.password ?? "" }, { signal });
      // 그사이 다른 화면·다른 문서로 갔으면 끌고 오지 않고 알리기만 한다
      if (at.current.screen === "workbench" && at.current.activePath === doc.path) openDocs([r.output_path], { copyOf: { path: doc.path, what: "암호를 푼 사본" } });
      toast([`암호를 푼 사본을 저장했습니다: ${baseName(r.output_path)}`, ...r.warnings.map((w) => w.replace(/\.$/, ""))].join(". "), "success");
    } catch (e) {
      if (!isAbort(e)) toast(errorText(e), "error");
      throw e;
    }
  });
  return { busy: task.busy, unlock };
}
