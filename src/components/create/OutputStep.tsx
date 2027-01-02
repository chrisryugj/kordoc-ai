/**
 * 3. 출력 — 한글 파일 저장 · PDF · 인쇄 · 도장 찍은 사본 · 공개용 사본 · 붙임 합본 PDF.
 * 비워 둔 누름틀의 안내 글자는 인쇄·PDF 에 찍히므로, 내보내기 전에 지울지 묻는다(한 문서에 한 번, 답은 기억).
 * 묻는 것·저장 창은 작업을 시작하기 전에 끝낸다(뒤에서 진행 표시가 돌지 않게).
 * PDF·인쇄·사본은 한글 파일 저장을 요구하지 않는다: 지금 편집기 내용을 작업 사본으로 써서 만든다(session.outputFile).
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Combine, EyeOff, FilePlus2, FileText, FolderOpen, Printer, Save, Stamp } from "lucide-react";
import { useApp } from "../../state/app";
import { useCreate, visibleField } from "./session";
import { rpc, errorText, isAbort } from "../../lib/rpc";
import { printErrorText } from "../../lib/print-errors";
import { pickFiles, pickSavePath } from "../../lib/native";
import { backupNotice, baseName, formatOf, joinPath, num, stem } from "../../lib/format";
import { firstPage } from "../../lib/rhwp-preview";
import { KordocPreview } from "../../lib/kordoc-preview";
import { useTask } from "../../hooks/useTask";
import type { PagePreview, RedactResult } from "../../lib/contract";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";
import { Check, SelectField } from "../common/Field";
import { ErrorLine, Note, SavedFile, Working } from "../common/Status";
import { OrderList } from "../common/OrderList";
import { RULES } from "../workbench/tools/RedactTool";
import { keepFromSettings } from "../workbench/tools/ReviewTool";
import { sameAnchor } from "../workbench/tools/SealTool";

/** 돌던 작업을 결과 없는 빈 작업으로 밀어낸다 (결과·오류를 지우고, 늦게 끝난 앞 작업의 결과는 버려진다) */
const supersede = <T,>(t: { run: (fn: () => Promise<T>) => Promise<T | null> }) => void t.run(async () => null as unknown as T);

type GuideAnswer = "clear" | "keep" | "cancel";
/** 작업 전에 정한 것 — 지울 빈칸 이름들 */
interface Prep { clear: string[] }

function Row({ mark, title, desc, children }: { mark: string; title: string; desc: string; children: ReactNode }) {
  return (
    <section className="kd-out-row">
      <span className="kd-section-mark">{mark}</span>
      <div className="min-w-0 flex-1">
        <h3 className="kd-row-title">{title}</h3>
        <p className="kd-row-desc">{desc}</p>
        <div className="mt-3 flex flex-col gap-2.5">{children}</div>
      </div>
    </section>
  );
}

export function OutputStep({ active }: { active: boolean }) {
  const { settings, openSettings, toast } = useApp();
  const { session, editorState, docSeq, call, saveTo, outputFile, saveDir, syncDirty, suggestedName } = useCreate();
  const [fileName, setFileName] = useState("");
  const [ask, setAsk] = useState<{ count: number; resolve: (a: GuideAnswer) => void } | null>(null);
  const [attach, setAttach] = useState<string[]>([]);
  const [watermark, setWatermark] = useState("");
  const [pageNums, setPageNums] = useState(false);
  const [thumb, setThumb] = useState<PagePreview | null>(null);
  const save = useTask<string>();
  const pdf = useTask<string>();
  const print = useTask<string>();
  const seal = useTask<{ output_path: string; placed: number; anchor?: string; reason?: string; note?: string }>();
  const redact = useTask<RedactResult>();
  const bundle = useTask<{ output_path: string; page_count: number; failed?: Array<{ path: string; error?: string }> }>();
  const lastSession = useRef("");
  /** 안내 글자 질문의 답 — 편집기에 같은 문서가 열려 있는 동안(docSeq) 다시 묻지 않는다 */
  const guideAnswer = useRef<{ seq: number; answer: "clear" | "keep" } | null>(null);
  const ready = editorState === "ready";
  const [printers, setPrinters] = useState<Array<{ name: string; isDefault: boolean }> | null>(null);
  const [printer, setPrinter] = useState("");
  /** 프린터 목록을 못 읽었다 (엔진이 다시 켜지는 중 등): "없음"과 갈라 다시 찾게 한다 */
  const [printersErr, setPrintersErr] = useState(false);

  // 프린터 목록은 출력 단계를 처음 열 때 한 번 (다시 찾기를 누르면 printers 를 비워 한 번 더)
  useEffect(() => {
    if (!active || printers) return;
    rpc("list_printers", {}).then((list) => {
      setPrinters(list);
      setPrinter(list.find((p) => p.isDefault)?.name ?? list[0]?.name ?? "");
    }).catch(() => { setPrinters([]); setPrintersErr(true); });
  }, [active, printers]);

  useEffect(() => {
    if (session && session.path !== lastSession.current) { lastSession.current = session.path; setFileName(suggestedName); }
  }, [session, suggestedName]);

  // 다른 문서를 열면 앞 문서의 저장·PDF 결과를 지운다 (새 문서 결과로 잘못 읽히지 않게)
  const seenSeq = useRef(docSeq);
  useEffect(() => {
    if (docSeq === seenSeq.current) return;
    seenSeq.current = docSeq;
    // 돌던 작업은 새 빈 작업으로 밀어낸다: 앞 문서 작업의 결과·오류가 늦게 와도 버려진다(useTask 는 마지막 run 것만 받는다)
    supersede(save); supersede(pdf); supersede(print); supersede(seal); supersede(redact); supersede(bundle);
    setAttach([]);
    // 문서가 바뀔 때만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docSeq]);

  // 들어올 때 고친 게 있는지 편집기에 직접 묻는다 (편집 화면을 떠나면 주기 확인이 멈춘다)
  useEffect(() => {
    if (active) void syncDirty();
    // 출력 단계에 들어올 때마다 한 번
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // 저장된 그대로일 때 첫 쪽 그림 — 한글 문서는 kordoc 조판(PDF·인쇄와 같은 조판), 안 되면 엔진 렌더.
  // 편집기가 열려 있으면 편집기 내용을 그대로 그린다(방금 지운 안내 글자까지 맞게)
  useEffect(() => {
    if (!active || !session || session.dirty) return;
    let cancelled = false;
    const fromEditor = async (): Promise<PagePreview | null> => {
      const { bytes } = await call("export", { format: "hwpx" });
      const p = new KordocPreview();
      try {
        const meta = await p.open(new Uint8Array(bytes));
        return { page: 1, width: meta.sizes[0], height: meta.sizes[1], data_url: URL.createObjectURL(await p.render(0)) };
      } finally {
        p.dispose();
      }
    };
    const fromFile = () => firstPage(session.path, formatOf(session.path));
    (ready ? fromEditor().catch(fromFile) : fromFile()).then((p) => {
      if (cancelled) { if (p?.data_url.startsWith("blob:")) URL.revokeObjectURL(p.data_url); return; }
      setThumb(p);
    }).catch(() => { if (!cancelled) setThumb(null); });
    return () => { cancelled = true; };
  }, [active, session, ready, call]);

  // 바뀐 첫 쪽 그림의 Blob 주소는 놓아 준다
  useEffect(() => () => { if (thumb?.data_url.startsWith("blob:")) URL.revokeObjectURL(thumb.data_url); }, [thumb]);

  /** 묻기·저장 창 단계(작업 시작 전)가 도는 중이다. 그 사이 다른 출력 단추를 끄고(또 누르면 같은 일이 두 번 돌았다),
   *  거기서 난 오류(편집기에 칸 묻기 실패·저장 창 실패)는 알린다: 작업 밖이라 받는 곳 없이 말없이 사라졌다 */
  const [prepping, setPrepping] = useState(false);
  const prepRef = useRef(false);
  const guard = (fail: string, fn: () => Promise<void>) => {
    if (prepRef.current) return;
    prepRef.current = true;
    setPrepping(true);
    fn().catch((e) => { if (!isAbort(e)) toast(`${fail}: ${errorText(e)}`, "error"); })
      .finally(() => { prepRef.current = false; setPrepping(false); });
  };

  /** 빈 누름틀 안내 글자를 지울지 먼저 묻는다 (작업 시작 전) — 지울 칸 이름들, 취소면 null */
  const askGuides = async (): Promise<Prep | null> => {
    if (!ready) return { clear: [] };
    const names = (await call("fields", {})).names.filter(visibleField);
    if (!names.length) return { clear: [] };
    const vals = (await call("get_fields", { names })).values;
    // 이미 지운 칸(공백 한 칸)은 빼고 센다
    const empty = names.filter((n) => vals[n] !== " " && !(vals[n] ?? "").trim());
    if (!empty.length) return { clear: [] };
    let answer: GuideAnswer;
    if (guideAnswer.current?.seq === docSeq) answer = guideAnswer.current.answer;
    else {
      answer = await new Promise<GuideAnswer>((resolve) => setAsk({ count: empty.length, resolve }));
      setAsk(null);
      if (answer !== "cancel") guideAnswer.current = { seq: docSeq, answer };
    }
    if (answer === "cancel") return null;
    return { clear: answer === "clear" ? empty : [] };
  };

  /** 정한 대로 안내 글자를 지운다 (작업 안에서) */
  const applyGuides = async (p: Prep) => {
    if (p.clear.length) await call("put_fields", { values: Object.fromEntries(p.clear.map((n) => [n, " "])) });
  };

  /** 출력에 쓸 최신 파일 — 안내 글자 정리 뒤 지금 내용 (한글 파일 저장 창 없음) */
  const latest = async (p: Prep) => {
    await applyGuides(p);
    return outputFile();
  };

  // 파일 이름에 쓸 수 없는 글자는 빈칸으로: "3/4분기 보고" 가 하위 폴더를 만들고 "보고서: 최종" 은 영어 오류로 실패했다
  const name = (fileName || stem(session?.name ?? "문서")).replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").trim() || "문서";
  const near = session ? (settings?.convert.output_dir || saveDir) : "";
  /** 저장 창 — 처음 위치는 출력 폴더 또는 사용자 파일 옆 (작업 사본 폴더가 아니다) */
  const askTarget = (file: string, filter: { name: string; extensions: string[] }) => pickSavePath(near ? joinPath(near, file) : file, [filter]);

  const saveAs = (format: "hwp" | "hwpx") => guard("한글 파일로 저장하지 못했습니다", async () => {
    const p = await askGuides();
    if (!p) return;
    const target = await askTarget(`${name}.${format}`, { name: format === "hwp" ? "HWP 문서" : "HWPX 문서", extensions: [format] });
    if (!target) return;
    // 저장 창을 띄운 사이 다른 문서가 편집기에 열렸으면 저장하지 않는다 (지금 편집기 내용이 이 문서 이름으로 들어갔다)
    const seen = session?.path;
    void save.run(async () => {
      await applyGuides(p);
      // 저장하면 지금 문서 경로가 저장한 파일로 바뀐다: 같은 문서이니 파일 이름 칸을 제안 이름으로 되돌리지 않는다
      // 저장이 실패하면 되돌린다 (그대로 두면 다음 문서 상태 변화 때 적어 둔 이름이 제안 이름으로 바뀐다)
      const before = lastSession.current;
      lastSession.current = target.path;
      try {
        const out = await saveTo(target.path, format, target.overwrite, seen);
        lastSession.current = out;
        return out;
      } catch (e) {
        lastSession.current = before;
        throw e;
      }
    });
  });

  // PDF·인쇄는 편집기가 열려 있어도 엔진으로 — 편집기 안의 브라우저 인쇄 창·팝업은 앱 창(WebView)에서 뜨지 않을 수 있다.
  // 엔진도 같은 rhwp 조판으로 그려서 결과 모양은 같다.
  const toPdf = () => guard("PDF로 저장하지 못했습니다", async () => {
    const p = await askGuides();
    if (!p) return;
    const target = await askTarget(`${name}.pdf`, { name: "PDF", extensions: ["pdf"] });
    if (!target) return;
    void pdf.run(async ({ signal }) => {
      const path = await latest(p);
      const r = await rpc("export_pdf", { path, output_path: target.path, overwrite: target.overwrite }, { signal });
      if (r.backup_path) toast(backupNotice(r.backup_path, r.output_path), "info");
      // 원본대로 그리지 못해 다른 방식으로 만든 PDF 면 알린다 (버리면 표·쪽 나눔이 달라진 PDF 를 그대로 냈다)
      if (r.warnings?.length) toast(r.warnings.join(" "), "info");
      return r.output_path;
    });
  });

  // 인쇄는 되돌릴 수 없다: 물음을 기다리거나 보내는 중에 단추를 또 누르면 두 부가 나간다 → 끝날 때까지 한 번만 (guard 가 끝날 때까지 쥔다)
  const doPrint = () => guard("인쇄하지 못했습니다", async () => {
    const p = await askGuides();
    if (!p) return;
    // 큰 문서는 인쇄용 PDF 를 만드는 데 오래 걸린다: 진행과 멈추기를 보인다
    await print.run(async ({ signal, onProgress }) => {
      const path = await latest(p);
      const r = await rpc("print_files", { files: [path], ...(printer ? { printer } : {}) }, { signal, onProgress });
      if (r.failed.length) throw new Error(r.failed[0].reason);
      // 다른 방식으로 그린 문서: 인쇄물이 원본과 다를 수 있다
      if (r.warnings?.length) toast(r.warnings.join(" "), "info");
      return printer || "기본 프린터";
    });
  });

  /** 사본 저장 자리 — 출력 폴더·사용자 파일 옆이 있으면 거기(같은 이름은 (2)), 초안이면 저장 창 */
  const copyTarget = async (suffix: string, ext: string) => (near ? joinPath(near, `${name}_${suffix}.${ext}`) : (await askTarget(`${name}_${suffix}.${ext}`, { name: ext.toUpperCase(), extensions: [ext] }))?.path ?? null);

  const doSeal = () => guard("도장 찍은 사본을 만들지 못했습니다", async () => {
    const p = await askGuides();
    if (!p) return;
    const target = await copyTarget("날인", "hwpx");
    if (!target) return;
    void seal.run(async () => {
      const path = await latest(p);
      if (!path.toLowerCase().endsWith(".hwpx")) throw new Error("도장은 HWPX 문서에 찍습니다. 위에서 HWPX로 저장한 뒤 그 파일로 다시 누르세요.");
      return rpc("seal", { path, image_path: sealImage, anchor: "(인)", output_path: target });
    });
  });

  const doRedact = () => guard("공개용 사본을 만들지 못했습니다", async () => {
    const p = await askGuides();
    if (!p) return;
    const ext = session?.format ?? "hwpx";
    const target = near ? null : (await askTarget(`${name}_공개용.${ext}`, { name: ext.toUpperCase(), extensions: [ext] }))?.path ?? null;
    if (!near && !target) return;
    void redact.run(async () => {
      const path = await latest(p);
      // 기관 대표번호·팩스·담당자는 남긴다 (가리기 도구·서무 도구와 같게. 안 넘기면 공개용 사본의 문의처까지 가려진다)
      return rpc("redact", { path, rules: RULES.filter((r) => r.on).map((r) => r.id), keep: keepFromSettings(settings?.org), ...(target ? { output_path: target } : { output_dir: near }) });
    });
  });

  const doBundle = () => guard("합본을 만들지 못했습니다", async () => {
    const p = await askGuides();
    if (!p) return;
    const target = await askTarget(`${name}_합본.pdf`, { name: "PDF", extensions: ["pdf"] });
    if (!target) return;
    void bundle.run(async ({ signal }) => {
      const path = await latest(p);
      // 저장 창이 덮어쓰기를 물어 확인받은 자리 (export_pdf 와 같다)
      const r = await rpc("bundle_pdf", { paths: [path, ...attach], output_path: target.path, overwrite: target.overwrite, page_numbers: pageNums, ...(watermark ? { watermark } : {}) }, { signal });
      if (r.backup_path) toast(backupNotice(r.backup_path, r.output_path), "info");
      // 다른 방식으로 그린·다시 짠 붙임, 쪽 그림으로 넣은 보안 PDF
      if (r.warnings?.length) toast(r.warnings.join(" "), "info");
      return r;
    });
  });

  /** 작업 사본만 있는 초안이면 한글 파일도 저장하라고 권한다 */
  const keepHangul = session?.working && !save.result && (
    <div className="flex flex-wrap items-center gap-2">
      <span className="kd-small kd-muted">한글 파일은 아직 저장하지 않았습니다.</span>
      <Button variant="secondary" size="sm" disabled={prepping} onClick={() => saveAs("hwpx")}><Save size={13} /> 한글 파일도 저장</Button>
    </div>
  );

  const sealImage = settings?.org.seal_image ?? "";

  return (
    <div className="kd-output">
      <div className="kd-output-main">
        {!session ? <Note tone="info">아직 만든 문서가 없습니다. 작성 단계에서 시작점을 고르세요.</Note> : (
          <>
            <div className="kd-field">
              <label className="kd-label" htmlFor="out-name">파일 이름</label>
              <input id="out-name" className="kd-input" value={fileName} onChange={(e) => setFileName(e.target.value)} />
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="kd-small kd-muted">이름 규칙 제안</span>
                {[suggestedName, stem(session.name)].filter((s, i, a) => s && a.indexOf(s) === i).map((s) => (
                  <button key={s} type="button" className="kd-chip" aria-pressed={fileName === s} onClick={() => setFileName(s)}>{s}</button>
                ))}
              </div>
              <p className="kd-field-hint">날짜_부서_제목 순서 권장</p>
            </div>

            <Row mark="가." title="한글 파일로 저장" desc="HWPX 권장 · 받는 곳이 옛 한글이면 HWP">
              {save.busy ? <Working label="저장하는 중" /> : (
                <div className="flex flex-wrap gap-2">
                  <Button disabled={prepping} onClick={() => saveAs("hwpx")} data-tip="저장할 곳을 고릅니다. 같은 이름이 있으면 바꿀지 묻습니다"><Save size={14} /> HWPX로 저장</Button>
                  <Button variant="secondary" disabled={prepping} onClick={() => saveAs("hwp")} data-tip="한글 2010 이전 등 옛 한글에서 열 파일"><Save size={14} /> HWP로 저장</Button>
                </div>
              )}
              <ErrorLine message={save.error} />
              {save.result && <SavedFile path={save.result} />}
            </Row>

            <Row mark="나." title="PDF로 저장" desc="지금 편집기 내용 그대로">
              {pdf.busy ? <Working label="PDF를 만드는 중" onCancel={pdf.cancel} /> : <div><Button variant="secondary" disabled={prepping} onClick={toPdf} data-tip="편집기와 같은 조판으로 만듭니다. 한글 파일을 따로 저장하지 않아도 됩니다"><FileText size={14} /> PDF로 저장</Button></div>}
              <ErrorLine message={pdf.error} />
              {pdf.result && <SavedFile path={pdf.result} />}
              {pdf.result && keepHangul}
            </Row>

            <Row mark="다." title="인쇄" desc="고른 프린터로 한 부">
              {printers && !printers.length ? (
                <Note tone="info">
                  {printersErr ? "프린터 목록을 읽지 못했습니다." : "이 PC에 연결된 프린터가 없습니다."}{" "}
                  <button type="button" className="kd-link" onClick={() => { setPrintersErr(false); setPrinters(null); }}>다시 찾기</button>
                </Note>
              ) : print.busy ? <Working label="인쇄를 준비하는 중" progress={print.progress} onCancel={print.cancel} /> : (
                <div className="flex flex-wrap items-end gap-2">
                  {printers && printers.length > 1 && (
                    <div style={{ width: 240 }}>
                      <SelectField label="프린터" value={printer} onChange={setPrinter} options={printers.map((p) => ({ value: p.name, label: p.isDefault ? `${p.name} (기본)` : p.name }))} />
                    </div>
                  )}
                  <Button variant="secondary" disabled={!printers || prepping} onClick={doPrint} data-tip="한 부를 바로 보냅니다. 여러 부·양면은 PDF로 저장해 열어서 인쇄하세요"><Printer size={14} /> 인쇄</Button>
                </div>
              )}
              <ErrorLine message={printErrorText(print.error)} />
              {print.result && <Note tone="ok">인쇄를 보냈습니다: {print.result}</Note>}
            </Row>

            <Row mark="라." title="도장 찍은 사본" desc="(인) 자리에 관인·서명 그림">
              {!sealImage ? (
                <Note tone="info">관인·서명 그림이 없습니다. <button type="button" className="kd-link" onClick={() => openSettings("set-org")}>설정 › 내 기관 정보</button>에서 관인 그림을 넣으세요.</Note>
              ) : seal.busy ? <Working label="도장을 찍는 중" /> : (
                <div><Button variant="secondary" disabled={prepping} onClick={doSeal} data-tip="이름_날인.hwpx 사본을 만듭니다. 지금 문서는 그대로입니다"><Stamp size={14} /> 도장 찍기</Button></div>
              )}
              <ErrorLine message={seal.error} />
              {seal.result && (seal.result.placed > 0
                ? <SavedFile path={seal.result.output_path} label={`${seal.result.placed}곳에 찍은 사본을 저장했습니다${seal.result.anchor && !sameAnchor(seal.result.anchor, "(인)") ? ` ((인)이 없어 “${seal.result.anchor}” 자리에 찍음)` : ""}`} />
                : <Note tone="warn">{seal.result.reason ?? "문서에서 (인) 자리를 찾지 못해 찍지 않았습니다. 편집기에서 도장 찍을 곳에 (인)을 넣고 다시 누르세요."}</Note>)}
              {seal.result?.note && <Note tone="warn">{seal.result.note}</Note>}
            </Row>

            <Row mark="마." title="공개용 사본" desc="개인정보를 가린 정보공개·게시용">
              {redact.busy ? <Working label="개인정보를 가리는 중" /> : (
                <div><Button variant="secondary" disabled={prepping} onClick={doRedact} data-tip="주민번호·전화번호 등을 가린 사본을 만들고 남은 곳이 없는지 다시 검사합니다. 지금 문서는 그대로입니다"><EyeOff size={14} /> 공개용 사본 만들기</Button></div>
              )}
              <ErrorLine message={redact.error} />
              {redact.result?.output_path && (
                <>
                  <SavedFile path={redact.result.output_path} label={`개인정보 ${num(redact.result.total)}건을 가린 사본을 저장했습니다`} />
                  {redact.result.residual > 0 && <Note tone="warn">다시 검사했더니 의심 {redact.result.residual}곳이 남았습니다. 사본을 열어 확인하세요.</Note>}
                  {redact.result.notes?.map((n) => <Note key={n} tone="warn">{n}</Note>)}
                  {!!redact.result.unchecked_rules?.length && <Note tone="info">여기서는 고른 항목(번호·전자우편)만 가립니다. 이름·주소·생년월일·차량번호까지 가리려면 문서 보기의 개인정보 가리기 도구를 쓰세요.</Note>}
                </>
              )}
              {/* 가릴 것이 없으면 엔진이 사본을 만들지 않는다 → 아무 반응 없이 끝나지 않게 알린다 */}
              {redact.result && !redact.result.output_path && <Note tone="info">고른 항목에서 개인정보를 찾지 못해 사본을 만들지 않았습니다. 지금 문서를 그대로 내보내도 됩니다.{redact.result.notes?.length ? ` ${redact.result.notes.join(" ")}` : ""}</Note>}
            </Row>

            <Row mark="바." title="붙임 합본 PDF" desc="본문과 붙임을 PDF 한 권으로">
              <OrderList items={attach} onChange={setAttach} disabled={bundle.busy} />
              <div className="flex flex-wrap items-end gap-3">
                <Button variant="ghost" size="sm" data-tip="본문 뒤에 넣은 순서대로 잇습니다. 끌어서 순서를 바꿀 수 있습니다" onClick={() => void pickFiles().then((p) => setAttach([...new Set([...attach, ...p])]))}><FilePlus2 size={13} /> 붙임 추가</Button>
                <div style={{ width: 150 }}>
                  <SelectField label="워터마크" value={watermark} onChange={setWatermark} options={[{ value: "", label: "없음" }, { value: "대외비", label: "대외비" }, { value: "사본", label: "사본" }, { value: "공개용", label: "공개용" }]} />
                </div>
                <Check label="쪽 번호 추가" checked={pageNums} onChange={setPageNums} />
                {pageNums && <span className="kd-small kd-muted">원본 쪽 번호가 있으면 두 번호가 함께 보입니다.</span>}
              </div>
              {bundle.busy ? <Working label="합본을 만드는 중" onCancel={bundle.cancel} /> : (
                <div><Button variant="secondary" disabled={prepping} onClick={doBundle}><Combine size={14} /> 합본 만들기{attach.length ? ` (본문 + 붙임 ${attach.length}건)` : ""}</Button></div>
              )}
              <ErrorLine message={bundle.error} />
              {bundle.result && <SavedFile path={bundle.result.output_path} label={`${num(bundle.result.page_count)}쪽짜리 합본을 저장했습니다`} />}
              {/* 빠진 붙임을 알린다 (말없이 빠진 합본을 그대로 결재·발송하지 않게) */}
              {!!bundle.result?.failed?.length && (
                <Note tone="warn">
                  붙임 {bundle.result.failed.length}건은 합본에 넣지 못했습니다. 그 파일을 확인한 뒤 다시 만드세요.
                  <ul className="mt-1">{bundle.result.failed.map((f) => <li key={f.path} className="kd-small">{baseName(f.path)}: {f.error ?? "읽지 못했습니다"}</li>)}</ul>
                </Note>
              )}
            </Row>
          </>
        )}
      </div>

      <aside className="kd-output-side" aria-label="지금 문서">
        <h2 className="kd-label">지금 문서</h2>
        {session ? (
          <>
            <p className="kd-h3" style={{ overflowWrap: "anywhere" }}>{session.name}</p>
            <p className="kd-small kd-muted">{session.dirty ? "고친 내용이 아직 저장되지 않았습니다" : session.savedAt ? "저장한 그대로입니다" : session.working ? "만든 초안 그대로입니다" : "연 그대로입니다"}</p>
            {session.working ? (
              <div className="kd-inset flex flex-col gap-2 p-3">
                <p className="kd-small">앱 작업 폴더에만 있는 작업 사본입니다.</p>
                <div className="flex flex-wrap gap-1.5">
                  <Button variant="secondary" size="sm" disabled={prepping} onClick={() => saveAs("hwpx")}><Save size={13} /> 한글 파일도 저장</Button>
                  <Button variant="ghost" size="sm" onClick={() => void rpc("reveal_file", { path: session.path }).catch((e) => toast(`열지 못했습니다: ${errorText(e)}`, "error"))}><FolderOpen size={13} /> 작업 폴더</Button>
                </div>
              </div>
            ) : <p className="kd-path">{session.path}</p>}
            <div className="kd-desk kd-output-thumb">
              {thumb && !session.dirty ? <img className="kd-page" src={thumb.data_url} alt="첫 쪽" /> : <p className="kd-small kd-muted p-4 text-center">저장하면 첫 쪽이 여기에 보입니다</p>}
            </div>
          </>
        ) : <p className="kd-small kd-muted">없음</p>}
      </aside>

      <Modal isOpen={!!ask} title="빈칸 안내 글자" closable={false} size="sm" onClose={() => ask?.resolve("cancel")}
        footer={(
          <div className="flex flex-wrap justify-end gap-2">
            <Button onClick={() => ask?.resolve("clear")}>지우고 계속</Button>
            <Button variant="secondary" onClick={() => ask?.resolve("keep")}>그대로 두고 계속</Button>
            <Button variant="ghost" onClick={() => ask?.resolve("cancel")}>취소</Button>
          </div>
        )}>
        <p className="kd-text">빈칸 {ask?.count}곳의 안내 글자를 지울까요?</p>
        <p className="kd-small kd-muted mt-2">비워 둔 칸의 회색·빨간 안내 글자가 인쇄와 PDF에 그대로 찍힙니다. 지우면 그 칸을 빈칸으로 둡니다.</p>
        <p className="kd-small kd-muted mt-1">고른 대로 이 문서의 저장·PDF·인쇄에 모두 씁니다.</p>
      </Modal>
    </div>
  );
}

