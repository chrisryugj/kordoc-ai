/** 97차 2회: 쪽을 그리는 펌프가 앞 문서 몫으로 보낸 쪽 요청의 실패를 새 문서가 열린 뒤에 받으면 그대로 끝났다.
 *  새 문서를 열 때 부른 펌프와 그사이 쪽 더미가 알려 온 "보이는 쪽"(need)은 펌프가 도는 중이라 아무것도 하지 않았으므로,
 *  새 문서의 쪽은 사용자가 스크롤할 때까지 그려지지 않고 앞 문서의 쪽 그림이 그대로 남았다.
 *  (쪽 수가 줄어든 새 판을 열 때: 앞 문서의 뒤쪽 쪽 요청이 새 문서에는 없는 쪽이라 실패한다. 엔진이 바빠 그 답이 늦으면 걸린다) */
import { expect, it, vi } from "vitest";

// React 없이 훅을 한 번 부른다: ref·callback 은 그대로, setState 는 기록만
const sets: Array<[string, unknown]> = [];
vi.mock("react", () => {
  let n = 0;
  return {
    useRef: (v: unknown) => ({ current: v }),
    useCallback: (f: unknown) => f,
    useEffect: () => {},
    useState: (v: unknown) => { const name = ["doc", "pages", "error"][n++ % 3]; return [typeof v === "function" ? (v as () => unknown)() : v, (x: unknown) => sets.push([name, x])]; },
  };
});
vi.mock("../../lib/rhwp", () => ({ bytesToB64: (b: Uint8Array) => Buffer.from(b).toString("base64") }));
const deferred = new Map<string, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
vi.mock("../../lib/mock-sidecar", () => ({
  mockCall: (method: string, params: { data_b64?: string; id?: string; pages?: number[] }) => {
    if (method === "preview_open") return new Promise((resolve, reject) => deferred.set(`open:${params.data_b64}`, { resolve, reject }));
    if (method === "preview_pages") return new Promise((resolve, reject) => deferred.set(`page:${params.id}:${params.pages![0]}`, { resolve, reject }));
    return Promise.resolve({ ok: true });
  },
}));

it("앞 문서 몫 쪽 요청이 새 문서가 열린 뒤 실패해도 새 문서의 보이는 쪽을 그린다", async () => {
  const { usePagePreview } = await import("./usePagePreview");
  const pv = usePagePreview();
  const b64 = (s: string) => Buffer.from(s).toString("base64");
  const tick = () => new Promise((r) => setTimeout(r, 10));
  const a = pv.open(new Uint8Array(Buffer.from("A")));
  await vi.waitFor(() => expect(deferred.has(`open:${b64("A")}`)).toBe(true));
  deferred.get(`open:${b64("A")}`)!.resolve({ id: "A", page_count: 4, sizes: [1, 1, 1, 1, 1, 1, 1, 1] });
  expect(await a).toBe(true);
  pv.need([1, 2, 3, 4]);
  await vi.waitFor(() => expect(deferred.has("page:A:1")).toBe(true));
  // 글을 줄여 한 쪽짜리 새 판 B 를 연다 (A 1쪽은 그리는 중). A 1쪽이 오면 펌프는 A 의 2쪽을 그리려다 B 열기를 기다린다
  const b = pv.open(new Uint8Array(Buffer.from("B")));
  await vi.waitFor(() => expect(deferred.has(`open:${b64("B")}`)).toBe(true));
  deferred.get("page:A:1")!.resolve({ pages: [{ page: 1, svg: "<svg>A1</svg>" }] });
  await tick();
  deferred.get(`open:${b64("B")}`)!.resolve({ id: "B", page_count: 1, sizes: [1, 1] });
  expect(await b).toBe(true);
  // 펌프가 A 몫으로 보낸 2쪽 요청이 B 로 갔다 (B 에는 없는 쪽). 엔진이 바빠 답이 늦는 사이 쪽 더미가 새 문서의 보이는 쪽을 알려 온다
  await vi.waitFor(() => expect(deferred.has("page:B:2")).toBe(true));
  pv.need([1]);
  await tick();
  deferred.get("page:B:2")!.resolve({ pages: [] });
  await tick();
  // 새 문서의 1쪽을 청해야 한다 (앞 문서의 1쪽 그림이 그대로 남지 않게). 새 문서에는 오류가 없다
  expect(deferred.has("page:B:1")).toBe(true);
  expect(sets.filter(([k, v]) => k === "error" && v)).toEqual([]);
  deferred.get("page:B:1")!.resolve({ pages: [{ page: 1, svg: "<svg>B1</svg>" }] });
  await tick();
});
