/** 경로·형식·크기·시간 표기 도우미 */

import type { DocFormat } from "./contract";

export function baseName(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).pop() ?? path;
}

export function dirName(path: string): string {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (i <= 0) return "";
  // 드라이브 맨 위의 파일("D:\\보고.hwpx")은 구분자까지 "D:\\" 로: "D:" 는 Windows 에서 그 드라이브의 현재 폴더를 뜻하는 상대 경로라
  // 엔진이 받지 않는다(저장 폴더·폴더 열기로 넘기면 "상대 경로(D:)는 … 쓸 수 없습니다")
  return /^[A-Za-z]:$/.test(path.slice(0, i)) ? path.slice(0, i + 1) : path.slice(0, i);
}

/** 덮어쓰기 전 앞 판을 어디에 남겼는지 알리는 글 (편집기 저장과 같은 글). 설정한 백업 폴더에 남겼으면 그 폴더도 (원본 옆에서 찾다가 없다고 여겼다) */
export function backupNotice(backupPath: string, savedPath: string): string {
  return `덮어쓰기 전 파일을 ${dirName(backupPath) !== dirName(savedPath) ? `백업 폴더(${dirName(backupPath)})에 ` : ""}${baseName(backupPath)} 이름으로 남겼습니다`;
}

/** 폴더 경로가 쓰는 구분자(\ 또는 /)를 따라 붙인다 */
/** 같은 파일인지 견줄 열쇠: 한글 이름의 조합 방식(맥 끌어 놓기·Finder 는 NFD, 열기 창은 NFC)과 Windows 대소문자·구분자 차이는 같은 파일.
 *  파일을 읽을 때는 원래 경로를 쓴다 (엔진의 경로 열쇠 idOf 와 같은 규칙) */
export function pathKey(p: string): string {
  const n = p.normalize("NFC");
  return /^[A-Za-z]:[\\/]|^\\\\/.test(n) ? n.replace(/\//g, "\\").toLowerCase() : n;
}

export function joinPath(dir: string, name: string): string {
  if (!dir) return name;
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  return dir.endsWith(sep) ? dir + name : `${dir}${sep}${name}`;
}

export function stem(name: string): string {
  return baseName(name).replace(/\.[^.]+$/, "");
}

export function extOf(name: string): string {
  const m = /\.([^./\\]+)$/.exec(name);
  return m ? m[1].toLowerCase() : "";
}

const EXT_FORMAT: Record<string, DocFormat> = {
  hwp: "hwp", hwpx: "hwpx", hml: "hwpml", hwpml: "hwpml", pdf: "pdf",
  xls: "xls", xlsx: "xlsx", docx: "docx", pptx: "pptx",
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", bmp: "image", tif: "image", tiff: "image",
  md: "md", txt: "txt", csv: "csv",
};

export function formatOf(path: string): DocFormat {
  return EXT_FORMAT[extOf(path)] ?? "unknown";
}

/** 여러 파일 화면의 그림 도구만 받는 그림 (엔진이 문서로는 읽지 못한다) */
export const isBmp = (path: string): boolean => extOf(path) === "bmp";

export const FORMAT_LABEL: Record<DocFormat, string> = {
  hwp: "HWP", hwp3: "HWP 3", hwpx: "HWPX", hwpml: "HWPML", pdf: "PDF", xls: "XLS", xlsx: "XLSX",
  docx: "DOCX", pptx: "PPTX", image: "그림", md: "MD", txt: "TXT", csv: "CSV", unknown: "기타",
};

/** 쉬운 이름 (형식 이름을 모르는 사람용) */
export const FORMAT_KIND: Record<DocFormat, string> = {
  hwp: "한글 문서", hwp3: "옛 한글 문서", hwpx: "한글 문서", hwpml: "한글 문서", pdf: "PDF 문서",
  xls: "엑셀 표", xlsx: "엑셀 표", docx: "워드 문서", pptx: "파워포인트", image: "그림 파일",
  md: "글 파일", txt: "글 파일", csv: "표 파일", unknown: "파일",
};

export type FormatFamily = "hwp" | "pdf" | "xlsx" | "doc" | "ppt" | "img" | "txt";

export function formatFamily(f: DocFormat): FormatFamily {
  switch (f) {
    case "hwp": case "hwp3": case "hwpx": case "hwpml": return "hwp";
    case "pdf": return "pdf";
    case "xls": case "xlsx": case "csv": return "xlsx";
    case "docx": return "doc";
    case "pptx": return "ppt";
    case "image": return "img";
    default: return "txt";
  }
}

/** 한글 편집기(rhwp)로 열 수 있는 형식 */
export function isHangul(f: DocFormat): boolean {
  return f === "hwp" || f === "hwpx" || f === "hwpml";
}

export function fileSize(bytes: number): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)}GB`;
}

export function num(n: number): string {
  return n.toLocaleString("ko-KR");
}

/** 쪽 수 표시. 한글이 줄 배치 정보를 저장하지 않은 한글 문서는 엔진이 어림으로 세어(page_estimated) "약 n쪽" */
export function pagesLabel(info: { page_count?: number; page_estimated?: boolean }): string {
  return info.page_count ? `${info.page_estimated ? "약 " : ""}${num(info.page_count)}쪽` : "";
}

export function timeAgo(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "방금";
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  // "어제"는 지난 시간이 아니라 달력 날짜로 (수요일 새벽 1시에 본 월요일 밤 11시는 26시간 전이지만 그저께다)
  const day = (t: number) => { const x = new Date(t); x.setHours(0, 0, 0, 0); return x.getTime(); };
  if (Math.round((day(now) - day(ms)) / 86_400_000) === 1) return "어제";
  // 날짜는 기한(dueText)·판 목록과 같은 공문 표기로, 해가 다르면 해까지 ("12월 20일"만 보여 작년 것이 이번 달 것으로 읽혔다)
  const d = new Date(ms);
  const md = `${d.getMonth() + 1}. ${d.getDate()}.`;
  return d.getFullYear() === new Date(now).getFullYear() ? md : `${d.getFullYear()}. ${md}`;
}

/** 공문서 날짜 표기 2026. 10. 10. */
export function gongmunDate(d = new Date()): string {
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
}

/** 파일명 규칙 제안: 날짜_부서_제목 */
export function suggestFileName(title: string, dept: string, d = new Date()): string {
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const clean = (s: string) => s.replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").trim();
  return [ymd, clean(dept), clean(title)].filter(Boolean).join("_");
}

/** 글자 수 통계 (공백 포함·제외, 원고지 200자 매수) */
export function charStats(text: string) {
  const withSpaces = text.replace(/\r?\n/g, "").length;
  const noSpaces = text.replace(/\s/g, "").length;
  return { withSpaces, noSpaces, manuscript: Math.ceil(withSpaces / 200) };
}

/** 쪽 번호 배열 → "1-3,5" */
export function toRanges(pages: number[]): string {
  const s = [...new Set(pages)].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    out.push(i === j ? `${s[i]}` : `${s[i]}-${s[j]}`);
    i = j;
  }
  return out.join(",");
}
