/** 완전 종료 전 공용 물음: 도는 일(useTask·모델 받기·맡긴 AI, lib/quit markWork)이 있으면 그 이름을 한 상자에 적어 묻는다.
 *  화면마다 따로 묻던 것(저장 안 한 PDF 책상 등)은 그대로 두고, 그 밖에 묻지 않고 끊던 긴 일을 여기서 묻는다 */
import { useEffect, type ReactNode } from "react";
import { onQuitGuard, runningWork } from "../lib/quit";
import { askQuit, useAsk } from "../components/ui/useAsk";

export function useWorkQuitGuard(): ReactNode {
  const { ask, dialog } = useAsk();
  useEffect(() => onQuitGuard(async () => {
    const names = runningWork();
    if (!names.length) return true;
    const list = names.length > 3 ? `${names.slice(0, 3).join(", ")} 외 ${names.length - 3}가지` : names.join(", ");
    return askQuit(ask, "하던 일이 아직 끝나지 않았습니다", `도는 일: ${list}. 지금 끄면 이 일이 멈추고, 아직 만들지 않은 결과 파일은 생기지 않습니다. 끝까지 하게 두려면 취소를 누르세요.`, "멈추고 끄기");
  }), [ask]);
  return dialog;
}
