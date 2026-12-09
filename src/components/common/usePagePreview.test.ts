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

it("새 문서를 열려고 앞 열기를 끊어도 오류로 치지 않는다 (작성실이 그림 미리보기로 바꾼 뒤 돌아오지 않던 것)", async () => {
  const { usePagePreview } = await import("./usePagePreview");
  const pv = usePagePreview();
  const b64 = (s: string) => Buffer.from(s).toString("base64");
  const a = pv.open(new Uint8Array(Buffer.from("A")));
  await vi.waitFor(() => expect(deferred.has(`open:${b64("A")}`)).toBe(true));
  deferred.get(`open:${b64("A")}`)!.resolve({ id: "A", page_count: 3, sizes: [1, 1, 1, 1, 1, 1] });
  expect(await a).toBe(true);
  pv.need([1, 2, 3]);
  await vi.waitFor(() => expect(deferred.has("page:A:1")).toBe(true));
  // 고쳐서 B 를 연다 (A 1쪽은 아직 그리는 중) → 펌프가 B 열기를 기다리는 사이 또 고쳐 C 를 연다 (B 열기를 끊는다)
  const b = pv.open(new Uint8Array(Buffer.from("B"))).catch(() => undefined);
  await vi.waitFor(() => expect(deferred.has(`open:${b64("B")}`)).toBe(true));
  deferred.get("page:A:1")!.resolve({ pages: [{ page: 1, svg: "<svg/>" }] });
  await new Promise((r) => setTimeout(r, 10));
  const c = pv.open(new Uint8Array(Buffer.from("C"))).catch(() => undefined);
  await vi.waitFor(() => expect(deferred.has(`open:${b64("C")}`)).toBe(true));
  await new Promise((r) => setTimeout(r, 10));
  await b;
  expect(sets.filter(([k, v]) => k === "error" && v)).toEqual([]);
  deferred.get(`open:${b64("C")}`)!.resolve({ id: "C", page_count: 1, sizes: [1, 1] });
  await c;
});
