/** 도장 — "(인)" 같은 자리를 찾아 관인·서명 그림을 겹쳐 찍는다 (HWPX) */

import { useState } from "react";
import { ImagePlus, Stamp } from "lucide-react";
import type { ToolProps } from "../ToolPanel";
import { useApp } from "../../../state/app";
import { rpc } from "../../../lib/rpc";
import { FILTERS, pickFiles } from "../../../lib/native";
import { baseName } from "../../../lib/format";
import { useTask } from "../../../hooks/useTask";
import { Button } from "../../ui/Button";
import { Field } from "../../common/Field";
import { ErrorLine, Note, SavedFile, Working } from "../../common/Status";

/** 엔진이 찾은 자리가 사용자가 적은 글자와 같은가 (엔진은 "( 인 )"·"（인）"처럼 빈칸·전각만 다른 꼴도 그 자리로 찾고 문서 속 글자를 돌려준다) */
export const sameAnchor = (found: string, wanted: string) => {
  const norm = (t: string) => t.replace(/\s/g, "").replace(/（/g, "(").replace(/）/g, ")");
  return norm(found) === norm(wanted);
};

export function SealTool({ doc }: ToolProps) {
  const { settings, openSettings, openDocs } = useApp();
  // 따로 고른 그림이 없으면 설정에 등록한 그림을 쓴다 (설정에서 등록하고 돌아오면 바로 반영되게 처음 한 번만 읽지 않는다)
  const [picked, setImage] = useState("");
  const image = picked || settings?.org.seal_image || "";
  const [anchor, setAnchor] = useState("(인)");
  /** wanted: 찍을 때 적었던 자리 글자 (그 뒤 칸을 고쳐도 결과 안내는 그때 값으로) */
  const task = useTask<{ output_path: string; placed: number; others?: number; anchor?: string; reason?: string; note?: string; wanted: string }>();

  return (
    <div className="flex flex-col gap-4">
      <Field label="도장 그림 (PNG)" hint={image && image === settings?.org.seal_image ? "내 기관 정보에 등록한 그림입니다" : undefined}>
        <div className="kd-inset flex items-center gap-2 px-3 py-2">
          <span className="kd-path flex-1">{image ? baseName(image) : "아직 고르지 않았습니다"}</span>
          <button type="button" className="kd-link kd-small flex-none" onClick={() => void pickFiles({ multiple: false, filters: FILTERS.image }).then((p) => p[0] && setImage(p[0]))}>
            <ImagePlus size={13} className="inline -mt-0.5" /> 고르기
          </button>
        </div>
      </Field>
      {!settings?.org.seal_image && (
        <p className="kd-small kd-muted">자주 쓰면 <button type="button" className="kd-link" onClick={() => openSettings("set-org")}>내 기관 정보</button>에 등록해 두세요.</p>
      )}
      <Field label="찍을 자리 글자" hint="예: (인), 서명 또는 인, 직인">
        <input className="kd-input" value={anchor} onChange={(e) => setAnchor(e.target.value)} aria-label="찍을 자리 글자" />
      </Field>
      {task.busy ? <Working label="도장을 찍는 중" /> : (
        <Button size="lg" disabled={!image || !anchor.trim()} data-tip="문서에서 찍을 자리 글자를 찾아 그 위에 도장 그림을 얹은 사본을 만듭니다. 원본은 그대로 둡니다." onClick={() => { const wanted = anchor.trim(); void task.run(async () => ({ ...(await rpc("seal", { path: doc.path, image_path: image, anchor: wanted })), wanted })); }}>
          <Stamp size={15} /> 도장 찍기
        </Button>
      )}
      <ErrorLine message={task.error} />
      {task.result && (task.result.placed > 0
        // 고른 글자가 없어 엔진이 다른 자리(발신명의 끝 등)에 찍었으면 그 자리를 밝힌다
        ? <>
            <SavedFile path={task.result.output_path} label={`${task.result.placed}곳에 찍은 사본을 저장했습니다${task.result.anchor && sameAnchor(task.result.anchor, task.result.wanted) ? "" : task.result.anchor ? ` (“${task.result.wanted}”이 없어 “${task.result.anchor}” 자리에 찍음)` : ""}`}
              view={{ label: "찍은 사본 열어 보기", onClick: () => openDocs([task.result!.output_path], { copyOf: { path: doc.path, what: "도장을 찍은 사본" } }) }} />
            {task.result.note && <Note tone="warn">{task.result.note}</Note>}
            {!!task.result.others && <Note tone="info">문서의 첫 서명 자리에만 찍었습니다. 남은 (인) {task.result.others}곳은 다른 사람의 자리일 수 있어 비워 두었습니다. 더 찍을 곳은 찍을 자리 글자를 그 칸의 글(예: 담당 이두리)로 바꿔 한 번 더 찍으세요.</Note>}
          </>
        : <Note tone="warn">{task.result.reason ?? `“${task.result.wanted}” 글자를 찾지 못했습니다. 문서에 쓰인 글자 그대로 넣어 보세요.`}</Note>)}
    </div>
  );
}
