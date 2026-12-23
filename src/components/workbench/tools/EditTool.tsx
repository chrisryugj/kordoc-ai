/** 채우기·편집 — 한글 편집기(rhwp)로 열기 + 기존 양식 채우기(FillWizard)·클릭 편집(DocEditor) */

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ClipboardList, FilePen, ShieldCheck, SquarePen } from "lucide-react";
import type { ToolProps } from "../ToolPanel";
import { useApp } from "../../../state/app";
import { callRaw, rpc } from "../../../lib/rpc";
import { useTask } from "../../../hooks/useTask";
import { detectFileType } from "../../../utils/fileType";
import { Button } from "../../ui/Button";
import { useAsk } from "../../ui/useAsk";
import { ErrorLine, Note, Working } from "../../common/Status";
import { FillWizard } from "../../fill/FillWizard";
import { DocEditor } from "../../edit/DocEditor";

export function EditTool({ doc, info }: ToolProps) {
  const { startCreate, settings, toast, holdDoc } = useApp();
  const [open, setOpen] = useState<"" | "fill" | "edit">("");
  // 창이 열린 동안 같은 파일이 다른 곳에서 바뀌어도 이 자리가 새로 그려지지 않게 붙든다 (넣던 값이 창째 사라진다). 닫히면 그때 다시 읽는다
  useEffect(() => (open ? holdDoc(doc.path) : undefined), [open, doc.path, holdDoc]);
  const check = useTask<{ ok: boolean; issues: Array<{ severity: string; message: string; part?: string }> }>();
  const hwpx = info.format === "hwpx";
  const file = { path: doc.path, name: doc.name, size: info.size, type: detectFileType(doc.name) };
  const reveal = (p: string) => void rpc("reveal_file", { path: p }).catch(() => toast(`저장 위치: ${p}`, "info"));
  const { ask, dialog } = useAsk();
  /** 눌러 고치기는 문서를 문서 엔진 안에 통째로 펴 둔다: 아주 큰 문서(풀린 본문 30MB~)는 여는 동안 다른 작업이 멈추고(2만 행 표 문서 2.6초,
   *  크기에 비례) 메모리 1.4GB 가 닫을 때까지 남는다. 열기 전에 묻는다 (표지를 못 받으면 묻지 않고 연다) */
  const openEdit = async () => {
    const weight = await rpc("doc_weight", { path: doc.path }).catch(() => null);
    if (weight?.heavy) {
      if ((await ask({
        title: "아주 큰 문서",
        body: <p className="kd-text">이 문서는 표나 글이 아주 많아 미리보기에서 눌러 고치기로 열면 오래 걸립니다. 여는 동안 다른 작업이 잠시 멈추고 메모리도 많이 씁니다. 글자 몇 곳만 고칠 것이면 한글에서 고치는 편이 빠릅니다.</p>,
        choices: [{ id: "cancel", label: "취소", variant: "ghost" }, { id: "open", label: "그래도 열기" }],
      })) !== "open") return;
      // 묻는 상자는 닫힌 뒤 다음 그리기 때 초점을 이 단추로 되돌린다. 그 뒤에 창을 연다: 먼저 열면 초점이 창 뒤의 이 단추로 빠지고
      // (Space 를 누르면 창 위에 같은 물음이 또 뜬다) 창을 닫아도 이 단추로 돌아오지 않는다
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    }
    setOpen("edit");
  };

  return (
    <div className="flex flex-col gap-3">
      <button type="button" className="kd-bigaction" onClick={() => startCreate({ path: doc.path })}>
        <FilePen size={20} />
        <span className="min-w-0">
          <span className="kd-row-title block">한글 편집기로 열기</span>
          <span className="kd-row-desc block">글·표·서식을 직접 고칩니다.</span>
        </span>
      </button>
      <button type="button" className="kd-bigaction" disabled={!hwpx} onClick={() => setOpen("fill")}>
        <ClipboardList size={20} />
        <span className="min-w-0">
          <span className="kd-row-title block">양식 칸 채우기</span>
          <span className="kd-row-desc block">{hwpx ? "표의 이름 칸에 명부 값을 넣습니다." : "HWPX 문서에서 씁니다. 한글 편집기에서 HWPX로 저장하세요."}</span>
        </span>
      </button>
      <button type="button" className="kd-bigaction" disabled={!hwpx} onClick={() => void openEdit()}>
        <SquarePen size={20} />
        <span className="min-w-0">
          <span className="kd-row-title block">미리보기에서 눌러 고치기</span>
          <span className="kd-row-desc block">문단이나 표 칸을 눌러 글자만 고칩니다.</span>
        </span>
      </button>

      {hwpx && (
        // 개발·문제 확인용이라 모든 기능 화면에서만
        <div className="kd-adv mt-2 flex flex-col gap-2">
          {check.busy ? <Working label="문서 구조를 검사하는 중" /> : (
            <Button variant="ghost" onClick={() => void check.run(() => rpc("validate_hwpx", { path: doc.path }))} data-tip="한글에서 열리지 않을 구조 문제가 있는지 봅니다. 파일은 바꾸지 않습니다."><ShieldCheck size={14} /> HWPX 구조 검사</Button>
          )}
          <ErrorLine message={check.error} />
          {check.result && (check.result.ok
            ? <Note tone="ok">한글에서 열리는 데 문제가 없는 구조입니다.</Note>
            : <Note tone="warn">{check.result.issues.map((i) => i.message).join(" / ")}</Note>)}
        </div>
      )}

      {/* 창 전체를 덮는 화면이라 문서 자리 밖(body)에 그린다. 문서 자리 안에 두면, 창이 열린 채 다른 문서가 열릴 때
          (파일 끌어다 놓기·Ctrl+O·탐색기 우클릭) 이 문서 자리가 숨으면서 채우던 창도 같이 사라진다 */}
      {open === "fill" && createPortal(
        <FillWizard file={file} sidecarCall={callRaw} outputDir={settings?.convert.output_dir ?? ""} showToast={toast}
          onClose={() => setOpen("")} onOpenFolder={reveal} />, document.body)}
      {open === "edit" && createPortal(
        <DocEditor file={file} sidecarCall={callRaw} outputDir={settings?.convert.output_dir ?? ""} showToast={toast}
          onClose={() => setOpen("")} onOpenFolder={reveal} />, document.body)}
      {dialog}
    </div>
  );
}
