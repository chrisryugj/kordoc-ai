/** "무엇을 할까요?" 일 단위 목차 — 기능 이름보다 하려는 일로 길을 찾는다 */

import { ChevronRight } from "lucide-react";
import type { BatchTaskId, DraftKind, ToolId } from "../../state/app";

interface Props {
  onOpen: (tool?: ToolId, hwpxOnly?: boolean) => void;
  onCreate: (route: "library" | "blank" | "ai" | "convert", kind?: DraftKind) => void;
  onBatch: (task: BatchTaskId) => void;
  onCompare: () => void;
  onAsk: (tab?: "ask" | "rewrite") => void;
  onInbox: () => void;
  onPdf: () => void;
}

export function HomeIndex({ onOpen, onCreate, onBatch, onCompare, onAsk, onInbox, onPdf }: Props) {
  const groups: Array<{ n: string; title: string; desc: string; tasks: Array<[string, () => void, string?]> }> = [
    {
      n: "1.", title: "접수·회신", desc: "받은 공문 챙기고 답하기",
      tasks: [
        ["받은 공문 기한 정리", onInbox],
        ["받은 공문에 회신하기", () => onCreate("ai", "reply")],
        ["문서 열어 보기", () => onOpen()],
        ["글만 뽑기·PDF로 저장", () => onOpen("export")],
      ],
    },
    {
      n: "2.", title: "쓰기", desc: "서식을 골라 공문서 쓰기",
      tasks: [
        ["서식함에서 공문서 만들기", () => onCreate("library")],
        ["AI로 초안 쓰기", () => onCreate("ai")],
        ["메모를 보고서로", () => onCreate("ai", "memo")],
        ["PDF·워드를 한글로", () => onCreate("convert")],
      ],
    },
    {
      n: "3.", title: "검토", desc: "보내기 전에 확인",
      tasks: [
        ["공문서 표기법 검사", () => onOpen("review")],
        ["AI 검토", () => onOpen("review"), "결재 전 AI가 팀장 눈으로 고칠 곳 짚기"],
        ["개인정보 가리기", () => onOpen("redact")],
        ["도장 찍기", () => onOpen("seal", true)],
        ["문서 암호 걸기·풀기", () => onOpen("password")],
      ],
    },
    {
      n: "4.", title: "PDF", desc: "쪽을 보며 정리하기",
      tasks: [
        ["PDF 합치기", onPdf, "그림·한글 파일도 PDF로 바꿔 함께"],
        ["PDF 나누기·쪽 뽑기", onPdf],
        ["쪽 순서 바꾸기·돌리기", onPdf],
        ["쪽을 그림으로 저장", onPdf],
        ["결재용 합본 PDF", () => onBatch("bundle"), "쪽 번호·워터마크까지 한 권으로"],
        ["PDF 용량 줄이기", () => onBatch("shrink"), "결재 첨부 한도에 맞게"],
      ],
    },
    {
      n: "5.", title: "한꺼번에", desc: "여러 파일을 한 번에",
      tasks: [
        ["문서 수합해서 엑셀로", () => onBatch("collect")],
        ["명부로 여러 장 만들기", () => onBatch("mailmerge")],
        ["신구대조표 만들기", onCompare],
        ["바뀐 날짜·금액 맞추기", () => onBatch("values"), "여러 문서의 같은 값을 한 번에 고치기"],
        ["여러 문서에서 찾기", () => onBatch("search")],
        ["스캔 문서 글자 읽기(OCR)", () => onBatch("ocr")],
        ["영수증으로 지출조서", () => onBatch("receipt"), "사진·PDF를 읽어 표 복사·한글 파일로"],
      ],
    },
    {
      n: "6.", title: "묻기", desc: "문서 내용으로 대화",
      tasks: [
        ["문서에 질문하기", () => onAsk("ask")],
        ["요약하기", () => onOpen("ai")],
        ["글 다듬기", () => onAsk("rewrite")],
        ["여러 문서에서 항목 뽑기", () => onBatch("extract")],
      ],
    },
  ];

  return (
    <section className="kd-index" aria-label="하려는 일">
      {groups.map((g) => (
        <div key={g.n} className="kd-index-col">
          <div className="kd-index-head">
            <span className="kd-index-n">{g.n}</span>
            <h2 className="kd-index-title">{g.title}</h2>
          </div>
          <p className="kd-index-desc">{g.desc}</p>
          <ul className="kd-index-links">
            {g.tasks.map(([label, act, hint]) => (
              <li key={label}>
                <button type="button" className="kd-index-link" onClick={act}>
                  <span>{label}{hint && <span className="kd-index-hint">{hint}</span>}</span>
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
