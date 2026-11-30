#!/usr/bin/env node
'use strict';

/**
 * ego —— 多会话总控的命令行。
 * 只依赖 Node 标准库：doubao CLI 本身就要求 Node ≥18，所以不增加任何运行时依赖。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const SKILL_DIR = path.resolve(__dirname, '..');
const TPL_DIR = path.join(SKILL_DIR, 'templates');
const HOME_EGO = path.join(os.homedir(), '.ego');
const GLOBAL_CFG = path.join(HOME_EGO, 'config.json');
const DOUBAO = process.env.EGO_DOUBAO_BIN || 'doubao';

const VERSION = '2.6.0';

const DEFAULTS = {
  root: path.join(os.homedir(), 'EGProjects'),
  naming: 'auto',
  confirm: ['acceptance_change', 'delete_overwrite', 'external_send', 'spend'],
  parallel: 3,
  depth: 3,
  timeout_min: 30,
  permission: 'ask_risky',
  effort: { research: 'low', implement: 'high', verify: 'medium' },
  model: { research: '', implement: '', verify: '' },
  lang: 'zh',
  report: 'start,blocked,deliver',
  scope: 'project_only',
  update: {
    url: '',          // GitHub Releases 或 123 云盘公开分享，二选一填
    root: '豆包BOT',   // 123pan 模式下项目文件夹名；分享根即项目根填 "."
    ttl_hours: 24,
  },
  output: 'json',
};

const STATUS = {
  queued: '排队中',
  running: '执行中',
  review: '待验收',
  done: '已完成',
  unknown: '结果未知',
  failed: '失败',
  rework: '待返工',
  closed: '已归档',
};

const EXIT = {
  ok: 0,
  badUsage: 2,
  badSession: 3,
  auth: 4,
  network: 5,
  badModel: 6,
  timeout: 7,
  needsConfirm: 10,
  queueFull: 11,
  depthLimit: 12,
  badReceipt: 13,
};

// ---------------------------------------------------------------- 基础设施

function iso(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function nowIso() {
  return new Date().toISOString();
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch (e) {
    return false;
  }
}

function readJson(p, fallback) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

function writeJson(p, v) {
  ensureDir(path.dirname(p));
  fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n', 'utf8');
}

function readFilelog(dir) {
  return readText(path.join(dir, '.ego', 'filelog.jsonl'), '')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch (e) {
        return null;
      }
    })
    .filter(Boolean);
}

function recentChanges(dir, excludeTask) {
  const map = new Map();
  for (const e of readFilelog(dir)) {
    if (excludeTask && e.task === excludeTask) continue;
    for (const p of e.paths || []) {
      const cur = map.get(p);
      if (!cur || String(e.at) > String(cur.at)) map.set(p, { task: e.task, at: e.at });
    }
  }
  return [...map.entries()]
    .map(([p, v]) => ({ path: p, ...v }))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, 8);
}

function staleBlock(dir, excludeTask) {
  const rows = recentChanges(dir, excludeTask);
  if (!rows.length) return '';
  return [
    '## 动手前先看现状',
    '以下文件在你上一次开工后被别的任务改过。以磁盘现状为准，不要按记忆里的旧版本改；要改先读文件。',
    ...rows.map((r) => `- ${r.path} ← ${r.task}（${String(r.at).slice(0, 16).replace('T', ' ')}）`),
    '',
  ].join('\n');
}

function claimedPaths(text) {
  const out = new Set();
  const re = /[\w./\\-]+\.[A-Za-z0-9]{1,8}/g;
  let m;
  while ((m = re.exec(String(text || '')))) out.add(m[0].replace(/^[.`]|`$/g, ''));
  return out;
}

function writeConflicts(dir, task, myPaths, sinceAt, claimed) {
  const hits = [];
  for (const e of readFilelog(dir)) {
    if (e.task === task) continue;
    if (sinceAt && String(e.at) < String(sinceAt)) continue;
    for (const p of e.paths || []) {
      if (myPaths.includes(p)) hits.push({ path: p, by: e.task, at: e.at, claimed: claimed.has(p) });
    }
  }
  return hits;
}

function appendBoard(boardPath, line) {
  const t = readText(boardPath, '');
  if (!t) {
    appendBoard(boardPath, line);
    return;
  }
  const lines = t.split('\n');
  const i = lines.findIndex((l) => l.startsWith('## 产物索引'));
  if (i < 0) {
    appendBoard(boardPath, line);
    return;
  }
  let j = lines.length;
  for (let k = i + 1; k < lines.length; k++) {
    if (lines[k].startsWith('## ')) {
      j = k;
      break;
    }
  }
  while (j > i + 1 && lines[j - 1].trim() === '') j--;
  lines.splice(j, 0, line);
  fs.writeFileSync(boardPath, lines.join('\n'), 'utf8');
}

function appendJsonl(p, v) {
  ensureDir(path.dirname(p));
  fs.appendFileSync(p, JSON.stringify(v) + '\n', 'utf8');
}

function readText(p, fallback = '') {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch (e) {
    return fallback;
  }
}

function die(msg, code = 1, detail = '') {
  const body = { ok: false, error: msg, code };
  if (detail) body.detail = detail;
  console.error(JSON.stringify(body, null, 2));
  process.exit(code);
}

function ok(obj) {
  console.log(JSON.stringify({ ok: true, ...obj }, null, 2));
}

function deepMerge(base, over) {
  const out = { ...base };
  for (const k of Object.keys(over || {})) {
    const v = over[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
      out[k] = deepMerge(base[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function loadGlobal() {
  return deepMerge(DEFAULTS, readJson(GLOBAL_CFG, {}));
}

function projectDirOf(p) {
  return path.join(p, '.ego');
}

function isProject(p) {
  return exists(path.join(p, '.ego', 'config.json'));
}

function registryPath() {
  return path.join(HOME_EGO, 'projects.json');
}

function registry() {
  return readRegistry();
}

function readRegistry() {
  const j = readJson(registryPath(), []);
  return Array.isArray(j) ? j : [];
}

function registerProject(dir, slug, goal) {
  const list = readRegistry().filter((p) => p.dir !== dir);
  list.unshift({ dir, slug, goal, at: nowIso() });
  writeJson(registryPath(), list);
}

function findProject(ref, cfg) {
  if (!ref) die('缺少项目名或项目路径', EXIT.badUsage);
  const direct = path.isAbsolute(ref) ? ref : path.resolve(cfg.root, ref);
  if (isProject(direct)) return direct;
  if (isProject(ref)) return path.resolve(ref);
  const reg = readRegistry();
  const exact = reg.find((p) => p.slug === ref || path.basename(p.dir) === ref);
  if (exact) {
    if (isProject(exact.dir)) return exact.dir;
    writeJson(registryPath(), registry().filter((p) => p.dir !== exact.dir));
    die(`项目目录已不存在：${exact.dir}`, EXIT.badUsage, '已从项目表剔除；目录可能被移动或删除了（/tmp 重启会清空）。旧会话仍在服务端，可用 ego roster 找回');
  }
  const fuzzy = reg.filter((p) => p.slug.includes(ref) || path.basename(p.dir).includes(ref));
  if (fuzzy.length === 1 && isProject(fuzzy[0].dir)) return fuzzy[0].dir;
  if (fuzzy.length > 1) die(`项目名不唯一：${fuzzy.map((p) => p.slug).join('、')}`, EXIT.badUsage);
  const root = path.resolve(cfg.root);
  if (exists(root)) {
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (e.isDirectory() && isProject(path.join(root, e.name)) && e.name.includes(ref)) {
        return path.join(root, e.name);
      }
    }
  }
  die(`找不到项目：${ref}`, EXIT.badUsage, '用 ego status 查看已登记项目，或传绝对路径');
}

function loadProject(dir) {
  const cfg = deepMerge(loadGlobal(), readJson(path.join(dir, '.ego', 'config.json'), {}));
  const meta = readJson(path.join(dir, '.ego', 'config.json'), {}).project || {};
  return { cfg, meta };
}

function sanitizeName(s) {
  return String(s)
    .replace(/[/\\:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 40);
}

function autoName(goal) {
  let g = String(goal);
  g = g.split(/[。；;.!?，,、\n]/)[0];
  g = g.replace(/^(我|你|他)?(想要|想|要|打算|准备)?(做|弄|搞|开发|实现|搭建|写|整)(一个|个)?/, '');
  g = g.replace(/^(一个|个)/, '');
  g = sanitizeName(g);
  if (!g) g = '未命名项目';
  if (g.length > 18) g = g.slice(0, 18);
  return `${iso()}-${g}`;
}

function uniqueDir(root, name) {
  let target = path.join(root, name);
  if (!exists(target)) return target;
  for (let i = 2; i < 100; i++) {
    target = path.join(root, `${name}-${i}`);
    if (!exists(target)) return target;
  }
  die('同名项目过多，请用 --name 指定', EXIT.badUsage);
}

function sessionsDir(dir) {
  return path.join(dir, '.ego', 'sessions');
}

function listSessions(dir) {
  const d = sessionsDir(dir);
  if (!exists(d)) return [];
  return fs
    .readdirSync(d)
    .filter((f) => f.endsWith('.json'))
    .map((f) => readJson(path.join(d, f), null))
    .filter(Boolean)
    .sort((a, b) => String(a.created).localeCompare(String(b.created)));
}

const META_FILES = new Set(['AGENTS.md', 'PROJECT.md', 'board.md', 'sessions.md', 'slots.md', 'ledger.jsonl', 'DELIVERY.md']);

function readDelivery(dir) {
  const d = readJson(path.join(dir, '.ego', 'delivery.json'), { items: {} });
  if (!d.items) d.items = {};
  return d;
}

function renderDeliveryMd(dir, d) {
  const head = ['# 交付清单', '', '> 由 ego 维护：`ego deliver confirm` 确认，`ego deliver drop` 移除。', '', '| 文件 | 大小 | 状态 | 来自任务 | 说明 |', '|---|---|---|---|---|'];
  const rows = Object.values(d.items)
    .filter((i) => exists(path.join(dir, i.path)))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .map((i) => {
      const st = fs.statSync(path.join(dir, i.path));
      const size = st.size > 1024 * 1024 ? `${(st.size / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(st.size / 1024))}KB`;
      return `| ${i.path} | ${size} | ${i.status} | ${i.by || '-'} | ${String(i.note || '').replace(/\|/g, '\\|')} |`;
    });
  fs.writeFileSync(path.join(dir, 'DELIVERY.md'), head.concat(rows, ['']).join('\n'), 'utf8');
}

function writeDelivery(dir, d) {
  writeJson(path.join(dir, '.ego', 'delivery.json'), d);
  renderDeliveryMd(dir, d);
}

function addDeliveryCandidates(dir, paths, task) {
  if (!paths.length) return;
  const d = readDelivery(dir);
  for (const p of paths) {
    if (META_FILES.has(p) || p.startsWith('.ego/')) continue;
    const cur = d.items[p];
    d.items[p] = { path: p, status: cur ? cur.status : '待确认', note: cur ? cur.note : '', by: task, at: nowIso() };
  }
  writeDelivery(dir, d);
}

function readSlots(dir) {
  return readJson(path.join(dir, '.ego', 'slots.json'), {});
}

function renderSlotsMd(dir, slots) {
  const head = ['# 固定槽位', '', '> 由 ego 维护。槽位是长期存在的会话，跨任务复用；不占一次性任务的并发名额。', '', '| 槽位 | 类型 | 职责 | 会话ID | 当前任务 | 状态 |', '|---|---|---|---|---|---|'];
  const rows = Object.values(slots).map((v) => {
    const sess = v.session_id ? readJson(path.join(sessionsDir(dir), `${v.name}.json`), {}) : {};
    return `| ${v.name} | ${v.kind} | ${String(v.scope || '').replace(/\|/g, '\\|').slice(0, 40)} | ${v.session_id || '未绑定'} | ${sess.label || '-'} | ${STATUS[sess.status] || (v.session_id ? '空闲' : '待启用')} |`;
  });
  fs.writeFileSync(path.join(dir, 'slots.md'), head.concat(rows, ['']).join('\n'), 'utf8');
}

function writeSlots(dir, slots) {
  writeJson(path.join(dir, '.ego', 'slots.json'), slots);
  renderSlotsMd(dir, slots);
}

function lockFile(dir, sid) {
  return path.join(dir, '.ego', 'locks', `${sid}.lock`);
}

function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function acquireLock(dir, sid, timeoutMin) {
  const f = lockFile(dir, sid);
  ensureDir(path.dirname(f));
  if (exists(f)) {
    const l = readJson(f, {});
    const ageMin = (Date.now() - Number(l.at || 0)) / 60000;
    if (l.pid && pidAlive(l.pid) && ageMin < Math.max(2, Number(timeoutMin) || 20)) {
      die(`会话 ${sid} 正被另一个进程（pid ${l.pid}）投递中；等它完成，或先 ego collect ${sid}`, EXIT.queueFull, '锁文件：.ego/locks');
    }
    try {
      fs.unlinkSync(f);
    } catch (e) {
      /* 忽略 */
    }
  }
  fs.writeFileSync(f, JSON.stringify({ pid: process.pid, at: Date.now(), host: os.hostname() }), 'utf8');
  return () => {
    try {
      fs.unlinkSync(f);
    } catch (e) {
      /* 忽略 */
    }
  };
}

function purgeOne(dir, s, remote = true) {
  let remoteDeleted = false;
  if (remote && s.session_id) {
    const r = runDoubao(['delete', s.session_id, '--yes'], { cwd: dir, timeoutMin: 2 });
    remoteDeleted = r.code === 0;
  }
  const sessFile = path.join(sessionsDir(dir), `${s.id}.json`);
  try {
    fs.unlinkSync(sessFile);
  } catch (e) {
    /* 已不存在 */
  }
  for (const sub of ['replies', 'logs']) {
    const d = path.join(dir, '.ego', sub);
    if (!exists(d)) continue;
    for (const f of fs.readdirSync(d)) {
      const hit = sub === 'replies' ? f.startsWith(`${s.id}-`) : f.includes(`-${s.id}-`);
      if (hit) {
        try {
          fs.unlinkSync(path.join(d, f));
        } catch (e) {
          /* 忽略 */
        }
      }
    }
  }
  appendJsonl(path.join(dir, 'ledger.jsonl'), {
    t: 'purge',
    at: nowIso(),
    task: s.id,
    session_id: s.session_id || '',
    remote_deleted: remoteDeleted,
    ephemeral: !!s.ephemeral,
  });
  renderSessionsMd(dir);
  try {
    renderSlotsMd(dir, readSlots(dir));
  } catch (e) {
    /* 忽略 */
  }
  return { task: s.id, session_id: s.session_id || '', remote_deleted: remoteDeleted };
}

function sleepMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch (e) {
    /* 忽略 */
  }
}

function jobPaths(dir, sid) {
  return {
    job: path.join(dir, '.ego', 'jobs', `${sid}.json`),
    done: path.join(dir, '.ego', 'jobs', `${sid}.done.json`),
  };
}

function startJob(dir, sid, prompt, kind, cfg, snapshotAt, before, resume) {
  const { job } = jobPaths(dir, sid);
  ensureDir(path.dirname(job));
  writeJson(job, {
    session: sid,
    resume: resume || null,
    prompt,
    kind,
    permission: cfg.permission,
    model: (cfg.model && cfg.model[kind]) || '',
    effort: (cfg.effort && cfg.effort[kind]) || '',
    timeout_min: cfg.timeout_min,
    output: cfg.output,
    at: nowIso(),
    snapshot_at: snapshotAt,
    snapshot: before,
  });
  const child = require('child_process').spawn(process.execPath, [__filename, '__job', dir, job], {
    detached: true,
    stdio: 'ignore',
    cwd: dir,
  });
  child.unref();
  return job;
}

function readJob(dir, sid) {
  const { job, done } = jobPaths(dir, sid);
  return { job: readJson(job, null), done: readJson(done, null), paths: { job, done } };
}

function finishJob(dir, sid) {
  const { paths } = readJob(dir, sid);
  try {
    fs.unlinkSync(paths.job);
  } catch (e) {
    /* 忽略 */
  }
  try {
    fs.unlinkSync(paths.done);
  } catch (e) {
    /* 忽略 */
  }
}

function settleJob(dir, s, opt) {
  const j = readJob(dir, s.id);
  if (!j.job && !j.done) return s;
  const limitMin = (j.job && j.job.timeout_min) || 20;
  const waitMs = opt['no-wait'] ? 0 : limitMin * 60000 + 15000;
  const started = Date.now();
  let done = j.done;

  while (!done && Date.now() - started < waitMs) {
    sleepMs(700);
    done = readJson(j.paths.done, null);
    if (!done && j.job) {
      const lock = readJson(lockFile(dir, s.id), {});
      if (lock.pid && !pidAlive(lock.pid) && Date.now() - Number(j.job.at ? Date.parse(j.job.at) : 0) > 120000) {
        break; // 进程已死且长时间无产出
      }
    }
  }

  if (done) {
    const seq = (s.seq || 0) + 1;
    const replyPath = path.join(dir, '.ego', 'replies', `${s.id}-${seq}.md`);
    fs.writeFileSync(replyPath, done.text || '（未取到回复）\n', 'utf8');
    const next = {
      ...s,
      seq,
      session_id: s.session_id || done.session_id || '',
      status: done.timed_out ? 'unknown' : 'review',
      updated: nowIso(),
      reply: path.relative(dir, replyPath).split(path.sep).join('/'),
      log: done.log || s.log || null,
      exit: done.exit,
      job: false,
    };
    finishJob(dir, s.id);
    try {
      fs.unlinkSync(lockFile(dir, s.id));
    } catch (e) {
      /* 忽略 */
    }
    if (next.slot && next.session_id) {
      const slots = readSlots(dir);
      if (slots[next.slot]) {
        slots[next.slot].session_id = slots[next.slot].session_id || next.session_id;
        slots[next.slot].updated = nowIso();
        writeSlots(dir, slots);
      }
    }
    saveSession(dir, next);
    appendJsonl(path.join(dir, 'ledger.jsonl'), {
      t: 'job.settled',
      at: nowIso(),
      task: s.id,
      session_id: next.session_id,
      exit: done.exit,
    });
    return next;
  }

  if (opt['no-wait']) return s;
  const next = { ...s, status: 'unknown', updated: nowIso(), job: true };
  saveSession(dir, next);
  appendJsonl(path.join(dir, 'ledger.jsonl'), { t: 'job.wait_timeout', at: nowIso(), task: s.id });
  return next;
}

function resolveSession(dir, ref) {
  const direct = readJson(path.join(sessionsDir(dir), `${ref}.json`), null);
  if (direct) return direct;
  return listSessions(dir).find((s) => s.task === ref || s.label === ref || s.slot === ref) || null;
}

function saveSession(dir, s) {
  writeJson(path.join(sessionsDir(dir), `${s.id}.json`), s);
  renderSessionsMd(dir);
  try {
    renderSlotsMd(dir, readSlots(dir));
  } catch (e) {
    /* 槽位文件缺失时忽略 */
  }
}

function renderSessionsMd(dir) {
  const rows = listSessions(dir);
  const head = ['# 会话清单', '', '> 由 ego 自动生成，不要手改。', '', '| 任务 | 槽位 | 状态 | 依赖 | 模型 | 会话ID | 最后结论 |', '|---|---|---|---|---|---|---|'];
  const body = rows.map((s) => {
    const last = (s.receipt && s.receipt['结论']) || s.note || '';
    return `| ${s.label || s.task} | ${s.slot || '-'} | ${STATUS[s.status] || s.status} | ${s.parent || '-'} | ${s.model || '默认'} | ${s.session_id || '未绑定'} | ${String(last).replace(/\|/g, '\\|').slice(0, 48)} |`;
  });
  fs.writeFileSync(path.join(dir, 'sessions.md'), head.concat(body, ['']).join('\n'), 'utf8');
}

// ---------------------------------------------------------------- 调用 doubao

function runDoubao(args, { timeoutMin = 30, input = null, cwd = process.cwd(), env = process.env } = {}) {
  const res = spawnSync(DOUBAO, args, {
    encoding: 'utf8',
    timeout: Math.max(0.02, timeoutMin) * 60 * 1000,
    maxBuffer: 128 * 1024 * 1024,
    cwd,
    input: input === null ? undefined : input,
    env,
  });
  const timedOut = !!(res.error && (res.error.code === 'ETIMEDOUT' || res.signal === 'SIGTERM'));
  return {
    code: typeof res.status === 'number' ? res.status : timedOut ? 124 : 1,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    timedOut,
    error: res.error ? String(res.error.message || res.error) : '',
  };
}

function classifyFailure(r) {
  if (r.timedOut) return 'timeout';
  const s = `${r.stderr}\n${r.stdout}`.toLowerCase();
  if (/未登录|not logged|unauthorized|\b401\b|请先登录/.test(s)) return 'auth';
  if (/service_unavailable|连接共享服务超时|timeout|timed out|网络/.test(s)) return 'network';
  if (/会话不存在|session not found|invalid session|no such session/.test(s)) return 'badSession';
  if (/模型|model|effort/.test(s)) return 'badModel';
  return 'unknown';
}

const CODE_OF = {
  auth: EXIT.auth,
  network: EXIT.network,
  badSession: EXIT.badSession,
  badModel: EXIT.badModel,
  timeout: EXIT.timeout,
};

const NEXT_ACTION = {
  auth: '运行 doubao login --qr=png，扫码后重试',
  network: '服务暂时不可达，稍后重试；先跑 ego doctor 确认',
  badSession: '会话ID失效：用 ego roster 核对，或 ego open 重开会话',
  badModel: '模型或强度不被该模型支持：跑 doubao model list，改 ego config set model.*',
  timeout: '已标记 unknown：先 ego status 看现状，再决定 feed 还是重投',
  unknown: '读 logs/ 下的原始输出，按报错原文处理',
};

function searchString(node, keys, depth = 0) {
  if (depth > 6 || node === null || typeof node !== 'object') return '';
  for (const k of keys) {
    if (typeof node[k] === 'string' && node[k].trim()) return node[k];
  }
  for (const k of Object.keys(node)) {
    const v = node[k];
    if (v && typeof v === 'object') {
      const found = searchString(v, keys, depth + 1);
      if (found) return found;
    }
  }
  return '';
}

const TEXT_KEYS = ['text', 'response', 'reply', 'content', 'message', 'result'];
const ID_KEYS = ['session_id', 'sessionId', 'conversation_id', 'conversationId', 'id'];

function parseReply(stdout, wantJson) {
  const raw = stdout.trim();
  if (!wantJson) return { text: raw, session_id: '' };
  let data = null;
  // 兼容逐行 JSON
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line);
      if (j && typeof j === 'object') data = j;
    } catch (e) {
      /* 非 JSON 行忽略 */
    }
  }
  if (!data) {
    try {
      data = JSON.parse(raw);
    } catch (e) {
      return { text: raw, session_id: '' };
    }
  }
  return {
    text: searchString(data, TEXT_KEYS).trim(),
    session_id: searchString(data, ID_KEYS).trim(),
  };
}

function dispatch({ dir, prompt, sessionId, kind, cfg, logName }) {
  const args = ['-C', dir];
  if (sessionId) args.push('--resume', sessionId);
  args.push('-p', prompt);
  if (cfg.permission) args.push('--permission-mode', cfg.permission);
  const model = cfg.model && cfg.model[kind];
  if (model) args.push('--model', model);
  const effort = cfg.effort && cfg.effort[kind];
  if (effort) args.push('--effort', effort);
  if (cfg.output === 'json') args.push('--output-format', 'json');

  const r = runDoubao(args, { timeoutMin: cfg.timeout_min, cwd: dir });
  const logDir = path.join(dir, '.ego', 'logs');
  ensureDir(logDir);
  const logPath = path.join(logDir, `${logName}-${Date.now()}.log`);
  fs.writeFileSync(
    logPath,
    [`$ ${DOUBAO} ${args.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`, '', '--- stdout ---', r.stdout, '--- stderr ---', r.stderr, `exit=${r.code} timedOut=${r.timedOut}`].join('\n'),
    'utf8'
  );

  const parsed = parseReply(r.stdout, cfg.output === 'json');
  return { ...r, ...parsed, log: path.relative(dir, logPath).split(path.sep).join('/') };
}

// ---------------------------------------------------------------- 快照与回执

const SKIP_DIRS = new Set(['.ego', '.git', 'node_modules', 'dist', 'build', 'target', '.next', '__pycache__']);
const SKIP_FILES = new Set(['sessions.md', 'ledger.jsonl', 'slots.md', '.mock-memory.json', '.mock-prompts.log', 'board.md']);
const MAX_HASH_SIZE = 8 * 1024 * 1024;

function snapshot(dir, base = dir, acc = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return acc;
  }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      snapshot(p, base, acc);
    } else if (e.isFile()) {
      if (SKIP_FILES.has(e.name)) continue;
      let st;
      try {
        st = fs.statSync(p);
      } catch (err) {
        continue;
      }
      const rel = path.relative(base, p).split(path.sep).join('/');
      if (st.size > MAX_HASH_SIZE) {
        acc.push({ path: rel, sha: `big:${st.size}`, size: st.size });
      } else {
        const sha = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 16);
        acc.push({ path: rel, sha, size: st.size });
      }
    }
  }
  return acc;
}

function diffSnapshots(before, after) {
  const b = new Map(before.map((x) => [x.path, x.sha]));
  const a = new Map(after.map((x) => [x.path, x.sha]));
  const out = [];
  for (const [p, sha] of a) {
    if (!b.has(p)) out.push({ path: p, state: 'added' });
    else if (b.get(p) !== sha) out.push({ path: p, state: 'modified' });
  }
  for (const [p] of b) {
    if (!a.has(p)) out.push({ path: p, state: 'deleted' });
  }
  return out;
}

function gitStat(dir) {
  if (!exists(path.join(dir, '.git'))) return null;
  const r = spawnSync('git', ['-C', dir, 'diff', '--stat'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

const RECEIPT_KEYS = ['结论', '改动', '验收', '风险'];

function parseReceipt(text) {
  const lines = String(text || '').split(/\r?\n/);
  const receipt = {};
  const missing = [];
  const stripped = lines.map((l) => l.replace(/^\s*(?:\[.{1,40}\]|【.{1,40}】)\s*/, ''));
  for (const k of RECEIPT_KEYS) {
    const line = stripped.find((l) => new RegExp(`^\\s*(?:[-*]\\s*)?${k}\\s*[:：]`).test(l));
    if (!line) {
      missing.push(k);
      continue;
    }
    receipt[k] = line.replace(new RegExp(`^\\s*(?:[-*]\\s*)?${k}\\s*[:：]\\s*`), '').trim();
  }
  const change = (receipt['改动'] || '').trim();
  const claimsNoChange = /^(无|无改动|none|-)?$/i.test(change);
  const hasRef = /[\w./\\-]+\s*(:\s*\d+(?:[-,]\d+)?)?/.test(change);
  return {
    ok: missing.length === 0,
    missing,
    receipt,
    claims_no_change: claimsNoChange,
    has_file_ref: hasRef && !claimsNoChange,
  };
}

// ---------------------------------------------------------------- 命令：init

function shimPath() {
  return path.join(HOME_EGO, 'bin');
}

function writeShims() {
  const binDir = shimPath();
  ensureDir(binDir);
  const js = path.join(SKILL_DIR, 'bin', 'ego.js');
  fs.writeFileSync(path.join(binDir, 'ego'), `#!/usr/bin/env sh\nexec node "${js}" "$@"\n`, 'utf8');
  fs.chmodSync(path.join(binDir, 'ego'), 0o755);
  fs.writeFileSync(path.join(binDir, 'ego.cmd'), `@echo off\r\nnode "${js}" %*\r\n`, 'utf8');
  return { dir: binDir, sh: path.join(binDir, 'ego'), cmd: path.join(binDir, 'ego.cmd') };
}

function cmdInit(pos, opt) {
  const prev = readJson(GLOBAL_CFG, {});
  const cfg = deepMerge(DEFAULTS, prev);
  if (opt.root) cfg.root = path.resolve(opt.root);
  if (opt.naming) cfg.naming = opt.naming;
  if (opt.confirm) cfg.confirm = opt.confirm.split(',').map((s) => s.trim()).filter(Boolean);
  if (opt.parallel) cfg.parallel = parseInt(opt.parallel, 10);
  if (opt.depth) cfg.depth = parseInt(opt.depth, 10);
  if (opt.timeout) cfg.timeout_min = parseFloat(opt.timeout);
  if (opt.permission) cfg.permission = opt.permission;
  if (opt.lang) cfg.lang = opt.lang;
  if (opt.output) cfg.output = opt.output;
  for (const k of ['research', 'implement', 'verify']) {
    if (opt[`model-${k}`] !== undefined) cfg.model[k] = opt[`model-${k}`];
    if (opt[`effort-${k}`] !== undefined) cfg.effort[k] = opt[`effort-${k}`];
  }
  const bad = [];
  if (!(cfg.parallel >= 1)) bad.push('parallel 必须是正整数');
  if (!(cfg.depth >= 1)) bad.push('depth 必须是正整数');
  if (!['auto', 'ask'].includes(cfg.naming)) bad.push('naming 只能是 auto 或 ask');
  if (!['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(String(cfg.effort.implement))) bad.push('effort 档位非法');
  if (!['ask_always', 'ask_risky', 'always_allow'].includes(String(cfg.permission))) bad.push('permission 只能是 ask_always / ask_risky / always_allow');
  if (bad.length) die(`配置不合法：${bad.join('；')}`, EXIT.badUsage);

  ensureDir(HOME_EGO);
  ensureDir(cfg.root);
  writeJson(GLOBAL_CFG, cfg);
  const shim = writeShims();

  ok({
    installed: true,
    config: GLOBAL_CFG,
    project_root: cfg.root,
    shim,
    path_hint: `把 ${shim.dir} 加进 PATH 后，直接敲 ego`,
    settings: cfg,
    next: [
      'ego doctor —— 用一次真实调用验证四条前提',
      'ego new "<目标>" —— 建第一个项目',
    ],
  });
}

// ---------------------------------------------------------------- 命令：new / enter

function cmdNew(pos, opt) {
  const cfg = loadGlobal();
  const goal = (opt.goal || pos.join(' ')).trim();
  if (!goal) die('用法: ego new "<目标>" [--name 名称] [--accept 验收标准]', EXIT.badUsage);
  const root = path.resolve(opt.root || cfg.root);
  ensureDir(root);
  let name = opt.name ? sanitizeName(opt.name) : autoName(goal);
  if (!name) die('项目名不能为空', EXIT.badUsage);
  const dir = uniqueDir(root, name);
  const slug = path.basename(dir);

  ensureDir(path.join(dir, '.ego', 'sessions'));
  ensureDir(path.join(dir, '.ego', 'logs'));
  ensureDir(path.join(dir, '.ego', 'replies'));

  const meta = {
    name: slug,
    slug,
    goal,
    acceptance: opt.accept || '待确认',
    created: nowIso(),
    root,
  };
  writeJson(path.join(dir, '.ego', 'config.json'), { project: meta });

  const tpl = (f) => readText(path.join(TPL_DIR, f), '');
  const fill = (s) =>
    s.replace(/{{NAME}}/g, slug)
      .replace(/{{GOAL}}/g, goal)
      .replace(/{{ACCEPT}}/g, meta.acceptance)
      .replace(/{{DATE}}/g, iso())
      .replace(/{{ROOT}}/g, root);

  fs.writeFileSync(path.join(dir, 'PROJECT.md'), fill(tpl('PROJECT.md')), 'utf8');
  fs.writeFileSync(path.join(dir, 'board.md'), fill(tpl('board.md')), 'utf8');
  fs.writeFileSync(path.join(dir, 'sessions.md'), fill(tpl('sessions.md')), 'utf8');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), fill(tpl('AGENTS.md')), 'utf8');
  writeJson(path.join(dir, '.ego', 'snapshot-baseline.json'), { at: nowIso(), files: snapshot(dir) });
  appendJsonl(path.join(dir, 'ledger.jsonl'), { t: 'project.created', at: nowIso(), name: slug, goal });

  // 记住当前项目，供 enter / status 直接用
  writeJson(path.join(HOME_EGO, 'current.json'), { dir, at: nowIso() });
  registerProject(dir, slug, goal);

  ok({
    project: slug,
    dir,
    acceptance: meta.acceptance,
    files: ['PROJECT.md', 'board.md', 'sessions.md', 'AGENTS.md', 'ledger.jsonl'],
    next: [
      `ego enter ${slug}`,
      `ego open ${slug} --task "调研-可行路径" --kind research --brief -`,
    ],
  });
}

function cmdEnter(pos, opt) {
  const cfg = loadGlobal();
  const ref = pos[0] || (readJson(path.join(HOME_EGO, 'current.json'), {}).dir || '');
  const dir = findProject(ref, cfg);
  const { meta } = loadProject(dir);
  writeJson(path.join(HOME_EGO, 'current.json'), { dir, at: nowIso() });
  ok({
    project: meta.slug || path.basename(dir),
    dir,
    how_to_use: '把对话的工作目录指向 dir；后续每条投递都用 -C dir，等价于「这个对话已经住进项目」',
  });
}

// ---------------------------------------------------------------- 命令：open / feed

function buildBrief({ task, kind, dir, meta, parent, extra }) {
  const tpl = readText(path.join(TPL_DIR, 'brief.md'), '');
  const fill = (s) =>
    s.replace(/{{TASK}}/g, task)
      .replace(/{{NAME}}/g, meta.slug || path.basename(dir))
      .replace(/{{KIND}}/g, kind)
      .replace(/{{GOAL}}/g, meta.goal || '')
      .replace(/{{ACCEPT}}/g, meta.acceptance || '')
      .replace(/{{DIR}}/g, dir)
      .replace(/{{PARENT}}/g, parent || '无')
      .replace(/{{EXTRA}}/g, extra || '无');
  const brief = fill(tpl);
  if (brief.trim()) return brief;
  return [
    `任务：${task}`,
    `项目目标：${meta.goal || ''}`,
    `验收：${meta.acceptance || ''}`,
    `工作目录：${dir}`,
    `先读 board.md 和 PROJECT.md，公共事实只从这两份文件取。`,
    '完成后按四行回执回复：结论 / 改动 / 验收 / 风险。',
  ].join('\n');
}

function runningCount(dir) {
  return listSessions(dir).filter((s) => (s.status === 'running' || s.status === 'review') && !s.slot).length;
}

function cmdOpen(pos, opt) {
  const cfg = loadGlobal();
  const dir = findProject(pos[0], cfg);
  const { cfg: pcfg, meta } = loadProject(dir);
  const label = opt.task || pos[1];
  if (!label) die('用法: ego open <项目> --task "任务名" [--slot 槽位] [--kind research|implement|verify] [--brief 文件|-]', EXIT.badUsage);

  const slotName = opt.slot ? String(opt.slot).trim() : '';
  let slot = null;
  if (slotName) {
    const slots = readSlots(dir);
    if (!slots[slotName]) die(`槽位不存在：先 ego slot add ${meta.slug} --name ${slotName} --kind research --scope "职责"`, EXIT.badUsage);
    slot = slots[slotName];
  }
  const kind = slot ? slot.kind : opt.kind || 'implement';
  if (!['research', 'implement', 'verify'].includes(kind)) die('--kind 只能是 research / implement / verify', EXIT.badUsage);

  const sid = slotName || String(label).replace(/[/\\:*?"<>|]/g, '-').trim();
  const sessionFile = path.join(sessionsDir(dir), `${sid}.json`);
  const existing = readJson(sessionFile, null);
  if (existing && !slot) die(`任务已存在：${sid}。继续推进用 ego feed ${meta.slug} ${sid} "..."`, EXIT.badUsage);

  const brief = opt.brief === '-' ? fs.readFileSync(0, 'utf8') : opt.brief ? readText(opt.brief) : '';

  // ---- 槽位复用：同一个会话接着干，不新开
  if (existing && slot) {
    if (!existing.session_id) die(`槽位 ${slotName} 还没有绑定会话，先删掉这条记录或换个名字`, EXIT.badSession);
    if (existing.status === 'running' || existing.status === 'review') {
      die(`槽位 ${slotName} 上一轮还没验收，先 ego collect ${meta.slug} ${slotName}`, EXIT.badUsage);
    }
    const before = snapshot(dir);
    const snapshotAt = nowIso();
    const prompt =
      brief && brief.trim()
        ? brief
        : buildBrief({ task: label, kind, dir, meta, parent: null, extra: `槽位职责：${slot.scope || '未写明'}\n本次任务：${label}` });
    const recent = staleBlock(dir, sid);
    const fullPrompt = [recent, prompt].filter(Boolean).join('\n');
    const release = acquireLock(dir, sid, pcfg.timeout_min);

    if (opt.background) {
      startJob(dir, sid, fullPrompt, kind, pcfg, snapshotAt, before, existing.session_id);
      const next = { ...existing, label, snapshot_at: snapshotAt, status: 'running', updated: nowIso(), job: true, receipt: null };
      saveSession(dir, next);
      appendJsonl(path.join(dir, 'ledger.jsonl'), { t: 'dispatch.background', at: nowIso(), task: sid, slot: slotName, label });
      return ok({ task: sid, slot: slotName, label, status: 'running', background: true, reused: true, session_id: existing.session_id });
    }

    const r = dispatch({ dir, prompt: fullPrompt, sessionId: existing.session_id, kind, cfg: pcfg, logName: `open-${sid}` });
    release();
    if (r.timedOut) {
      const seq = (existing.seq || 1) + 1;
      const replyPath = path.join(dir, '.ego', 'replies', `${sid}-${seq}.md`);
      fs.writeFileSync(replyPath, '（超时，未取到回复）\n', 'utf8');
      const next = { ...existing, label, seq, snapshot_at: snapshotAt, status: 'unknown', updated: nowIso(), reply: path.relative(dir, replyPath).split(path.sep).join('/'), log: r.log, exit: r.code };
      saveSession(dir, next);
      appendJsonl(path.join(dir, 'ledger.jsonl'), { t: 'dispatch.slot_timeout', at: nowIso(), task: sid, slot: slotName, label, log: r.log });
      return ok({ task: sid, slot: slotName, label, status: 'unknown', reused: true, hint: NEXT_ACTION.timeout, log: r.log });
    }
    if (r.code !== 0 && !r.text) {
      const kindOf = classifyFailure(r);
      const seq = (existing.seq || 0) + 1;
      const replyPath = path.join(dir, '.ego', 'replies', `${sid}-${seq}.md`);
      fs.writeFileSync(replyPath, `（投递失败：${kindOf}）\n`, 'utf8');
      const next = { ...existing, label, seq, snapshot_at: snapshotAt, status: 'unknown', updated: nowIso(), reply: path.relative(dir, replyPath).split(path.sep).join('/'), log: r.log, exit: r.code, job: false };
      saveSession(dir, next);
      appendJsonl(path.join(dir, 'ledger.jsonl'), { t: 'dispatch.failed', at: nowIso(), task: sid, slot: slotName, phase: 'slot', reason: kindOf, log: r.log });
      console.log(JSON.stringify({ ok: false, task: sid, slot: slotName, status: 'unknown', error: `槽位投递失败：${kindOf}`, reason: kindOf, hint: NEXT_ACTION[kindOf], log: r.log }, null, 2));
      process.exit(CODE_OF[kindOf] || EXIT.badSession);
    }
    const seq = (existing.seq || 1) + 1;
    const replyPath = path.join(dir, '.ego', 'replies', `${sid}-${seq}.md`);
    fs.writeFileSync(replyPath, r.text, 'utf8');
    const history = (existing.history || []).concat([{ label, seq, at: nowIso() }]).slice(-50);
    const next = {
      ...existing,
      label,
      seq,
      history,
      snapshot_at: snapshotAt,
      status: 'review',
      updated: nowIso(),
      reply: path.relative(dir, replyPath).split(path.sep).join('/'),
      log: r.log,
      receipt: null,
      diff: [],
      exit: r.code,
    };
    saveSession(dir, next);
    appendJsonl(path.join(dir, 'ledger.jsonl'), { t: 'dispatch.slot', at: nowIso(), task: sid, slot: slotName, label, session_id: existing.session_id, exit: r.code });
    return ok({ task: sid, slot: slotName, label, reused: true, session_id: existing.session_id, status: 'review', seq, log: r.log, reply: r.text.slice(0, 600) });
  }

  // ---- 新建会话（一次性任务或槽位首次启用）
  if (!slot) {
    const running = runningCount(dir);
    if (running >= pcfg.parallel) {
      die(`并发已满（${running}/${pcfg.parallel}）：先 ego collect 收回一个再开`, EXIT.queueFull, `可用 ego status ${meta.slug} 查看在跑的会话`);
    }
  }

  let parent = opt.parent || null;
  let depth = 1;
  if (parent) {
    const ps = readJson(path.join(sessionsDir(dir), `${parent}.json`), null);
    if (!ps) die(`父会话不存在：${parent}`, EXIT.badUsage);
    depth = (ps.depth || 1) + 1;
    parent = ps.id;
  }
  if (depth > pcfg.depth) die(`树深已到上限 ${pcfg.depth}：请在同一层拆任务，不再往下开`, EXIT.depthLimit);

  const prompt =
    brief && brief.trim()
      ? brief
      : buildBrief({
          task: label,
          kind,
          dir,
          meta,
          parent,
          extra: slot ? `槽位职责：${slot.scope || '未写明'}\n本槽位长期存在，后续任务会接着在这个会话里做，请把稳定的公共事实写进 board.md。` : '',
        });

  const before = snapshot(dir);
  const snapshotAt = nowIso();
  const recent = staleBlock(dir, null);
  const fullPrompt = recent ? `${recent}\n${prompt}` : prompt;
  const release = acquireLock(dir, sid, pcfg.timeout_min);

  if (opt.background) {
    startJob(dir, sid, fullPrompt, kind, pcfg, snapshotAt, before, null);
    const session = {
      id: sid, task: label, label, kind, slot: slotName || null, scope: slot ? slot.scope : null,
      ephemeral: !!opt.ephemeral, parent, depth, session_id: '', status: 'running',
      model: pcfg.model[kind] || '', effort: pcfg.effort[kind] || '',
      created: nowIso(), updated: nowIso(), seq: 0,
      history: [{ label, seq: 0, at: nowIso() }],
      reply: null, log: null, snapshot: before, snapshot_at: snapshotAt,
      receipt: null, diff: [], exit: null, job: true,
    };
    saveSession(dir, session);
    appendJsonl(path.join(dir, 'ledger.jsonl'), { t: 'dispatch.background', at: nowIso(), task: sid, slot: slotName || null, label });
    return ok({ task: sid, slot: slotName || null, label, status: 'running', background: true, hint: `后台已投递；用 ego collect ${meta.slug} ${sid} 收回（默认会等它跑完）` });
  }

  const r = dispatch({ dir, prompt: fullPrompt, sessionId: null, kind, cfg: pcfg, logName: `open-${sid}` });
  release();

  if (r.timedOut || (r.code !== 0 && !r.text && classifyFailure(r) === 'timeout')) {
    const seq = 1;
    const replyPath = path.join(dir, '.ego', 'replies', `${sid}-${seq}.md`);
    fs.writeFileSync(replyPath, '（超时，未取到回复）\n', 'utf8');
    const session = {
      id: sid, task: label, label, kind, slot: slotName || null, scope: slot ? slot.scope : null,
      parent, depth, session_id: r.session_id || '', status: 'unknown',
      model: pcfg.model[kind] || '', effort: pcfg.effort[kind] || '',
      created: nowIso(), updated: nowIso(), seq,
      history: [{ label, seq, at: nowIso() }],
      reply: path.relative(dir, replyPath).split(path.sep).join('/'), log: r.log,
      snapshot: before, snapshot_at: snapshotAt, receipt: null, diff: [], exit: r.code,
    };
    saveSession(dir, session);
    appendJsonl(path.join(dir, 'ledger.jsonl'), { t: 'dispatch.timeout', at: nowIso(), task: sid, slot: slotName || null, log: r.log, exit: r.code });
    return ok({ task: sid, slot: slotName || null, label, status: 'unknown', hint: NEXT_ACTION.timeout, log: r.log });
  }

  if (r.code !== 0 && !r.text) {
    const kindOf = classifyFailure(r);
    const seq = 1;
    const replyPath = path.join(dir, '.ego', 'replies', `${sid}-${seq}.md`);
    fs.writeFileSync(replyPath, `（投递失败：${kindOf}）\n`, 'utf8');
    const failed = {
      id: sid, task: label, label, kind, slot: slotName || null, scope: slot ? slot.scope : null,
      ephemeral: !!opt.ephemeral,
      parent, depth, session_id: r.session_id || '', status: 'unknown',
      model: pcfg.model[kind] || '', effort: pcfg.effort[kind] || '',
      created: nowIso(), updated: nowIso(), seq,
      history: [{ label, seq, at: nowIso() }],
      reply: path.relative(dir, replyPath).split(path.sep).join('/'), log: r.log,
      snapshot: before, snapshot_at: snapshotAt, receipt: null, diff: [], exit: r.code,
    };
    saveSession(dir, failed);
    appendJsonl(path.join(dir, 'ledger.jsonl'), { t: 'dispatch.failed', at: nowIso(), task: sid, phase: 'open', reason: kindOf, log: r.log });
    console.log(JSON.stringify({ ok: false, task: sid, status: 'unknown', error: `投递失败：${kindOf}`, reason: kindOf, hint: NEXT_ACTION[kindOf], log: r.log }, null, 2));
    process.exit(CODE_OF[kindOf] || EXIT.badSession);
  }

  const seq = 1;
  const replyPath = path.join(dir, '.ego', 'replies', `${sid}-${seq}.md`);
  fs.writeFileSync(replyPath, r.text, 'utf8');
  const session = {
    id: sid, task: label, label, kind, slot: slotName || null, scope: slot ? slot.scope : null,
    ephemeral: !!opt.ephemeral,
    parent, depth, session_id: r.session_id || '', status: r.session_id ? 'review' : 'review',
    model: pcfg.model[kind] || '', effort: pcfg.effort[kind] || '',
    created: nowIso(), updated: nowIso(), seq,
    history: [{ label, seq, at: nowIso() }],
    reply: path.relative(dir, replyPath).split(path.sep).join('/'), log: r.log,
    snapshot: before, snapshot_at: snapshotAt, receipt: null, diff: [], exit: r.code,
  };
  saveSession(dir, session);

  if (slotName && r.session_id) {
    const slots = readSlots(dir);
    slots[slotName] = { ...slots[slotName], session_id: r.session_id, updated: nowIso(), kind };
    writeSlots(dir, slots);
  }

  appendJsonl(path.join(dir, 'ledger.jsonl'), {
    t: slotName ? 'dispatch.slot_new' : 'dispatch.open',
    at: nowIso(), task: sid, slot: slotName || null, label, session_id: r.session_id, exit: r.code, timed_out: r.timedOut, log: r.log,
  });

  if (!r.session_id) {
    return ok({ task: sid, status: session.status, warning: '没解析出会话ID：后续 feed 可能不可用。先 ego roster 核对 --list 输出，或用 --output text 复核', log: r.log, reply: r.text.slice(0, 400) });
  }
  ok({ task: sid, slot: slotName || null, session_id: r.session_id, status: session.status, kind, depth, reused: false, log: r.log, reply: r.text.slice(0, 600) });
}

function cmdList(pos, opt) {
  const rows = [];
  for (const p of readRegistry()) {
    if (!isProject(p.dir)) continue;
    const { meta } = loadProject(p.dir);
    const ss = listSessions(p.dir);
    const slots = Object.keys(readSlots(p.dir));
    const active = ss.filter((s) => s.status === 'running' || s.status === 'review');
    const last = [...ss.map((s) => s.updated || s.created || ''), p.at || ''].sort().pop() || '';
    rows.push({
      project: meta.slug || path.basename(p.dir),
      dir: p.dir,
      goal: meta.goal || '',
      sessions: ss.length,
      active: active.length,
      slots: slots.length,
      last_activity: last,
    });
  }
  rows.sort((a, b) => String(b.last_activity).localeCompare(String(a.last_activity)));
  if (opt.json) return console.log(JSON.stringify({ ok: true, count: rows.length, projects: rows }, null, 2));
  if (!rows.length) return console.log('还没有项目。用 ego new "<目标>" 建第一个。');
  const lines = [`共 ${rows.length} 个项目`];
  for (const r of rows) {
    lines.push(`${r.active ? '●' : '○'} ${r.project} ｜ ${r.active}/${r.sessions} 在跑 ｜ 槽位 ${r.slots} ｜ 最后活动 ${String(r.last_activity).slice(0, 16).replace('T', ' ')}`);
  }
  console.log(lines.join('\n'));
}

function cmdAudit(pos, opt) {
  const cfg = loadGlobal();
  const dir = findProject(pos[0], cfg);
  const { meta } = loadProject(dir);
  const sessions = listSessions(dir);
  const log = readText(path.join(dir, '.ego', 'filelog.jsonl'), '').split('\n').filter(Boolean).map((l) => {
    try {
      return JSON.parse(l);
    } catch (e) {
      return null;
    }
  }).filter(Boolean);
  const attributed = new Set();
  for (const row of log) for (const p of row.paths || []) attributed.add(p);
  const files = snapshot(dir).map((e) => e.path);
  const unowned = files.filter((f) => !attributed.has(f));
  const pending = sessions.filter((s) => s.status === 'review' || s.status === 'running');
  const noSession = sessions.filter((s) => !s.session_id);

  if (opt.json) {
    return console.log(JSON.stringify({ ok: true, project: meta.slug, files: files.length, attributed: attributed.size, unowned, pending: pending.map((s) => ({ task: s.id, status: s.status })), no_session: noSession.map((s) => s.id) }, null, 2));
  }
  const lines = [`越界自检 · ${meta.slug}`, `文件 ${files.length} 个 ｜ 有主 ${attributed.size} ｜ 无人认领 ${unowned.length} ｜ 待收 ${pending.length}`];
  lines.push('', '指挥部该做的四件事：分发、管理、查看、统筹。下面这些若是指挥部亲手做的，就是越界：');
  if (unowned.length) for (const f of unowned.slice(0, 20)) lines.push(`- 无人认领：${f}`);
  else lines.push('- 无');
  for (const s of pending) lines.push(`- 还没收：${s.id}（${s.status}）`);
  if (noSession.length) for (const s of noSession) lines.push(`- 没有会话 ID：${s.id}（投递失败过的）`);
  console.log(lines.join('\n'));
}

function cmdDeliver(pos, opt) {
  const cfg = loadGlobal();
  const action = ['confirm', 'drop', 'list'].includes(pos[0]) ? pos[0] : 'render';
  const dir = findProject(action === 'render' ? pos[0] : pos[1], cfg);
  const { meta } = loadProject(dir);
  const d = readDelivery(dir);

  if (action === 'confirm' || action === 'drop') {
    const target = opt.path || (action === 'confirm' ? pos[2] : pos[2]);
    if (!target) die(`用法: ego deliver ${action} <项目> <相对路径>`, EXIT.badUsage);
    if (!d.items[target]) die(`交付清单里没有：${target}`, EXIT.badUsage);
    if (action === 'confirm') {
      d.items[target].status = '已确认';
      d.items[target].at = nowIso();
    } else {
      delete d.items[target];
    }
    writeDelivery(dir, d);
    return ok({ project: meta.slug, action, path: target, items: Object.values(d.items) });
  }

  writeDelivery(dir, d);
  const items = Object.values(d.items).filter((i) => exists(path.join(dir, i.path)));
  if (opt.json) return console.log(JSON.stringify({ ok: true, project: meta.slug, count: items.length, items }, null, 2));
  const lines = [`交付清单 · ${meta.slug} ｜ ${items.length} 项 ｜ 待确认 ${items.filter((i) => i.status !== '已确认').length} 项`];
  for (const i of items) {
    const st = fs.statSync(path.join(dir, i.path));
    lines.push(`- ${i.status === '已确认' ? '✔' : '○'} ${i.path} ｜ ${st.size} 字节 ｜ ${i.by}`);
  }
  lines.push('', '确认：ego deliver confirm <项目> <路径>；移除：ego deliver drop <项目> <路径>');
  console.log(lines.join('\n'));
}

function cmdPurge(pos, opt) {
  const cfg = loadGlobal();
  const dir = findProject(pos[0] || readJson(path.join(HOME_EGO, 'current.json'), {}).dir, cfg);
  const { meta } = loadProject(dir);
  const ref = pos[1];
  const rows = listSessions(dir);
  let targets;
  if (ref) {
    targets = rows.filter((s) => s.id === ref || s.task === ref || s.label === ref || s.slot === ref);
  } else {
    targets = rows.filter((s) => (opt.all ? true : s.status === 'closed' || s.ephemeral));
  }
  if (!targets.length) return ok({ project: meta.slug, purged: [], note: '没有可清理的会话' });
  if (opt.all && !opt.yes) {
    return ok({ project: meta.slug, would_purge: targets.map((s) => s.id), note: '清理全部会话要加 --yes 确认' });
  }
  const purged = targets.map((s) => purgeOne(dir, s, !opt['keep-remote']));
  ok({ project: meta.slug, purged });
}

function cmdGc(pos, opt) {
  const removed = [];
  const reg = readRegistry();
  for (const p of reg) {
    if (!exists(p.dir)) removed.push(p.dir);
  }
  if (removed.length) writeJson(registryPath(), reg.filter((p) => exists(p.dir)));
  const tmp = [];
  const base = os.tmpdir();
  for (const name of fs.readdirSync(base)) {
    if (/^ego-doctor-/.test(name)) {
      const p = path.join(base, name);
      try {
        fs.rmSync(p, { recursive: true, force: true });
        tmp.push(p);
      } catch (e) {
        /* 忽略 */
      }
    }
  }
  const cur = readJson(path.join(HOME_EGO, 'current.json'), null);
  let currentCleared = null;
  if (cur && cur.dir && !exists(cur.dir)) {
    try {
      fs.unlinkSync(path.join(HOME_EGO, 'current.json'));
      currentCleared = cur.dir;
    } catch (e) {
      /* 忽略 */
    }
  }
  ok({ registry_pruned: removed, current_cleared: currentCleared, tmp_removed: tmp, note: '只清理 doctor 临时目录、失效登记与失效的项目指针；服务端会话请用 ego purge' });
}

function cmdSlot(pos, opt) {
  const cfg = loadGlobal();
  const action = pos[0] || 'list';
  const projectRef = pos[1] || readJson(path.join(HOME_EGO, 'current.json'), {}).dir || '';
  const dir = findProject(projectRef, cfg);
  const { meta } = loadProject(dir);
  const slots = readSlots(dir);

  if (action === 'list') {
    return ok({
      slots: Object.values(slots).map((v) => ({ ...v, state: v.session_id ? readJson(path.join(sessionsDir(dir), `${v.name}.json`), {}).status || 'idle' : '待启用' })),
      file: path.join(dir, 'slots.md'),
    });
  }

  if (action === 'remove') {
    const name = opt.name || pos[2];
    if (!name || !slots[name]) die(`槽位不存在：${name || '（未指定）'}`, EXIT.badUsage);
    delete slots[name];
    writeSlots(dir, slots);
    return ok({ removed: name, note: slots[name] ? '' : '服务端会话保留，需要删就 ego close <项目> <槽位> --delete' });
  }

  if (action === 'add' || action === 'set') {
    const name = opt.name || pos[2];
    if (!name) die(`用法: ego slot add <项目> --name 调研 --kind research --scope "职责"`, EXIT.badUsage);
    const kind = opt.kind || (slots[name] && slots[name].kind) || 'implement';
    if (!['research', 'implement', 'verify'].includes(kind)) die('--kind 只能是 research / implement / verify', EXIT.badUsage);
    const scope = opt.scope !== undefined ? opt.scope : (slots[name] && slots[name].scope) || '';
    slots[name] = {
      name, kind, scope,
      session_id: (slots[name] && slots[name].session_id) || '',
      created: (slots[name] && slots[name].created) || nowIso(),
      updated: nowIso(),
    };
    writeSlots(dir, slots);
    return ok({ slot: name, kind, scope, session_id: slots[name].session_id || '未绑定（首次使用时创建）', slots: Object.keys(slots) });
  }

  die(`未知子命令：slot ${action}（可用 add / list / remove）`, EXIT.badUsage);
}

function cmdFeed(pos, opt) {
  const cfg = loadGlobal();
  const dir = findProject(pos[0], cfg);
  const { cfg: pcfg, meta } = loadProject(dir);
  const sid = pos[1];
  if (!sid) die('用法: ego feed <项目> <任务> "<补充>"', EXIT.badUsage);
  const s = readJson(path.join(sessionsDir(dir), `${sid}.json`), null);
  if (!s) die(`任务不存在：${sid}`, EXIT.badUsage);
  if (!s.session_id) die(`任务 ${sid} 没有会话ID，无法续投。用 ego open 重开`, EXIT.badSession);
  if (s.status === 'running' || s.status === 'review') {
    die(`任务 ${sid} 上一轮还没验收，先 ego collect ${meta.slug} ${sid}`, EXIT.badUsage);
  }

  const msg = opt.brief === '-' ? fs.readFileSync(0, 'utf8') : (opt.msg || pos.slice(2).join(' '));
  if (!msg || !msg.trim()) die('补充内容为空', EXIT.badUsage);
  const snapshotAt = nowIso();
  const recent = staleBlock(dir, sid);
  const prompt = [recent, msg.trim(), '', `工作目录：${dir}`, '完成后按四行回执回复：结论 / 改动 / 验收 / 风险。'].filter(Boolean).join('\n');

  const r = dispatch({ dir, prompt, sessionId: s.session_id, kind: s.kind, cfg: pcfg, logName: `feed-${sid}` });
  if (r.code !== 0 && !r.text) {
    const kindOf = classifyFailure(r);
    appendJsonl(path.join(dir, 'ledger.jsonl'), { t: 'dispatch.failed', at: nowIso(), task: sid, phase: 'feed', reason: kindOf, log: r.log });
    die(`续投失败：${kindOf}`, CODE_OF[kindOf] || EXIT.badSession, NEXT_ACTION[kindOf]);
  }

  const seq = (s.seq || 1) + 1;
  const replyPath = path.join(dir, '.ego', 'replies', `${sid}-${seq}.md`);
  fs.writeFileSync(replyPath, r.text, 'utf8');
  const next = {
    ...s,
    seq,
    snapshot_at: snapshotAt,
    status: r.timedOut ? 'unknown' : 'review',
    updated: nowIso(),
    reply: path.relative(dir, replyPath).split(path.sep).join('/'),
    log: r.log,
    exit: r.code,
  };
  saveSession(dir, next);
  appendJsonl(path.join(dir, 'ledger.jsonl'), { t: 'dispatch.feed', at: nowIso(), task: sid, exit: r.code, timed_out: r.timedOut, log: r.log });
  ok({ task: sid, status: next.status, seq, log: r.log, reply: r.text.slice(0, 600) });
}

// ---------------------------------------------------------------- 命令：collect

function cmdCollect(pos, opt) {
  const cfg = loadGlobal();
  const dir = findProject(pos[0], cfg);
  const { cfg: pcfg, meta } = loadProject(dir);
  const ref = pos[1];
  if (!ref) die('用法: ego collect <项目> <任务|槽位>', EXIT.badUsage);
  let s = resolveSession(dir, ref);
  if (!s) die(`任务不存在：${ref}`, EXIT.badUsage);
  if (s.status === 'running' && (readJob(dir, s.id).job || readJob(dir, s.id).done)) {
    s = settleJob(dir, s, opt);
    if (s.status === 'running') {
      return ok({ task: s.id, status: 'running', hint: '后台还在跑；过一会再 collect，或去掉 --no-wait 等它' });
    }
  }
  const sid = s.id;

  const text = readText(path.join(dir, s.reply), '');
  const parsed = parseReceipt(text);
  const after = snapshot(dir);
  const diff = diffSnapshots(s.snapshot || [], after);
  const git = gitStat(dir);

  const claim = parsed.claims_no_change;
  const mismatch = claim && diff.length > 0;

  const receiptEmpty = !text.trim() || text.includes('（未取到回复）') || parsed.missing.length === 4;
  const logText = s.log ? readText(path.join(dir, s.log), '') : '';
  let envFail = null;
  if (receiptEmpty && logText) {
    const kind = classifyFailure({ timedOut: false, stdout: '', stderr: logText });
    if (['network', 'auth', 'badSession', 'badModel'].includes(kind)) envFail = kind;
  }

  let verification = null;
  if (opt.verify) {
    const vr = spawnSync('sh', ['-c', String(opt.verify)], {
      cwd: dir,
      encoding: 'utf8',
      timeout: Math.max(1, Number(pcfg.timeout_min) || 20) * 60000,
      maxBuffer: 16 * 1024 * 1024,
    });
    verification = {
      cmd: String(opt.verify),
      exit: typeof vr.status === 'number' ? vr.status : 1,
      ok: vr.status === 0,
      out: `${vr.stdout || ''}${vr.stderr || ''}`.slice(-4000),
    };
  }
  const myPaths = diff.map((d) => d.path);
  const claimed = claimedPaths(parsed.receipt['改动']);
  const conflicts = myPaths.length ? writeConflicts(dir, sid, myPaths, s.snapshot_at || s.created, claimed) : [];
  const claimedConflicts = conflicts.filter((c) => c.claimed);
  const attributedElsewhere = new Set(conflicts.map((c) => c.path));
  const unattributed = myPaths.filter((p) => !claimed.has(p) && !attributedElsewhere.has(p));

  let status = 'done';
  let verdict = 'pass';
  if (envFail) {
    status = 'unknown';
    verdict = envFail;
  } else if (s.status === 'unknown' && !parsed.ok) {
    status = 'unknown';
    verdict = 'unknown';
  } else if (!parsed.ok) {
    status = 'rework';
    verdict = 'missing_receipt_fields';
  } else if (verification && !verification.ok) {
    status = 'rework';
    verdict = 'verify_failed';
  } else if (claimedConflicts.length) {
    status = 'rework';
    verdict = 'write_conflict';
  } else if (mismatch) {
    status = 'rework';
    verdict = 'claim_mismatch';
  } else if (s.status === 'unknown') {
    status = 'unknown';
    verdict = 'unknown';
  }

  const next = {
    ...s,
    status,
    updated: nowIso(),
    receipt: parsed.receipt,
    receipt_missing: parsed.missing,
    diff,
    git_stat: git,
    verdict,
    conflicts,
    unattributed,
    verification,
    verified: !!verification,
    snapshot: after,
  };
  saveSession(dir, next);

  const boardPath = path.join(dir, 'board.md');
  const line = `- [${sid}] ${parsed.receipt['结论'] || '（无结论）'}${
    diff.length ? ` ｜ 改动 ${diff.length} 处：${diff.slice(0, 5).map((d) => d.path).join(', ')}` : ' ｜ 改动 0 处'
  }（${iso()}）`;
  appendBoard(boardPath, line);

  appendJsonl(path.join(dir, '.ego', 'filelog.jsonl'), { at: nowIso(), task: sid, paths: myPaths });
  addDeliveryCandidates(dir, myPaths, sid);
  appendJsonl(path.join(dir, 'ledger.jsonl'), {
    t: 'collect',
    at: nowIso(),
    task: sid,
    status,
    verdict,
    missing: parsed.missing,
    diff: diff.map((d) => `${d.state}:${d.path}`),
  });

  const payload = {
    task: sid,
    status,
    verdict,
    receipt: parsed.receipt,
    missing_fields: parsed.missing,
    diff_count: diff.length,
    diff: diff.slice(0, 20),
    verified: !!verification,
    verification: verification ? { cmd: verification.cmd, exit: verification.exit, ok: verification.ok, out: verification.out.slice(-1200) } : null,
    conflicts: conflicts.slice(0, 10),
    unattributed: unattributed.slice(0, 10),
    git_stat: git,
    hint:
      envFail
        ? `${NEXT_ACTION[envFail]}；随后 ego feed <项目> <任务> "重投" 再 collect`
        : verdict === 'verify_failed'
        ? '验收命令失败：让它修，修完重跑同一条命令再 collect'
        : unattributed.length
        ? '有改动不属于任何执行会话，也不在回执里：核对是不是指挥部或人工直接改的（指挥部只编排，不写代码）'
        : verdict === 'write_conflict'
        ? '有别的任务在你开工后改过同一批文件，先按磁盘现状复核，再决定谁重做：ego status 看时间线'
        : verdict === 'missing_receipt_fields'
        ? '让它补齐四行回执：ego feed <项目> <任务> "按四行回执重新汇报，补上：' + parsed.missing.join('/') + '"'
        : verdict === 'claim_mismatch'
        ? '回执说无改动，但工作目录有变化：先核对是不是它改的，再验收'
        : verdict === 'unknown'
        ? '上一次超时，结果未知：先 status 看文件现状，再决定续投'
        : '',
  };
  if (next.ephemeral && verdict === 'pass') {
    appendJsonl(path.join(dir, 'ledger.jsonl'), {
      t: 'ephemeral.receipt',
      at: nowIso(),
      task: sid,
      receipt: parsed.receipt,
      diff: myPaths,
    });
    const cleaned = purgeOne(dir, next, true);
    payload.purged = cleaned;
    payload.hint2 = '临时任务已自动清场：服务端会话与本地记录都删了，回执留在 ledger';
  }

  console.log(JSON.stringify({ ok: true, ...payload }, null, 2));
  if (verdict === 'missing_receipt_fields') process.exit(EXIT.badReceipt);
}

// ---------------------------------------------------------------- 命令：close / status

function cmdClose(pos, opt) {
  const cfg = loadGlobal();
  const dir = findProject(pos[0], cfg);
  const { meta } = loadProject(dir);
  const sid = pos[1];
  if (!sid) die('用法: ego close <项目> <任务> [--delete]', EXIT.badUsage);
  const s = readJson(path.join(sessionsDir(dir), `${sid}.json`), null);
  if (!s) die(`任务不存在：${sid}`, EXIT.badUsage);
  const next = { ...s, status: 'closed', updated: nowIso() };
  saveSession(dir, next);
  appendJsonl(path.join(dir, 'ledger.jsonl'), { t: 'close', at: nowIso(), task: sid, delete: !!opt.delete });
  if (opt.delete && s.session_id) {
    const r = runDoubao(['delete', s.session_id, '--yes'], { cwd: dir });
    if (r.code !== 0) ok({ task: sid, status: 'closed', warning: '服务端会话未删除', detail: r.stderr.slice(0, 300) });
  }
  ok({ task: sid, status: 'closed', deleted: !!(opt.delete && s.session_id) });
}

function cmdStatus(pos, opt) {
  const cfg = loadGlobal();
  if (!pos[0] && !readJson(path.join(HOME_EGO, 'current.json'), {}).dir) {
    console.log(JSON.stringify({ ok: true, projects: readRegistry() }, null, 2));
    return;
  }
  const dir = findProject(pos[0], cfg);
  const { cfg: pcfg, meta } = loadProject(dir);
  const rows = listSessions(dir);
  const running = rows.filter((s) => s.status === 'running').length;
  const data = {
    project: meta.slug || path.basename(dir),
    dir,
    goal: meta.goal || '',
    acceptance: meta.acceptance || '',
    parallel: `${running}/${pcfg.parallel}`,
    depth_limit: pcfg.depth,
    counts: rows.reduce((a, s) => ((a[s.status] = (a[s.status] || 0) + 1), a), {}),
    slots: Object.values(readSlots(dir)).map((v) => ({ name: v.name, kind: v.kind, session_id: v.session_id || '', scope: v.scope || '' })),
    sessions: rows.map((s) => ({
      task: s.task,
      status: s.status,
      kind: s.kind,
      parent: s.parent,
      depth: s.depth,
      session_id: s.session_id,
      verdict: s.verdict || '',
      receipt: s.receipt || null,
      diff_count: (s.diff || []).length,
    })),
    needs_decision: rows
      .filter((s) => s.status === 'rework' || s.status === 'unknown')
      .map((s) => ({ task: s.task, why: s.verdict || s.status })),
  };
  if (opt.json) return console.log(JSON.stringify({ ok: true, ...data }, null, 2));

  const lines = [`项目 ${data.project} ｜ 在跑 ${data.parallel} ｜ 上限深 ${data.depth_limit} ｜ 验收：${data.acceptance}`];
  if (data.slots.length) lines.push(`固定槽位：${data.slots.map((v) => `${v.name}(${v.session_id ? '已绑定' : '待启用'})`).join('、')}`);
  for (const s of data.sessions) {
    if (s.status === 'closed' && !opt.all) continue;
    const concl = (s.receipt && s.receipt['结论']) || s.verdict || '';
    const pad = (STATUS[s.status] || s.status).padEnd(6, ' ');
    lines.push(`[${pad}] ${s.task}${s.parent ? `（←${s.parent}）` : ''} — ${concl}${s.diff_count ? ` ｜ 改动 ${s.diff_count} 处` : ''}`);
  }
  if (data.needs_decision.length) {
    lines.push('', '需要你定：' + data.needs_decision.map((d) => `${d.task}(${d.why})`).join('、'));
  }
  console.log(lines.join('\n'));
}

// ---------------------------------------------------------------- 命令：gate / config / roster

function cmdGate(pos, opt) {
  const kind = opt.kind || pos[0];
  if (!kind) die('用法: ego gate <acceptance_change|delete_overwrite|external_send|spend|new_project>', EXIT.badUsage);
  let cfg = loadGlobal();
  if (opt.project) {
    const dir = findProject(opt.project, cfg);
    cfg = loadProject(dir).cfg;
  }
  const must = (cfg.confirm || []).includes(kind);
  console.log(JSON.stringify({ ok: true, kind, decision: must ? 'ASK' : 'GO', reason: must ? '命中确认清单：先问用户' : '不在确认清单：直接做，事后汇报' }, null, 2));
  process.exit(must ? EXIT.needsConfirm : 0);
}

function cmdVersion() {
  console.log(JSON.stringify({ ok: true, name: '豆包BOT', version: VERSION, node: process.version }, null, 2));
}

const CHARTER_TEXT = (cfg) => {
  const yn = (v) => (v ? '是' : '否');
  const kinds = ['research', 'implement', 'verify'];
  const kindName = { research: '调研', implement: '实施', verify: '质检' };
  const confirmList = Array.isArray(cfg.confirm) ? cfg.confirm : String(cfg.confirm || '').split(',').filter(Boolean);
  return [
    `豆包BOT 公司章程 · V${VERSION}`,
    '',
    '老板（你）→ CEO（当前对话，只做分发/管理/查看/统筹）→ 部门（执行会话）',
    '',
    `1. 项目根目录：${cfg.root}`,
    `2. 项目命名：${cfg.naming === 'auto' ? '自动（日期-关键词）' : '每次先问'}`,
    `3. 部门上限（并发）：${cfg.parallel} 个同时干活`,
    `4. 层级上限（树深）：${cfg.depth} 层`,
    `5. 单轮时限：${cfg.timeout_min} 分钟`,
    `6. 部门文件权限：${cfg.permission}`,
    `7. 模型档：${kinds.map((k) => `${kindName[k]}=${cfg.effort[k] || '默认'}`).join(' ｜ ')}`,
    `8. 汇报节奏：${cfg.report}`,
    `9. 必须请示老板的事：${confirmList.join(' / ')}`,
    `10. 语言：${cfg.lang}`,
    `11. 清场纪律：测试与临时任务结束即清（常开）`,
    `12. 更新渠道：${cfg.update && cfg.update.url ? '123云盘公开分享（每次激活检查，缓存 ' + cfg.update.ttl_hours + ' 小时）' : '未配置'}`,
  ].join('\n');
};

function cmdCharter(pos, opt) {
  const cfg = loadGlobal();
  if (opt.json) return console.log(JSON.stringify({ ok: true, version: VERSION, charter: cfg }, null, 2));
  console.log(CHARTER_TEXT(cfg));
}

function cmdOrg(pos, opt) {
  const action = pos[0] || 'list';
  const cfg = loadGlobal();
  const dir = findProject(pos[1], cfg);
  const { meta } = loadProject(dir);
  if (action === 'init') {
    const slots = readSlots(dir);
    const plan = [
      { name: '调研部', kind: 'research', scope: '查资料、做可行性与方案对比，只出结论不出代码' },
      { name: '实施部', kind: 'implement', scope: '写代码、改文件、跑构建，按 brief 交付可运行结果' },
      { name: '质检部', kind: 'verify', scope: '独立复核：跑验收命令、查回归、挑毛病，不给好话' },
    ];
    const created = [];
    for (const p of plan) {
      if (slots[p.name]) continue;
      slots[p.name] = { name: p.name, kind: p.kind, scope: p.scope, session_id: '', created: nowIso(), updated: nowIso() };
      created.push(p.name);
    }
    writeSlots(dir, slots);
    return ok({ project: meta.slug, created, slots: Object.keys(slots) });
  }
  const slots = readSlots(dir);
  return ok({ project: meta.slug, slots: Object.values(slots).map((s) => ({ name: s.name, kind: s.kind, scope: s.scope, session_id: s.session_id || '' })) });
}

function githubParts(url) {
  const m = /github\.com\/([^/\s]+)\/([^/\s#?]+)/.exec(String(url || ''));
  if (!m) return null;
  return { owner: m[1], repo: m[2].replace(/\.git$/, '') };
}

function githubLatest(owner, repo) {
  const r = spawnSync('curl', ['-sS', '-o', '/dev/null', '-D', '-', '--max-time', '20', `https://github.com/${owner}/${repo}/releases/latest`], { encoding: 'utf8' });
  if (r.status !== 0) return { error: (r.stderr || '').slice(0, 200) || 'curl failed' };
  const loc = /^location:\s*(.+)$/im.exec(r.stdout || '');
  if (!loc) return { error: '没有 releases/latest 跳转（可能还没发 Release）' };
  const url = loc[1].trim();
  const tag = /\/tag\/(.+)$/.exec(url);
  if (!tag) return { error: '跳转里没有 tag' };
  return { tag: decodeURIComponent(tag[1]), url };
}

function shareParts(url) {
  const m = /https:\/\/([^/]+)\/123pan\/([^?\s]+)(?:\?pwd=([^&\s]+))?/.exec(String(url || ''));
  if (!m) return null;
  return { host: m[1], key: m[2], pwd: m[3] ? decodeURIComponent(m[3]) : '' };
}

function httpGetJson(url) {
  const r = spawnSync('curl', ['-sS', '--max-time', '20', '-H', 'Accept: application/json', url], { encoding: 'utf8' });
  if (r.status !== 0) return { error: (r.stderr || '').slice(0, 300) || 'curl failed' };
  try {
    return { json: JSON.parse(r.stdout) };
  } catch (e) {
    return { error: '返回不是 JSON' };
  }
}

function shareList(parts, parentFileId) {
  const qs = new URLSearchParams({
    ShareKey: parts.key, SharePwd: parts.pwd, parentFileId: String(parentFileId),
    limit: '100', Page: '1', OrderBy: '1', OrderDirection: 'asc', Next: '0',
  });
  const r = httpGetJson(`https://${parts.host}/api/share/get?${qs.toString()}`);
  if (r.error) return { error: r.error };
  const d = r.json && r.json.data;
  if (!d) return { error: (r.json && r.json.message) || '空列表' };
  return { items: d.InfoList || [], expired: !!d.Expired };
}

function semverTuple(v) {
  return String(v).replace(/^v/i, '').split('.').map((x) => parseInt(x.replace(/[^0-9].*$/, ''), 10) || 0);
}

function cmpSemver(a, b) {
  const x = semverTuple(a);
  const y = semverTuple(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

function cmdUpdate(pos, opt) {
  const action = pos[0] || 'check';
  if (action !== 'check') die('用法: ego update check [--force] [--quiet] [--json]', EXIT.badUsage);
  const cfg = loadGlobal();
  const up = cfg.update || {};
  const cachePath = path.join(HOME_EGO, 'update-cache.json');
  const ttl = Math.max(1, Number(up.ttl_hours) || 24) * 3600 * 1000;
  const cached = readJson(cachePath, null);

  if (opt.fixture) {
    const f = readJson(path.resolve(String(opt.fixture)), null);
    if (!f) die(`读不到 fixture：${opt.fixture}`, EXIT.badUsage);
    return reportUpdate({ latest: f.latest, status: undefined, url: up.url, cached: false, fixture: true });
  }

  if (cached && !opt.force && Date.now() - Date.parse(cached.at) < ttl) {
    return reportUpdate({ ...cached, cached: true });
  }

  if (!up.url) return reportUpdate({ status: 'unconfigured', reason: '还没配置更新地址（GitHub 仓库或 123 云盘分享）', url: '', cached: false });

  const gh = githubParts(up.url);
  if (gh) {
    const ghLatest = githubLatest(gh.owner, gh.repo);
    if (ghLatest.error) return reportUpdate({ status: 'unknown', reason: `读 GitHub Releases 失败：${ghLatest.error}`, url: up.url, cached: false });
    const latest = ghLatest.tag.replace(/^v/i, '');
    const payload = { at: nowIso(), latest, status: cmpSemver(latest, VERSION) > 0 ? 'outdated' : 'current', url: up.url, release: ghLatest.url };
    writeJson(cachePath, payload);
    return reportUpdate({ ...payload, cached: false });
  }

  const parts = shareParts(up.url);
  if (!parts) return reportUpdate({ status: 'unknown', reason: '更新地址格式不认识', url: up.url, cached: false });

  const root = shareList(parts, 0);
  if (root.error) return reportUpdate({ status: 'unknown', reason: `读分享失败：${root.error}`, url: up.url, cached: false });

  // update.root 为空（或 "."）表示分享根就是本项目的根目录
  const shareIsProject = !up.root || up.root === '.' || up.root === '/';
  const projDir = shareIsProject ? { FileId: 0 } : (root.items || []).find((i) => i.FileName === up.root && i.Type === 1);
  if (!projDir) return reportUpdate({ status: 'unpublished', reason: `分享里还没有 ${up.root}/ 目录`, url: up.url, cached: false });

  const proj = shareIsProject ? { items: root.items || [] } : shareList(parts, projDir.FileId);
  if (proj.error) return reportUpdate({ status: 'unknown', reason: `读 ${up.root} 失败：${proj.error}`, url: up.url, cached: false });
  const versionsDir = (proj.items || []).find((i) => i.FileName === 'versions' && i.Type === 1);
  if (!versionsDir) return reportUpdate({ status: 'unpublished', reason: `${shareIsProject ? '' : up.root + '/'}versions 还没建`, url: up.url, cached: false });

  const vers = shareList(parts, versionsDir.FileId);
  if (vers.error) return reportUpdate({ status: 'unknown', reason: `读 versions 失败：${vers.error}`, url: up.url, cached: false });
  const names = (vers.items || []).filter((i) => i.Type === 1).map((i) => i.FileName).filter((n) => /^v?\d+\.\d+\.\d+/.test(n));
  if (!names.length) return reportUpdate({ status: 'unpublished', reason: 'versions 下还没有版本目录', url: up.url, cached: false });

  const latest = names.map((n) => n.replace(/^v/i, '')).sort(cmpSemver).pop();
  const payload = { at: nowIso(), latest, status: cmpSemver(latest, VERSION) > 0 ? 'outdated' : 'current', url: up.url };
  writeJson(cachePath, payload);
  reportUpdate({ ...payload, cached: false });

  function reportUpdate(info) {
    const latest = info.latest || '';
    const status = info.status || (latest ? (cmpSemver(latest, VERSION) > 0 ? 'outdated' : 'current') : 'unknown');
    const out = {
      ok: true,
      current: VERSION,
      latest: latest || null,
      status,
      url: info.url,
      cached: !!info.cached,
      reason: info.reason || null,
      hint: status === 'outdated' ? `有新版本 ${latest}：到 ${info.release || info.url} 下载发布件` : status === 'unconfigured' ? 'ego config set update.url=<GitHub Release 链接>' : null,
    };
    if (opt.json) return console.log(JSON.stringify(out, null, 2));
    if (opt.quiet) {
      if (status === 'outdated') console.log(`豆包BOT 有新版本：${VERSION} → ${latest}（${info.url}）`);
      return;
    }
    const line = {
      current: `已是最新：V${VERSION}`,
      outdated: `有新版本：V${VERSION} → V${latest}　${info.url}`,
      unpublished: `云端还没有发布：${info.reason || ''}`,
      unconfigured: `还没配置更新地址：等老板给 GitHub Release 链接后 ego config set update.url=<链接>`,
      unknown: `检查没成功：${info.reason || '网络或分享不可用'}`,
    }[status];
    console.log(line || `状态未知：V${VERSION}`);
  }
}

function cmdConfig(pos, opt) {
  const action = pos[0];
  const cfg = loadGlobal();
  if (action === 'get' || !action) {
    const key = pos[1];
    const out = key ? getDeep(cfg, key) : cfg;
    console.log(JSON.stringify({ ok: true, config: out }, null, 2));
    return;
  }
  if (action === 'set') {
    const pairs = pos.slice(1);
    if (!pairs.length) die('用法: ego config set key=value [key2=value2] [--project 项目]', EXIT.badUsage);
    let target = GLOBAL_CFG;
    let base = cfg;
    if (opt.project) {
      const dir = findProject(opt.project, cfg);
      target = path.join(dir, '.ego', 'config.json');
      base = readJson(target, {});
    }
    const patch = base;
    for (const kv of pairs) {
      const i = kv.indexOf('=');
      if (i < 0) die(`参数不是 key=value：${kv}`, EXIT.badUsage);
      setDeep(patch, kv.slice(0, i).trim(), parseScalar(kv.slice(i + 1).trim()));
    }
    writeJson(target, patch);
    console.log(JSON.stringify({ ok: true, written: target, config: deepMerge(target === GLOBAL_CFG ? DEFAULTS : {}, patch) }, null, 2));
    return;
  }
  die(`未知子命令：config ${action}`, EXIT.badUsage);
}

function getDeep(o, key) {
  return key.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);
}

function setDeep(o, key, v) {
  const parts = key.split('.');
  let cur = o;
  for (let i = 0; i < parts.length - 1; i++) {
    if (typeof cur[parts[i]] !== 'object' || cur[parts[i]] === null) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = v;
}

function parseScalar(s) {
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s.startsWith('[') || s.startsWith('{')) {
    try {
      return JSON.parse(s);
    } catch (e) {
      /* 当字符串处理 */
    }
  }
  return s;
}

function cmdRoster(pos, opt) {
  const r = runDoubao(['--list', '--limit', String(opt.limit || 50), '--json'], { timeoutMin: 2 });
  if (r.code !== 0) {
    const kindOf = classifyFailure(r);
    die(`列会话失败：${kindOf}`, CODE_OF[kindOf] || 1, NEXT_ACTION[kindOf]);
  }
  const data = parseReply(r.stdout, true);
  let rows = [];
  try {
    const j = JSON.parse(r.stdout);
    const arr = j.sessions || j.result?.sessions || j.result?.items || j.items || j.result || [];
    if (Array.isArray(arr)) rows = arr.map((x) => ({ id: x.session_id || x.id || x.sessionId, title: x.title || x.name || '' }));
  } catch (e) {
    rows = r.stdout.split(/\r?\n/).filter((l) => l.trim()).map((l) => {
      const m = l.trim().split(/\s+/);
      return { id: m[0], title: m.slice(1).join(' ') };
    });
  }
  if (opt.prefix) rows = rows.filter((x) => String(x.title).includes(opt.prefix));
  console.log(JSON.stringify({ ok: true, count: rows.length, sessions: rows, text: data.text }, null, 2));
}

// ---------------------------------------------------------------- 命令：doctor

function probe(name, critical, fn) {
  try {
    const v = fn();
    return { name, critical, result: v.ok ? 'PASS' : 'FAIL', detail: v.detail || '' };
  } catch (e) {
    return { name, critical, result: 'FAIL', detail: String(e.message || e).slice(0, 400) };
  }
}

function cmdDoctor(opt = {}) {
  const probes = [];
  const probeSessions = [];

  probes.push(
    probe('node 版本 ≥18', true, () => {
      const major = parseInt(String(process.versions.node).split('.')[0], 10);
      return { ok: major >= 18, detail: process.versions.node };
    })
  );

  probes.push(
    probe('doubao 可执行', true, () => {
      const r = runDoubao(['--version'], { timeoutMin: 1 });
      return { ok: r.code === 0, detail: (r.stdout || r.stderr).trim().slice(0, 120) };
    })
  );

  probes.push(
    probe('四条前提：-C / --resume / --permission-mode / --output-format', true, () => {
      const r = runDoubao(['--help'], { timeoutMin: 1 });
      const text = `${r.stdout}${r.stderr}`;
      const need = ['-C', '--resume', '--permission-mode', '--output-format'];
      const miss = need.filter((k) => !text.includes(k));
      return { ok: r.code === 0 && miss.length === 0, detail: miss.length ? `缺少：${miss.join(', ')}` : '全部存在' };
    })
  );

  probes.push(
    probe('登录状态', true, () => {
      const r = runDoubao(['auth', 'status', '--verify'], { timeoutMin: 2 });
      return { ok: r.code === 0, detail: (r.stdout || r.stderr).trim().slice(0, 200) };
    })
  );

  probes.push(
    probe('会话列表可读（--json）', false, () => {
      const r = runDoubao(['--list', '--limit', '1', '--json'], { timeoutMin: 2 });
      if (r.code !== 0) return { ok: false, detail: (r.stderr || r.stdout).trim().slice(0, 200) };
      try {
        JSON.parse(r.stdout);
        return { ok: true, detail: 'JSON 可解析' };
      } catch (e) {
        return { ok: false, detail: '返回不是 JSON，egoroster 将回退文本解析' };
      }
    })
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ego-doctor-'));
  probes.push(
    probe('能否程序化新建会话（探针建会话，跑完自动删）', true, () => {
      const r = runDoubao(['-C', tmp, '-p', '只回复两个字：正常', '--output-format', 'json'], { timeoutMin: 5 });
      if (r.code !== 0) return { ok: false, detail: classifyFailure(r) };
      const { session_id, text } = parseReply(r.stdout, true);
      if (session_id) probeSessions.push(session_id);
      return { ok: !!session_id, detail: session_id ? `会话ID=${session_id}` : `有回复但没ID：${text.slice(0, 80)}` };
    })
  );

  probes.push(
    probe('AGENTS.md 是否被自动读取（决定规矩装在哪）', false, () => {
      const token = 'EGO_PROBE_' + crypto.randomBytes(3).toString('hex');
      fs.writeFileSync(path.join(tmp, 'AGENTS.md'), `# 探针\n\n本文件专有暗号：${token}\n`, 'utf8');
      const r = runDoubao(['-C', tmp, '-p', '读取当前目录下的 AGENTS.md，原样回复 EGO_PROBE_ 开头的那串暗号', '--output-format', 'json'], { timeoutMin: 5 });
      const text = r.stdout + r.stderr;
      const { session_id } = parseReply(r.stdout, true);
      if (session_id) probeSessions.push(session_id);
      return { ok: text.includes(token), detail: text.includes(token) ? '会读取：规矩可以装在项目根' : '未读取：规矩要写进每份 brief' };
    })
  );

  let cleaned = 0;
  if (!opt['keep-probes']) {
    for (const id of probeSessions) {
      const r = runDoubao(['delete', id, '--yes'], { timeoutMin: 2 });
      if (r.code === 0) cleaned += 1;
    }
  }
  if (probeSessions.length) {
    probes.push({
      name: '清理探针会话',
      critical: false,
      result: cleaned === probeSessions.length ? 'PASS' : 'FAIL',
      detail: `${cleaned}/${probeSessions.length} 已删除${opt['keep-probes'] ? '（--keep-probes 保留）' : ''}`,
    });
  }

  if (!opt['keep-probes']) {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch (e) {
      /* 忽略 */
    }
  }

  const failedCritical = probes.filter((p) => p.result === 'FAIL' && p.critical);
  const lines = probes.map((p) => `${p.result === 'PASS' ? '✔' : p.result === 'FAIL' ? '✘' : '－'} ${p.name}${p.detail ? ` ｜ ${p.detail}` : ''}`);
  console.log(lines.join('\n'));
  console.log('');
  console.log(JSON.stringify({ ok: failedCritical.length === 0, critical_failed: failedCritical.map((p) => p.name), probes }, null, 2));
  process.exit(failedCritical.length ? EXIT.network : 0);
}

// ---------------------------------------------------------------- 入口

const HELP = `ego —— 豆包BOT V${VERSION} · 多会话总控

  ego init [选项]                     首次安装：写全局配置与命令入口
      --root 目录  --naming auto|ask  --confirm k1,k2
      --parallel N  --depth N  --timeout 分钟
      --permission ask_always|ask_risky|always_allow
      --model-research M  --effort-research low|high ...
  ego doctor                          验证四条前提（真实调用）
  ego new "<目标>" [--name 名称] [--accept 验收] [--root 目录]
  ego enter [项目]                    输出项目目录，供后续 -C 使用
  ego slot add|list|remove <项目> --name 槽位 --kind research --scope "职责"
  ego open <项目> --task "任务名" [--slot 槽位] [--ephemeral] [--kind research|implement|verify] [--brief 文件|-] [--parent 任务]
  ego feed <项目> <任务> "<补充>"     续投同一个会话
  ego open <项目> --task "任务名" [--background]   后台投递，立刻返回
  ego collect <项目> <任务|槽位> [--no-wait] [--verify "命令"]  收回结论并独立复核
  ego close <项目> <任务> [--delete]  归档（--delete 同时删服务端会话）
  ego purge [项目] [任务|槽位] [--all --yes]  清场：删服务端会话与本地记录
  ego gc                              清本地残留：失效登记、ego 临时目录
  ego status [项目] [--json] [--all]  项目进度
  ego version                        当前版本
  ego charter [--json]               公司章程（当前全部偏好与规则）
  ego org init|list <项目>           建部门：调研部 / 实施部 / 质检部（固定槽位）
  ego update check [--force] [--quiet]  查云端是否有新版本（默认 24h 缓存）
  ego list [--json]                   所有项目总览
  ego deliver [项目] [--json]         交付清单：产物、状态、来源
  ego deliver confirm|drop <项目> <路径>
  ego audit [项目] [--json]          越界自检：无人认领的文件、还没收的轮次
  ego gate <kind>                     确认闸门：退出码 10 表示要问用户
  ego config get [key] | set k=v      读写设置
  ego roster [--prefix 词]            列服务端会话（--json 优先，文本兜底）
`;

function runJob(dir, jobFile) {
  const job = readJson(jobFile, null);
  if (!job) {
    console.error('job 文件不存在');
    process.exit(1);
  }
  const cfg = { ...loadGlobal(), permission: job.permission, model: { implement: job.model, research: job.model, verify: job.model }, effort: { implement: job.effort, research: job.effort, verify: job.effort }, timeout_min: job.timeout_min, output: job.output };
  const r = dispatch({ dir, prompt: job.prompt, sessionId: job.resume || null, kind: job.kind, cfg, logName: `job-${job.session}` });
  writeJson(jobFile.replace(/\.json$/, '.done.json'), {
    exit: r.code,
    text: r.text,
    session_id: r.session_id,
    timed_out: r.timedOut,
    log: r.log,
    at: nowIso(),
  });
  process.exit(0);
}

function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
    console.log(HELP);
    return;
  }
  const cmd = argv[0];
  if (cmd === '__job') {
    return runJob(argv[1], argv[2]);
  }
  const rest = argv.slice(1);
  const pos = [];
  const opt = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (['json', 'quiet', 'force', 'delete', 'all', 'global', 'help', 'background', 'no-wait', 'keep-probes', 'yes', 'keep-remote'].includes(k)) {
        opt[k] = true;
      } else {
        const v = rest[i + 1];
        if (v === undefined) die(`选项 --${k} 缺少值`, EXIT.badUsage);
        opt[k] = v;
        i++;
      }
    } else {
      pos.push(a);
    }
  }

  switch (cmd) {
    case 'init': return cmdInit(pos, opt);
    case 'doctor': return cmdDoctor(opt);
    case 'new': return cmdNew(pos, opt);
    case 'enter': return cmdEnter(pos, opt);
    case 'open': return cmdOpen(pos, opt);
    case 'slot': return cmdSlot(pos, opt);
    case 'list': return cmdList(pos, opt);
    case 'audit': return cmdAudit(pos, opt);
    case 'version': return cmdVersion();
    case 'charter': return cmdCharter(pos, opt);
    case 'org': return cmdOrg(pos, opt);
    case 'update': return cmdUpdate(pos, opt);
    case 'deliver': return cmdDeliver(pos, opt);
    case 'purge': return cmdPurge(pos, opt);
    case 'gc': return cmdGc(pos, opt);
    case 'feed': return cmdFeed(pos, opt);
    case 'collect': return cmdCollect(pos, opt);
    case 'close': return cmdClose(pos, opt);
    case 'status': return cmdStatus(pos, opt);
    case 'gate': return cmdGate(pos, opt);
    case 'config': return cmdConfig(pos, opt);
    case 'roster': return cmdRoster(pos, opt);
    default: die(`未知命令：${cmd}\n\n${HELP}`, EXIT.badUsage);
  }
}

main();
