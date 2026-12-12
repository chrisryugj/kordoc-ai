/** 가. 내 기관 정보 — 서식 칸 자동 채움·공문 머리와 끝·결재란·도장에 쓴다 */

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, ChevronUp, ImagePlus, Plus, Save, X } from "lucide-react";
import type { Settings } from "../../lib/contract";
import { useApp } from "../../state/app";
import { useSectionMark } from "./marks";
import { rpc } from "../../lib/rpc";
import { FILTERS, pickFiles } from "../../lib/native";
import { baseName } from "../../lib/format";
import { useGongmunMeta } from "../../hooks/useGongmunMeta";
import { orgCorpusChanged } from "../../hooks/useOrgCorpus";
import { Button } from "../ui/Button";
import { Field, Section, SelectField, TextField } from "../common/Field";
import { lockProps, useLocked } from "./PolicyLock";
import { Advanced, UnsavedBadge, useDirtyMark } from "./dirty";
import { ReceiptTemplate } from "./ReceiptTemplate";
import { Note } from "../common/Status";
import { MAX_HOLIDAY_LINE, parseExtraHoliday } from "../../../node-sidecar/src/core/inbox/holidays";

type Org = Settings["org"];
/** 더 쉬는 날 줄 수 상한 (엔진 설정 목록 상한과 같다: 넘으면 저장이 거절된다) */
const MAX_HOLIDAYS = 100;

export function ApprovalLine({ value, onChange, disabled }: { value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const [add, setAdd] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const addInput = useRef<HTMLInputElement>(null);
  // 누른 단추는 줄을 옮기거나 빼면 사라지거나 자리를 옮겨 초점이 본문으로 빠진다: 다시 그린 뒤 옮긴 줄의 같은 단추(막혔으면 반대쪽),
  // 뺐으면 그 자리에 온 줄(마지막 줄이었으면 앞 줄)의 빼기, 다 뺐으면 직위 칸으로
  const refocus = useRef<{ at: number; act: "up" | "down" | "del" } | null>(null);
  useEffect(() => {
    const r = refocus.current;
    refocus.current = null;
    if (!r) return;
    if (r.at < 0) { addInput.current?.focus(); return; }
    const row = list.current?.children[r.at];
    const pick = (a: string) => row?.querySelector<HTMLButtonElement>(`button[data-act="${a}"]:not(:disabled)`);
    (pick(r.act) ?? pick(r.act === "up" ? "down" : "up") ?? pick("del"))?.focus();
  }, [value]);
  const move = (i: number, d: number) => { const n = [...value]; [n[i], n[i + d]] = [n[i + d], n[i]]; refocus.current = { at: i + d, act: d < 0 ? "up" : "down" }; onChange(n); };
  const drop = (i: number) => { refocus.current = { at: Math.min(i, value.length - 2), act: "del" }; onChange(value.filter((_, j) => j !== i)); };
  // 줄 key 는 직위와 같은 직위 중 몇 번째인지: 자리 번호를 넣으면 옮길 때마다 두 줄이 새로 그려졌다
  const seen = new Map<string, number>();
  const keys = value.map((p) => { const n = seen.get(p) ?? 0; seen.set(p, n + 1); return `${p}#${n}`; });
  return (
    <div className="flex flex-col gap-2">
      <ol className="kd-approval" ref={list}>
        {value.map((p, i) => (
          <li key={keys[i]} className="kd-approval-item">
            <span className="kd-order-n kd-num">{i + 1}</span>
            <span className="flex-1 text-sm font-semibold">{p}</span>
            {!disabled && <>
            <button type="button" className="kd-icon-btn" data-act="up" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`${p} 앞으로`}><ChevronUp size={14} /></button>
            <button type="button" className="kd-icon-btn" data-act="down" disabled={i === value.length - 1} onClick={() => move(i, 1)} aria-label={`${p} 뒤로`}><ChevronDown size={14} /></button>
            <button type="button" className="kd-icon-btn" data-act="del" onClick={() => drop(i)} aria-label={`${p} 빼기`}><X size={13} /></button>
            </>}
          </li>
        ))}
      </ol>
      {!disabled && <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (add.trim()) { onChange([...value, add.trim()]); setAdd(""); } }}>
        <input ref={addInput} className="kd-input" style={{ maxWidth: 200 }} value={add} onChange={(e) => setAdd(e.target.value)} placeholder="직위 (예: 국장)" aria-label="결재 직위 더하기" />
        <Button type="submit" variant="secondary" disabled={!add.trim()}><Plus size={14} /> 더하기</Button>
      </form>}
    </div>
  );
}

export function SealPreview({ path }: { path: string }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    if (!path) { setSrc(""); return; }
    let alive = true; // 늦게 온 앞 그림이 새로 고른 그림을 덮지 않게
    rpc("read_file_b64", { path }).then((r) => { if (alive) setSrc(`data:image/${/\.jpe?g$/i.test(path) ? "jpeg" : "png"};base64,${r.data_b64}`); }).catch(() => { if (alive) setSrc(""); });
    return () => { alive = false; };
  }, [path]);
  return <div className="kd-seal-preview">{src ? <img src={src} alt="관인·서명 그림" /> : <span className="kd-small kd-muted">없음</span>}</div>;
}

export function OrgSection() {
  const mark = useSectionMark("set-org");
  const { settings, saveSettings, toast, uiMode } = useApp();
  const easy = uiMode === "easy";
  const meta = useGongmunMeta();
  const [org, setOrg] = useState<Org>(settings!.org);
  const lk = useLocked();
  const lp = (label: string, k: keyof Org) => lockProps(label, lk(`org.${k}`));
  const [saving, setSaving] = useState(false);
  const dayId = useId();
  const dayIds = { box: `${dayId}-box`, hint: `${dayId}-hint`, warn: `${dayId}-warn` };
  // 저장된 내 기관 정보가 바뀔 때만 입력을 맞춘다 (다른 구획을 저장해도 여기 고치던 것은 남는다)
  const savedOrg = JSON.stringify(settings!.org);
  useEffect(() => { setOrg(JSON.parse(savedOrg) as Org); }, [savedOrg]);
  const set = <K extends keyof Org>(k: K, v: Org[K]) => setOrg((o) => ({ ...o, [k]: v }));
  const dirty = JSON.stringify(org) !== JSON.stringify(settings!.org);

  const save = async () => {
    setSaving(true);
    const ok = !!(await saveSettings({ org }));
    if (ok) { toast("내 기관 정보를 저장했습니다", "success"); orgCorpusChanged(); } // 기안문 견본 표어는 기관 이름이 같을 때만
    setSaving(false);
    return ok;
  };
  useDirtyMark("set-org", "내 기관 정보", dirty, save, () => setOrg(JSON.parse(savedOrg) as Org));

  const fax = <TextField {...lp("팩스", "fax")} value={org.fax} onChange={(v) => set("fax", v)} />;
  const homepage = <TextField {...lp("누리집", "homepage")} value={org.homepage} onChange={(v) => set("homepage", v)} />;
  const address = <div className="kd-span2"><TextField {...lp("주소", "address")} value={org.address} onChange={(v) => set("address", v)} /></div>;
  const docNo = <TextField {...lp("문서번호 앞부분", "doc_number_prefix")} hint="예: 총무과-" value={org.doc_number_prefix} onChange={(v) => set("doc_number_prefix", v)} />;
  const approval = (
    <Field label={lp("결재선", "approval_line").label} hint="결재란에 왼쪽부터 이 순서로 들어갑니다. 첫 칸을 담당·기안자처럼 기안자 자리로 적으면 기안문 끝 결재선에는 그 칸 대신 내 직위와 이름이 들어갑니다">
      <ApprovalLine value={org.approval_line} onChange={(v) => set("approval_line", v)} disabled={lk("org.approval_line")} />
    </Field>
  );

  // 받은 공문 기한 셈에 더 뺄 쉬는 날 (관공서 공휴일·대체공휴일은 앱이 계산한다). 한 줄에 하나, 고치는 동안 빈 줄도 둔다.
  // 손으로 고친 settings.json 의 글자 아닌 항목도 글로 보인다
  const days = (Array.isArray(org.holidays) ? org.holidays : []).map(String);
  // 칸 이름·안내·틀린 줄 알림을 글 칸에 잇는다: 예전엔 aria-label 만 있어 화면 읽기 프로그램이 안내와 틀린 줄 알림을 읽지 않았다(64차)
  const holidayLines = days.map((l, i) => ({ l: l.trim(), n: i + 1 })).filter((x) => x.l);
  const wrongDays = holidayLines.filter((x) => !parseExtraHoliday(x.l));
  const tooMany = holidayLines.length > MAX_HOLIDAYS;
  const holidays = (
    <Field label={lp("더 쉬는 날", "holidays").label} htmlFor={dayIds.box}>
      <textarea id={dayIds.box} className="kd-textarea" rows={3} style={{ maxWidth: 320 }} value={days.join("\n")} disabled={lk("org.holidays")}
        aria-describedby={[dayIds.hint, wrongDays.length || tooMany ? dayIds.warn : ""].filter(Boolean).join(" ")}
        aria-invalid={wrongDays.length > 0 || tooMany} placeholder="2026-06-03 지방선거"
        onChange={(e) => set("holidays", e.target.value.split("\n"))}
        onBlur={() => set("holidays", days.map((l) => l.trim()).filter(Boolean))} />
      <p className="kd-field-hint" id={dayIds.hint}>
        선거일·임시공휴일처럼 앱이 계산하지 못하는 날을 한 줄에 하나씩 적습니다({MAX_HOLIDAYS}줄까지). 예: 2026-06-03 지방선거. 받은 공문 기한의 근무일 셈에서 뺍니다
      </p>
      {(wrongDays.length > 0 || tooMany) && (
        <div id={dayIds.warn}>
          <Note tone="warn">
            {tooMany && `${MAX_HOLIDAYS}줄까지 넣을 수 있습니다(지금 ${holidayLines.length}줄). 줄인 뒤 저장하세요. `}
            {wrongDays.length > 0 && `${wrongDays.slice(0, 3).map((x) => `${x.n}번째 줄(${x.l.length > 30 ? `${x.l.slice(0, 30)}…` : x.l})`).join(", ")}${wrongDays.length > 3 ? ` 외 ${wrongDays.length - 3}줄` : ""}은 날짜로 읽지 못해 셈에서 뺍니다. 날짜는 2026-06-03처럼 연-월-일로 줄 맨 앞에 적고, 한 줄은 ${MAX_HOLIDAY_LINE}자까지입니다.`}
          </Note>
        </div>
      )}
    </Field>
  );

  return (
    <Section id="set-org" mark={mark} title="내 기관 정보" sub="서식의 기관명·부서·담당자·전화 칸과 공문 머리·끝, 결재란, 도장에 자동으로 들어갑니다. 이 PC에만 저장됩니다."
      aside={<>{dirty && <UnsavedBadge />}<Button onClick={() => void save()} disabled={!dirty || saving}><Save size={14} /> {saving ? "저장하는 중" : "저장"}</Button></>}>
      <div className="kd-fieldgrid">
        <TextField {...lp("기관명", "name")} value={org.name} onChange={(v) => set("name", v)} placeholder="예: 가온시" />
        <TextField {...lp("부서", "dept")} value={org.dept} onChange={(v) => set("dept", v)} placeholder="예: 총무과" />
        <TextField {...lp("직위", "position")} value={org.position} onChange={(v) => set("position", v)} placeholder="예: 주무관" />
        <TextField {...lp("이름", "person")} value={org.person} onChange={(v) => set("person", v)} />
        <TextField {...lp("전화", "phone")} value={org.phone} onChange={(v) => set("phone", v)} placeholder="02-000-0000" />
        {!easy && fax}
        <TextField {...lp("전자우편", "email")} value={org.email} onChange={(v) => set("email", v)} />
        {!easy && <>{homepage}{address}{docNo}</>}
        <SelectField {...lp("기관 서식", "agency")} hint="글꼴·여백·머리글을 기관 방식대로" value={org.agency} onChange={(v) => set("agency", v)}
          options={[{ value: "", label: "공통 서식" }, ...(meta?.agencies ?? []).filter((a) => a !== "공통").map((a) => ({ value: a, label: a }))]} />
      </div>
      <div className="mt-5 grid gap-6" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))" }}>
        {!easy && approval}
        {!easy && holidays}
        <Field label={lp("관인·서명 그림 (PNG)", "seal_image").label} hint="배경이 투명한 PNG가 깔끔합니다">
          <div className="flex items-center gap-3">
            <SealPreview path={org.seal_image} />
            <div className="flex flex-col gap-1.5 min-w-0">
              <span className="kd-path">{org.seal_image ? baseName(org.seal_image) : "고르지 않음"}</span>
              {!lk("org.seal_image") && <div className="flex gap-2">
                <Button variant="secondary" size="sm" onClick={() => void pickFiles({ multiple: false, filters: FILTERS.image }).then((p) => p[0] && set("seal_image", p[0]))}><ImagePlus size={13} /> 고르기</Button>
                {org.seal_image && <Button variant="ghost" size="sm" onClick={() => set("seal_image", "")}>빼기</Button>}
              </div>}
            </div>
          </div>
        </Field>
      </div>
      {easy && (
        // 쉬운 화면: 자주 안 바꾸는 칸은 접어 둔다 (값은 그대로 저장·사용)
        <Advanced title="더 넣을 정보">
          <div className="kd-fieldgrid">{fax}{homepage}{address}{docNo}</div>
          {approval}
          {holidays}
        </Advanced>
      )}
      <ReceiptTemplate />
    </Section>
  );
}
