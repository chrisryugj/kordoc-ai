/**
 * KorDoc AI v2 셸 — 왼쪽 탐색 + 화면 7개. 화면은 처음 열 때 만들고 그 뒤로는 숨겨 둔다(상태 유지).
 * 창 전체 끌어다 놓기·우클릭/파일 연결(deep-link·open-files)·붙여 넣기·Ctrl+O 를 여기서 받는다.
 */

import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ComponentType } from "react";
import { ToastContainer } from "./components/ui/Toast";
import { TipLayer } from "./components/ui/TipLayer";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";
import { useToast } from "./hooks/useToast";
import { useDeepLink, isLinkAction, type DeepLinkPayload, type LinkAction } from "./hooks/useDeepLink";
import { quickArriving, useQuickActions } from "./hooks/useQuickActions";
import { useWorkQuitGuard } from "./hooks/useWorkQuitGuard";
import { isQuick } from "./lib/quick-actions";
import { installRadioKeys } from "./lib/radio-keys";
import { AppProvider, useApp, type Screen } from "./state/app";
import { NavRail } from "./components/shell/NavRail";
import { FirstRunWizard } from "./components/shell/FirstRunWizard";
import { HomeScreen } from "./components/home/HomeScreen";
import { ChatProvider } from "./state/chats";
import { rpc, errorText, invokeCmd } from "./lib/rpc";
import { pickFiles, watchFileDrop } from "./lib/native";
import { readPref, writePref } from "./lib/recent";
import { applyZoom, currentZoom, nextZoom, savedZoom, zoomLabel, ZOOM_STEPS } from "./lib/zoom";
import { useInboxReminder } from "./components/inbox/reminder";
import { Working } from "./components/common/Status";

type ScreenComponent = ComponentType<{ active: boolean }>;
/** 홈 밖의 화면 코드는 처음 갈 때 불러온다: 켤 때와 문서 카드 창이 모든 화면 코드(1.5MB)를 읽지 않게.
 *  켠 뒤 잠시 쉬면 미리 받아 두어(`preloadScreens`) 처음 갈 때도 기다리지 않는다 */
const later = (load: () => Promise<ScreenComponent>) => ({ load, C: lazy(() => load().then((C) => ({ default: C }))) });
const SCREENS: Array<{ id: Screen; load?: () => Promise<unknown>; C: ScreenComponent }> = [
  { id: "home", C: HomeScreen },
  { id: "chat", ...later(() => import("./components/chat/ChatScreen").then((m) => m.ChatScreen)) },
  { id: "inbox", ...later(() => import("./components/inbox/InboxScreen").then((m) => m.InboxScreen)) },
  { id: "workbench", ...later(() => import("./components/workbench/WorkbenchScreen").then((m) => m.WorkbenchScreen)) },
  { id: "create", ...later(() => import("./components/create/CreateScreen").then((m) => m.CreateScreen)) },
  { id: "pdf", ...later(() => import("./components/pdf/PdfScreen").then((m) => m.PdfScreen)) },
  { id: "batch", ...later(() => import("./components/batch/BatchScreen").then((m) => m.BatchScreen)) },
  { id: "compare", ...later(() => import("./components/compare/CompareScreen").then((m) => m.CompareScreen)) },
  { id: "assistant", ...later(() => import("./components/assistant/AssistantScreen").then((m) => m.AssistantScreen)) },
  { id: "settings", ...later(() => import("./components/settings/SettingsScreen").then((m) => m.SettingsScreen)) },
  { id: "impact", ...later(() => import("./components/impact/ImpactScreen").then((m) => m.ImpactScreen)) },
  { id: "help", ...later(() => import("./components/help/HelpScreen").then((m) => m.HelpScreen)) },
];

/** 켠 뒤 쉬는 틈에 화면 코드를 하나씩 받아 둔다 (못 받으면 그 화면에 갈 때 다시 받는다) */
let preloading = false;
function preloadScreens() {
  if (preloading) return;
  preloading = true;
  let i = 0;
  const next = () => {
    const s = SCREENS.slice(1)[i++];
    if (!s?.load) return;
    s.load().catch(() => {}).finally(() => setTimeout(next, 50));
  };
  setTimeout(next, 3000);
}

export default function App() {
  const { toasts, showToast, dismissToast } = useToast();
  return (
    <AppProvider toast={showToast}>
      <ChatProvider>
        <Shell />
      </ChatProvider>
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      <TipLayer />
    </AppProvider>
  );
}

/** 메뉴 접힘은 넓은 창과 좁은 창을 따로 기억한다 (큰 모니터에서 펼친 것이 노트북에서도 펼쳐져 문서 칸이 좁아지지 않게) */
const NAV_KEY = { narrow: "kordoc-nav-collapsed", wide: "kordoc-nav-collapsed-wide" } as const;

/** 지금 화면을 덮는 창(양식 채우기·눌러 고치기·확인 상자·첫 실행 안내)이 떠 있는가 */
const dialogOpen = () => [...document.querySelectorAll('[role="dialog"]')].some((el) => el.getClientRects().length > 0);

function useNavCollapsed() {
  // 1366 노트북에서도 문서 칸이 넓게 (접으면 아이콘 + 짧은 이름)
  const [narrow, setNarrow] = useState(() => window.innerWidth < 1440);
  const range = narrow ? "narrow" : "wide";
  const [prefs, setPrefs] = useState(() => ({
    narrow: readPref<boolean | null>(NAV_KEY.narrow, null),
    wide: readPref<boolean | null>(NAV_KEY.wide, null),
  }));
  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth < 1440);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const collapsed = prefs[range] ?? narrow;
  const toggle = () => { setPrefs((p) => ({ ...p, [range]: !collapsed })); writePref(NAV_KEY[range], !collapsed); };
  return [collapsed, toggle] as const;
}

function Shell() {
  const app = useApp();
  const { screen, openDocs, startBatch, startPdf, startCreate, startCompare, toast, setDragTarget, dropHandler, firstRun, ai } = app;
  const { run: quick, dialog: quickAsk, doing: quickDoing, stop: quickStop } = useQuickActions();
  const workAsk = useWorkQuitGuard();
  const [visited, setVisited] = useState<Set<Screen>>(() => new Set<Screen>(["home"]));
  const [collapsed, toggleNav] = useNavCollapsed();
  useEffect(preloadScreens, []);
  useInboxReminder();
  const screenRef = useRef(screen);
  screenRef.current = screen;

  useEffect(() => {
    setVisited((v) => (v.has(screen) ? v : new Set(v).add(screen)));
  }, [screen]);
  // 고르기 묶음의 화살표 키 (앱 전체 한 번)
  useEffect(() => installRadioKeys(), []);

  // 창 전체 끌어다 놓기 — 손가락 아래 [data-drop] 이 받고, 없으면 지금 화면이 받는다
  useEffect(() => {
    const spot = (x: number, y: number) => document.elementFromPoint(x, y)?.closest("[data-drop]")?.getAttribute("data-drop");
    const targetAt = (x: number, y: number) => spot(x, y) ?? screenRef.current;
    return watchFileDrop({
      onHover: (x, y) => setDragTarget(dialogOpen() ? spot(x, y) ?? null : targetAt(x, y)),
      onLeave: () => setDragTarget(null),
      onDrop: (paths, x, y) => {
        setDragTarget(null);
        // 창(양식 채우기·눌러 고치기·확인 상자)이 떠 있으면 그 창 안의 받는 자리만 받는다. 뒤 화면이 받으면
        // 보이지 않는 곳에서 다른 문서가 열리고, 창을 닫았을 때 엉뚱한 문서가 나온다
        if (dialogOpen()) {
          const inside = spot(x, y);
          const h = inside ? dropHandler(inside) : undefined;
          if (h) h(paths);
          else toast("열려 있는 창을 닫은 뒤 파일을 놓으세요.", "info");
          return;
        }
        const handler = dropHandler(targetAt(x, y)) ?? dropHandler(screenRef.current);
        if (handler) handler(paths);
        else openDocs(paths);
      },
    });
  }, [setDragTarget, dropHandler, openDocs, toast]);

  // 우클릭 메뉴·파일 연결로 들어온 동작. 빠른 동작은 창 없이 돌리고 알림만(useQuickActions), 그 밖은 맞는 화면으로.
  // kordoc:// 주소는 웹·메일 링크로도 올 수 있어서, 문서를 밖으로 보내는 일(인터넷 AI 요약)은
  // 자동으로 하지 않고 문서만 열어 둔다. 사용자가 요약하기를 눌러야 보낸다
  const runAction = useCallback(async (action: LinkAction, paths: string[]) => {
    if (isQuick(action)) { quick(action, paths); return; }
    // 문서가 인터넷 AI 로 나갈 수 있는가. 꺼진 앱이 이 동작으로 켜지면 AI 설정을 읽기 전이라 엔진에 물어본다.
    // 그래도 모르면 나갈 수 있다고 보고 바로 시작하지 않는다
    const usesAi = action === "precheck" || action === "collect" || action === "summarize";
    const status = ai ?? (usesAi ? await rpc("ai_status", {}).catch(() => null) : null);
    const outside = !status || status.is_cloud;
    const holdWhy = status ? "외부 AI로 보내기 전에 확인하세요." : "AI 설정을 아직 읽지 못해 바로 시작하지 않았습니다.";
    // ask·versions 는 Rust 가 문서 카드 창으로 연다. 여기 오는 건 카드를 못 띄운 경우 → 문서 화면으로
    if (action === "open" || action === "ask" || action === "versions") openDocs(paths);
    else if (action === "tools") startBatch({ paths });
    else if (action === "edit") {
      startCreate({ path: paths[0] });
      if (paths.length > 1) toast("한글 편집기는 한 번에 한 문서를 엽니다. 첫 문서를 열었습니다.", "info");
    } else if (action === "precheck" && outside) {
      // 점검은 AI 검토까지 이어서 돈다 → 요약과 같은 까닭으로 인터넷 AI 면 바로 시작하지 않는다
      openDocs(paths, { tool: "review" });
      toast(`${holdWhy} 점검 시작을 누르면 시작합니다.`, "info");
    } else if (action === "precheck") {
      openDocs(paths, { tool: "review", run: "precheck" });
      // 점검은 한 문서씩 돈다: 여럿을 고르면 하나만 점검되고 나머지는 열기만 해서 점검한 것처럼 보였다
      if (paths.length > 1) toast(`결재 전 점검은 한 문서씩 합니다. 연 문서 ${paths.length}개 가운데 하나를 점검합니다. 나머지는 문서마다 점검 시작을 누르세요.`, "info");
    }
    else if (action === "pdfwork") startPdf({ paths });
    // 그림 크기는 골라야 해서 창 없이 돌지 않고 여러 파일 화면의 크기 바꾸기에 올린다
    else if (action === "imgresize") startBatch({ paths, task: "imgresize" });
    else if (action === "compare") {
      // 탐색기는 고른 파일을 제멋대로의 순서로 넘긴다 → 먼저 고친 파일이 고치기 전 문서다
      const order = await rpc("scan_paths", { paths }).then((r) => [...r.files].sort((a, b) => (a.modified ?? 0) - (b.modified ?? 0)).map((f) => f.path), () => [] as string[]);
      // 고친 시각을 다 알아냈을 때만 그 차례로 (못 읽었거나 걸러진 파일이 있으면 넘겨받은 차례 그대로, 알림도 그에 맞게)
      const sorted = order.length === paths.length && order.length >= 2;
      const [before, after] = sorted ? [order[0], order[order.length - 1]] : paths;
      startCompare(before, after);
      if (sorted && paths.length > 2) toast(`문서 비교는 두 개씩 합니다. 가장 먼저 고친 것과 가장 나중에 고친 것을 놓았습니다(${paths.length}개 중).`, "info");
      else if (sorted) toast("먼저 고친 문서를 고치기 전으로 놓았습니다. 반대면 화면에서 서로 바꾸세요.", "info");
      else if (paths.length > 2) toast("문서 비교는 두 개씩 합니다. 앞의 두 문서를 놓았습니다.", "info");
    } else if (action === "collect" && outside) {
      startBatch({ paths, task: "collect" });
      toast(`${holdWhy} 시작을 누르면 시작합니다.`, "info");
    } else if (action === "collect") startBatch({ paths, task: "collect", autoRun: true });
    // 영수증은 Rust 가 문서 카드로 연다. 여기 오는 건 카드의 "본창에서 열기"
    else if (action === "receipt") startBatch({ paths, task: "receipt", autoRun: true });
    else if (action === "summarize" && outside) {
      openDocs(paths, { tool: "ai" });
      toast(`${holdWhy} 요약하기를 누르면 ${status ? "보냅니다" : "시작합니다"}.`, "info");
    } else if (action === "summarize") {
      openDocs(paths, { tool: "ai", run: "summarize" });
      if (paths.length > 1) toast(`요약은 한 문서씩 합니다. 연 문서 ${paths.length}개 가운데 하나를 요약합니다. 나머지는 문서마다 요약하기를 누르세요.`, "info");
    }
  }, [openDocs, startBatch, startPdf, startCreate, startCompare, quick, ai, toast]);

  const onLink = useCallback(async (p: DeepLinkPayload) => {
    if (p.type === "file") { void runAction(p.action, [p.path]); return; }
    // 목록을 읽는 사이 앞 빠른 동작이 끝나도 "다 끝났다"고 알리지 않게 표시해 둔다 (알리면 창 없이 켜진 앱이 이 동작을 시작하자마자 꺼진다)
    const arrived = quickArriving();
    try {
      const m = await rpc("read_batch_manifest", { path: p.manifestPath });
      void runAction(isLinkAction(m.action) ? m.action : "open", m.files);
    } catch (e) {
      // 창 없이 켜진 앱이면 알림 글이 안 보인다: 창을 연다
      void invokeCmd("shell_show").catch(() => undefined);
      toast(`넘겨받은 파일 목록을 읽지 못했습니다: ${errorText(e)}`, "error");
    } finally {
      arrived();
    }
  }, [runAction, toast]);
  useDeepLink(onLink, openDocs);

  // 글·그림 붙여 넣기 (입력칸 밖에서) → 파일로 저장해 작업대에서 연다
  useEffect(() => {
    const onPaste = async (e: ClipboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, [contenteditable='true'], iframe")) return;
      // 창이 떠 있으면 뒤 화면에서 문서를 열지 않는다
      if (dialogOpen()) return;
      const img = Array.from(e.clipboardData?.items ?? []).find((i) => i.type.startsWith("image/"));
      // 엑셀·워드에서 복사하면 글과 함께 그 모양을 찍은 그림도 실린다: 글이 있으면 글을 연다 (그림만 있으면 화면 갈무리)
      const text = e.clipboardData?.getData("text/plain") ?? "";
      try {
        if (img && text.trim().length < 10) {
          e.preventDefault();
          const blob = img.getAsFile();
          if (!blob) return;
          const b64 = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] ?? ""); r.readAsDataURL(blob); });
          openDocs([await invokeCmd<string>("save_clipboard_image", { base64Data: b64, extension: img.type.split("/")[1]?.replace("jpeg", "jpg") ?? "png" })]);
          return;
        }
        if (text.trim().length >= 10) {
          e.preventDefault();
          openDocs([await invokeCmd<string>("save_clipboard_text", { text })]);
        }
      } catch (err) {
        toast(`붙여 넣지 못했습니다: ${errorText(err)}`, "error");
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [openDocs, toast]);

  // Ctrl+O (맥 ⌘O) 문서 열기, Ctrl + − 0 화면 크기
  useEffect(() => {
    if (savedZoom() !== 1) void applyZoom(savedZoom()).catch(() => {});
  }, []);
  useEffect(() => {
    const zoomBy = (dir: 1 | -1 | 0) => {
      const z = nextZoom(savedZoom(), dir);
      // 끝 단계거나 창이 좁아 그대로면 같은 알림을 되풀이하지 않고 이유를 알린다
      if (dir !== 0 && z === currentZoom()) {
        toast(dir < 0 ? `가장 작은 화면 크기입니다 (${zoomLabel(z)})`
          : z === ZOOM_STEPS[ZOOM_STEPS.length - 1] ? `가장 큰 화면 크기입니다 (${zoomLabel(z)})`
          : `창이 좁아 더 키우지 않았습니다 (지금 ${zoomLabel(z)}). 창을 넓히면 더 키울 수 있습니다.`, "info");
        return;
      }
      void applyZoom(z).then(() => toast(`화면 크기 ${zoomLabel(z)}${z === 1 ? "" : " (원래대로: Ctrl+0, 맥은 ⌘0)"}`, "info"), () => {});
    };
    // 한글 편집기 안에서 누른 화면 크기 키 (중계 페이지가 넘긴다: session.tsx)
    const onEditorZoom = (e: Event) => {
      const dir = (e as CustomEvent<unknown>).detail;
      if (dir === 1 || dir === -1 || dir === 0) zoomBy(dir);
    };
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      // 한글 입력 상태면 e.key 가 "ㅐ" 라 자판 자리(e.code)로 본다 (맥은 앱 메뉴에 열기가 없어 이 키가 유일한 길이다)
      if (k === "o" || e.code === "KeyO") {
        e.preventDefault();
        if (dialogOpen()) return;
        // PDF 작업 화면에서는 그 책상에 놓는다
        const put = screenRef.current === "pdf" ? dropHandler("pdf") : undefined;
        void pickFiles().then((paths) => paths.length && (put ? put(paths) : openDocs(paths)));
        return;
      }
      const dir = k === "=" || k === "+" ? 1 : k === "-" ? -1 : k === "0" ? 0 : null;
      if (dir === null) return;
      e.preventDefault();
      zoomBy(dir);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("kordoc:zoom-key", onEditorZoom);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("kordoc:zoom-key", onEditorZoom); };
  }, [openDocs, toast, dropHandler]);

  return (
    <div className="kd-app">
      <a href="#main" className="skip-link">본문으로 이동</a>
      <NavRail collapsed={collapsed} onToggle={toggleNav} />
      <main id="main" className="kd-main">
        {SCREENS.map((s) => visited.has(s.id) && (
          <ErrorBoundary key={s.id} hidden={screen !== s.id}>
            <Suspense fallback={screen === s.id ? <Working label="화면을 여는 중" /> : null}>
              <s.C active={screen === s.id} />
            </Suspense>
          </ErrorBoundary>
        ))}
      </main>
      {firstRun && <FirstRunWizard />}
      {quickAsk}
      {workAsk}
      {/* 창 없이 도는 빠른 동작: 창을 열어 두면 진행과 멈추기를 보인다 */}
      {quickDoing && (
        <section className="fixed bottom-4 right-4 p-3 rounded-xl" aria-label="빠른 동작 진행"
          style={{ zIndex: "var(--z-toast)", width: 360, maxWidth: "calc(100vw - 2rem)", backgroundColor: "var(--color-bg-primary)", border: "1px solid var(--color-border)", boxShadow: "var(--shadow-xl)" }}>
          <Working label={`${quickDoing.label}: 파일 ${quickDoing.count}개를 처리하는 중`} onCancel={quickStop} />
        </section>
      )}
    </div>
  );
}
