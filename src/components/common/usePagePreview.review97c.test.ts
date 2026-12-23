/** 97차 3회: 새 문서를 여는 중에(열기 답이 오기 전) 앞 문서의 쪽 그리기가 실패하면 error 가 찼다.
 *  새로 쓰기 작성실(DraftComposer)은 error 를 보면 그림 미리보기로 바꾸고 돌아오지 않아, 글을 고쳐 새 판을 여는 사이
 *  앞 판의 쪽 하나가 실패한 것만으로 그 뒤 초안이 모두 "앞 3쪽" 그림으로만 보였다. 앞 문서의 실패는 새 문서의 오류가 아니다 */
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
const b64 = (s: string) => Buffer.from(s).toString("base64");
const tick = () => new Promise((r) => setTimeout(r, 10));
const errors = () => sets.filter(([k, v]) => k === "error" && v);

it("새 문서를 여는 중에 온 앞 문서 쪽의 실패는 오류로 알리지 않고, 새 문서가 열리면 그 쪽을 그린다", async () => {
  const { usePagePreview } = await import("./usePagePreview");
  const pv = usePagePreview();
  const a = pv.open(new Uint8Array(Buffer.from("A")));
  await vi.waitFor(() => expect(deferred.has(`open:${b64("A")}`)).toBe(true));
  deferred.get(`open:${b64("A")}`)!.resolve({ id: "A", page_count: 2, sizes: [1, 1, 1, 1] });
  expect(await a).toBe(true);
  pv.need([1, 2]);
  await vi.waitFor(() => expect(deferred.has("page:A:1")).toBe(true));
  // 글을 고쳐 새 판 B 를 연다 (A 1쪽은 그리는 중). 엔진이 B 를 짜는 동안 A 1쪽이 실패로 돌아온다
  const b = pv.open(new Uint8Array(Buffer.from("B")));
  await vi.waitFor(() => expect(deferred.has(`open:${b64("B")}`)).toBe(true));
  deferred.get("page:A:1")!.reject(new Error("쪽을 그리지 못했습니다."));
  await tick();
  expect(errors()).toEqual([]);
  deferred.get(`open:${b64("B")}`)!.resolve({ id: "B", page_count: 2, sizes: [1, 1, 1, 1] });
  expect(await b).toBe(true);
  await vi.waitFor(() => expect(deferred.has("page:B:1")).toBe(true));
  deferred.get("page:B:1")!.resolve({ pages: [{ page: 1, svg: "<svg>B1</svg>" }] });
  await tick();
  expect(errors()).toEqual([]);
});

it("새 문서 열기가 실패로 끝난 뒤의 쪽 실패는 종전대로 오류로 알린다 (여는 중인 문서가 없다)", async () => {
  sets.length = 0;
  deferred.clear();
  const { usePagePreview } = await import("./usePagePreview");
  const pv = usePagePreview();
  const a = pv.open(new Uint8Array(Buffer.from("C")));
  await vi.waitFor(() => expect(deferred.has(`open:${b64("C")}`)).toBe(true));
  deferred.get(`open:${b64("C")}`)!.resolve({ id: "C", page_count: 2, sizes: [1, 1, 1, 1] });
  expect(await a).toBe(true);
  // 새 판 열기가 실패했다 (호출부가 그 실패를 받는다). 그 뒤 보이는 쪽을 청하면 그리지 못한 까닭이 error 로 나온다
  const d = pv.open(new Uint8Array(Buffer.from("D"))).catch((e: Error) => e.message);
  await vi.waitFor(() => expect(deferred.has(`open:${b64("D")}`)).toBe(true));
  deferred.get(`open:${b64("D")}`)!.reject(new Error("NO_LAYOUT: 이 문서는 쪽 모양 미리보기를 만들지 못했습니다."));
  expect(await d).toMatch(/NO_LAYOUT/);
  expect(errors()).toEqual([]);
  pv.need([2]);
  await tick();
  expect(errors()).toHaveLength(1);
});
