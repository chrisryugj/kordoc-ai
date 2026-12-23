/** 97차 3회: 앞 문서의 쪽 요청이 "엔진이 놓았다"(PREVIEW_GONE)로 돌아왔는데 그사이 다른 문서를 열었으면,
 *  다시 열기가 앞 문서가 아니라 지금 문서를 한 번 더 열었다. 엔진은 그 문서를 두 번 연 것으로 세고(refs 2) 화면은 한 번만 닫아,
 *  그 미리보기가 "보는 문서"로 남아 60초 뒤 놓기와 64MB 상한에서 빠졌다(엔진이 다시 켜질 때까지 조판을 쥔다) */
import { expect, it, vi } from "vitest";

const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
const pending = new Map<string, Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }>>();
const wait = (key: string) => new Promise((resolve, reject) => { pending.set(key, [...(pending.get(key) ?? []), { resolve, reject }]); });
vi.mock("./rhwp", () => ({ bytesToB64: (b: Uint8Array) => Buffer.from(b).toString("base64") }));
vi.mock("./mock-sidecar", () => ({
  mockCall: (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    if (method === "preview_open") return wait(`open:${String(params.path)}`);
    if (method === "preview_pages") return wait(`pages:${String(params.id)}`);
    return Promise.resolve({ ok: true });
  },
}));
const count = (method: string, of: (p: Record<string, unknown>) => boolean) => calls.filter((c) => c.method === method && of(c.params)).length;

it("앞 문서의 쪽 요청이 놓였다고 돌아와도 그사이 연 문서를 한 번 더 열지 않는다", async () => {
  const { KordocPreview } = await import("./kordoc-preview");
  const kp = new KordocPreview();
  const a = kp.open({ path: "/docs/a.hwpx" });
  await vi.waitFor(() => expect(pending.has("open:/docs/a.hwpx")).toBe(true));
  pending.get("open:/docs/a.hwpx")![0].resolve({ id: "KEY_A", page_count: 3, sizes: [595, 842, 595, 842, 595, 842] });
  await a;
  // a 의 3쪽을 청한 답이 오기 전에 b 를 연다
  const page = kp.render(2).then(() => "그림", (e: Error) => e.message);
  await vi.waitFor(() => expect(pending.has("pages:KEY_A")).toBe(true));
  const b = kp.open({ path: "/docs/b.hwpx" });
  await vi.waitFor(() => expect(pending.has("open:/docs/b.hwpx")).toBe(true));
  // 엔진은 a 를 이미 놓았다 (다시 켜졌거나 상한에 밀림)
  pending.get("pages:KEY_A")![0].reject(new Error("PREVIEW_GONE: 미리보기를 닫았습니다. 문서를 다시 열어 보세요."));
  await new Promise((r) => setTimeout(r, 20));
  for (const w of pending.get("open:/docs/b.hwpx")!) w.resolve({ id: "KEY_B", page_count: 1, sizes: [595, 842] });
  await b;
  await new Promise((r) => setTimeout(r, 20));
  // (고치기 전: a 의 쪽 번호로 b 의 쪽을 청했다)
  for (const w of pending.get("pages:KEY_B") ?? []) w.resolve({ pages: [{ page: 3, svg: "<svg>B3</svg>" }] });
  // 앞 문서 몫 쪽 요청은 실패로 끝난다 (b 의 쪽을 a 의 쪽 번호로 받아 오지 않는다)
  expect(await page).not.toBe("그림");
  kp.dispose();
  await new Promise((r) => setTimeout(r, 20));
  // 연 만큼만 닫는다: b 는 한 번 열고 한 번 닫는다
  expect(count("preview_open", (p) => p.path === "/docs/b.hwpx")).toBe(1);
  expect(count("preview_close", (p) => p.id === "KEY_B")).toBe(1);
  expect(count("preview_pages", (p) => p.id === "KEY_B")).toBe(0);
});

it("같은 문서를 보는 동안 놓였으면 종전대로 한 번 다시 열어 그 쪽을 받는다", async () => {
  calls.length = 0;
  pending.clear();
  const { KordocPreview } = await import("./kordoc-preview");
  const kp = new KordocPreview();
  const a = kp.open({ path: "/docs/c.hwpx" });
  await vi.waitFor(() => expect(pending.has("open:/docs/c.hwpx")).toBe(true));
  pending.get("open:/docs/c.hwpx")![0].resolve({ id: "KEY_C", page_count: 2, sizes: [595, 842, 595, 842] });
  await a;
  const page = kp.render(1);
  await vi.waitFor(() => expect(pending.get("pages:KEY_C")?.length).toBe(1));
  pending.get("pages:KEY_C")![0].reject(new Error("PREVIEW_GONE: 미리보기를 닫았습니다. 문서를 다시 열어 보세요."));
  await vi.waitFor(() => expect(pending.get("open:/docs/c.hwpx")?.length).toBe(2));
  pending.get("open:/docs/c.hwpx")![1].resolve({ id: "KEY_C", page_count: 2, sizes: [595, 842, 595, 842] });
  await vi.waitFor(() => expect(pending.get("pages:KEY_C")?.length).toBe(2));
  pending.get("pages:KEY_C")![1].resolve({ pages: [{ page: 2, svg: "<svg>C2</svg>" }] });
  expect(await (await page).text()).toBe("<svg>C2</svg>");
});
