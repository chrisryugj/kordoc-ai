/**
 * 홈 맨 위 — "무엇을 할까요?" 입력창. 문서를 홈 어디에 놓아도 여기 붙고, 보내면 새 대화를 열어 AI 대화 화면으로 넘어간다.
 * 시켜 볼 문장 칩은 AI 대화 화면의 빈 대화에만 둔다(홈은 할 일 카드와 겹침).
 * AI 가 꺼져 있으면 쓸 수 없는 입력창 대신 "문서로 할 일" 칸: 문서를 놓거나 고르면 AI 없이 되는 일(점검·가리기·PDF·한글)을 바로 고른다.
 */

import { useEffect, useRef, useState } from "react";
import { BookOpenText, ClipboardCheck, EyeOff, FileOutput, FileType2, FileUp, History, Sparkles, X } from "lucide-react";
import { useApp } from "../../state/app";
import { useChats } from "../../state/chats";
import { AgentComposer } from "../agent/AgentComposer";
import { AiQuickSetup } from "../agent/AiQuickSetup";
import { subscriptionProblem } from "../common/AiGate";
import { FormatBadge } from "../common/FormatBadge";
import { Button } from "../ui/Button";
import { pickFiles } from "../../lib/native";
import { baseName, formatOf } from "../../lib/format";
import { useFocusAfterRemove } from "../../lib/focus-after-remove";

/** AI 없이 시작하는 홈: 문서를 놓거나 고르면 할 수 있는 일을 바로 보인다 */
function HomeDocs({ paths, setPaths }: { paths: string[]; setPaths: (p: string[]) => void }) {
  const { ai, openDocs, startBatch, registerDrop, dragTarget, openSettings } = useApp();
  const [setup, setSetup] = useState(false);
  const problem = subscriptionProblem(ai);
  const pathsRef = useRef(paths);
  pathsRef.current = paths;
  const add = (p: string[]) => setPaths([...new Set([...pathsRef.current, ...p])]);
  useEffect(() => registerDrop("home", add), [registerDrop]); // eslint-disable-line react-hooks/exhaustive-deps
  // 뺀 칩 자리: 그 자리에 온 칩(마지막이었으면 앞 칩)의 빼기로, 다 빠졌으면 문서 고르기로 (누른 빼기가 칩과 함께 사라져 초점이 본문으로 빠졌다)
  const chips = useRef<HTMLDivElement>(null);
  const pick = useRef<HTMLButtonElement>(null);
  const removed = useFocusAfterRemove(paths, () => chips.current?.children, () => pick.current);
  const one = paths.length === 1 ? paths[0] : null;
  const hangul = paths.length > 0 && paths.every((x) => ["hwp", "hwpx"].includes(formatOf(x)));
  const done = () => setPaths([]);
  // 폴더·모르는 형식은 문서 화면으로 못 연다("열 수 없는 형식") → 여러 파일 화면(폴더 안을 펼쳐 줌)으로
  const docsOnly = paths.every((x) => formatOf(x) !== "unknown");
  const actions = [
    { id: "check", icon: <ClipboardCheck size={15} />, label: "결재 전 점검", show: hangul && !!one, run: () => { openDocs([one!], { tool: "review", run: "precheck" }); done(); } },
    { id: "redact", icon: <EyeOff size={15} />, label: "개인정보 가리기", show: true, run: () => { if (one && docsOnly) openDocs([one], { tool: "redact", run: "redact" }); else startBatch({ paths, task: "redact" }); done(); } },
    // PDF 만 넣었으면 바꿀 것이 없다 ("쓸 수 있는 형식이 없습니다")
    { id: "pdf", icon: <FileOutput size={15} />, label: "PDF로 저장", show: paths.some((x) => formatOf(x) !== "pdf"), run: () => { startBatch({ paths, task: "pdf" }); done(); } },
    { id: "hwpx", icon: <FileType2 size={15} />, label: "한글로 바꾸기", show: !hangul || paths.some((x) => formatOf(x) === "hwp"), run: () => { startBatch({ paths, task: "hwpx" }); done(); } },
    { id: "open", icon: <BookOpenText size={15} />, label: "문서 보기에서 열기", show: docsOnly, run: () => { openDocs(paths); done(); } },
  ].filter((a) => a.show);
  return (
    <section className="kd-home-ask" aria-labelledby="home-ask-t">
      <div className="kd-home-top">
        <h1 id="home-ask-t" className="kd-home-h">문서로 할 일</h1>
        <span className="kd-home-meta">결과는 새 파일로 저장 · 원본은 그대로</span>
      </div>
      <div className="kd-ask kd-home-drop" data-drop="home" data-over={dragTarget === "home"}>
        {paths.length > 0 ? (
          <div ref={chips} className="kd-ask-files" aria-label="넣은 문서">
            {paths.map((x) => (
              <span key={x} className="kd-ask-file" title={x}>
                <FormatBadge format={formatOf(x)} />
                <span>{baseName(x)}</span>
                <button type="button" onClick={() => { removed(x); setPaths(paths.filter((y) => y !== x)); }} aria-label={`${baseName(x)} 빼기`}><X size={13} /></button>
              </span>
            ))}
          </div>
        ) : (
          <p className="kd-home-drop-hint">점검·가리기·PDF·한글로 바꿀 문서를 여기에 끌어다 놓거나 고르세요.</p>
        )}
        <div className="kd-ask-bar">
          <Button ref={pick} size="sm" variant={paths.length ? "ghost" : "secondary"} onClick={() => void pickFiles({ title: "할 일이 있는 문서 고르기" }).then((p) => p.length && add(p))}><FileUp size={14} /> 문서 고르기</Button>
          {paths.length > 0 && actions.map((a) => <Button key={a.id} size="sm" variant={a.id === actions[0].id ? "primary" : "secondary"} onClick={a.run}>{a.icon} {a.label}</Button>)}
        </div>
      </div>
      {problem ? (
        <div className="kd-aioff" role="status">
          <Sparkles size={15} />
          <span>{problem}</span>
          <Button size="sm" variant="secondary" onClick={() => openSettings("set-ai")}>AI 연결 열기</Button>
        </div>
      ) : !ai ? null /* 엔진이 AI 상태를 알려 오기 전: 켜 둔 사람에게도 'AI를 켜면…' 이 잠깐 보였다 */ : setup ? <AiQuickSetup /> : (
        <div className="kd-aioff">
          <Sparkles size={15} />
          <span>AI를 켜면 회신 초안·요약·말로 고치기도 맡길 수 있습니다.</span>
          <Button size="sm" variant="secondary" onClick={() => setSetup(true)}>AI 켜기</Button>
        </div>
      )}
    </section>
  );
}

export function HomeAgent() {
  const { ai } = useApp();
  // 넣은 문서는 여기 둔다: 엔진이 AI 상태를 알려 오면 화면이 "문서로 할 일" → "AI에게 맡기기" 로 바뀌는데, 그때 놓아 둔 문서가 사라졌다
  const [paths, setPaths] = useState<string[]>([]);
  return ai?.configured ? <HomeAsk paths={paths} setPaths={setPaths} /> : <HomeDocs paths={paths} setPaths={setPaths} />;
}

function HomeAsk({ paths, setPaths }: { paths: string[]; setPaths: (p: string[]) => void }) {
  const { openDocs, go } = useApp();
  const chat = useChats();

  const send = (text: string) => {
    void chat.start(text, paths);
    setPaths([]);
    go("chat");
  };

  return (
    <section className="kd-home-ask" aria-labelledby="home-ask-t">
      <div className="kd-home-top">
        <h1 id="home-ask-t" className="kd-home-h">AI에게 맡기기</h1>
        <span className="kd-home-meta">결과는 새 파일로 저장 · 원본은 그대로</span>
      </div>
      <AgentComposer
        paths={paths}
        onPaths={setPaths}
        onSend={send}
        onStop={chat.stop}
        busy={false}
        locked={chat.busy}
        onLockedOpen={() => { if (chat.runningId) chat.openChat(chat.runningId); go("chat"); }}
        dropName="home"
        offHint="AI 없이 쓰는 기능은 아래 빠른 작업에서."
        extra={<Button size="sm" variant="ghost" onClick={() => openDocs(paths)}><BookOpenText size={14} /> 문서 보기에서 열기</Button>}
      />
      {chat.chats.length > 0 && (
        <button type="button" className="kd-home-resume" onClick={() => { chat.openChat(chat.chats[0].id); go("chat"); }}>
          <History size={15} />
          <span>최근 대화 이어 하기: <b>{chat.chats[0].title}</b></span>
        </button>
      )}
    </section>
  );
}
