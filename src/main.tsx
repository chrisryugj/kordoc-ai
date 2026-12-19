import "./lib/relay"; // 중계 모드(?relay=)면 Tauri 흉내를 먼저 깐다 — 다른 모듈보다 앞에
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";
import { MenuHost, guardNativeMenu, guardReloadKeys } from "./components/ui/menu";
import "./index.css";

// 웹뷰 기본 우클릭 메뉴(새로 고침·뒤로)와 새로 고침 키를 막는다
guardNativeMenu();
guardReloadKeys();

// 탐색기 우클릭 "KorDoc AI에게 맡기기…"로 뜬 문서 카드 창 (Rust shell::open_card)
const card = new URLSearchParams(window.location.search).get("card");
// 카드 창은 본창 코드를, 본창은 카드 코드를 읽지 않는다
const App = lazy(() => import("./App"));
const CardApp = lazy(() => import("./card/CardApp").then((m) => ({ default: m.CardApp })));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <Suspense fallback={null}>
        {card ? <CardApp raw={card} /> : <App />}
      </Suspense>
    </ErrorBoundary>
    <MenuHost />
  </StrictMode>
);
