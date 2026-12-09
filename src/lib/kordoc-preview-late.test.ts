import { expect, it, vi } from "vitest";

// rpc 는 실제 것: 끊은 열기의 늦은 응답(onLate)을 받는지까지 본다. 엔진 자리는 mock-sidecar
const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
const pending = new Map<string, (v: unknown) => void>();
vi.mock("./rhwp", () => ({ bytesToB64: (b: Uint8Array) => Buffer.from(b).toString("base64") }));
vi.mock("./mock-sidecar", () => ({
  mockCall: (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    if (method === "preview_open") return new Promise((r) => pending.set(String(params.path), r));
    return Promise.resolve({ ok: true });
  },
}));

it("끊은 열기라도 엔진이 끝내 연 문서는 닫는다 (엔진이 상한을 넘겨 들고 있던 것)", async () => {
  const { KordocPreview } = await import("./kordoc-preview");
  const kp = new KordocPreview();
  const first = kp.open({ path: "/docs/a.hwpx" }).catch((e: Error) => e.name);
  await vi.waitFor(() => expect(pending.has("/docs/a.hwpx")).toBe(true));
  // 엔진은 a 를 다 짰는데, 그 응답이 닿기 전에 다른 문서로 넘어간다
  const second = kp.open({ path: "/docs/b.hwpx" }).catch(() => undefined);
  pending.get("/docs/a.hwpx")!({ id: "KEY_A", page_count: 1, sizes: [595, 842] });
  await vi.waitFor(() => expect(pending.has("/docs/b.hwpx")).toBe(true));
  pending.get("/docs/b.hwpx")!({ id: "KEY_B", page_count: 1, sizes: [595, 842] });
  expect(await first).toBe("AbortError");
  await second;
  await vi.waitFor(() => expect(calls.some((c) => c.method === "preview_close" && c.params.id === "KEY_A")).toBe(true));
  expect(calls.some((c) => c.method === "preview_close" && c.params.id === "KEY_B")).toBe(false);
});
