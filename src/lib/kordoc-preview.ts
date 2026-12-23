/**
 * 한글 문서 쪽 미리보기 — 엔진이 kordoc 으로 한 번 짜 둔 조판에서 쪽 SVG 를 받아 그린다(preview_open·preview_pages·preview_close).
 *
 * 쪽 다듬기·쪽 찾기·PDF 만들기와 같은 조판이라 미리보기 쪽 수가 그 결과와 같고, 한컴 PDF 쪽 수와도 가장 가깝다
 * (한컴 PDF 짝 2,591문서 실측은 엔진 CLAUDE.md). rhwp 미리보기(RhwpPreview)와 같은 모양이라 바꿔 끼운다.
 * 엔진이 다시 켜지거나 오래 안 봐서 놓은 미리보기는 처음 연 것으로 한 번 다시 연다.
 */

import { errorText, isEngineDead, rpc } from "./rpc";
import { bytesToB64 } from "./rhwp";
import type { RhwpMeta } from "./rhwp-preview";

/** 미리보기를 여는 곳: 파일 경로 또는 바이트(편집기에서 내보낸 것·생성 미리보기) */
export type PreviewSource = { path: string } | Uint8Array;

export interface PageEngine {
  open(src: PreviewSource, opts?: { password?: string }): Promise<RhwpMeta>;
  /** 쪽 SVG (0부터) */
  render(page: number): Promise<Blob>;
  dispose(): void;
}

export class KordocPreview implements PageEngine {
  private id: string | null = null;
  private source: { path?: string; data_b64?: string; password?: string } | null = null;
  private opening: Promise<RhwpMeta> | null = null;
  /** 지금 열기 요청 — 다른 문서를 열거나 닫으면 끊는다(엔진이 버린 열기까지 끝까지 짜서 보고 있는 문서의 쪽 요청이 그 뒤에 섰다) */
  private ctl: AbortController | null = null;
  private disposed = false;

  async open(src: PreviewSource, opts: { password?: string } = {}): Promise<RhwpMeta> {
    this.release();
    this.disposed = false;
    this.source = src instanceof Uint8Array ? { data_b64: bytesToB64(src), ...opts } : { path: src.path, ...opts };
    return this.reopen();
  }

  private reopen(): Promise<RhwpMeta> {
    const source = this.source;
    if (!source) return Promise.reject(new Error("미리 볼 문서가 없습니다."));
    const ctl = new AbortController();
    this.ctl = ctl;
    // 끊은 열기라도 엔진이 끝내 연 문서는 닫는다 (안 닫으면 엔진이 상한 4개를 넘겨 들고 있었다)
    const onLate = (r: unknown) => { const id = (r as { id?: string } | null)?.id; if (id) void rpc("preview_close", { id }).catch(() => {}); };
    const p = rpc("preview_open", source, { signal: ctl.signal, onLate }).then((r) => {
      // 기다리는 동안 닫았거나 다른 문서를 열었으면 엔진에 바로 돌려준다
      if (this.disposed || this.source !== source) { void rpc("preview_close", { id: r.id }).catch(() => {}); throw new Error("미리보기를 닫았습니다"); }
      this.id = r.id;
      return { pageCount: r.page_count, sizes: Float32Array.from(r.sizes) };
    });
    this.opening = p;
    return p;
  }

  async render(page: number): Promise<Blob> {
    const source = this.source;
    if (!this.id) await this.opening;
    const ask = async () => (await rpc("preview_pages", { id: this.id!, pages: [page + 1] })).pages[0]?.svg ?? "";
    let svg: string;
    try {
      svg = await ask();
    } catch (e) {
      // 엔진이 놓았다(다시 켜짐·오래 안 봄) → 한 번 다시 열고 다시 묻는다
      // 설치본(Tauri)은 오류 앞에 "JSON-RPC error: " 를 붙여 준다 → errorText 로 떼고 본다
      // 쪽을 받는 사이 엔진이 죽은 것도 같다: 그대로 던지면 그 문서 미리보기가 rhwp(1,000쪽 넘으면 글 보기)로 넘어가 그대로 남고,
      // rhwp 가 센 쪽 수로 점검 지적의 "n쪽에서 보기"가 다른 쪽으로 갔다. 다시 여는 것은 한 번뿐이라 그 쪽이 엔진을 죽여도 고리가 되지 않는다
      if (!(errorText(e).startsWith("PREVIEW_GONE") || isEngineDead(e)) || this.disposed) throw e;
      // 답을 기다리는 사이 다른 문서를 열었다: 이 쪽은 앞 문서 몫이다. 여기서 다시 열면 지금 문서를 한 번 더 열어(엔진은 두 번 연 것으로 세고
      // 화면은 한 번만 닫아 그 조판이 "보는 문서"로 남았다) 앞 문서의 쪽 번호로 지금 문서의 쪽을 받아 왔다. 끊긴 요청으로 끝낸다
      if (this.source !== source) throw new DOMException("미리보기를 닫았습니다", "AbortError");
      await this.reopen();
      svg = await ask();
    }
    if (!svg) throw new Error("쪽을 그리지 못했습니다.");
    return new Blob([svg], { type: "image/svg+xml" });
  }

  private release() {
    this.ctl?.abort();
    this.ctl = null;
    if (this.id) void rpc("preview_close", { id: this.id }).catch(() => {});
    this.id = null;
    this.opening = null;
  }

  dispose(): void {
    this.disposed = true;
    this.release();
    this.source = null;
  }
}
