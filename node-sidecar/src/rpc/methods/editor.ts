/** RPC 메서드 — 내장 한글 편집기 (리드) */

import type { RpcRouter } from '../router.js';
import { startEditorServer } from '../../core/editor-server/index.js';
import { editorOpen, editorWrite } from '../../core/hwp-save/index.js';
import { recoveryDiscard, recoveryList, recoveryWrite } from '../../core/recovery/index.js';
import { wipeTracesQueued } from '../../core/privacy/wipe.js';
import { bool, registrar, reqPath, str } from './params.js';

export function registerEditor(router: RpcRouter): void {
  router.register('editor_server', () => startEditorServer());
  const reg = registrar(router);
  reg('editor_open', (p) => editorOpen(reqPath(p.path), bool(p.recover), typeof p.expect_mtime_ms === 'number' ? p.expect_mtime_ms : undefined, p.with_bytes !== false, str(p.expect_sha256)));
  reg('editor_write', (p) => editorWrite({
    path: reqPath(p.path), data_b64: String(p.data_b64 ?? ''), token: str(p.token), overwrite: bool(p.overwrite), backup: bool(p.backup), force: bool(p.force),
  }));
  reg('recovery_write', (p) => recoveryWrite({ path: reqPath(p.path), data_b64: String(p.data_b64 ?? ''), title: str(p.title), working: bool(p.working), base_sha256: str(p.base_sha256), ...(typeof p.base_mtime_ms === 'number' ? { base_mtime_ms: p.base_mtime_ms } : {}) }));
  reg('recovery_list', (p) => recoveryList(str(p.path)));
  reg('recovery_discard', (p) => recoveryDiscard(reqPath(p.path)));
  router.register('wipe_traces', () => wipeTracesQueued());
}
