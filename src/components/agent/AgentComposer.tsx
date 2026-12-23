/**
 * AI에게 맡길 일 입력창 — 첨부 파일 칩, 파일·폴더 첨부, 예시·저장한 문장 고르기, 지금 문장 저장, 보내기·멈추기.
 * 끌어 놓기는 dropName 으로 앱 공용 끌어 놓기에 등록한다. AI 가 꺼져 있으면 한 줄 안내와 AI 켜기.
 * 예시를 고르면 입력창에 넣고 채울 자리(○)를 골라 둔다.
 */

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { BookmarkPlus, FileUp, FolderUp, LayoutList, Send, Square, X, Sparkles } from "lucide-react";
import { useApp } from "../../state/app";
import { pickFiles, pickFolder } from "../../lib/native";
import { baseName, formatOf } from "../../lib/format";
import { focusAfterRemove } from "../../lib/focus-after-remove";
import { Button } from "../ui/Button";
import { AiWhere, subscriptionProblem } from "../common/AiGate";
import { FormatBadge } from "../common/FormatBadge";
import { useFileMenu } from "../common/file-menu";
import { AiQuickSetup } from "./AiQuickSetup";
import { PromptGallery } from "./PromptGallery";
import { addMyPrompt } from "../../lib/my-prompts";
import "./agent.css";

export interface Suggestion { label: string; text: string; files?: string[] }

interface Props {
  paths: string[];
  onPaths: (paths: string[]) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  busy: boolean;
  suggestions?: Suggestion[];
  placeholder?: string;
  dropName?: string;
  autoFocus?: boolean;
  /** 붙인 파일이 있을 때 입력창 아래 줄에 더 놓을 것 (AI 없이 할 수 있는 일) */
  extra?: React.ReactNode;
  /** AI 꺼짐 안내 뒤에 붙일 한 문장 (홈: AI 없이 되는 일 안내) */
  offHint?: string;
  /** 다른 대화에서 일하는 중이라 보낼 수 없음 (글은 써 둘 수 있다) */
  locked?: boolean;
  /** 잠겨 있을 때 "그 대화 보기" (일하는 대화가 이 화면에 안 보이는 곳에서만 준다) */
  onLockedOpen?: () => void;
  /** 예시·저장한 문장 목록을 처음부터 펼침 */
  gallery?: boolean;
}

export function AgentComposer({ paths, onPaths, onSend, onStop, busy, suggestions = [], placeholder, dropName, autoFocus, extra, locked = false, onLockedOpen, offHint, gallery = false }: Props) {
  const { ai, registerDrop, dragTarget, toast, openSettings } = useApp();
  const problem = subscriptionProblem(ai);
  const [text, setText] = useState("");
  const [galleryOpen, setGalleryOpen] = useState(gallery);
  // 대화 중에 "새 대화"를 누르면(gallery 가 다시 참) 목록을 다시 펼친다
  useEffect(() => { setGalleryOpen(gallery); }, [gallery]);
  const [saved, setSaved] = useState(0);
  const [setupOpen, setSetupOpen] = useState(false);
  const menu = useFileMenu();
  const box = useRef<HTMLTextAreaElement>(null);
  const pathsRef = useRef(paths);
  pathsRef.current = paths;
  // 끌어다 놓기 받는 함수는 한 번만 등록된다 → 붙일 곳(onPaths)도 그때그때 최신 것을 봐야 한다.
  // 안 그러면 대화를 바꾼 뒤 놓은 파일이 처음 열려 있던 대화에 붙는다
  const onPathsRef = useRef(onPaths);
  onPathsRef.current = onPaths;
  const add = (p: string[]) => onPathsRef.current([...new Set([...pathsRef.current, ...p])]);

  // 뺀 칩 자리: 다시 그린 뒤 그 자리에 온 칩(마지막이었으면 앞 칩)의 빼기로, 다 빠졌으면 입력 칸으로
  // (누른 빼기 단추가 칩과 함께 사라져 초점이 본문으로 빠졌다). 빼기를 받지 않은 때(다른 창이 이 대화의 일을 하는 중)는 옮기지 않는다
  const chips = useRef<HTMLDivElement>(null);
  const refocus = useRef<{ at: number; count: number } | null>(null);
  const remove = (p: string) => {
    refocus.current = { at: paths.indexOf(p), count: paths.length };
    onPaths(paths.filter((x) => x !== p));
  };
  useEffect(() => {
    const r = refocus.current;
    refocus.current = null;
    if (r && paths.length < r.count) focusAfterRemove(chips.current?.children, r.at, box.current);
  }, [paths]);

  useEffect(() => (dropName ? registerDrop(dropName, add) : undefined), [dropName, registerDrop]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (autoFocus) box.current?.focus(); }, [autoFocus]);
  // 글 길이에 맞춰 입력창 높이를 늘린다 (다섯 줄까지)
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
  }, [text]);

  const aiOn = !!ai?.configured;
  const send = (t = text) => {
    if (!t.trim() || busy || locked || !aiOn) return;
    onSend(t);
    setText("");
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // 일하는 중 Esc 는 멈추기 (멈추기 단추까지 손을 옮기지 않게)
    if (e.key === "Escape" && busy) { e.preventDefault(); e.stopPropagation(); onStop(); return; }
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  };
  /** 문장을 넣고 첫 채울 자리(○)를 골라 둔다 */
  const fill = (t: string) => {
    setText(t);
    requestAnimationFrame(() => {
      const el = box.current;
      if (!el) return;
      el.focus();
      const i = t.indexOf("○");
      if (i >= 0) el.setSelectionRange(i, i + 1); else el.setSelectionRange(t.length, t.length);
    });
  };
  const pick = (s: Suggestion) => {
    if (s.files?.length) add(s.files);
    fill(s.text);
  };
  const saveText = () => {
    const r = addMyPrompt(text);
    if (r === "saved") { toast("이 문장을 저장해 두었습니다", "success"); setSaved((n) => n + 1); setGalleryOpen(true); }
    else if (r === "full") toast("저장 공간이 가득 차 저장하지 못했습니다. AI 대화 화면에서 오래된 대화를 지운 뒤 다시 저장하세요.", "error");
    else toast("이미 저장한 문장입니다", "info");
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="kd-ask" data-drop={dropName} data-over={!!dropName && dragTarget === dropName}>
        {paths.length > 0 && (
          <div ref={chips} className="kd-ask-files" aria-label="붙인 파일">
            {paths.map((p) => (
              <span key={p} className="kd-ask-file" title={p}
                onContextMenu={(e) => menu.open(e, p, { after: [{ label: "붙인 파일에서 빼기", icon: <X size={14} />, onClick: () => onPaths(paths.filter((x) => x !== p)) }] })}>
                <FormatBadge format={formatOf(p)} />
                <span>{baseName(p)}</span>
                <button type="button" onClick={() => remove(p)} aria-label={`${baseName(p)} 빼기`}><X size={13} /></button>
              </span>
            ))}
          </div>
        )}
        <textarea ref={box} className="kd-ask-input" rows={2} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey}
          placeholder={placeholder ?? "AI에게 맡길 일 입력 · 문서는 끌어다 놓기"} aria-label="AI에게 맡길 일"
          // 일하는 동안 못 쓰게만 한다(disabled 가 아니라 readOnly): disabled 면 초점이 빠져, 붙여 넣기가 "글을 문서로 열기"로 넘어가 화면이 바뀐다
          readOnly={busy} aria-busy={busy} style={busy ? { opacity: 0.55 } : undefined} title={busy ? "일이 끝나면 쓸 수 있습니다" : undefined} />
        <div className="kd-ask-bar">
          <Button size="sm" variant="ghost" onClick={() => void pickFiles().then((p) => p.length && add(p))} data-tip="한글·PDF·워드·엑셀·그림 파일을 고릅니다. 끌어다 놓아도 됩니다"><FileUp size={14} /> 파일 첨부</Button>
          <Button size="sm" variant="ghost" onClick={() => void pickFolder().then((d) => d && add([d]))} data-tip="폴더 안 문서를 모두 넘깁니다 (제출물 취합 등)"><FolderUp size={14} /> 폴더 첨부</Button>
          <Button size="sm" variant="ghost" aria-pressed={galleryOpen} onClick={() => setGalleryOpen((o) => !o)} data-tip="AI에게 맡길 수 있는 일과 저장해 둔 문장"><LayoutList size={14} /> 예시·저장한 문장</Button>
          {paths.length > 0 && extra}
          <span className="kd-ask-where"><AiWhere /></span>
          {text.trim() && !busy && <button type="button" className="kd-icon-btn" onClick={saveText} aria-label="이 문장을 저장해 두기"><BookmarkPlus size={16} /></button>}
          {busy
            ? <Button onClick={onStop} variant="secondary" aria-keyshortcuts="Escape" data-tip="입력 칸에서 Esc 로도 멈춥니다"><Square size={14} /> 멈추기</Button>
            : <Button onClick={() => send()} disabled={!text.trim() || !aiOn || locked} data-tip={!aiOn ? "AI를 켜면 보낼 수 있습니다" : locked ? "하던 일이 끝나면 보낼 수 있습니다" : "Enter로도 보냅니다 (줄바꿈은 Shift+Enter)"}><Send size={14} /> 보내기</Button>}
        </div>
      </div>
      {/* 다른 대화에서 일하는 중: 눌러도 안 보내지는 까닭을 알린다 (말없이 회색이면 고장으로 보인다) */}
      {aiOn && locked && !busy && onLockedOpen && (
        <div className="kd-aioff" role="status">
          <Sparkles size={15} />
          <span>다른 대화에서 일하는 중이라 지금은 보낼 수 없습니다. 글은 미리 써 둘 수 있습니다.</span>
          <Button size="sm" variant="secondary" onClick={onLockedOpen}>그 대화 보기</Button>
        </div>
      )}
      {!aiOn && (problem ? (
        // 구독 계정을 켜 뒀는데 못 쓰는 상태: 무엇을 고칠지 알리고 설정으로
        <div className="kd-aioff" role="status">
          <Sparkles size={15} />
          <span>{problem}</span>
          <Button size="sm" variant="secondary" onClick={() => openSettings("set-ai")}>AI 연결 열기</Button>
        </div>
      ) : setupOpen ? <AiQuickSetup /> : (
        <div className="kd-aioff">
          <Sparkles size={15} />
          <span>AI가 꺼져 있습니다.{offHint ? ` ${offHint}` : ""}</span>
          <Button size="sm" variant="secondary" onClick={() => setSetupOpen(true)}>AI 켜기</Button>
        </div>
      ))}
      {galleryOpen && !busy && <PromptGallery onPick={fill} version={saved} />}
      {suggestions.length > 0 && !busy && aiOn && !galleryOpen && (
        <div className="kd-ask-sugs" aria-label="예시">
          {suggestions.map((s) => <button key={s.label} type="button" className="kd-chip" onClick={() => pick(s)}>{s.label}</button>)}
        </div>
      )}
    </div>
  );
}
