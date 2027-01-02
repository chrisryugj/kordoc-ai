/** 서식함 — 내장 표준 기안문 · 기관 시작 서식 · 우리 기관 견본(문서 모음의 갈래별 대표) · 내가 등록한 기관 서식(끌어다 놓아 등록) */

import { Fragment, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { FilePlus2, Trash2, FileStack, Sparkles } from "lucide-react";
import type { TemplateAnalysis, TemplateEntry } from "../../lib/contract";
import { useApp } from "../../state/app";
import { useCreate, visibleField, workingFile } from "./session";
import { useGongmunMeta } from "../../hooks/useGongmunMeta";
import { SelectField } from "../common/Field";
import { rpc, errorText, callRaw } from "../../lib/rpc";
import { engineBack, engineGone } from "../../lib/engine-back";
import { FILTERS, pickFiles } from "../../lib/native";
import { useTask } from "../../hooks/useTask";
import { detectFileType } from "../../utils/fileType";
import { Button } from "../ui/Button";
import { ConfirmRemove } from "../ui/ConfirmRemove";
import { Empty, ErrorLine, Note, Working } from "../common/Status";
import { FormatBadge } from "../common/FormatBadge";
import { TemplateForm, type FormField } from "./TemplateForm";
import type { ListRow } from "../fill/list-rows";
import { FillWizard } from "../fill/FillWizard";
import { baseName } from "../../lib/format";
import { ActionBar, ActionBarSlot } from "./ActionBar";
import { TemplateWrite } from "./TemplateWrite";
import { KeepTemplate, useKeepTemplate } from "./keep-template";
import { useOrgCorpus, useOrgReference } from "../../hooks/useOrgCorpus";

/** 우리 기관 견본 — 갈래의 대표 견본으로 AI 초안(구성·서식을 따름) 또는 견본 그대로 새로 쓰기 */
function OrgDetail({ kind, onDraft }: { kind: string; onDraft: (preset: string) => void }) {
  const { openSettings } = useApp();
  const ref = useOrgReference(kind);
  if (ref === undefined) return <Working label="우리 기관 견본을 읽는 중" />;
  if (!ref) return <Note tone="info">이 갈래의 문서가 모음에서 빠졌습니다. 설정의 우리 기관 문서 모음에서 확인하세요.</Note>;
  return (
    <div className="kd-route-panel">
      <div className="flex items-start gap-3">
        <FormatBadge format="hwpx" />
        <div className="min-w-0 flex-1">
          <h2 className="kd-h2">우리 기관 {ref.label}</h2>
          <p className="kd-small kd-muted mt-0.5">대표 견본 「{ref.exemplar.title}」 · 모음 {ref.count}건</p>
        </div>
        <button type="button" className="kd-link kd-small flex-none" onClick={() => openSettings("set-orgdocs")}>문서 모음</button>
      </div>
      <TemplateWrite path={ref.exemplar.template_path} name={ref.exemplar.title} />
      <ActionBar status={`우리 기관 ${ref.label} · ${ref.exemplar.title}`}>
        <Button size="lg" onClick={() => onDraft(kind)} data-tip={`우리 기관 ${ref.label}의 구성과 자주 쓰는 표현을 따르고, ${ref.apply.template_path ? "대표 견본의 쪽·글꼴·표 서식 그대로 만듭니다" : "두문·결문은 공문 규격대로 만듭니다"}`}><Sparkles size={15} /> 이 갈래로 AI 초안</Button>
      </ActionBar>
    </div>
  );
}

const GROUPS: Array<{ source: TemplateEntry["source"]; title: string }> = [
  { source: "builtin", title: "표준 기안문" },
  { source: "starter", title: "빈 문서" },
  { source: "user", title: "내 기관 서식" },
];

function Detail({ entry, onStyleSample }: { entry: TemplateEntry; onStyleSample: (path: string) => void }) {
  const { settings, toast } = useApp();
  const { openInEditor } = useCreate();
  const meta = useGongmunMeta();
  /** 빈 문서의 기관 서식 (글꼴·여백·머리글) — 처음엔 내 기관 정보의 것 */
  const [agency, setAgency] = useState(settings?.org.agency ?? "");
  const [fields, setFields] = useState<FormField[] | null>(null);
  const [analysis, setAnalysis] = useState<TemplateAnalysis | null>(null);
  const [wizard, setWizard] = useState(false);
  useKeepTemplate(wizard);
  const load = useTask<void>();
  const start = useTask<boolean>();

  useEffect(() => {
    setFields(null);
    setAnalysis(null);
    void load.run(async () => {
      if (entry.source === "builtin") {
        const r = await rpc("template_fields", { template: entry.template ?? entry.id });
        // name 이 칸 이름(값의 열쇠), label 은 서식에 적힌 안내 글자
        setFields(r.fields.filter((f) => visibleField(f.name)).map((f) => ({ name: f.name, guide: f.label && f.label !== f.name ? f.label : undefined, multiline: f.multiline })));
      } else if (entry.source === "user" && entry.path) {
        const a = await rpc("template_analyze", { path: entry.path });
        setAnalysis(a);
        setFields(a.fields.filter((f) => visibleField(f.name)));
      }
    });
    // 서식마다 한 번
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.id]);

  // 편집기로 넘어갔으면 true (칸에 남은 값을 끄기 전에 또 묻지 않게)
  const finishBuiltin = (values: Record<string, string>) => start.run(async () => {
    const r = await rpc("template_fill", { template: entry.template ?? entry.id, values, output_path: await workingFile(`${values["제목"] || entry.name}.hwpx`) });
    return openInEditor(r.output_path, { title: values["제목"] || entry.name, working: true });
  });
  // 편집기는 누름틀만 채운다: 글자로 적은 변수("{{성명}}")와 목록이 있는 서식은 엔진이 채운 새 문서를 연다
  const finishUser = (values: Record<string, string>, rows: Record<string, ListRow[]>) => start.run(async () => {
    const title = values["제목"] || entry.name;
    if (!analysis?.vars) return openInEditor(entry.path!, { title, fields: values });
    const r = await rpc("template_fill", { path: entry.path, values, rows, output_path: await workingFile(`${title}.hwpx`) });
    const ok = await openInEditor(r.output_path, { title, working: true });
    const notes = [
      r.left?.length ? `값을 넣지 않은 자리에 ${r.left.slice(0, 5).map((n) => `{{${n}}}`).join(", ")}${r.left.length > 5 ? ` 등 ${r.left.length}곳의` : ""} 글자가 남아 있습니다. 편집기에서 내용으로 바꾸거나 지우세요` : "",
      r.var_notes?.length ? `서식에서 고칠 곳: ${r.var_notes.join(" ")}` : "",
    ].filter(Boolean);
    if (ok && notes.length) toast(notes.join(". "), "info");
    return ok;
  });
  const startStarter = () => void start.run(async () => {
    const r = await rpc("template_starter", { preset: entry.template ?? entry.id, ...(agency ? { agency } : {}), output_path: await workingFile(`${entry.category}.hwpx`) });
    return openInEditor(r.output_path, { title: entry.category, working: true });
  });

  return (
    <div className="kd-route-panel">
      <div className="flex items-start gap-3">
        <FormatBadge format={entry.format} />
        <div className="min-w-0 flex-1">
          <h2 className="kd-h2">{entry.source === "starter" ? `빈 ${entry.category}` : entry.name}</h2>
          <p className="kd-small kd-muted mt-0.5">{entry.description}</p>
        </div>
      </div>
      {load.busy && <Working label="서식을 살펴보는 중" />}
      <ErrorLine message={load.error} />

      {entry.source === "starter" && (
        <>
          <div className="kd-adv" style={{ maxWidth: 360 }}>
            <SelectField label="기관 서식" hint="글꼴·여백·머리글이 기관 방식대로 잡힙니다" value={agency} onChange={setAgency}
              options={[{ value: "", label: "공통 서식" }, ...(meta?.agencies ?? []).filter((a) => a !== "공통").map((a) => ({ value: a, label: a }))]} />
          </div>
          <ActionBar status={`빈 ${entry.category} · ${agency || "공통 서식"}`} error={start.error} busy={start.busy && <Working label="편집기로 넘기는 중" />}>
            <Button size="lg" onClick={startStarter} data-tip="빈 문서를 새로 만들어 편집기에서 엽니다. 저장하기 전까지는 앱 안 작업 사본입니다"><FilePlus2 size={15} /> 이 서식으로 시작</Button>
          </ActionBar>
        </>
      )}

      {entry.source === "builtin" && fields && <TemplateForm name={`「${entry.name}」 서식`} fields={fields} onFinish={finishBuiltin} finishLabel="채워서 편집기로" busy={start.busy} error={start.error} />}

      {entry.source === "user" && analysis && (
        analysis.strategy === "fill_fields" ? (
          fields && (fields.length > 0 || analysis.lists?.length)
            ? <TemplateForm name={`「${entry.name}」 서식`} fields={fields} lists={analysis.lists} onFinish={finishUser} finishLabel="채워서 편집기로" busy={start.busy} error={start.error} />
            : (
              <>
                <Note tone="info">칸은 편집기 오른쪽 칸 채우기에서 채웁니다.</Note>
                <ActionBar status={entry.name}><Button size="lg" onClick={() => void openInEditor(entry.path!, { title: entry.name })} data-tip="서식 원본을 편집기에서 엽니다. 다른 이름으로 저장하면 원본은 그대로입니다">편집기에서 열기</Button></ActionBar>
              </>
            )
        ) : analysis.strategy === "fill_labels" ? (
          <>
            <p className="kd-small kd-muted">표 칸 서식{analysis.label_fields.length ? ` · 칸 ${analysis.label_fields.length}개` : ""}</p>
            <TemplateWrite path={entry.path!} name={entry.name} />
            <ActionBar status={entry.name}>
              <Button size="lg" variant="secondary" onClick={() => void openInEditor(entry.path!, { title: entry.name })} data-tip="서식을 편집기에서 열어 표 칸에 바로 씁니다">편집기에서 직접 쓰기</Button>
              <Button size="lg" disabled={entry.format !== "hwpx"} data-tip={entry.format !== "hwpx" ? "HWPX 서식에서 씁니다" : "칸 이름 옆 빈칸을 목록으로 보여 주고, 값을 넣어 새 파일로 저장합니다"} onClick={() => setWizard(true)}>칸 채우기 도우미</Button>
            </ActionBar>
          </>
        ) : (
          <>
            <p className="kd-small kd-muted">견본 서식 · 표·상자는 그대로 두고 내용만 새로</p>
            <TemplateWrite path={entry.path!} name={entry.name} />
            <ActionBar status={entry.name}><Button size="lg" variant="secondary" onClick={() => onStyleSample(entry.path!)} data-tip="AI 초안 화면으로 넘어가 이 견본의 항목 기호별 글꼴·크기로 짭니다">초안을 이 견본 글꼴로 짜기</Button></ActionBar>
          </>
        )
      )}

      {/* 이름은 서식함에 넣을 때의 이름으로: 사본 파일 이름(a1b2c3d4.hwpx)이면 도우미 제목·저장 이름이 내부 id 였다 */}
      {wizard && entry.path && (
        <FillWizard file={{ path: entry.path, name: `${entry.name}.${entry.format}`, size: 0, type: detectFileType(entry.path) }} sidecarCall={callRaw}
          outputDir={settings?.convert.output_dir ?? ""} saveDir={settings?.convert.output_dir ?? ""} showToast={toast} onClose={() => setWizard(false)}
          onOpenFolder={(p) => void rpc("reveal_file", { path: p }).catch((e) => toast(`열지 못했습니다: ${errorText(e)}`, "error"))} />
      )}
    </div>
  );
}

/** 서식 하나의 자리. 고르지 않은 서식은 숨기고, 아래 고정 줄은 보이는 서식만 쓴다 */
function Seat({ id, shown, onKeep, children }: { id: string; shown: boolean; onKeep: (id: string, on: boolean) => void; children: ReactNode }) {
  const slot = useContext(ActionBarSlot);
  const keep = useCallback((on: boolean) => onKeep(id, on), [id, onKeep]);
  return (
    <KeepTemplate.Provider value={keep}>
      <ActionBarSlot.Provider value={shown ? slot : null}><div hidden={!shown}>{children}</div></ActionBarSlot.Provider>
    </KeepTemplate.Provider>
  );
}

export function TemplateLibrary({ focus, onStyleSample, onDraft }: {
  /** 다른 곳에서 고르라고 넘긴 서식 (빈 문서로 시작 → 빈 기안문) */
  focus?: { id: string; nonce: number } | null;
  onStyleSample: (path: string) => void;
  onDraft: (preset: string) => void;
}) {
  const { ready, registerDrop, dragTarget, toast, openSettings } = useApp();
  const [list, setList] = useState<TemplateEntry[]>([]);
  const org = useOrgCorpus();
  const [selId, setSelId] = useState<string>("");
  const [error, setError] = useState("");

  const refresh = useCallback(async (select?: string) => {
    try {
      const r = await rpc("template_library", {});
      setList(r.templates);
      setSelId((cur) => select ?? (cur || r.templates[0]?.id || ""));
      setError("");
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => { if (ready) void refresh(); }, [ready, refresh]);

  // 넘겨받은 서식은 목록을 읽은 뒤 고른다
  const focused = useRef(0);
  useEffect(() => {
    if (!focus || focus.nonce === focused.current || !list.some((t) => t.id === focus.id)) return;
    focused.current = focus.nonce;
    setSelId(focus.id);
  }, [focus, list]);

  /** 넣는 중인 서식 (몇 번째 / 모두): 진행을 보이고, 그사이 끌어 놓은 서식은 겹쳐 넣지 않는다(HWP 는 하나에 몇 초라 두 묶음이 함께 돌았다) */
  const [adding, setAdding] = useState<{ at: number; total: number } | null>(null);
  const addingRef = useRef(false);
  const add = useCallback(async (paths: string[]) => {
    if (addingRef.current) { toast("서식함에 넣는 중입니다. 끝난 뒤 다시 넣으세요.", "info"); return; }
    addingRef.current = true;
    let last = "";
    try {
      for (const [i, p] of paths.entries()) {
        setAdding({ at: i + 1, total: paths.length });
        try { last = (await rpc("template_add", { path: p })).id; }
        catch (e) {
          toast(`${baseName(p)}: ${errorText(e)}`, "error");
          const left = paths.length - i - 1;
          if (left && !(await engineBack(e))) { toast(engineGone(0, left), "error"); break; }
        }
      }
    } finally {
      addingRef.current = false;
      setAdding(null);
    }
    if (last) { toast("서식함에 넣었습니다", "success"); void refresh(last); }
  }, [refresh, toast]);
  useEffect(() => registerDrop("templates", (paths) => {
    // 엔진(template_add)이 받는 것과 같게: HWPML(.hml)은 엔진이 거절한다
    const hangul = paths.filter((p) => /\.hwpx?$/i.test(p));
    const skipped = paths.length - hangul.length;
    if (skipped) toast(`서식함에는 한글 문서(HWP·HWPX)만 넣습니다. ${skipped}개는 넣지 않았습니다. PDF·워드는 '가진 파일을 한글로'에서 바꾸세요`, "info");
    if (hangul.length) void add(hangul);
  }), [registerDrop, add, toast]);

  const remove = async (t: TemplateEntry) => {
    try { await rpc("template_remove", { id: t.id }); void refresh(selId === t.id ? "" : undefined); }
    catch (e) { toast(errorText(e), "error"); }
  };

  const sel = list.find((t) => t.id === selId) ?? null;
  const kindOf = (id: string) => (id.startsWith("org:") ? id.slice(4) : "");
  const orgKind = kindOf(selId);
  // 잃을 것이 있는 서식은 숨겨 두고 살려 둔다(keep-template): 다른 서식을 눌러 보거나 접수함에서 서식을 골라 오면 앞 서식에 친 칸·AI 에게 적은 부탁·
  // AI 가 새로 쓴 결과가 묻지도 않고 사라졌다. 알린 곳마다 하나씩 담는다(같은 서식이 두 번 들 수 있다)
  const [kept, setKept] = useState<string[]>([]);
  const onKeep = useCallback((id: string, on: boolean) => setKept((k) => (on ? [...k, id] : k.filter((_, i) => i !== k.indexOf(id)))), []);
  const opened = [...new Set([...kept, ...(selId ? [selId] : [])])];
  const orgGroup = (
    <div className="mb-4">
      <h3 className="kd-label px-2 pb-1">우리 기관 견본</h3>
      {org?.kinds.length ? org.kinds.map((k) => (
        <div key={k.kind} className="kd-tpl" aria-current={orgKind === k.kind ? "true" : undefined}>
          <button type="button" className="kd-tpl-main" onClick={() => setSelId(`org:${k.kind}`)}>
            <span className="kd-row-title block">{k.label}</span>
            <span className="kd-row-desc block">{org.docs.find((d) => d.id === k.exemplar_id)?.title ?? "대표 견본"} · {k.count}건</span>
          </button>
        </div>
      )) : (
        <div className="kd-tpl-add">
          <p className="kd-small kd-muted px-2">기관 문서를 모으면 갈래별 견본이 생깁니다.</p>
          <Button variant="ghost" size="sm" data-tip="우리 기관 문서를 모아 두면 AI 초안이 그 구성과 서식을 따릅니다" onClick={() => openSettings("set-orgdocs")}><FilePlus2 size={13} /> 문서 모음에 넣기</Button>
        </div>
      )}
    </div>
  );

  return (
    <div className="kd-library">
      <aside className="kd-library-list" data-drop="templates" data-over={dragTarget === "templates"} aria-label="서식 목록">
        {/* 우리 기관 견본이 있으면 맨 위, 없으면 내 기관 서식 앞에 넣는 곳 안내 */}
        {org?.kinds.length ? orgGroup : null}
        {GROUPS.map((g) => {
          const items = list.filter((t) => t.source === g.source);
          if (!items.length && g.source !== "user") return null;
          return (
            <Fragment key={g.source}>
            {g.source === "user" && !org?.kinds.length && orgGroup}
            <div className="mb-4">
              <h3 className="kd-label px-2 pb-1">{g.title}</h3>
              {items.map((t) => (
                <div key={t.id} className="kd-tpl" aria-current={t.id === selId ? "true" : undefined}>
                  <button type="button" className="kd-tpl-main" onClick={() => setSelId(t.id)}>
                    <span className="kd-row-title block">{t.source === "starter" ? t.category : t.name}</span>
                    {t.source !== "starter" && <span className="kd-row-desc block">{t.has_fields ? `칸 ${t.field_count}개` : t.category}</span>}
                  </button>
                  {t.source === "user" && (
                    <ConfirmRemove ask="서식함에서 뺄까요?" verb="빼기" onConfirm={() => void remove(t)}>
                      {(open) => <button type="button" className="kd-icon-btn" onClick={open} aria-label={`${t.name} 서식함에서 빼기`} data-tip="서식함에 넣어 둔 사본을 지웁니다. 처음 고른 원본 파일은 그대로 둡니다"><Trash2 size={14} /></button>}
                    </ConfirmRemove>
                  )}
                </div>
              ))}
              {g.source === "user" && (
                <div className="kd-tpl-add">
                  {adding ? <div className="px-2"><Working label={`서식함에 넣는 중 (${adding.at}/${adding.total})`} /></div>
                    : <p className="kd-small kd-muted px-2">HWP·HWPX 서식을 끌어다 놓아 등록</p>}
                  <Button variant="ghost" size="sm" disabled={!!adding} data-tip="우리 기관 HWP·HWPX 서식을 서식함에 넣습니다. 원본 파일은 그대로 둡니다" onClick={() => void pickFiles({ filters: FILTERS.hangul }).then((p) => { if (p.length) void add(p); })}><FilePlus2 size={13} /> 서식 등록</Button>
                </div>
              )}
            </div>
            </Fragment>
          );
        })}
      </aside>
      <div className="kd-library-detail">
        <ErrorLine message={error} />
        {opened.map((id) => {
          const kind = kindOf(id);
          const entry = list.find((t) => t.id === id);
          if (!kind && !entry) return null;
          return (
            <Seat key={id} id={id} shown={id === selId} onKeep={onKeep}>
              {kind ? <OrgDetail kind={kind} onDraft={onDraft} /> : <Detail entry={entry!} onStyleSample={onStyleSample} />}
            </Seat>
          );
        })}
        {!orgKind && !sel && (
          <Empty icon={<FileStack size={28} />} title="서식을 고르세요">왼쪽에서 서식을 고르면 칸을 채워 바로 편집기로 넘깁니다.</Empty>
        )}
      </div>
    </div>
  );
}
