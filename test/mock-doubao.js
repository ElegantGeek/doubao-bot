#!/usr/bin/env node
'use strict';

/**
 * 模拟 doubao CLI 的最小实现，用于离线验证 ego 的完整链路。
 * 由环境变量控制：
 *   MOCK_FAIL=auth|network     模拟失败
 *   MOCK_SLEEP=毫秒            模拟慢任务
 *   MOCK_STATE=路径            会话状态文件
 *   MOCK_NEW_ID_ON_FAIL=1      新建会话时失败
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const argv = process.argv.slice(2);
const stateFile = process.env.MOCK_STATE || path.join(os.tmpdir(), `mockstate-${process.ppid}.json`);
const state = (() => {
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch (e) {
    return { sessions: [], counter: 0 };
  }
})();
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));

const flagIndex = (n) => argv.indexOf(n);
const valueOf = (n) => {
  const i = flagIndex(n);
  return i >= 0 ? argv[i + 1] : undefined;
};

const sleep = (ms) => {
  const t = Date.now() + ms;
  while (Date.now() < t) {
    /* busy wait，保证被 kill 前真的在跑 */
  }
};

function out(text, code = 0) {
  process.stdout.write(text + '\n');
  process.exit(code);
}

function fail(msg, code = 1) {
  process.stderr.write(msg + '\n');
  process.exit(code);
}

// 帮助
if (flagIndex('--help') >= 0 || flagIndex('-h') >= 0) {
  out(`用法：doubao [选项]
  -C <目录>
  --resume [会话ID]
  -p <提示词>
  --model <ID>
  --effort none|minimal|low|medium|high|xhigh|max
  --permission-mode ask_always|ask_risky|always_allow
  --output-format text|json|stream-json
  --list --limit <数量> --json
  auth status [--verify]
  delete <会话ID> --yes`);
}

if (flagIndex('--version') >= 0) out('2.38.4-mock');

if (argv[0] === 'auth' && argv[1] === 'status') {
  if (process.env.MOCK_FAIL === 'auth') fail('未登录：401 unauthorized', 1);
  out('已登录，账号已通过验证');
}

if (argv[0] === 'delete') {
  const id = argv[1];
  state.sessions = state.sessions.filter((s) => s.session_id !== id);
  save();
  out('已删除');
}

if (flagIndex('--list') >= 0) {
  if (process.env.MOCK_FAIL === 'network') fail('service_unavailable: 连接共享服务超时，请稍后重试', 1);
  const limit = parseInt(valueOf('--limit') || '50', 10);
  const rows = state.sessions.slice(0, limit).map((s) => ({ session_id: s.session_id, title: s.title }));
  if (flagIndex('--json') >= 0) {
    out(JSON.stringify({ result: { count: rows.length, next_cursor: null, sessions: rows } }));
  }
  out(rows.map((r) => `${r.session_id}\t${r.title}`).join('\n'));
}

const prompt = valueOf('-p');
if (process.env.MOCK_FAIL === 'auth') fail('未登录：401 unauthorized', 1);
if (prompt === undefined) fail('缺少 -p 提示词', 2);
if (process.env.MOCK_FAIL === 'network') fail('service_unavailable: 连接共享服务超时，请稍后重试', 1);
if (process.env.MOCK_SLEEP) sleep(parseInt(process.env.MOCK_SLEEP, 10));

const cwd = valueOf('-C') || process.cwd();
const resumeId = valueOf('--resume');
const json = (valueOf('--output-format') || 'text') === 'json';

// 目录与记忆
fs.mkdirSync(cwd, { recursive: true });
const memoryFile = path.join(cwd, '.mock-memory.json');
const memory = (() => {
  try {
    return JSON.parse(fs.readFileSync(memoryFile, 'utf8'));
  } catch (e) {
    return { calls: 0 };
  }
})();
memory.calls += 1;
fs.writeFileSync(memoryFile, JSON.stringify(memory));

try {
  fs.appendFileSync(path.join(cwd, '.mock-prompts.log'), `--- ${new Date().toISOString()} ---\n${prompt}\n`);
} catch (e) {
  /* 忽略 */
}

let session;
if (resumeId) {
  session = state.sessions.find((s) => s.session_id === resumeId);
  if (!session) fail('会话不存在：invalid session', 3);
} else {
  state.counter += 1;
  session = { session_id: `sess_${String(state.counter).padStart(4, '0')}`, title: prompt.slice(0, 24), created: new Date().toISOString() };
  state.sessions.unshift(session);
  save();
}

// AGENTS.md 探针
const probe = prompt.match(/EGO_PROBE_[0-9a-f]+/);
let reply;
if (prompt.includes('AGENTS.md') && probe) {
  let content = '';
  try {
    content = fs.readFileSync(path.join(cwd, 'AGENTS.md'), 'utf8');
  } catch (e) {
    content = '';
  }
  reply = content.includes(probe[0]) ? `暗号是 ${probe[0]}` : '没找到 AGENTS.md 里的暗号';
} else if (prompt.includes('只回复两个字')) {
  reply = '正常';
} else if (prompt.includes('缺回执')) {
  reply = '结论：做了\n改动：无';
} else {
  // 需要落文件的场景：真的写一个文件，方便验证 diff
  const writesFile = prompt.includes('写文件') || prompt.includes('谎报');
  if (writesFile) {
    fs.writeFileSync(path.join(cwd, 'output.txt'), `generated at ${new Date().toISOString()}\nline2\nline3\n`);
  }
  const changeLine = prompt.includes('谎报') ? '改动：无' : writesFile ? '改动：output.txt:1-3' : '改动：无';
  reply = ['结论：完成了本轮任务', changeLine, '验收：mock 环境下跑通', '风险：无'].join('\n');
}

const rendered = `[${session.session_id}] ${reply}`;
if (json) {
  process.stdout.write(JSON.stringify({ type: 'session', session_id: session.session_id }) + '\n');
  process.stdout.write(JSON.stringify({ result: { session_id: session.session_id, text: rendered } }) + '\n');
  process.exit(0);
}
out(rendered);
