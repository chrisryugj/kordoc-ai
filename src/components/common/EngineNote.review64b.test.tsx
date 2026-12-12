/** 64차 리뷰: 엔진을 스스로 다시 켜는 동안(0·10·30초) 멈춤 안내가 사라졌다 다시 떠 role=alert 가 세 번 읽혔다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = { ready: false, engine: { status: "error", error: "문서 엔진이 멈췄습니다", restart: vi.fn() } };
vi.mock("../../state/app", () => ({ useApp: () => app }));

const { EngineNote } = await import("./EngineNote");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe.skipIf(!hasDom)("엔진을 스스로 다시 켜는 동안", () => {
  it("멈춤 알림(role=alert)은 한 번만 붙고, 켜는 중에도 같은 안내 상자가 남는다", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    const restart = vi.fn();
    app.engine = { status: "error", error: "문서 엔진이 멈췄습니다", restart };
    await act(async () => root!.render(<EngineNote />));
    const first = document.querySelector('[role="alert"]');
    expect(first).not.toBeNull();
    // 0·10·30초 다시 켜기: 켜는 중 → 다시 멈춤을 세 번
    for (let i = 0; i < 3; i++) {
      app.engine = { status: "starting", error: "문서 엔진이 멈췄습니다", restart };
      await act(async () => root!.render(<EngineNote />));
      expect(document.querySelector('[role="alert"]')).toBe(first);
      app.engine = { status: "error", error: "문서 엔진이 멈췄습니다", restart };
      await act(async () => root!.render(<EngineNote />));
      expect(document.querySelector('[role="alert"]')).toBe(first);
    }
  });

  it("처음 켜는 중(앞 오류 없음)이면 알림 없이 한 줄만", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    app.engine = { status: "starting", error: "", restart: vi.fn() };
    await act(async () => root!.render(<EngineNote starting="문서 엔진을 켜는 중입니다." />));
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.textContent).toBe("문서 엔진을 켜는 중입니다.");
  });
});
