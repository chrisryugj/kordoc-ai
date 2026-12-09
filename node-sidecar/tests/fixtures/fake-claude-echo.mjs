#!/usr/bin/env node
// 시험용 가짜 Claude Code (49차): 받은 사용자 글(이미 가린 글)을 그대로 답으로 돌려준다.
// 앱이 띄우는 길(기관 배포 설정의 cli_path)로 띄우므로 자식 환경은 허용 목록뿐이라 FAKE_* 설정을 받지 않는다
const args = process.argv.slice(2);
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
if (args[0] === '--version') { process.stdout.write('2.1.302 (Claude Code)\n'); process.exit(0); }
if (args[0] === 'auth') { process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max' })); process.exit(0); }
let input = '';
process.stdin.setEncoding('utf-8');
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  const line = JSON.parse(input.split('\n').filter(Boolean)[0]);
  const text = line.message.content.at(-1).text;
  out({ type: 'system', subtype: 'init', tools: [], mcp_servers: [], apiKeySource: 'none', model: 'claude-test' });
  out({ type: 'result', subtype: 'success', is_error: false, result: text });
});
