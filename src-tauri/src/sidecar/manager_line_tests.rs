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
