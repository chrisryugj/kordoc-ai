/** 오른쪽 도구 패널 — 업무 단계 탭 넷(읽기·고치기·검토·내보내기), 탭 안에 도구를 작은 제목 아래 차례로 쌓는다.
 *  doc_info 로 이 형식에서 쓸 수 있는 도구만 켠다. 한 번 연 탭은 숨겨 두고 살려 둔다.
 *  도구 id(ToolId)는 그대로라 다른 화면에서 "검토 열기" 같은 요청이 오면 그 탭을 열고 그 도구 자리로 내려간다 */

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { DocInfo } from "../../lib/contract";
import { useApp, type AutoRunKind, type OpenDoc, type ToolId } from "../../state/app";
import { isHangul } from "../../lib/format";
import { Button } from "../ui/Button";
import { InfoTool } from "./tools/InfoTool";
import { ExportTool } from "./tools/ExportTool";
import { PrintTool } from "./tools/PrintTool";
import { AiTool } from "./tools/AiTool";
import { ReviewTool } from "./tools/ReviewTool";
import { RedactTool } from "./tools/RedactTool";
import { EditTool } from "./tools/EditTool";
import { TablesTool } from "./tools/TablesTool";
import { SealTool } from "./tools/SealTool";
import { ShrinkTool } from "./tools/ShrinkTool";
import { PasswordTool } from "./tools/PasswordTool";
import { canUnlock, lockedTodo } from "./locked";

export interface ToolProps {
  doc: OpenDoc;
  info: DocInfo;
}

/** 엔진의 이 도구들은 아직 문서 암호를 받지 못한다 (암호 문서는 보기·글자 수·글 내보내기만) */
const locked = (i: DocInfo) => i.encrypted && `암호가 걸린 문서에서는 쓸 수 없습니다. ${lockedTodo(i.format)}`;

type GroupId = "read" | "fix" | "review" | "export";
type SectionId = ToolId | "print";
interface SectionDef { id: SectionId; title: string; off?: (i: DocInfo) => string | false }

const GROUPS: Array<{ id: GroupId; label: string; sections: SectionDef[] }> = [
  {
    id: "read", label: "읽기", sections: [
      { id: "info", title: "정보" },
      { id: "ai", title: "AI 요약·묻기", off: locked },
      { id: "tables", title: "표 뽑기", off: (i) => ((i.format === "image" || i.format === "txt") && "표가 없는 형식입니다") || locked(i) },
    ],
  },
  {
    id: "fix", label: "고치기", sections: [
      { id: "edit", title: "채우기·편집", off: (i) => (!isHangul(i.format) && "한글 문서(HWP·HWPX)에서 씁니다") || locked(i) },
      { id: "seal", title: "도장", off: (i) => (i.format !== "hwpx" && "HWPX 문서에서 씁니다") || locked(i) },
    ],
  },
  {
    id: "review", label: "검토", sections: [
      { id: "review", title: "결재 전 점검", off: locked },
      { id: "redact", title: "개인정보 가리기", off: locked },
    ],
  },
  {
    id: "export", label: "내보내기", sections: [
      { id: "export", title: "다른 형식으로 저장" },
      { id: "shrink", title: "PDF 용량 줄이기", off: (i) => locked(i) || ((i.format === "image" || i.format === "txt" || i.format === "md" || i.format === "csv") && "PDF·한글·오피스 문서에서 씁니다") },
      { id: "print", title: "인쇄" },
      { id: "password", title: "문서 암호", off: (i) => !canUnlock(i.format) && "한글 문서(HWP·HWPX)에서 씁니다" },
    ],
  },
];

const groupOf = (t: ToolId): GroupId => GROUPS.find((g) => g.sections.some((s) => s.id === t))!.id;
/** 탭 안 차례. AI 가 켜져 있으면 읽기 탭은 요약이 맨 위 (탭마다 맨 위에 주 행동 하나) */
const sectionsOf = (g: (typeof GROUPS)[number], aiOn: boolean, i: DocInfo, tool?: ToolId) => {
  const list = g.id === "read" && aiOn && !i.encrypted ? [...g.sections.filter((s) => s.id === "ai"), ...g.sections.filter((s) => s.id !== "ai")] : g.sections;
  // 다른 화면에서 콕 집어 연 도구(홈의 개인정보 가리기 등)는 그 탭 맨 위에 (점검이 맨 위에 있고 가린 사본 저장이 화면 아래로 밀렸다)
  const at = g.id === "read" || !tool ? -1 : list.findIndex((s) => s.id === tool);
  return at > 0 ? [list[at], ...list.filter((_, k) => k !== at)] : list;
};
/** 바로 고칠 수 없어 한글로 바꿔 고치는 형식 → 이름 */
const CONVERT_FIX: Partial<Record<DocInfo["format"], string>> = { pdf: "PDF", docx: "워드 문서", pptx: "발표 문서", xlsx: "엑셀 문서", xls: "엑셀 문서", image: "그림" };

/** 탭 안 도구가 모두 꺼졌으면 탭도 끈다 (이유는 첫 도구의 것).
 *  PDF·워드·엑셀·그림의 고치기 탭은 끄지 않고 고칠 길(한글로 바꾸기, PDF 는 쪽 정리도)을 안내한다 (꺼진 탭은 말풍선뿐이라 무엇을 하면 되는지 몰랐다). 그 탭을 누르면 첫 도구(꺼져 있음)로 연다 */
const allOff = (g: (typeof GROUPS)[number], i: DocInfo) => g.sections.every((s) => s.off?.(i));
/** 고치기 탭 대신 한글로 바꿔 고치는 길을 보일 때 (그 형식에서 쓸 수 있는 고치기 도구가 하나도 없을 때만) */
const convertFix = (g: (typeof GROUPS)[number], i: DocInfo) => g.id === "fix" && !!CONVERT_FIX[i.format] && allOff(g, i);
const groupOff = (g: (typeof GROUPS)[number], i: DocInfo) => (convertFix(g, i) ? false : allOff(g, i) ? g.sections[0].off!(i) : false);

/** 바로 고칠 수 없는 문서: 한글로 바꿔 고치는 길(PDF 는 쪽 정리도)을 보인다 */
function ConvertFixHint({ path, format }: { path: string; format: DocInfo["format"] }) {
  const { startCreate, startPdf } = useApp();
  const name = CONVERT_FIX[format] ?? "문서";
  const pdf = format === "pdf";
  // 받침 있으면 "은"(그림), 없으면 "는"(PDF·문서)
  const last = name.charCodeAt(name.length - 1);
  const topic = last >= 0xac00 && last <= 0xd7a3 && (last - 0xac00) % 28 ? "은" : "는";
  return (
    <section className="kd-tool-sec" aria-label={`${name} 고치기`}>
      <h3 className="kd-tool-sec-h">{name} 고치기</h3>
      <p className="kd-small text-pretty">{name}{topic} 한글 문서로 바꾼 뒤 고칩니다.{pdf ? " 쪽 순서·나누기·지우기는 PDF 그대로 할 수 있습니다." : " 원본은 그대로 둡니다."}</p>
      <div className="flex flex-wrap gap-2 mt-2">
        <Button size="sm" onClick={() => startCreate({ route: "convert", references: [path] })}>한글로 바꿔 고치기</Button>
        {pdf && <Button size="sm" variant="secondary" onClick={() => startPdf({ paths: [path] })}>쪽 정리·나누기</Button>}
      </div>
    </section>
  );
}

export function ToolPanel({ doc, info, tool, onTool, autoRun, onGoPage }: ToolProps & {
  tool: ToolId; onTool: (t: ToolId) => void; autoRun: { kind: AutoRunKind; nonce: number } | null; onGoPage: (page: number, mark?: string) => void;
}) {
  const aiOn = !!useApp().ai?.configured;
  const asked = GROUPS.find((g) => g.id === groupOf(tool))!;
  const current: GroupId = groupOff(asked, info) ? "read" : asked.id;
  // 한 번 연 탭은 다른 탭에 다녀와도 그대로 (요약·대화·검토 결과와 진행 중인 요청이 남는다)
  const [opened, setOpened] = useState<GroupId[]>([current]);
  if (!opened.includes(current)) setOpened([...opened, current]);
  const bodyRef = useRef<HTMLDivElement>(null);

  // 다른 화면에서 도구를 콕 집어 열면(예: 개인정보 가리기) 탭 안에서 그 도구 자리로
  const topId = sectionsOf(GROUPS.find((g) => g.id === current)!, aiOn, info, tool)[0].id;
  useEffect(() => {
    if (tool === topId) { bodyRef.current?.scrollTo({ top: 0 }); return; }
    const el = bodyRef.current?.querySelector<HTMLElement>(`[data-tool="${tool}"]`);
    if (el && bodyRef.current) bodyRef.current.scrollTo({ top: el.offsetTop - 8, behavior: "smooth" });
  }, [tool, current, autoRun?.nonce, topId]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]"));
    const i = tabs.indexOf(document.activeElement as HTMLButtonElement);
    const next = tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    next?.focus();
    if (next?.getAttribute("aria-disabled") !== "true") next?.click();
  };

  const render = (id: SectionId): ReactNode => {
    switch (id) {
      case "info": return <InfoTool doc={doc} info={info} />;
      case "export": return <ExportTool doc={doc} info={info} />;
      case "print": return <PrintTool doc={doc} info={info} />;
      case "ai": return <AiTool doc={doc} info={info} autoSummary={autoRun?.kind === "summarize" ? autoRun.nonce : 0} onGoPage={onGoPage} />;
      case "review": return <ReviewTool doc={doc} info={info} onGoPage={onGoPage} autoRun={autoRun?.kind === "precheck" ? autoRun.nonce : 0} />;
      case "redact": return <RedactTool doc={doc} info={info} autoPreview={autoRun?.kind === "redact" ? autoRun.nonce : 0} />;
      case "edit": return <EditTool doc={doc} info={info} />;
      case "tables": return <TablesTool doc={doc} info={info} />;
      case "seal": return <SealTool doc={doc} info={info} />;
      case "shrink": return <ShrinkTool doc={doc} info={info} />;
      case "password": return <PasswordTool doc={doc} info={info} />;
    }
  };

  // 할 일 입구는 머리의 주 행동 하나 + 탭 넷 (탭마다 맨 위 도구의 단추가 주 행동). 따로 바로가기 줄은 두지 않는다
  return (
    <aside className="kd-tools" aria-label="도구">
      <div className="kd-tabs kd-tooltabs" role="tablist" aria-label="도구 고르기" onKeyDown={onKey}>
        {GROUPS.map((g) => {
          const off = groupOff(g, info);
          return (
            // 못 쓰는 탭도 초점은 받아 까닭(말풍선·화면 읽기 설명)을 알 수 있게: disabled 대신 aria-disabled
            <button key={g.id} type="button" role="tab" className="kd-tab" aria-selected={current === g.id} aria-disabled={!!off || undefined} data-group={g.id}
              data-tip={off || undefined} tabIndex={current === g.id ? 0 : -1} onClick={() => { if (!off) onTool((sectionsOf(g, aiOn, info).find((s) => !s.off?.(info)) ?? g.sections[0]).id as ToolId); }}>
              {g.label}
            </button>
          );
        })}
      </div>
      <div className="kd-tool-body" role="tabpanel" ref={bodyRef}>
        {GROUPS.filter((g) => opened.includes(g.id) && !groupOff(g, info)).map((g) => (
          <div key={g.id} hidden={g.id !== current}>
            {convertFix(g, info) ? <ConvertFixHint path={doc.path} format={info.format} /> : sectionsOf(g, aiOn, info, tool).map((s) => {
              const off = s.off?.(info);
              return (
                <section key={s.id} className="kd-tool-sec" data-tool={s.id} aria-label={s.title}>
                  <h3 className="kd-tool-sec-h">{s.title}</h3>
                  {off ? <p className="kd-small kd-muted">{off}</p> : render(s.id)}
                </section>
              );
            })}
          </div>
        ))}
      </div>
    </aside>
  );
}
