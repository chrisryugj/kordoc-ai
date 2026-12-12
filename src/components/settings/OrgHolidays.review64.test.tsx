/** 64차: 설정 "더 쉬는 날" 칸이 칸 이름(label)·안내(describedby)와 이어지지 않았고(aria-label 만),
 *  틀린 줄 알림은 어느 줄인지 말하지 않았다. 100줄을 넘겨도 저장 전까지 알 길이 없었다 */
import { hasDom } from "../../test/dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = {
  settings: { org: { name: "가온시", dept: "", position: "", person: "", phone: "", fax: "", email: "", homepage: "", address: "", doc_number_prefix: "", agency: "", seal_image: "", approval_line: [] as string[], holidays: [] as string[] }, policy: undefined },
  saveSettings: async () => true, toast: () => {}, uiMode: "full",
};
vi.mock("../../state/app", () => ({ useApp: () => app }));
vi.mock("../../hooks/useGongmunMeta", () => ({ useGongmunMeta: () => null }));
vi.mock("./ReceiptTemplate", () => ({ ReceiptTemplate: () => null }));
const { OrgSection } = await import("./OrgSection");

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
const show = (holidays: string[]) => {
  app.settings.org.holidays = holidays;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(<OrgSection />));
  return [...document.querySelectorAll("textarea")].find((t) => t.closest(".kd-field")?.querySelector("label")?.textContent?.includes("더 쉬는 날"))!;
};
const describedText = (el: Element) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");

describe.skipIf(!hasDom)("더 쉬는 날 칸", () => {
  it("칸 이름 label 과 안내가 글 칸에 이어진다", () => {
    const box = show(["2026-06-03 지방선거"]);
    expect(box).toBeTruthy();
    const label = document.querySelector(`label[for="${box.id}"]`);
    expect(label?.textContent).toContain("더 쉬는 날");
    expect(describedText(box)).toContain("한 줄에 하나씩");
    expect(box.getAttribute("aria-invalid")).toBe("false");
  });

  it("틀린 줄은 몇 번째 줄인지 알리고, 알림도 글 칸에 이어진다", () => {
    const box = show(["2026-12-24 기관 휴무", "12월 31일 종무식", "2026-02-30 없는 날"]);
    const text = describedText(box);
    expect(text).toContain("2번째 줄(12월 31일 종무식)");
    expect(text).toContain("3번째 줄(2026-02-30 없는 날)");
    expect(box.getAttribute("aria-invalid")).toBe("true");
  });

  it("100줄을 넘기면 저장 전에 알린다", () => {
    const box = show(Array.from({ length: 101 }, (_, i) => `2027-01-${String(1 + (i % 28)).padStart(2, "0")} 쉬는 날`));
    expect(describedText(box)).toContain("100줄까지 넣을 수 있습니다(지금 101줄)");
  });
});
