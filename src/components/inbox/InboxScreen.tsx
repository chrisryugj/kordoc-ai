/** 받은 공문 — 받은 공문의 보낸 곳·제목·요청 사항·기한을 한 표로, 기한 배지와 회신 초안으로 잇는다 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FilePlus2, FlaskConical, Inbox, RefreshCw, Sheet } from "lucide-react";
import { useApp } from "../../state/app";
import { rpc, errorText } from "../../lib/rpc";
import { pickFiles } from "../../lib/native";
import { baseName, num } from "../../lib/format";
import { readPref, writePref } from "../../lib/recent";
import { useTask } from "../../hooks/useTask";
import { ScreenHeader } from "../shell/ScreenHeader";
import { Button } from "../ui/Button";
import { Seg } from "../common/Field";
import { Empty, ErrorLine, Note, SavedFile, Working } from "../common/Status";
import { EngineNote } from "../common/EngineNote";
import { SOON_WORKDAYS, offDaysOf, sortItems, urgentCount, workdaysLeft, type InboxItem, type OffDays } from "./dday";
import { useToday } from "./useToday";
import { InboxRow, type InboxPatch } from "./InboxRow";
import { InboxBrokenNote, type InboxBroken } from "./BrokenNote";
import "./inbox.css";

type Filter = "todo" | "done" | "all";
type Failed = Array<{ path: string; error: string }>;

/** 한 번에 그리는 줄 수 */
const PAGE = 100;

const LETTER_FILTER =[{ name: "받은 공문", extensions: ["hwp", "hwpx", "hml", "pdf", "docx", "png", "jpg", "jpeg", "webp", "tif", "tiff", "txt", "md"] }];

export function InboxScreen({ active }: { active: boolean }) {
  const { ready, registerDrop, dragTarget, setBadge, toast } = useApp();
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [broken, setBroken] = useState<InboxBroken | null>(null);
  /** 근무일 셈에서 뺄 공휴일 (엔진이 목록과 함께 준다) */
  const [off, setOff] = useState<OffDays>(() => new Map());
  const [filter, setFilterState] = useState<Filter>(() => readPref<Filter>("kordoc-inbox-filter", "todo"));
  const [openId, setOpenId] = useState<string | null>(null);
  const [failed, setFailed] = useState<Failed>([]);
  const adding = useTask<number>();
  const ledger = useTask<{ output_path: string; count: number }>();
  const today = useToday();

  const setFilter = (f: Filter) => { setFilterState(f); writePref("kordoc-inbox-filter", f); };

  const load = useCallback(async () => {
    try {
      const r = await rpc("inbox_list", {});
      setItems(sortItems(r.items));
      setBroken(r.broken ?? null);
      setOff((prev) => {
        const next = offDaysOf(r.holidays);
        // 같은 목록이면 그대로 둔다: 바뀌면 모든 줄(memo)을 다시 그린다
        return [...next].join() === [...prev].join() ? prev : next;
      });
      setLoadError("");
    } catch (e) {
      setLoadError(`목록을 읽지 못했습니다: ${errorText(e)}`);
    }
  }, []);

  const dismissBroken = async () => {
    try {
      await rpc("inbox_dismiss_broken", {});
      setBroken(null);
    } catch (e) {
      toast(`안내를 닫지 못했습니다: ${errorText(e)}`, "error");
    }
  };

  // 화면에 들어올 때마다 다시 읽기 (작업대에서 "받은 공문에 넣기"로 넣은 것도 보이게)
  useEffect(() => { if (ready && active) void load(); }, [ready, active, load]);
  // 이 화면을 보는 동안 밖(탐색기 우클릭 "받은 공문 접수하기")에서 넣은 공문도 바로 보이게
  useEffect(() => {
    const on = () => { if (ready) void load(); };
    window.addEventListener("kordoc:inbox", on);
    return () => window.removeEventListener("kordoc:inbox", on);
  }, [ready, load]);
  useEffect(() => {
    if (!items) return;
    const n = urgentCount(items, today, off);
    setBadge("inbox", n ? String(n) : undefined);
  }, [items, today, off, setBadge]);

  // 읽는 중에 또 넣으면 새 작업이 앞 작업을 끊는다(useTask) → 받지 않고 알린다
  const busyRef = useRef(false);
  busyRef.current = adding.busy;
  const add = useCallback(async (paths: string[]) => {
    if (!paths.length) return;
    if (busyRef.current) { toast("앞 공문을 읽는 중입니다. 다 읽은 뒤 다시 넣으세요.", "info"); return; }
    busyRef.current = true;
    setFailed([]);
    const added = await adding.run(async ({ signal, onProgress }) => {
      const files = (await rpc("scan_paths", { paths })).files.map((f) => f.path);
      if (!files.length) throw new Error("넣을 문서를 찾지 못했습니다. HWP·HWPX·PDF 파일을 넣으세요.");
      const r = await rpc("inbox_add", { paths: files }, { signal, onProgress });
      setFailed(r.failed);
      if (r.items.length === 1) setOpenId(r.items[0].id);
      return r.items.length;
    });
    await load();
    if (added) {
      toast(`공문 ${num(added)}건을 정리했습니다`, "success");
      setFilterState("todo");
      writePref("kordoc-inbox-filter", "todo");
    }
  }, [adding, load, toast]);

  useEffect(() => registerDrop("inbox", (p) => void add(p)), [registerDrop, add]);

  const pick = () => void pickFiles({ filters: LETTER_FILTER }).then((p) => add(p));
  const exportLedger = () => void ledger.run(() => rpc("inbox_export", {}));

  const trySample = async () => {
    try {
      const reply = (await rpc("samples_list", {})).scenarios.find((s) => s.id === "reply");
      const file = reply?.files.find((f) => f.toLowerCase().endsWith(".hwpx")) ?? reply?.files[0];
      if (!file) throw new Error("예제 공문이 없습니다. 앱을 다시 설치해 보세요.");
      await add([file]);
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  /** 보기에서 빠질 줄의 자리: 다시 그린 뒤 그 자리에 온 줄로 초점을 옮긴다 (끝냄·빼기로 줄이 빠지면 초점이 본문으로 빠졌다) */
  const refocus = useRef<number | null>(null);
  const view = useRef({ filter: "all" as string, shown: [] as InboxItem[] });
  // 줄(memo)에 넘기는 함수는 한 벌만: 공문마다 새로 만들면 상태 하나 바뀔 때 모든 줄을 다시 그렸다
  const update = useCallback(async (id: string, patch: InboxPatch) => {
    if (patch.status && view.current.filter !== "all" && patch.status !== view.current.filter) refocus.current = view.current.shown.findIndex((x) => x.id === id);
    // 끝냄 칸은 바로 바뀌어 보이게 (자리 옮김은 엔진 답을 받은 뒤)
    if (patch.status) setItems((prev) => prev?.map((x) => (x.id === id ? { ...x, status: patch.status! } : x)) ?? prev);
    try {
      const next = await rpc("inbox_update", { id, ...patch });
      setItems((prev) => (prev ? sortItems(prev.map((x) => (x.id === id ? next : x))) : prev));
    } catch (e) {
      toast(`바꾸지 못했습니다: ${errorText(e)}`, "error");
      void load();
    }
  }, [toast, load]);

  const remove = useCallback(async (it: InboxItem) => {
    try {
      await rpc("inbox_remove", { id: it.id });
      refocus.current = view.current.shown.findIndex((x) => x.id === it.id);
      setItems((prev) => prev?.filter((x) => x.id !== it.id) ?? prev);
      toast("목록에서 뺐습니다. 파일은 그대로 둡니다.", "info");
    } catch (e) {
      toast(`빼지 못했습니다: ${errorText(e)}`, "error");
    }
  }, [toast]);
  const onUpdate = useCallback((id: string, p: InboxPatch) => void update(id, p), [update]);
  const onRemove = useCallback((it: InboxItem) => void remove(it), [remove]);
  const onToggle = useCallback((id: string) => setOpenId((cur) => (cur === id ? null : id)), []);

  const counts = useMemo(() => {
    const list = items ?? [];
    const todo = list.filter((x) => x.status === "todo");
    // 오늘: 기한이 오늘이거나 쉬는 날(주말·공휴일) 기한의 마지막 근무일. 곧: 3근무일 안 (배지·탐색 배지와 같은 기준)
    const left = todo.filter((x) => x.due).map((x) => workdaysLeft(x.due!, today, off));
    return {
      todo: todo.length, done: list.length - todo.length, all: list.length,
      over: left.filter((n) => n < 0).length, today: left.filter((n) => n === 0).length, soon: left.filter((n) => n > 0 && n <= SOON_WORKDAYS).length,
    };
  }, [items, today, off]);
  const shown = useMemo(() => (items ?? []).filter((x) => filter === "all" || x.status === filter), [items, filter]);
  // 한 번에 PAGE 줄만 그리고 "더 보기"로 늘린다 (3,000줄을 다 그리면 요소 7만 8천 개·264ms). 보기를 바꾸면 처음부터
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [filter]);
  // 펼친 공문(방금 넣은 공문)이 그린 줄 밖이면 거기까지 늘린다
  useEffect(() => {
    const at = openId ? shown.findIndex((x) => x.id === openId) : -1;
    if (at >= limit) setLimit(Math.ceil((at + 1) / PAGE) * PAGE);
  }, [openId, shown, limit]);
  const visible = shown.slice(0, limit);
  const tbody = useRef<HTMLTableSectionElement>(null);
  view.current = { filter, shown };
  useEffect(() => {
    const at = refocus.current;
    if (at === null || at < 0) return;
    refocus.current = null;
    // 초점이 빠졌을 때만 (마우스로 누른 뒤 다른 곳에 둔 초점은 건드리지 않는다)
    if (document.activeElement && document.activeElement !== document.body) return;
    const rows = tbody.current?.querySelectorAll<HTMLElement>(".kd-inbox-row .kd-inbox-toggle");
    if (rows?.length) rows[Math.min(at, rows.length - 1)].focus();
  }, [shown]);
  const showMore = () => {
    const first = visible.length;
    setLimit((n) => n + PAGE);
    // 키보드로 누른 사람이 새로 보인 첫 줄부터 이어 가게: 단추는 표 아래로 밀려난다
    requestAnimationFrame(() => tbody.current?.querySelectorAll<HTMLElement>(".kd-inbox-row .kd-inbox-toggle")[first]?.focus());
  };
  const summary = [counts.over && `기한 지남 ${num(counts.over)}건`, counts.today && `오늘 처리 ${num(counts.today)}건`, counts.soon && `근무일 ${SOON_WORKDAYS}일 안 ${num(counts.soon)}건`].filter(Boolean).join(" · ");

  return (
    <div className="kd-screen" hidden={!active}>
      {/* 비었을 때는 가운데 빈 상태의 공문 추가 하나만 */}
      <ScreenHeader title="접수함" sub="받은 공문의 요청 사항과 제출 기한"
        actions={!!items?.length && (
          <>
            <Button variant="ghost" onClick={exportLedger} disabled={ledger.busy} data-tip="모든 공문의 보낸 곳·요청 사항·기한·상태를 엑셀 한 장으로 저장합니다."><Sheet size={15} /> 접수대장 엑셀</Button>
            <Button variant="secondary" onClick={pick} disabled={adding.busy} data-tip="공문 파일을 골라 넣습니다. 여기에 끌어다 놓아도 됩니다."><FilePlus2 size={15} /> 공문 추가</Button>
          </>
        )} />
      <div className="kd-body kd-inbox-drop" data-drop="inbox" data-over={dragTarget === "inbox" && !!items?.length}>
        <div className="kd-inbox">
          {broken && <InboxBrokenNote broken={broken} onDismiss={() => void dismissBroken()} />}
          {adding.busy && <Working label="공문을 읽는 중" progress={adding.progress} onCancel={adding.cancel} />}
          {/* 오류마다 따로: 하나로 고르면 앞 오류(공문 넣기)가 남아 뒤 오류(목록 읽기·접수대장)를 가린다 */}
          <ErrorLine message={adding.error} />
          <ErrorLine message={loadError} />
          {loadError && <div><Button variant="secondary" size="sm" onClick={() => void load()}><RefreshCw size={13} /> 다시 읽기</Button></div>}
          <ErrorLine message={ledger.error} />
          {ledger.result && !ledger.busy && <SavedFile path={ledger.result.output_path} label={`접수대장을 엑셀로 저장했습니다 (${num(ledger.result.count)}건)`} />}
          {failed.length > 0 && (
            <Note tone="warn">
              <div className="flex items-start justify-between gap-3">
                <span className="font-semibold">읽지 못한 파일 {num(failed.length)}개</span>
                <button type="button" className="kd-link kd-small" onClick={() => setFailed([])}>닫기</button>
              </div>
              <ul className="mt-1 kd-small">
                {failed.map((f) => <li key={f.path}><b>{baseName(f.path)}</b>: {f.error}</li>)}
              </ul>
            </Note>
          )}

          {items === null ? (
            !loadError && (ready ? <p className="kd-text kd-muted py-6">목록을 읽는 중입니다.</p> : <EngineNote starting="문서 엔진을 켜는 중입니다." />)
          ) : items.length === 0 ? (
            <div className="kd-dropzone mt-2" data-over={dragTarget === "inbox"}>
              <Empty icon={<Inbox size={30} />} title="받은 공문 없음"
                action={(
                  <>
                    <Button onClick={pick} disabled={adding.busy} data-tip="보낸 곳·요청 사항·제출 기한을 뽑아 기한 순으로 정리합니다."><FilePlus2 size={14} /> 공문 추가</Button>
                    <Button variant="secondary" onClick={() => void trySample()} disabled={adding.busy}><FlaskConical size={14} /> 예제 공문으로 해 보기</Button>
                  </>
                )}>
                공문 파일을 여기에 끌어다 놓아도 됩니다.
              </Empty>
            </div>
          ) : (
            <>
              <div className="kd-inbox-bar">
                <Seg label="보기" value={filter} onChange={setFilter} options={[
                  { value: "todo", label: `할 일 ${num(counts.todo)}` },
                  { value: "done", label: `끝냄 ${num(counts.done)}` },
                  { value: "all", label: `전체 ${num(counts.all)}` },
                ]} />
                {summary && <span className="kd-small kd-num kd-inbox-summary">{summary}</span>}
              </div>
              {shown.length === 0 ? (
                <Empty icon={<Inbox size={28} />} title={filter === "todo" ? "남은 할 일 없음" : "끝낸 공문 없음"}>
                  {filter === "todo" ? "끝낸 공문은 끝냄에서 봅니다." : undefined}
                </Empty>
              ) : (
                <>
                <table className="kd-table kd-inbox-table" aria-label="받은 공문 목록 (기한 순)">
                  <thead>
                    <tr>
                      <th className="kd-inbox-w-due">기한</th><th>제목</th><th className="kd-inbox-c-from kd-inbox-w-from">보낸 곳</th><th>요청 사항</th>
                      <th className="kd-inbox-w-state">상태</th><th className="kd-inbox-w-act" aria-label="동작" />
                    </tr>
                  </thead>
                  <tbody ref={tbody}>
                    {visible.map((it) => (
                      <InboxRow key={it.id} item={it} today={today} off={off} open={openId === it.id} onToggle={onToggle} onUpdate={onUpdate} onRemove={onRemove} />
                    ))}
                  </tbody>
                </table>
                {shown.length > visible.length && (
                  <div className="kd-inbox-more-rows">
                    <span className="kd-small kd-muted kd-num">{num(shown.length)}건 가운데 {num(visible.length)}건</span>
                    <Button variant="secondary" size="sm" onClick={showMore}>{num(Math.min(PAGE, shown.length - visible.length))}건 더 보기</Button>
                  </div>
                )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
