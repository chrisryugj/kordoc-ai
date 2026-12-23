/** 오늘(홈) — 맨 위 "무엇을 할까요?" 말로 시키기(문서는 홈 어디에 놓아도 거기 붙음), 기한이 다가온 공문, 자주 하는 일, 최근 문서(처음 쓰는 날은 예제), 업무별 목차 */

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, History, CalendarClock, LayoutGrid, LifeBuoy, X } from "lucide-react";
import { useFileMenu } from "../common/file-menu";
import { useApp, type ToolId } from "../../state/app";
import { Button } from "../ui/Button";
import { ConfirmRemove } from "../ui/ConfirmRemove";
import { FormatBadge } from "../common/FormatBadge";
import { Note } from "../common/Status";
import { EngineNote } from "../common/EngineNote";
import { HomeIndex } from "./HomeIndex";
import { HomeSamples } from "./HomeSamples";
import { HomeTasks } from "./HomeTasks";
import { HomeAgent } from "./HomeAgent";
import { readPref, writePref } from "../../lib/recent";
import { errorText, rpc } from "../../lib/rpc";
import { pickFiles } from "../../lib/native";
import { baseName, dirName, num, stem, timeAgo } from "../../lib/format";
import type { RecoveryEntry, UsageReport } from "../../lib/contract";
import { daysLeft, dueBadge, dueShift, dueTimeOf, dueWithTime, isSoon, offDaysOf, sortItems, type InboxItem, type OffDays } from "../inbox/dday";
import { useToday } from "../inbox/useToday";
import { InboxBrokenNote, type InboxBroken } from "../inbox/BrokenNote";
import { unitCounts, unitText } from "../impact/units";

function ImpactLine({ active }: { active: boolean }) {
  const { ready, go } = useApp();
  const [r, setR] = useState<UsageReport | null>(null);
  useEffect(() => {
    // 다른 화면에서 문서를 처리하고 돌아오면 늘어난 수를 다시 읽는다
    if (!ready || !active) return;
    rpc("usage_report", { range: "month" }).then(setR).catch(() => setR(null));
  }, [ready, active]);
  // 처음 쓰는 달(처리 0건)에는 "0건 · 0시간" 을 보이지 않는다
  if (!r || !unitCounts(r).length) return null;
  const hours = Math.round(r.total_saved_min / 60);
  // 쪽·장·파일은 건수와 더하지 않고 따로, 아낀 시간은 기준 시간이 가정치라고 밝힌다 (문구 규칙)
  return (
    <button type="button" className="kd-impact-line" onClick={() => go("impact")}
      data-tip="아낀 시간은 일마다 손으로 할 때 걸리는 시간을 가정해 계산한 값입니다. 눌러서 효과 화면에서 기준 시간을 기관 실정에 맞게 바꾸세요">
      <span>이번 달 처리 <b className="kd-num">{unitText(r)}</b></span>
      {hours > 0 && <>
        <span aria-hidden="true" className="kd-dot" />
        <span>아낀 시간 약 <b className="kd-num">{num(hours)}</b>시간(가정치)</span>
      </>}
      <ChevronRight size={14} />
    </button>
  );
}

/** 한글 편집기에서 저장하지 않은 채 앱이 꺼진 문서 (복구 사본). 없으면 자리도 없다 */
function Recovered({ active }: { active: boolean }) {
  const { ready, startCreate, toast } = useApp();
  const [items, setItems] = useState<RecoveryEntry[]>([]);
  // 엔진은 목록을 한 번 보여 준 사본을 14일 뒤 지운다: 셋까지만 보이고 나머지를 숨기면 본 적 없는 사본이 지워진다 → "더 보기"로 다 연다
  const [all, setAll] = useState(false);
  const load = useCallback(() => rpc("recovery_list", {}).then((r) => setItems(r.entries)).catch(() => setItems([])), []);
  useEffect(() => {
    if (ready && active) void load();
  }, [ready, active, load]);
  if (!items.length) return null;
  return (
    <section className="kd-home-block" aria-labelledby="recovered-t">
      <div className="kd-block-head">
        <h2 id="recovered-t" className="kd-h2 flex items-center gap-2"><LifeBuoy size={16} className="kd-muted" /> 저장하지 않고 꺼진 문서</h2>
      </div>
      <div className="kd-rows">
        {(all ? items : items.slice(0, 3)).map((it) => (
          <div key={it.path} className="kd-row">
            <span className="kd-row-main">
              <span className="kd-row-title block" style={{ overflowWrap: "anywhere" }}>{it.working && it.title ? it.title : it.name}</span>
              <span className="kd-row-desc block">{timeAgo(it.saved_at)} 고친 내용이 남아 있습니다{it.exists || it.working ? "" : ". 원래 파일이 없어 저장할 때 새로 만듭니다"}{it.original_newer ? ". 그 뒤 원본을 다른 프로그램에서 고쳤습니다: 되살리면 그 고침은 빠집니다" : ""}</span>
            </span>
            <span className="kd-row-aside">
              <ConfirmRemove ask="고친 내용을 버릴까요?" verb="버리기" onConfirm={() => void rpc("recovery_discard", { path: it.path }).catch((e) => toast(`버리지 못했습니다: ${errorText(e)}`, "error")).finally(load)}>
                {(open) => <Button size="sm" variant="ghost" onClick={open} data-tip="저장하지 않은 고친 내용을 지웁니다. 원래 파일은 그대로 둡니다">버리기</Button>}
              </ConfirmRemove>
              <Button size="sm" onClick={() => startCreate({ path: it.path, recover: { title: it.title, working: it.working } })}>되살리기</Button>
            </span>
          </div>
        ))}
      </div>
      {!all && items.length > 3 && (
        <button type="button" className="kd-link kd-small mt-1" onClick={() => setAll(true)}>{num(items.length - 3)}개 더 보기 (14일이 지나면 지워집니다)</button>
      )}
    </section>
  );
}

/** 접수함에서 기한이 오늘이거나 앞으로 3근무일 안인 공문 셋까지, 넘으면 "외 n건". 기한이 지난 공문은 한 줄("기한 지남 n건")로 접수함에 보낸다
 *  (지난 공문을 기한 순으로 앞에 두면 몇 달 지난 공문이 세 자리를 다 차지해 오늘 기한 공문이 안 보였다). 둘 다 없으면 자리도 없다.
 *  받은 공문 목록 파일이 깨졌으면 접수함과 같은 안내를 맨 위에 (기한 공문이 비어 보이는 까닭: 홈만 보는 사람은 받은 공문이 말없이 사라진 것으로 봤다) */
function DueSoon({ active }: { active: boolean }) {
  const { ready, go, openDocs, toast } = useApp();
  const menu = useFileMenu();
  const [items, setItems] = useState<InboxItem[]>([]);
  const [broken, setBroken] = useState<InboxBroken | null>(null);
  const [off, setOff] = useState<OffDays>(() => new Map());
  // 읽지 못하면 까닭과 다시 읽기를 보인다(접수함과 같게). 말없이 비우면 기한 공문이 없을 때와 같아 보여, 홈만 보는 사람은 오늘 기한 공문이 없는 것으로 봤다.
  // 앞서 읽은 공문은 지우지 않는다
  const [loadError, setLoadError] = useState("");
  const load = useCallback(() => {
    rpc("inbox_list", {}).then((r) => { setItems(sortItems(r.items)); setBroken(r.broken ?? null); setOff(offDaysOf(r.holidays)); setLoadError(""); })
      .catch((e) => setLoadError(`받은 공문 목록을 읽지 못해 기한이 다가온 공문을 보이지 못했습니다: ${errorText(e)}`));
  }, []);
  useEffect(() => {
    if (ready && active) load();
  }, [ready, active, load]);
  // 홈을 보는 동안 밖(탐색기 우클릭 "받은 공문 접수하기")에서 넣은 공문도 바로 (접수함 화면과 같게)
  useEffect(() => {
    if (!ready || !active) return;
    window.addEventListener("kordoc:inbox", load);
    return () => window.removeEventListener("kordoc:inbox", load);
  }, [ready, active, load]);
  const dismissBroken = async () => {
    try {
      await rpc("inbox_dismiss_broken", {});
      setBroken(null);
    } catch (e) {
      toast(`안내를 닫지 못했습니다: ${errorText(e)}`, "error");
    }
  };
  const today = useToday();
  const todo = items.filter((it) => it.status === "todo" && it.due);
  // 기한이 가까운 것: 접수함 배지·탐색 배지와 같은 기준(3근무일, 주말·공휴일 기한은 앞 근무일)
  const upcoming = todo.filter((it) => daysLeft(it.due!, today) >= 0 && isSoon(it, today, off));
  const overdue = todo.filter((it) => daysLeft(it.due!, today) < 0).length;
  const soon = upcoming.slice(0, 3);
  const note = (broken || loadError) && (
    <>
      {broken && <InboxBrokenNote broken={broken} onDismiss={() => void dismissBroken()} />}
      {loadError && (
        <Note tone="err">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{loadError}</span>
            <Button size="sm" variant="secondary" onClick={load}>다시 읽기</Button>
          </div>
        </Note>
      )}
    </>
  );
  if (!soon.length && !overdue) return note || null;
  return (
    <>
    {note}
    <section className="kd-home-block" aria-labelledby="due-t">
      <div className="kd-block-head">
        <h2 id="due-t" className="kd-h2 flex items-center gap-2"><CalendarClock size={16} className="kd-muted" /> 기한이 다가온 공문</h2>
        <button type="button" className="kd-link kd-small" onClick={() => go("inbox")}>접수함 전체 보기</button>
      </div>
      {soon.length > 0 && <div className="kd-rows">
        {soon.map((it) => {
          const b = dueBadge(it.due!, today, off);
          const shift = dueShift(it.due!, today, off);
          return (
            <button key={it.id} type="button" className="kd-row" onClick={() => openDocs([it.path])}
              onContextMenu={(e) => menu.open(e, it.path, { before: [{ label: "접수함에서 보기", icon: <CalendarClock size={14} />, onClick: () => go("inbox") }] })}>
              <span className="kd-badge kd-num" data-tone={b.tone} data-tip={b.tip}>{b.label}</span>
              <span className="kd-row-main">
                <span className="kd-row-title block">{it.title || stem(it.name)}</span>
                {/* 쉬는 날 기한이면 실제 처리 기한을 글로 (배지 말풍선에만 있었다) */}
                <span className="kd-row-desc block">{[it.sender, `${dueWithTime(it.due!, dueTimeOf(it), today)}${shift ? ` 기한, ${shift}` : "까지"}`].filter(Boolean).join(" · ")}</span>
              </span>
            </button>
          );
        })}
      </div>}
      {(upcoming.length > soon.length || overdue > 0) && (
        <p className="flex flex-wrap gap-x-4">
          {upcoming.length > soon.length && <button type="button" className="kd-link kd-small" onClick={() => go("inbox")}>외 {num(upcoming.length - soon.length)}건 더 보기</button>}
          {overdue > 0 && <button type="button" className="kd-link kd-small" onClick={() => go("inbox")}>기한 지남 {num(overdue)}건 (접수함에서 보기)</button>}
        </p>
      )}
    </section>
    </>
  );
}

/** 설정 파일이 깨져 기본값으로 열렸다: 설정 화면의 되살리기 안내로 보낸다. 없으면 자리도 없다 */
function SettingsBroken() {
  const { settings, go } = useApp();
  if (!settings?.broken) return null;
  return (
    <Note tone="warn">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{settings.broken.unreadable
          ? "설정 파일을 읽을 권한이 없어 기본값으로 열었습니다(폐쇄망 모드는 켬). 파일은 그대로 둡니다. 설정에서 할 일을 확인하세요."
          : "설정 파일이 깨져 기본값으로 열었습니다. 깨진 파일은 옆에 남겼습니다. 설정에서 되살리는 방법을 확인하세요."}</span>
        <Button size="sm" variant="secondary" onClick={() => go("settings")}>설정 열기</Button>
      </div>
    </Note>
  );
}

function RecentDocs() {
  const { recent, openDocs, clearRecent, removeRecent } = useApp();
  const menu = useFileMenu();
  // Delete(맥은 지우기 키)로 줄을 빼면 그 자리에 온 줄로 초점을 옮긴다 (빠진 단추와 함께 초점이 본문으로 빠지지 않게)
  const rowsRef = useRef<HTMLDivElement>(null);
  const refocus = useRef<number | null>(null);
  useEffect(() => {
    if (refocus.current === null) return;
    const rows = rowsRef.current?.querySelectorAll<HTMLElement>(".kd-row");
    if (rows?.length) rows[Math.min(refocus.current, rows.length - 1)].focus();
    refocus.current = null;
  }, [recent]);
  return (
    <section className="kd-home-block" aria-labelledby="recent-t">
      <div className="kd-block-head">
        <h2 id="recent-t" className="kd-h2 flex items-center gap-2"><History size={16} className="kd-muted" /> 최근 문서</h2>
        <ConfirmRemove ask="최근 문서 목록을 모두 지울까요? 파일은 지우지 않습니다." verb="목록 지우기" onConfirm={clearRecent}>
          {(open) => <button type="button" className="kd-link kd-small" onClick={open}>최근 목록 지우기</button>}
        </ConfirmRemove>
      </div>
      <div className="kd-rows" ref={rowsRef}>
        {recent.slice(0, 4).map((d, i) => (
          <button key={d.path} type="button" className="kd-row" onClick={() => openDocs([d.path])} aria-keyshortcuts="Delete"
            onKeyDown={(e) => {
              if ((e.key !== "Delete" && e.key !== "Backspace") || e.altKey || e.ctrlKey || e.shiftKey) return;
              e.preventDefault();
              refocus.current = i;
              removeRecent(d.path);
            }}
            onContextMenu={(e) => menu.open(e, d.path, { after: [{ label: "최근 목록에서 빼기", icon: <X size={14} />, onClick: () => removeRecent(d.path) }] })}>
            <FormatBadge format={d.format} />
            <span className="kd-row-main">
              <span className="kd-row-title block">{d.name}</span>
              {/* 긴 경로는 폴더 이름만, 전체 경로는 마우스를 올리면 */}
              <span className="kd-path block" title={d.path}>{baseName(dirName(d.path))}</span>
            </span>
            <span className="kd-row-aside kd-small kd-muted">{timeAgo(d.at)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function HomeScreen({ active }: { active: boolean }) {
  const { openDocs, startBatch, startCreate, go, askAbout, recent, uiMode } = useApp();
  const easy = uiMode === "easy";
  const [allOpen, setAllOpen] = useState(() => readPref<boolean>("kordoc-home-all", true));

  const openWith = useCallback(async (tool?: ToolId, hwpxOnly?: boolean) => {
    const paths = await pickFiles(hwpxOnly ? { filters: [{ name: "HWPX 문서", extensions: ["hwpx"] }] } : {});
    if (paths.length) openDocs(paths, tool ? { tool } : undefined);
  }, [openDocs]);

  return (
    <div className="kd-screen" hidden={!active}>
      <div className="kd-body">
        <div className="kd-home">
          {/* 급한 것(엔진 멈춤·기한 공문·꺼진 문서)을 맨 위에, 그다음 입력창과 할 일 */}
          <EngineNote />
          <SettingsBroken />
          <DueSoon active={active} />
          <Recovered active={active} />
          <HomeAgent />
          {!easy && <ImpactLine active={active} />}
          <HomeTasks />
          {/* 문서를 놓는 자리는 맨 위 말로 시키기 입력창 (홈 어디에 놓아도 거기 붙는다) */}
          {recent.length > 0 ? <><RecentDocs /><HomeSamples collapsed /></> : <HomeSamples />}
          {/* 기능 전체 목차는 접어 둔다 (처음 쓰는 사람에게 할 일 25개는 많다). 연 상태는 기억 */}
          <details className="kd-allfeatures kd-adv" open={allOpen} onToggle={(e) => { const o = (e.currentTarget as HTMLDetailsElement).open; setAllOpen(o); writePref("kordoc-home-all", o); }}>
            <summary><LayoutGrid size={15} /> 모든 기능 보기</summary>
            <HomeIndex
              onOpen={openWith}
              onCreate={(route, kind) => startCreate({ route, kind })}
              onBatch={(task) => startBatch({ paths: [], task })}
              onCompare={() => go("compare")}
              onAsk={(tab) => askAbout({ paths: [], tab })}
              onInbox={() => go("inbox")}
              onPdf={() => go("pdf")}
            />
          </details>
        </div>
      </div>
    </div>
  );
}
