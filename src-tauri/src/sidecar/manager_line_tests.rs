//! 97차 k15: 엔진이 낸 응답 줄을 Rust(serde_json)가 읽지 못하면 그 줄을 버리기만 해서, 기다리던 호출이 응답 상한(30분~6시간)까지 매달렸다.
//! 엔진은 글 값의 짝 없는 서로게이트만 고쳐 보내고(main.ts wellFormed) 객체 열쇠는 그대로 낸다: 글자 중간에서 잘린 칸 이름이 열쇠인 답,
//! 128겹 넘게 겹친 값이 그런 줄이다. 실제 엔진과 같은 방식으로 쓰는 가짜 엔진으로 본다

use super::*;

#[test]
fn lone_surrogate_escapes_are_mended_and_pairs_kept() {
    // 짝 없는 앞·뒤 서로게이트만 바꾼다. 짝이 맞는 것(😀), 다른 이스케이프, 글자 그대로의 "\ud83d"(역슬래시를 이스케이프한 것)는 그대로
    assert_eq!(mend_surrogates(r#"{"성명\ud83d":"a\ude00b"}"#).as_deref(), Some(r#"{"성명\ufffd":"a\ufffdb"}"#));
    assert_eq!(mend_surrogates(r#"{"k":"\ud83d\u0041\n"}"#).as_deref(), Some(r#"{"k":"\ufffd\u0041\n"}"#));
    for whole in [r#"{"k":"\ud83d\ude00"}"#, r#"{"k":"C:\\ud83d\\x"}"#, r#"{"k":"\u00e9\"\\"}"#, r#"{"k":"\ud8"}"#, "{}"] {
        assert_eq!(mend_surrogates(whole), None, "{whole}");
    }
    assert!(!ENGINE_UNREADABLE.contains("프로세스 종료") && !ENGINE_UNREADABLE.contains('—') && !ENGINE_UNREADABLE.contains('–'));
}

#[test]
fn unreadable_line_becomes_an_error_for_its_call_only() {
    // 128겹 넘는 값: serde_json 이 거절한다. 줄 머리의 id 로 그 호출에 오류 답을 만든다
    let deep = format!(r#"{{"jsonrpc":"2.0","id":41,"result":{}1{}}}"#, "[".repeat(200), "]".repeat(200));
    let r = parse_line(&deep).expect("id 를 읽을 수 있는 줄");
    assert_eq!(r.id, Some(41));
    assert_eq!(r.extract_result().err().map(|e| e.to_string()), Some(format!("JSON-RPC error: {ENGINE_UNREADABLE}")));
    // 알림·엔진 것이 아닌 줄은 예전대로 버린다
    for junk in ["Debugger listening on ws://127.0.0.1", r#"{"jsonrpc":"2.0","method":"progress","params":{"message":"\ud8"}}"#, r#"{"jsonrpc":"2.0","id":x}"#] {
        assert!(parse_line(junk).is_none(), "{junk}");
    }
}

#[cfg(unix)]
#[test]
fn unreadable_answers_end_the_call_at_once() {
    let _env = FAKE_ENGINE_ENV.lock().unwrap_or_else(|e| e.into_inner());
    let node = std::process::Command::new("which").arg("node").output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
    if node.is_empty() {
        println!("node 가 없어 건너뜀");
        return;
    }
    std::env::set_var("KORDOC_NODE_PATH", &node);
    let dir = std::env::temp_dir().join(format!("kordoc-line-engine-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("dist")).unwrap();
    std::fs::create_dir_all(dir.join("node_modules")).unwrap();
    // 응답은 실제 엔진(main.ts writeResponse)과 같은 방식으로 쓴다: 글 값만 toWellFormed.
    // ai_fill_suggest: 글자 중간에서 잘린 칸 이름이 열쇠인 답. doc_info: 200겹 겹친 값
    std::fs::write(
        dir.join("dist").join("main.js"),
        r#"const wellFormed = (_k, v) => (typeof v === 'string' ? v.toWellFormed() : v);
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }, wellFormed) + '\n');
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    let req;
    try { req = JSON.parse(line); } catch { continue; }
    if (req.method === 'ping') send(req.id, 'pong');
    if (req.method === 'ai_fill_suggest') send(req.id, { values: { ['성명 \u{20000}'.slice(0, 4)]: '홍길동', '직위 😀': '주무관 \u{20000}'.slice(0, 5) } });
    if (req.method === 'doc_info') { let v = 1; for (let n = 0; n < 200; n++) v = [v]; send(req.id, v); }
  }
});
process.stdin.on('end', () => process.exit(0));
"#,
    )
    .unwrap();
    std::env::set_var("KORDOC_SIDECAR_DIR", &dir);
    let soon = Duration::from_secs(5);

    tauri::async_runtime::block_on(async {
        let mgr = SidecarManager::new();
        mgr.start().await.expect("가짜 엔진 켜기");
        // 열쇠에 짝 없는 서로게이트가 든 답: 고쳐 읽어 그대로 돌려준다 (값은 엔진이 이미 고쳤다)
        let r = timeout(soon, mgr.call("ai_fill_suggest", None)).await.expect("읽지 못한 답을 기다리던 호출이 끝나지 않았다");
        let values = r.and_then(|r| r.extract_result()).expect("칸 채우기 답")["values"].clone();
        assert_eq!(values, serde_json::json!({ "성명 \u{FFFD}": "홍길동", "직위 😀": "주무관 \u{FFFD}" }));
        // 끝내 읽지 못하는 답: 그 호출만 바로 오류로 끝난다
        let r = timeout(soon, mgr.call("doc_info", None)).await.expect("읽지 못한 답을 기다리던 호출이 끝나지 않았다");
        let err = r.and_then(|r| r.extract_result()).err().map(|e| e.to_string()).unwrap_or_default();
        assert!(err.contains("답을 읽지 못했습니다"), "{err}");
        assert!(!mgr.busy());
        assert!(mgr.answers_ping(Duration::from_secs(2)).await, "엔진은 그대로 답한다");
        mgr.stop().await;
    });
    let _ = std::fs::remove_dir_all(&dir);
}

/// 97차 k17: 읽지 못한 줄에서 id 를 줄 머리로만 읽는지. 결과 글·값 안의 "id":123, 아주 긴 줄, id 가 수가 아닌 응답이
/// 다른 호출을 오류로 끝내지 않아야 한다 (다른 호출의 id 를 집으면 멀쩡히 돌던 일이 "답을 읽지 못했습니다" 로 끝난다)
#[test]
fn unreadable_line_never_ends_another_call() {
    // 128겹 넘는 값이 든 줄(serde_json 이 거절)
    let deep = |id: &str, inner: &str| format!(r#"{{"jsonrpc":"2.0","id":{id},"result":{}{inner}{}}}"#, "[".repeat(200), "]".repeat(200));
    // 결과 안에 다른 id 가 글과 열쇠로 들어 있어도 줄 머리의 id 만 본다
    let r = parse_line(&deep("7", r#"{"text":"{\"jsonrpc\":\"2.0\",\"id\":123}","id":456}"#)).expect("줄 머리 id");
    assert_eq!(r.id, Some(7));
    assert!(r.error.is_some() && r.result.is_none());
    // 아주 긴 줄 (64MB 글 값)
    let long = deep("8", &format!(r#""{}""#, "가".repeat(64 << 20 >> 2)));
    assert_eq!(parse_line(&long).and_then(|r| r.id), Some(8));
    // 알림(id 없음)은 params 안에 id 가 있어도 어느 호출의 것도 아니다
    let note = format!(r#"{{"jsonrpc":"2.0","method":"progress","params":{{"request_id":9,"id":9,"deep":{}1{}}}}}"#, "[".repeat(200), "]".repeat(200));
    assert!(parse_line(&note).is_none());
    // id 가 글자열·null·음수·u64 를 넘는 수인 줄은 어느 호출의 것도 아니다 (엔진은 앱이 매긴 수를 그대로 돌려준다)
    for id in [r#""9""#, "null", "-9", "99999999999999999999999", "true"] {
        assert!(parse_line(&deep(id, "1")).is_none(), "{id}");
        // 읽을 수 있는 줄이어도 id 가 수가 아니면 응답으로 받지 않는다
        assert!(parse_line(&format!(r#"{{"jsonrpc":"2.0","id":{id},"result":1}}"#)).and_then(|r| r.id).is_none(), "{id}");
    }
    // 읽을 수 있는 줄은 결과 글 안의 id 와 상관없이 제 id 로
    let ok = parse_line(r#"{"jsonrpc":"2.0","id":10,"result":{"note":"\"id\":123","id":456}}"#).expect("응답");
    assert_eq!((ok.id, ok.error.is_none()), (Some(10), true));
}
