#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const EGO = path.join(__dirname, '..', 'bin', 'ego.js');
const MOCK = path.join(__dirname, 'mock-doubao.js');
const results = [];

function sandbox() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ego-test-'));
  const home = path.join(base, 'home');
  fs.mkdirSync(home, { recursive: true });
  return { base, home, state: path.join(base, 'mockstate.json') };
}

function run(env, args, extra = {}) {
  const r = spawnSync('node', [EGO].concat(args), {
    encoding: 'utf8',
    env: { ...process.env, HOME: env.home, EGO_DOUBAO_BIN: MOCK, MOCK_STATE: env.state, ...extra },
    timeout: 180000,
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch (e) {
    /* 非 JSON 输出 */
  }
  return { code: r.status, out: r.stdout || '', err: r.stderr || '', json };
}

function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail && !cond ? `  ← ${detail}` : ''}`);
}

// 1. 安装
const e1 = sandbox();
let r = run(e1, ['init', '--root', path.join(e1.base, 'proj'), '--parallel', '2', '--depth', '2', '--timeout', '0.05', '--permission', 'ask_risky']);
check('init 写出全局配置', r.code === 0 && fs.existsSync(path.join(e1.home, '.ego', 'config.json')), r.err);
check('init 生成命令入口', fs.existsSync(path.join(e1.home, '.ego', 'bin', 'ego')));

// 2. doctor
r = run(e1, ['doctor']);
check('doctor 全项通过（mock 环境）', r.code === 0 && r.out.includes('PASS'), r.err);
check('doctor 覆盖 AGENTS.md 探针', r.out.includes('AGENTS.md'));

// 3. 建项目
r = run(e1, ['new', '我想做个能把微信聊天记录导成周报的小工具', '--accept', '导出的周报能直接发群']);
check('new 返回项目目录', r.code === 0 && r.json && fs.existsSync(r.json.dir), r.out + r.err);
const projDir = r.json && r.json.dir;
const slug = r.json && r.json.project;
check('项目命名带日期前缀', /^\d{4}-\d{2}-\d{2}-/.test(String(slug)), String(slug));
check('PROJECT.md / board.md / sessions.md 落盘',
  ['PROJECT.md', 'board.md', 'sessions.md', 'AGENTS.md', 'ledger.jsonl'].every((f) => fs.existsSync(path.join(projDir, f))));

// 4. enter
r = run(e1, ['enter', slug]);
check('enter 输出项目目录', r.code === 0 && r.json.dir === projDir, r.out);

// 5. open 两个会话
r = run(e1, ['open', slug, '--task', '调研可行路径', '--kind', 'research']);
check('open 返回会话ID', r.code === 0 && /sess_/.test(r.json.session_id || ''), r.out + r.err);
r = run(e1, ['open', slug, '--task', '骨架最小可跑', '--kind', 'implement']);
check('第二个会话可开', r.code === 0 && /sess_/.test(r.json.session_id || ''), r.out + r.err);

// 6. 并发上限
r = run(e1, ['open', slug, '--task', '第三个任务']);
check('并发上限拦截（退出码 11）', r.code === 11 && /并发已满/.test(r.out + r.err), r.err);
check('并发拦截给出下一步', /ego collect/.test(r.out + r.err));

// 7. collect：正常
r = run(e1, ['collect', slug, '调研可行路径']);
check('collect 解析四行回执', r.code === 0 && r.json.receipt && r.json.receipt['结论'], r.out + r.err);
check('collect 判定 pass', r.json && r.json.verdict === 'pass');
check('collect 写入黑板', fs.readFileSync(path.join(projDir, 'board.md'), 'utf8').includes('调研可行路径'));

// 8. 先验收，再续投
r = run(e1, ['collect', slug, '骨架最小可跑']);
check('空跑一轮可验收', r.code === 0 && r.json.verdict === 'pass', r.out + r.err);
r = run(e1, ['feed', slug, '骨架最小可跑', '写文件 把骨架落成 output.txt']);
check('feed 续投同一会话', r.code === 0 && r.json.seq === 2, r.out + r.err);
check('feed 后进入待验收', r.json.status === 'review');
r = run(e1, ['feed', slug, '骨架最小可跑', '再补一条']);
check('上一轮未验收时禁止续投', r.code === 2 && /还没验收/.test(r.out + r.err), r.err);
r = run(e1, ['collect', slug, '骨架最小可跑']);
check('collect 检测到真实改动', r.code === 0 && r.json.diff_count >= 1, r.out + r.err);

// 9. 回执缺项
r = run(e1, ['open', slug, '--task', '缺回执', '--kind', 'verify']);
check('可开第三会话（collect 后释放名额）', r.code === 0, r.out + r.err);
r = run(e1, ['collect', slug, '缺回执']);
check('缺回执退出码 13', r.code === 13, `code=${r.code}`);
check('缺回执指出缺哪几行', r.json && r.json.missing_fields.includes('验收'), r.out);

// 10. 回执谎报
r = run(e1, ['open', slug, '--task', '谎报', '--kind', 'implement']);
check('可开谎报任务', r.code === 0, r.out + r.err);
r = run(e1, ['collect', slug, '谎报']);
check('回执说无改动但文件变了 → 待返工', r.code === 0 && r.json.verdict === 'claim_mismatch', r.out + r.err);

// 11. 树深
r = run(e1, ['open', slug, '--task', '子任务', '--parent', '调研可行路径']);
check('父子任务标记深度', r.code === 0 && r.json.depth === 2, r.out + r.err);
r = run(e1, ['open', slug, '--task', '孙任务', '--parent', '子任务']);
check('超过深度上限退出码 12', r.code === 12, `code=${r.code}`);

// 12. 超时
r = run(e1, ['open', slug, '--task', '很慢的任务'], { MOCK_SLEEP: '4000' });
check('超时后状态为 unknown', r.code === 0 && r.json.status === 'unknown', r.out + r.err);
r = run(e1, ['status', slug, '--json']);
check('status 把 unknown 列为待决策', r.json && r.json.needs_decision.some((d) => d.task === '很慢的任务'), r.out);

// 13. 网络失败不被吞
r = run(e1, ['open', slug, '--task', '断网任务'], { MOCK_FAIL: 'network' });
check('网络失败退出码 5 且给下一步', r.code === 5 && /ego doctor/.test(r.out + r.err), r.err);
r = run(e1, ['open', slug, '--task', '未登录任务'], { MOCK_FAIL: 'auth' });
check('未登录退出码 4 且提示扫码', r.code === 4 && /doubao login/.test(r.out + r.err), r.err);

// 13.5 文件记忆：新会话能看到最近改动
r = run(e1, ['open', slug, '--task', '写文件C', '--kind', 'implement']);
check('新会话开会时可开（名额已释放）', r.code === 0, r.out + r.err);
const promptsLog = fs.readFileSync(path.join(projDir, '.mock-prompts.log'), 'utf8');
check('新会话被注入最近改动清单', promptsLog.includes('动手前先看现状'), '看不到现状块');

// 13.6 写冲突：A 在 B 开工后改了同一文件
r = run(e1, ['collect', slug, '写文件C']);
check('收掉 C 释放名额', r.code === 0, r.out + r.err);
r = run(e1, ['open', slug, '--task', '写文件A', '--kind', 'implement']);
check('开 A', r.code === 0, r.out + r.err);
r = run(e1, ['collect', slug, '写文件A']);
check('A 首次验收', r.code === 0 && r.json.verdict === 'pass', r.out + r.err);
r = run(e1, ['open', slug, '--task', '写文件B', '--kind', 'implement']);
check('开 B（快照在 A 之后）', r.code === 0, r.out + r.err);
r = run(e1, ['feed', slug, '写文件A', '写文件 再改一次']);
check('A 在 B 开工后二次改同一文件', r.code === 0, r.out + r.err);
r = run(e1, ['collect', slug, '写文件A']);
check('A 二次验收不自我冲突', r.code === 0 && r.json.verdict === 'pass', r.out + r.err);
r = run(e1, ['collect', slug, '写文件B']);
check('B 命中写冲突 → 待返工', r.code === 0 && r.json.verdict === 'write_conflict', r.out + r.err);
check('冲突报告点名是谁改的', r.json && r.json.conflicts && r.json.conflicts.length >= 1, r.out);

// 13.7 固定槽位：同一会话跨任务复用
r = run(e1, ['new', '槽位与编排测试', '--name', 'slotproj', '--accept', '复用同一会话']);
const sProj = r.json && r.json.dir;
const sSlug = r.json && r.json.project;
check('建槽位测试项目', r.code === 0, r.out + r.err);
r = run(e1, ['slot', 'add', sSlug, '--name', '调研', '--kind', 'research', '--scope', '负责可行性调研与资料收集']);
check('登记固定槽位', r.code === 0 && r.json.slot === '调研', r.out + r.err);
r = run(e1, ['open', sSlug, '--task', '第一问', '--slot', '调研']);
const slotSid = r.json && r.json.session_id;
check('槽位首次使用自动绑会话', r.code === 0 && r.json.reused === false && !!slotSid, r.out + r.err);
r = run(e1, ['collect', sSlug, '调研']);
check('按槽位名收回结果', r.code === 0 && r.json.verdict === 'pass', r.out + r.err);
r = run(e1, ['open', sSlug, '--task', '第二问', '--slot', '调研']);
check('第二次复用同一会话、不新开', r.code === 0 && r.json.reused === true && r.json.session_id === slotSid, r.out + r.err);
check('槽位换了任务名', r.json && r.json.label === '第二问', r.out);
r = run(e1, ['slot', 'list', sSlug]);
check('槽位清单带会话ID', r.code === 0 && r.json.slots.some((x) => x.session_id === slotSid), r.out + r.err);

// 13.8 槽位不占一次性并发名额
r = run(e1, ['new', '并发与编排测试', '--name', 'parproj', '--accept', 'x']);
const pSlug = r.json && r.json.project;
const pDir = r.json && r.json.dir;
r = run(e1, ['open', pSlug, '--task', '一次性A']);
r = run(e1, ['open', pSlug, '--task', '一次性B']);
check('两个一次性任务占满名额', r.code === 0, r.out + r.err);
r = run(e1, ['slot', 'add', pSlug, '--name', '验证', '--kind', 'verify', '--scope', '负责验收']);
r = run(e1, ['open', pSlug, '--task', '验收一轮', '--slot', '验证']);
check('名额满时槽位仍可投', r.code === 0 && r.json.reused === false, r.out + r.err);

// 13.9 无主改动：指挥部或人工绕过流程直接改文件
r = run(e1, ['collect', pSlug, '一次性A']);
r = run(e1, ['open', pSlug, '--task', '只读任务', '--kind', 'research']);
check('腾出名额后开只读任务', r.code === 0, r.out + r.err);
const readTask = '只读任务';
fs.writeFileSync(path.join(pDir, 'manual.txt'), 'someone edited directly\n');
r = run(e1, ['collect', pSlug, readTask]);
check('无主改动被抓出来', r.code === 0 && r.json.unattributed.includes('manual.txt'), r.out + r.err);

// 13.10 临时任务自动清场
r = run(e1, ['new', '临时任务测试', '--name', 'ephproj', '--accept', '用完不留']);
const eSlug = r.json.project;
const eDir = r.json.dir;
r = run(e1, ['open', eSlug, '--task', '临时核对', '--ephemeral', '--kind', 'research']);
const ephSid = r.json && r.json.session_id;
check('临时任务可开', r.code === 0 && !!ephSid, r.out + r.err);
r = run(e1, ['collect', eSlug, '临时核对']);
check('临时任务验收通过即清场', r.code === 0 && r.json.purged && r.json.purged.remote_deleted === true, r.out + r.err);
check('本地会话记录已删', !fs.existsSync(path.join(eDir, '.ego', 'sessions', '临时核对.json')));
const mockState = JSON.parse(fs.readFileSync(e1.state, 'utf8'));
check('服务端会话已删', !mockState.sessions.some((x) => x.session_id === ephSid));
check('回执留在账本', fs.readFileSync(path.join(eDir, 'ledger.jsonl'), 'utf8').includes('ephemeral.receipt'));

// 13.11 手动 purge：归档后清场
r = run(e1, ['open', eSlug, '--task', '常驻任务', '--kind', 'research']);
r = run(e1, ['collect', eSlug, '常驻任务']);
r = run(e1, ['close', eSlug, '常驻任务']);
r = run(e1, ['purge', eSlug]);
check('归档会话可批量清场', r.code === 0 && r.json.purged.some((x) => x.task === '常驻任务'), r.out + r.err);
check('purge 删掉本地记录', !fs.existsSync(path.join(eDir, '.ego', 'sessions', '常驻任务.json')));

// 13.12 gc 剔除失效登记
const regPath = path.join(e1.home, '.ego', 'projects.json');
const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
reg.push({ dir: path.join(e1.base, 'ghost-project'), slug: 'ghost', goal: 'x', at: '2026-01-01' });
fs.writeFileSync(regPath, JSON.stringify(reg, null, 2));
r = run(e1, ['gc']);
check('gc 剔除失效目录', r.code === 0 && r.json.registry_pruned.length >= 1, r.out + r.err);

// 13.14 后台并发：两个任务同时跑，不阻塞
r = run(e1, ['new', '后台并发测试', '--name', 'bgproj', '--accept', '两个同时跑']);
const bgSlug = r.json.project;
run(e1, ['config', 'set', 'timeout_min=1', '--project', bgSlug]);
const t0 = Date.now();
r = run(e1, ['open', bgSlug, '--task', '后台A', '--background'], { MOCK_SLEEP: '1500' });
const t1 = Date.now();
let r2 = run(e1, ['open', bgSlug, '--task', '后台B', '--background'], { MOCK_SLEEP: '1500' });
const t2 = Date.now();
check('后台投递立刻返回（不阻塞）', r.code === 0 && r.json.status === 'running' && t1 - t0 < 2500, `耗时 ${t1 - t0}ms`);
check('两个后台任务可同时投', r2.code === 0 && r2.json.status === 'running' && t2 - t1 < 2500, `耗时 ${t2 - t1}ms`);
r = run(e1, ['collect', bgSlug, '后台A']);
check('collect 等后台跑完并收敛', r.code === 0 && r.json.status === 'done' && r.json.verdict === 'pass', r.out + r.err);
const bgDir = path.join(e1.base, 'proj', bgSlug);
check('后台任务回复文件存在', fs.existsSync(path.join(bgDir, '.ego', 'replies', '后台A-1.md')));

// 13.15 跨进程锁：会话被别的进程占住时拒绝投递
const lockPath = path.join(bgDir, '.ego', 'locks', '加锁任务.lock');
fs.mkdirSync(path.dirname(lockPath), { recursive: true });
fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now() }));
r = run(e1, ['open', bgSlug, '--task', '加锁任务']);
check('锁被占时拒绝投递（退出码 11）', r.code === 11 && /正被另一个进程/.test(r.out + r.err), r.err);
fs.unlinkSync(lockPath);

// 13.13 项目总览
r = run(e1, ['list', '--json']);
check('list 列出全部项目', r.code === 0 && r.json.count >= 3, r.out + r.err);
check('list 带在跑数与槽位数', r.json && r.json.projects.some((x) => x.slots >= 1), JSON.stringify(r.json && r.json.projects));

// 14. gate
r = run(e1, ['gate', 'acceptance_change']);
check('验收变更命中确认（退出码 10）', r.code === 10 && r.json.decision === 'ASK');
r = run(e1, ['gate', 'refactor_detail']);
check('不在清单的事项直接放行', r.code === 0 && r.json.decision === 'GO');

// 15. config
r = run(e1, ['config', 'set', 'parallel=4']);
check('config set 生效', r.code === 0);
r = run(e1, ['config', 'get', 'parallel']);
check('config get 读回新值', r.json && r.json.config === 4, r.out);
r = run(e1, ['config', 'set', 'confirm=acceptance_change,delete_overwrite']);
r = run(e1, ['gate', 'spend']);
check('改设置后确认清单跟着变', r.code === 0 && r.json.decision === 'GO');

// 16. roster
r = run(e1, ['roster']);
check('roster 解析 JSON 列表', r.code === 0 && r.json.count >= 1, r.out + r.err);

// 17. status
r = run(e1, ['status', slug]);
check('status 文本视图可读', r.code === 0 && r.out.includes('项目'), r.out + r.err);

// 19. 交付清单
r = run(e1, ['new', '交付验收项目', '--name', 'dlv']);
const dlv = r.json.project;
r = run(e1, ['open', dlv, '--task', '写文件产出一个文件']);
run(e1, ['collect', dlv, '写文件产出一个文件']);
r = run(e1, ['deliver', dlv, '--json']);
check('交付清单收录产物', r.code === 0 && r.json.items.some((i) => i.path === 'output.txt' && i.status === '待确认'), r.out + r.err);
r = run(e1, ['deliver', 'confirm', dlv, 'output.txt']);
check('交付清单可确认', r.code === 0 && fs.readFileSync(path.join(e1.base, 'proj', dlv, 'DELIVERY.md'), 'utf8').includes('已确认'), r.out + r.err);
r = run(e1, ['deliver', 'drop', dlv, 'output.txt']);
check('交付清单可移除', r.code === 0 && !fs.readFileSync(path.join(e1.base, 'proj', dlv, 'DELIVERY.md'), 'utf8').includes('output.txt'), r.out + r.err);

// 20. 独立验收命令
r = run(e1, ['new', '验收命令项目', '--name', 'vfy']);
const vfy = r.json.project;
r = run(e1, ['open', vfy, '--task', '写文件并自测']);
r = run(e1, ['collect', vfy, '写文件并自测', '--verify', 'test -f output.txt']);
check('verify 通过时判 pass', r.code === 0 && r.json.verdict === 'pass' && r.json.verified === true, r.out + r.err);
r = run(e1, ['open', vfy, '--task', '写文件并自测二']);
r = run(e1, ['collect', vfy, '写文件并自测二', '--verify', 'test -f 不存在.txt']);
check('verify 失败时判 verify_failed', r.code === 0 && r.json.verdict === 'verify_failed' && r.json.status === 'rework', r.out + r.err);

// 21. 环境故障不冤枉会话
r = run(e1, ['new', '环境故障项目', '--name', 'envf']);
const envf = r.json.project;
r = run(e1, ['open', envf, '--task', '网络抖动任务'], { MOCK_FAIL: 'network' });
check('投递失败留痕而不是凭空消失', r.json && r.json.status === 'unknown' && r.json.reason === 'network' && r.code === 5, r.out + r.err);
r = run(e1, ['collect', envf, '网络抖动任务']);
check('服务不可达不判回执缺行', r.code === 0 && r.json.verdict === 'network' && r.json.status === 'unknown', r.out + r.err);

// 22. gc 清理失效指针
r = run(e1, ['new', '会被删掉的项目', '--name', 'gone']);
const gone = r.json.project;
run(e1, ['enter', gone]);
fs.rmSync(path.join(e1.base, 'proj', gone), { recursive: true, force: true });
r = run(e1, ['gc']);
check('gc 清掉指向已删项目的指针', r.code === 0 && String(r.json.current_cleared).endsWith(gone), r.out + r.err);

// 23. 越界自检
r = run(e1, ['audit', dlv, '--json']);
check('audit 能列出全局视图', r.code === 0 && typeof r.json.files === 'number' && Array.isArray(r.json.unowned), r.out + r.err);
fs.writeFileSync(path.join(e1.base, 'proj', dlv, '指挥部手改.txt'), 'x');
r = run(e1, ['audit', dlv, '--json']);
check('audit 抓出指挥部亲手改的文件', r.code === 0 && r.json.unowned.includes('指挥部手改.txt'), r.out + r.err);

// 24. 章程 / 组织 / 更新检查
r = run(e1, ['version']);
check('version 报版本号', r.code === 0 && r.json.version === '2.6.0', r.out + r.err);
r = run(e1, ['charter']);
check('charter 输出公司章程', r.code === 0 && r.out.includes('公司章程') && r.out.includes('分发'), r.out + r.err);
r = run(e1, ['new', '建制项目', '--name', 'orgp']);
const orgp = r.json.project;
r = run(e1, ['org', 'init', orgp]);
check('org init 建三个部门', r.code === 0 && r.json.created.length === 3 && r.json.slots.length === 3, r.out + r.err);
r = run(e1, ['org', 'init', orgp]);
check('org init 可重入不重复建', r.code === 0 && r.json.created.length === 0, r.out + r.err);
r = run(e1, ['config', 'set', 'update.url=']);
r = run(e1, ['update', 'check', '--force', '--json']);
check('update 未配置时明确提示', r.code === 0 && r.json.status === 'unconfigured', r.out + r.err);
const cfx = path.join(e1.base, 'fixture.json');
fs.writeFileSync(cfx, JSON.stringify({ latest: '9.9.9' }));
r = run(e1, ['update', 'check', '--force', '--json', '--fixture', cfx]);
check('update 发现新版', r.code === 0 && r.json.status === 'outdated' && r.json.latest === '9.9.9', r.out + r.err);
fs.writeFileSync(cfx, JSON.stringify({ latest: '2.6.0' }));
r = run(e1, ['update', 'check', '--force', '--json', '--fixture', cfx]);
check('update 同版本判最新', r.code === 0 && r.json && r.json.status === 'current', r.out + r.err);

// 18. close
r = run(e1, ['close', slug, '调研可行路径']);
check('close 归档会话', r.code === 0 && r.json.status === 'closed');

const failed = results.filter((x) => !x.ok);
console.log('');
console.log(`${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  console.log('失败项：' + failed.map((f) => f.name).join('、'));
  process.exit(1);
}
if (process.env.KEEP_TMP) console.log('临时目录：' + e1.base);
else fs.rmSync(e1.base, { recursive: true, force: true });
