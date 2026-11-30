#!/usr/bin/env node
'use strict';

// 发版验证：五个场景跑一遍，全过才算可发。
// 用法：node test/release.js [--keep]

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const EGO = path.join(__dirname, '..', 'bin', 'ego.js');
const MOCK = path.join(__dirname, 'mock-doubao.js');
const keep = process.argv.includes('--keep');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ego-release-'));
const home = path.join(base, 'home');
const root = path.join(base, 'proj');
fs.mkdirSync(home, { recursive: true });

const results = [];

function run(args, extra = {}) {
  const r = spawnSync('node', [EGO].concat(args), {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, EGO_DOUBAO_BIN: MOCK, MOCK_STATE: path.join(base, 'state.json'), ...extra },
    timeout: 180000,
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch (e) {
    /* 非 JSON */
  }
  return { code: r.status, out: r.stdout || '', err: r.stderr || '', json };
}

function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${!cond && detail ? `  ← ${detail}` : ''}`);
}

run(['init', '--root', root, '--parallel', '3', '--depth', '3', '--timeout', '3']);

// 1. 槽位复用：同一个部门接两轮活，会话 ID 不变
{
  const p = run(['new', '槽位复用验证', '--name', 'slot']).json.project;
  run(['org', 'init', p]);
  const a = run(['open', p, '--task', '第一轮调研', '--slot', '调研部']);
  const c1 = run(['collect', p, '调研部']);
  const b = run(['open', p, '--task', '第二轮调研', '--slot', '调研部']);
  const c2 = run(['collect', p, '第二轮调研']);
  check('槽位复用：两轮同一个会话', a.code === 0 && b.code === 0 && a.json.session_id && a.json.session_id === b.json.session_id, `${a.out}${b.out}`);
  check('槽位复用：两轮都验收通过', c1.code === 0 && c2.code === 0 && c2.json.verdict === 'pass', `${c1.out}${c2.out}`);
}

// 2. 小项目文件调研：读项目现状，结论落 board
{
  const p = run(['new', '小项目文件调研', '--name', 'small']).json.project;
  fs.writeFileSync(path.join(root, p, 'notes.md'), '# 现状\n- 三个文件\n');
  run(['open', p, '--task', '调研项目现状']);
  const c = run(['collect', p, '调研项目现状']);
  const board = fs.readFileSync(path.join(root, p, 'board.md'), 'utf8');
  check('小项目文件调研：收得回且落黑板', c.code === 0 && c.json.verdict === 'pass' && board.includes('调研项目现状'), c.out + c.err);
}

// 3. 反转脚本开发与自测：写文件 + 独立验收命令
{
  const p = run(['new', '反转脚本开发与自测', '--name', 'rev']).json.project;
  run(['open', p, '--task', '写文件并开发反转脚本']);
  const c = run(['collect', p, '写文件并开发反转脚本', '--verify', 'test -f output.txt']);
  const v = run(['deliver', p, '--json']);
  check('反转脚本：自测命令通过', c.code === 0 && c.json.verdict === 'pass' && c.json.verified === true, c.out + c.err);
  check('反转脚本：产物进交付清单', v.code === 0 && v.json.items.some((i) => i.path === 'output.txt'), v.out + v.err);
}

// 4. 读取 AGENTS.md 并回复：公约真的被读
{
  const p = run(['new', '读取AGENTS并回复', '--name', 'agents']).json.project;
  const hasAgents = fs.existsSync(path.join(root, p, 'AGENTS.md'));
  run(['open', p, '--task', '读取AGENTS.md并回复']);
  const c = run(['collect', p, '读取AGENTS.md并回复']);
  check('读取 AGENTS.md：项目自带公约', hasAgents);
  check('读取 AGENTS.md：按四行回执回复', c.code === 0 && c.json.verdict === 'pass' && c.json.missing_fields.length === 0, c.out + c.err);
}

// 5. 正常：一个普通任务从头走到尾
{
  const p = run(['new', '正常流程', '--name', 'plain']).json.project;
  run(['open', p, '--task', '普通一轮']);
  const c = run(['collect', p, '普通一轮']);
  const s = run(['status', p]);
  check('正常：投递到验收全通', c.code === 0 && c.json.verdict === 'pass' && c.json.status === 'done', c.out + c.err);
  check('正常：进度可读', s.code === 0 && s.out.includes(p), s.out + s.err);
}

// 收尾：清场（逐个项目清，再删目录）
for (const d of fs.readdirSync(root)) {
  if (fs.statSync(path.join(root, d)).isDirectory()) run(['purge', d, '--all', '--yes']);
}
const roster = run(['roster', '--json']);
const cnt = roster.json ? (roster.json.items || roster.json.sessions || []).length : -1;
check('收尾：没有留下测试会话', cnt === 0, String(cnt));

const failed = results.filter((r) => !r.ok);
console.log('');
console.log(`${results.length - failed.length}/${results.length} 项通过`);
if (!keep) fs.rmSync(base, { recursive: true, force: true });
else console.log('现场保留：' + base);
if (failed.length) {
  console.log('未过：' + failed.map((f) => f.name).join('、'));
  process.exit(1);
}
