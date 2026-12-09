#!/usr/bin/env node
// 시험용 가짜 Codex (49차): debug models·update 가 한 줄만 찍고 끝나지 않는다(느린 기관 프록시). 그 밖은 바로 끝난다
const args = process.argv.slice(2);
if (args[0] === '--version') { process.stdout.write('codex-cli 0.157.0\n'); process.exit(0); }
if (args[0] === 'login') { process.stderr.write('Logged in using ChatGPT\n'); process.exit(0); }
if ((args[0] === 'debug' && args[1] === 'models') || args[0] === 'update') { process.stdout.write('Checking...\n'); setInterval(() => {}, 1000); }
else process.exit(0);
