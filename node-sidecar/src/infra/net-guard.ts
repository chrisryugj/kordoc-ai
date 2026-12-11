/** 폐쇄망 모드 통신 관문 — 앱이 밖으로 나가는 모든 요청은 여기를 지난다
 *
 * 폐쇄망 모드면 사설·루프백 주소(기관 내부 LLM 서버, 이 PC 의 Ollama)만 허용한다.
 * 호스트 이름은 DNS 로 풀어 실제 주소로 판정한다(내부 DNS 이름도 사설 주소면 통과).
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { getSettings } from './config.js';

/** kordoc 엔진의 외부 통신(모델 다운로드 등)도 같이 막도록 env 동기화 */
export function syncOfflineEnv(): void {
  if (getSettings().privacy.offline) process.env.KORDOC_OFFLINE = '1';
  else delete process.env.KORDOC_OFFLINE;
}

export function isPrivateAddress(addr: string): boolean {
  const a = addr.toLowerCase().replace(/^\[|\]$/g, '');
  if (a === '::1') return true;
  if (a.startsWith('::ffff:')) return isPrivateAddress(a.slice(7));
  if (isIP(a) === 6) return a.startsWith('fc') || a.startsWith('fd') || a.startsWith('fe80');
  const p = a.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return false;
  return (
    p[0] === 127 ||
    p[0] === 10 ||
    (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168) ||
    (p[0] === 100 && p[1] >= 64 && p[1] <= 127) // CGNAT — 기관 내부망에서 흔함
  );
}

export class OfflineBlockedError extends Error {
  constructor(target: string) {
    super(`폐쇄망 모드라 외부 주소(${target})로 보낼 수 없습니다. 설정에서 폐쇄망 모드를 끄거나 내부 주소를 쓰세요.`);
  }
}

// ── 외부 통신 기록 — 앱이 밖으로 나가려 한 시도를 전부 남긴다 (보안 화면·심사 시연용) ──

export interface NetLogEntry {
  at: string;
  host: string;
  /** 이 PC 밖(인터넷)인지 — 사설·루프백 주소는 false */
  external: boolean;
  allowed: boolean;
}

const MAX_LOG = 300;
const netLog: NetLogEntry[] = [];
let externalTotal = 0;

function record(host: string, external: boolean, allowed: boolean): void {
  netLog.push({ at: new Date().toISOString(), host, external, allowed });
  if (netLog.length > MAX_LOG) netLog.shift();
  if (external && allowed) externalTotal += 1;
}

/** 최근 기록과, 이번 엔진 실행에서 허용한 외부 요청 수. external_sent 필드는 호환용이며 전송 성공 여부를 세지 않는다. */
export function netLogSnapshot(): { entries: NetLogEntry[]; external_sent: number } {
  return { entries: [...netLog].reverse(), external_sent: externalTotal };
}

/** 이름을 풀었더니 127.0.0.1 이 아닌 루프백(127.x.y.z)이 나왔다 — 가짜 주소를 돌려주는 프록시(DNS)를 거친 것이라 그 통신은 밖으로 나간다 */
export const isFakeLoopback = (addr: string): boolean => /^127\./.test(addr) && addr !== '127.0.0.1';

/** 신호가 오면 기다리기를 그만둔다 (이름 풀기는 멈출 수 없어 뒤에서 끝까지 돈다. 결과는 버린다) */
function untilAborted<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

async function isExternalHost(host: string, signal?: AbortSignal): Promise<boolean> {
  if (host === 'localhost') return false;
  const bare = host.replace(/^\[|\]$/g, '');
  if (isIP(bare)) return !isPrivateAddress(bare);
  const addrs = await untilAborted(lookup(host, { all: true }).catch(() => []), signal);
  return addrs.length === 0 || addrs.some((x) => !isPrivateAddress(x.address) || isFakeLoopback(x.address));
}

/** 이 앱이 띄운 구독 프로그램(Claude Code·Codex)이 인터넷으로 나가기 전에 호출 — 기록을 남기고, 폐쇄망 모드면 throw.
 *  프로그램이 실제로 어느 주소로 가는지는 앱이 볼 수 없어, 그 회사의 대표 주소에 프로그램 이름을 붙여 적고 늘 외부로 센다 */
export function assertProgramEgress(host: string, via: string): void {
  const allowed = !getSettings().privacy.offline;
  record(`${host} (${via})`, true, allowed);
  if (!allowed) throw new OfflineBlockedError(host);
}

/** 구독 프로그램에 글을 보내기 바로 앞에 한 번 더 (기록 없이): 첫 확인 뒤 로그인·기능 확인(최대 수십 초) 사이에 폐쇄망을 켜도
 *  그대로 문서가 나갔다 */
export function assertStillOnline(host: string): void {
  if (getSettings().privacy.offline) throw new OfflineBlockedError(host);
}

/** 요청 전에 호출: 기록을 남기고, 폐쇄망 모드에서 외부 주소면 throw.
 *  signal: 요청의 시간 초과·멈추기. 주면 이름 풀기(DNS)를 그 안에서 기다린다(느린 기관 DNS 에 시간 초과가 듣지 않았다) */
export async function assertAllowed(url: string, signal?: AbortSignal): Promise<void> {
  const host = new URL(url).hostname;
  const external = await isExternalHost(host, signal);
  const allowed = !(external && getSettings().privacy.offline);
  record(host, external, allowed);
  if (!allowed) throw new OfflineBlockedError(host);
}

/** 다른 AI 프로그램(MCP: Claude Code·Codex·Claude·Cursor 등)에 문서를 내줄 수 없는 까닭. 내줘도 되면 null.
 *  그 프로그램이 받은 문서를 어디로 보내는지 앱은 볼 수 없다(대부분 인터넷 AI). 그래서 폐쇄망 모드거나
 *  기관이 구독 계정 AI 보내기를 꺼서 잠갔으면, 앱 안 AI 와 같은 선에서 MCP 도구도 막는다 */
export function mcpBlocked(): string | null {
  const s = getSettings();
  if (s.privacy.offline) return '폐쇄망 모드라 다른 AI 프로그램(MCP)에서 KorDoc AI 도구를 쓸 수 없습니다. 문서 내용이 그 프로그램을 거쳐 인터넷으로 나갈 수 있어서입니다. 설정 › 보안에서 폐쇄망 모드를 끄거나 기관 정보통신 담당자에게 문의하세요.';
  if (!s.ai.allow_subscription && s.policy?.locked.includes('ai.allow_subscription')) {
    return '기관 설정이 구독 계정 AI로 문서 보내기를 막아 두어 다른 AI 프로그램(MCP)에서도 KorDoc AI 도구를 쓸 수 없습니다. 기관 정보통신 담당자에게 문의하세요.';
  }
  return null;
}
