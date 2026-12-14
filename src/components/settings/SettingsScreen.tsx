/** 설정 — 내 기관 정보 · 우리 기관 문서 모음 · AI 연결 · 보안 · 엔진과 모델 · 저장과 연결 · 화면과 정보 · 법령 확인.
 *  저장 버튼이 있는 구획은 고친 채 두면 목차와 제목에 "저장 안 함"을 띄우고, 설정을 떠날 때 묻는다 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useApp, type Screen } from "../../state/app";
import { ScreenHeader } from "../shell/ScreenHeader";
import { Button } from "../ui/Button";
import { Note } from "../common/Status";
import { EngineNote } from "../common/EngineNote";
import { OrgSection } from "./OrgSection";
import { OrgDocsSection } from "./OrgDocsSection";
import { AiSection } from "./AiSection";
import { SecuritySection } from "./SecuritySection";
import { EngineSection, StorageSection, AboutSection } from "./SystemSections";
import { LawSection } from "./LawSection";
import { Modal } from "../ui/Modal";
import { askQuit, useAsk } from "../ui/useAsk";
import { onQuitGuard } from "../../lib/quit";
import { DirtyContext, type DirtyEntry } from "./dirty";
import { INDEX, sectionMark } from "./marks";
import { failsafeText } from "./policy-text";
import { errorText, rpc } from "../../lib/rpc";

export function SettingsScreen({ active }: { active: boolean }) {
  const { settings, ready, engine, setLeaveGuard, settingsIntent, uiMode, setUiMode, toast, saveSettings } = useApp();
  const [current, setCurrent] = useState(INDEX[0].id);
  /** 깨진 설정 파일 안내를 닫는다(되살리지 않고 이대로 씀). 엔진은 내부 저장에는 안내를 남겨 두고 이것·사용자 저장에만 지운다 */
  const dismissBroken = async () => {
    try {
      await rpc("update_settings", { settings: {}, dismiss_broken: true });
      await saveSettings({}); // 앱이 든 설정을 다시 받는다
    } catch (e) {
      toast(`안내를 닫지 못했습니다: ${errorText(e)}`, "error");
    }
  };
  // 저장 안 한 구획 (구획 id → 이름·저장·되돌리기)
  const [dirty, setDirty] = useState<Record<string, DirtyEntry>>({});
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const [leaving, setLeaving] = useState<Screen | null>(null);
  /** 떠나기로 하면 할 일 (가려던 화면과 그 화면으로 가며 하려던 일: 연 파일·넘겨줄 일). 묻는 사이 더 온 것도 차례로 */
  const proceeds = useRef<Array<() => void>>([]);
  const [savingAll, setSavingAll] = useState(false);
  const markDirty = useCallback((id: string, e: DirtyEntry | null) => {
    setDirty((prev) => {
      if (!e && !(id in prev)) return prev;
      const next = { ...prev };
      if (e) next[id] = e; else delete next[id];
      return next;
    });
  }, []);

  // 설정을 떠나려는데 저장 안 한 구획이 있으면 멈추고 묻는다
  useEffect(() => {
    if (!active) return;
    setLeaveGuard((next, proceed) => {
      if (next === "settings" || !Object.keys(dirtyRef.current).length) return true;
      proceeds.current.push(proceed);
      setLeaving(next);
      return false;
    });
    return () => setLeaveGuard(null);
  }, [active, setLeaveGuard]);

  /** 머물러 고친다 (가려던 화면·하려던 일은 하지 않는다) */
  const stay = () => { proceeds.current = []; setLeaving(null); };
  const leave = async (save: boolean) => {
    if (!leaving) return;
    const entries = Object.values(dirtyRef.current);
    if (save) {
      setSavingAll(true);
      // 구획마다 차례로 저장 (동시에 보내면 앞 저장 결과를 뒤 구획이 모른 채 덮을 수 있다)
      let ok = true;
      for (const e of entries) ok = (await e.save()) && ok;
      setSavingAll(false);
      if (!ok) { stay(); return; } // 저장 실패 안내는 구획이 띄운다. 머물러 고치게
    } else entries.forEach((e) => e.reset());
    setLeaving(null);
    setLeaveGuard(null);
    const todo = proceeds.current;
    proceeds.current = [];
    todo.forEach((f) => f());
  };

  // 트레이 "완전 종료" 전에도 묻는다 (떠날 때만 묻고 끄기는 말없이 고친 것을 버렸다)
  const { ask, dialog } = useAsk();
  useEffect(() => onQuitGuard(async () => {
    const titles = Object.values(dirtyRef.current).map((e) => e.title);
    return !titles.length || askQuit(ask, "저장하지 않은 설정", `설정의 ${titles.join(", ")}에서 고친 내용을 아직 저장하지 않았습니다. 앱을 끄면 고친 내용은 사라집니다.`);
  }), [ask]);
  const scrollRef = useRef<HTMLDivElement>(null);
  // 목차로 옮겨 가는 동안은 누른 구획 표시를 지킨다 (지나가는 구획으로 바뀌지 않게)
  const jumping = useRef(false);

  // 지금 보고 있는 구획 표시
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !active) return;
    const onScroll = () => {
      if (jumping.current) return;
      const top = root.getBoundingClientRect().top + 90;
      let cur = INDEX[0].id;
      for (const s of INDEX) {
        const el = document.getElementById(s.id);
        if (el && el.getBoundingClientRect().top <= top) cur = s.id;
      }
      setCurrent(cur);
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => root.removeEventListener("scroll", onScroll);
  }, [active, settings]);

  const handledIntent = useRef(0);
  // 다른 곳(첫 실행 마법사·AI 안내)에서 구획을 집어 들어오면 그리로
  useEffect(() => {
    // 요청 하나에 한 번만: 기억하지 않으면 설정을 열 때마다 예전에 요청한 구획으로 다시 뛴다
    if (!settingsIntent || !active || !settings || settingsIntent.nonce === handledIntent.current) return;
    handledIntent.current = settingsIntent.nonce;
    requestAnimationFrame(() => goTo(settingsIntent.value));
    // 요청마다 한 번
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsIntent, active, !!settings]);

  const goTo = (id: string, wait = 0) => {
    // 쉬운 화면에서 숨긴 구획을 찾아오면 모든 기능 화면으로 바꾸고 간다 (다음 차례의 goTo 는 옛 uiMode 를 들고 있어 다시 묻지 않는다)
    // 말없이 바꾸면 앱 전체 메뉴가 왜 바뀌었는지 모른다 → 알린다
    if (!wait && uiMode === "easy" && INDEX.find((x) => x.id === id)?.adv) {
      setUiMode("full");
      toast("이 설정을 보이려고 모든 기능 화면으로 바꿨습니다. 왼쪽 아래에서 쉬운 화면으로 돌아갈 수 있습니다.", "info");
      requestAnimationFrame(() => goTo(id, 1));
      return;
    }
    const el = document.getElementById(id);
    const root = scrollRef.current;
    if (!el || !root) return;
    // 화면 방식이 바뀌어 구획이 보일 때까지 몇 장면 기다린다
    if (wait && !el.getClientRects().length) { if (wait < 10) requestAnimationFrame(() => goTo(id, wait + 1)); return; }
    setCurrent(id);
    // 초점도 그 구획 제목으로 (목차에 남으면 키보드로는 Tab 이 목차 다음 칸으로 갔다). 굴리기는 아래에서 하므로 초점으로는 굴리지 않는다
    document.getElementById(`${id}-t`)?.focus({ preventScroll: true });
    jumping.current = true;
    const gap = () => el.getBoundingClientRect().top - root.getBoundingClientRect().top - 12;
    root.scrollTo({ top: root.scrollTop + gap(), behavior: "smooth" });
    // 움직이는 사이 위 구획 높이가 바뀌었으면(불러오기 등) 끝난 뒤 한 번 더 맞춘다
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      if (Math.abs(gap()) > 4) root.scrollTo({ top: root.scrollTop + gap() });
      requestAnimationFrame(() => { jumping.current = false; });
    };
    root.addEventListener("scrollend", end, { once: true });
    setTimeout(end, 1000);
  };

  return (
    <div className="kd-screen" hidden={!active}>
      <ScreenHeader title="설정" sub="AI를 어디서 돌릴지, 내 기관 정보, 보안 상태를 한곳에서 정합니다." />
      <div className="kd-settings">
        <nav className="kd-settings-index" aria-label="설정 목차">
          {INDEX.map((s) => (
            <button key={s.id} type="button" className={`kd-index-item${s.adv ? " kd-adv" : ""}`} aria-current={current === s.id ? "true" : undefined} onClick={() => goTo(s.id)}>
              <span className="kd-section-mark">{sectionMark(s.id, uiMode === "easy")}</span> {s.title}
              {dirty[s.id] && <span className="kd-index-dirty" role="img" aria-label="저장 안 함" title="저장하지 않은 변경이 있습니다" />}
            </button>
          ))}
        </nav>
        <div className="kd-settings-scroll" ref={scrollRef}>
          <div className="kd-settings-body">
            {!ready && (engine.status === "error" ? <EngineNote /> : (
              <>
                <Note tone="info">문서 엔진을 켜는 중입니다. 잠시 뒤 설정을 읽어 옵니다.</Note>
                {/* 설정을 읽어 오는 동안 구획 자리를 뼈대로 */}
                {[0, 1, 2].map((i) => (
                  <div key={i} className="mt-8 flex flex-col gap-3" aria-hidden="true">
                    <span className="kd-skel" style={{ width: 180, height: 22 }} />
                    <span className="kd-skel" style={{ width: "70%", height: 14 }} />
                    <span className="kd-skel" style={{ width: "100%", height: 38 }} />
                    <span className="kd-skel" style={{ width: "100%", height: 38 }} />
                  </div>
                ))}
              </>
            ))}
            {settings?.policy && (
              <Note tone={settings.policy.error ? "warn" : "info"}>
                {settings.policy.error
                  ? `기관 배포 설정 파일을 읽지 못했습니다: ${settings.policy.error}. 아래 파일 위치를 정보화 담당자에게 알려 확인을 요청하세요.`
                  : `기관 배포 설정이 적용됐습니다${settings.policy.notice ? `: ${settings.policy.notice}` : "."}`}
                <span className="kd-path block">{settings.policy.source}</span>
              </Note>
            )}
            {/* 정책 파일에서 쓰지 않은 값·읽지 못한 앞 순서 파일: 고정했는데 안 먹는 까닭을 담당자가 알게 */}
            {settings?.policy?.problems?.length ? (
              <Note tone="warn">
                {`기관 배포 설정에서 고칠 곳 ${settings.policy.problems.length}개를 찾았습니다. ${settings.policy.failsafe?.length
                  ? `기관이 막으려던 칸은 틀린 값 대신 가장 조이는 값(${failsafeText(settings.policy.failsafe)})으로 고정했고, 그 밖에 쓰지 않은 칸은 이 PC의 값이나 기본값으로 둡니다.`
                  : "쓰지 않은 칸은 이 PC의 값이나 기본값으로 둡니다."} 아래 내용을 정보화 담당자에게 알려 정책 파일을 고치게 하세요.`}
                <ul className="kd-small mt-1">
                  {settings.policy.problems.slice(0, 8).map((p) => <li key={p} className="kd-path">{p}</li>)}
                  {settings.policy.problems.length > 8 && <li>외 {settings.policy.problems.length - 8}개</li>}
                </ul>
              </Note>
            ) : null}
            {/* 설정 파일이 깨져 기본값으로 열림: 기관 정보·AI 연결이 비어 보이는 까닭과 되살리는 방법 */}
            {settings?.broken?.unreadable && (
              <Note tone="warn">
                설정 파일을 읽을 권한이 없어 기본값으로 열었습니다. 폐쇄망 모드는 켠 채로 두고, 파일은 그대로 두며 덮어쓰지 않습니다(설정 저장도 막습니다).
                {" 파일 속성(macOS 는 정보 가져오기)의 공유 및 권한에서 이 계정에 읽기·쓰기를 허용한 뒤 앱을 다시 켜세요. 직접 고치지 못하면 정보화 담당자에게 이 파일 위치를 알리세요."}
                <span className="kd-path block">{settings.broken.file}</span>
              </Note>
            )}
            {settings?.broken && !settings.broken.unreadable && (
              <Note tone="warn">
                {settings.broken.empty
                  ? "설정 파일이 비어 있어 기본값으로 열었습니다. 되살릴 내용이 없으니 기관 정보·AI 연결을 다시 넣고 저장하세요."
                  : <>
                    {`설정 파일이 깨져 기본값으로 열었습니다${settings.broken.at ? `(${settings.broken.at})` : ""}. 전에 넣은 기관 정보·AI 연결은 아래 파일에 남아 있습니다.`}
                    {settings.broken.offline ? " 폐쇄망 모드는 깨진 파일에서 찾아 그대로 켰습니다." : ""}
                    {" 되살리려면 앱을 끝낸 뒤 이 파일을 메모장(macOS 는 텍스트 편집기)으로 열어 틀린 곳을 고치고, 이름을 settings.json 으로 바꿔 같은 폴더에 둔 다음 앱을 다시 켜세요. 되살리지 않고 이대로 쓰려면 안내 닫기를 누르세요(설정을 넣어 저장해도 닫힙니다)."}
                  </>}
                <span className="kd-path block">{settings.broken.file}</span>
                <div className="mt-2">
                  <Button size="sm" variant="secondary" onClick={() => void dismissBroken()} data-tip="깨진 파일은 그대로 둡니다">안내 닫기</Button>
                </div>
              </Note>
            )}
            {settings && (
              <DirtyContext.Provider value={markDirty}>
                <OrgSection />
                <OrgDocsSection />
                <AiSection />
                <SecuritySection active={active} />
                <EngineSection />
                <StorageSection />
                <AboutSection />
                <LawSection />
                <div className="kd-easy kd-note mt-8" data-tone="info">
                  <span className="flex-1">우리 기관 문서 모음, 엔진과 모델, 저장과 연결, 법령 확인 같은 세부 설정은 모든 기능 화면에서 보입니다.</span>
                  <Button size="sm" variant="secondary" onClick={() => setUiMode("full")}>모든 기능 화면으로</Button>
                </div>
              </DirtyContext.Provider>
            )}
          </div>
        </div>
      </div>
      {/* 저장하는 동안은 Esc 도 막는다: 닫히면 저장이 끝난 뒤 나가기 보호가 풀려 그 뒤 고친 설정을 묻지 않고 버렸다 */}
      <Modal isOpen={!!leaving} onClose={savingAll ? undefined : stay} title="저장하지 않은 설정이 있습니다" size="sm" closable={!savingAll}
        footer={(
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={stay} disabled={savingAll}>계속 고치기</Button>
            <Button variant="secondary" onClick={() => void leave(false)} disabled={savingAll}>저장하지 않고 나가기</Button>
            <Button onClick={() => void leave(true)} disabled={savingAll}>{savingAll ? "저장하는 중" : "저장하고 나가기"}</Button>
          </div>
        )}>
        <p className="kd-text">고친 내용을 아직 저장하지 않았습니다.</p>
        <ul className="kd-small kd-muted mt-2 list-disc pl-5">
          {Object.values(dirty).map((e) => <li key={e.title}>{e.title}</li>)}
        </ul>
      </Modal>
      {dialog}
    </div>
  );
}
