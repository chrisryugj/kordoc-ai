/** 2. 편집 — 내장 한글 편집기(rhwp-studio)가 가운데를 채우고, 오른쪽에 접이식 보조 패널 */

import { useEffect, useState } from "react";
import { ArrowRight, Loader2, PanelRightClose, PanelRightOpen, Redo2, Save, Square, Undo2, FileWarning } from "lucide-react";
import { useApp } from "../../state/app";
import { OPEN_STOPPED, useCreate } from "./session";
import { errorText } from "../../lib/rpc";
import { Button } from "../ui/Button";
import { Tooltip } from "../ui/Tooltip";
import { EditorAssist } from "./EditorAssist";

export function EditStep({ visible }: { visible: boolean }) {
  const { toast } = useApp();
  const { session, editorState, editorError, frameRef, frameSrc, busyText, call, setStep, canSave, saveBlock, saveCurrent, saving, agentTask, openingPdf, cancelOpen } = useCreate();
  const [assistOpen, setAssistOpen] = useState(true);
  // 편집기 AI 에 보낼 요청이 오면 보조 패널을 편다 (접혀 있으면 대화창이 없어 요청이 가지 않는다)
  useEffect(() => { if (agentTask) setAssistOpen(true); }, [agentTask]);
  const ready = editorState === "ready";
  /** 문서를 여는 중 (편집기에는 아직 앞 문서나 빈 문서가 있다: 되돌리기·스튜디오 상태 줄을 믿지 않는다) */
  const opening = !!busyText;
  // 한글 문서를 여는 동안은 편집기를 덮는다 (빈 편집기의 "HWP 파일을 선택해주세요"·켜진 단추가 보였다).
  // PDF 는 덮지 않는다: 편집기 안 가져오기 창에서 사용자가 골라야 한다
  const covered = !ready || (opening && !openingPdf);
  const stopBtn = <Button variant="secondary" size="sm" onClick={cancelOpen} data-tip="여는 것을 멈추고 편집기를 닫습니다. 파일은 그대로입니다"><Square size={12} /> 멈추기</Button>;

  const history = (op: "undo" | "redo") => void call(op, {}).catch((e) => toast(errorText(e), "error"));

  return (
    <div className="kd-edit" hidden={!visible}>
      <div className="kd-edit-bar">
        <div className="min-w-0 flex-1">
          <div className="kd-h3" style={{ overflowWrap: "anywhere" }}>{session?.name ?? "열린 문서 없음"}</div>
          <div className="kd-small kd-muted">
            {!session ? "작성 단계에서 시작점을 고르세요" : opening && openingPdf ? <span role="status">{busyText}</span> : saveBlock ? saveBlock : session.dirty ? "고친 내용이 아직 저장되지 않았습니다" : session.savedAt ? `${new Date(session.savedAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}에 저장함` : session.working ? "만든 초안입니다. 한글 파일로는 아직 저장하지 않았습니다" : "불러온 그대로입니다"}
          </div>
        </div>
        {/* PDF 가져오기는 편집기를 덮지 않으니 멈추기를 여기에 둔다 */}
        {ready && opening && openingPdf && stopBtn}
        <Tooltip content="실행 취소 (Ctrl+Z)"><button type="button" className="kd-icon-btn" disabled={!ready || opening} onClick={() => history("undo")} aria-label="실행 취소"><Undo2 size={16} /></button></Tooltip>
        <Tooltip content="다시 실행 (Ctrl+Shift+Z)"><button type="button" className="kd-icon-btn" disabled={!ready || opening} onClick={() => history("redo")} aria-label="다시 실행"><Redo2 size={16} /></button></Tooltip>
        <Button variant="secondary" onClick={() => void saveCurrent()} disabled={!canSave || saving} data-tip="지금 문서를 한글 파일로 저장합니다"><Save size={14} /> {saving ? "저장하는 중" : "저장"}</Button>
        <Button onClick={() => setStep("output")} disabled={!canSave} data-tip="PDF 저장, 인쇄, 도장 찍기">출력으로 <ArrowRight size={14} /></Button>
        <Tooltip content={assistOpen ? "보조 패널 접기" : "보조 패널 펼치기"}>
          <button type="button" className="kd-icon-btn" onClick={() => setAssistOpen((o) => !o)} aria-label={assistOpen ? "보조 패널 접기" : "보조 패널 펼치기"} aria-pressed={assistOpen}>
            {assistOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
          </button>
        </Tooltip>
      </div>
      <div className="kd-edit-main">
        <div className="kd-editor-frame">
          {/* iframe 은 늘 이 자리에 둔다 — 옮기면 편집 상태가 사라진다 */}
          <iframe ref={frameRef} src={frameSrc || undefined} title="한글 편집기" allow="clipboard-read; clipboard-write" tabIndex={covered ? -1 : 0} />
          {covered && (
            <div className="kd-editor-cover">
              {editorState === "unavailable" ? (
                <div className="kd-editor-placeholder">
                  <FileWarning size={30} />
                  <p className="kd-empty-title">앱에서 열면 한글 편집기가 뜹니다</p>
                  <p>지금은 화면 미리보기라 편집기를 띄우지 않았습니다. 오른쪽 도구와 출력 단계는 그대로 둘러보세요.</p>
                </div>
              ) : editorState === "error" ? (
                <div className="kd-editor-placeholder">
                  <FileWarning size={30} />
                  <p className="kd-empty-title">{editorError === OPEN_STOPPED ? "문서 열기를 멈췄습니다" : "한글 편집기를 열지 못했습니다"}</p>
                  <p>{editorError}</p>
                </div>
              ) : (
                <div className="kd-editor-placeholder">
                  <Loader2 size={24} className="kd-spin" />
                  <p role="status" style={{ overflowWrap: "anywhere" }}>{busyText || "한글 편집기를 여는 중"}</p>
                  {opening && stopBtn}
                </div>
              )}
            </div>
          )}
        </div>
        {/* 접어도 떼어 내지 않고 숨기기만 한다: 떼어 내면 돌던 편집기 AI 가 보이지 않는 채 계속 문서를 고치고(멈추기·되돌리기도 사라짐),
            다시 펴면 대화·칸에 적던 값·다듬기 결과가 비어 있다 */}
        {session && <div hidden={!assistOpen} style={{ display: assistOpen ? "contents" : "none" }}><EditorAssist /></div>}
      </div>
    </div>
  );
}
