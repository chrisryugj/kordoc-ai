/** 최근 문서 — 이 PC 화면 편의용 기록 (브라우저 저장소, 없어도 동작) */

import type { DocFormat } from "./contract";
import { pathKey } from "./format";

export interface RecentDoc {
  path: string;
  name: string;
  format: DocFormat;
  at: number;
}

const KEY = "kordoc-recent";
const MAX = 12;
/** 최근 문서를 적지 않는다 (여럿이 쓰는 PC: 설정 › 보안에서 끔) */
export const RECENT_OFF = "kordoc-recent-off";
export const recentOff = (): boolean => readPref<boolean>(RECENT_OFF, false) === true;

export function loadRecent(): RecentDoc[] {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as RecentDoc[]) : [];
    return Array.isArray(list) ? list.slice(0, MAX) : [];
  } catch {
    return [];
  }
}

export function saveRecent(list: RecentDoc[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
  } catch {
    /* 저장소를 못 쓰면 이번 실행 동안만 기억 */
  }
}

/** 붙여 넣은 글·그림으로 앱이 만든 임시 파일(7일 뒤 지운다): 최근 문서에 넣으면 진짜 문서를 밀어내고 지워진 줄로 남았다 */
const TEMP_PASTE = /[\\/]kordoc-ai[\\/]clipboard_\d+\.\w+$/i;

export function pushRecent(list: RecentDoc[], docs: RecentDoc[]): RecentDoc[] {
  const fresh = docs.filter((d) => !TEMP_PASTE.test(d.path));
  const paths = new Set(fresh.map((d) => pathKey(d.path)));
  return [...fresh, ...list.filter((d) => !paths.has(pathKey(d.path)))].slice(0, MAX);
}

/** 화면 기본값 같은 작은 기록용 */
export function readPref<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function writePref(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 무시 */
  }
}
