/** 받은 공문 목록 파일이 깨져 새 목록으로 시작했다는 안내: 접수함과 홈이 같은 말·같은 되살리기 길을 보인다 (설정 파일 깨짐 안내와 같은 꼴) */

import type { RpcResult } from "../../lib/contract";
import { Button } from "../ui/Button";
import { Note } from "../common/Status";

export type InboxBroken = NonNullable<RpcResult<"inbox_list">["broken"]>;

/** 받은 공문이 비어 보이는 까닭과 되살리는 방법 */
export function InboxBrokenNote({ broken, onDismiss }: { broken: InboxBroken; onDismiss: () => void }) {
  return (
    <Note tone="warn">
      {broken.empty
        ? "받은 공문 목록 파일이 비어 있어 새 목록으로 시작했습니다. 되살릴 내용이 없으니 받은 공문을 다시 넣으세요."
        : <>
          {`받은 공문 목록 파일이 깨져 새 목록으로 시작했습니다${broken.at ? `(${broken.at})` : ""}. 전에 넣은 공문과 상태·메모·고친 기한은 아래 파일에 남아 있습니다.`}
          {" 되살리려면 앱을 끝낸 뒤 이 파일을 메모장(macOS 는 텍스트 편집기)으로 열어 틀린 곳을 고치고, 이름을 inbox.json 으로 바꿔 같은 폴더의 inbox.json 자리에 둔 다음 앱을 다시 켜세요(그 뒤 새로 넣은 공문은 다시 넣어야 합니다). 되살리지 않고 이대로 쓰려면 안내 닫기를 누르세요."}
        </>}
      <span className="kd-path block">{broken.file}</span>
      <div className="mt-2">
        <Button size="sm" variant="secondary" onClick={onDismiss} data-tip="깨진 파일은 그대로 둡니다">안내 닫기</Button>
      </div>
    </Note>
  );
}
