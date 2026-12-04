// 回归测试：node tests/bench.mjs
// 用注入的短间隔测真实 ticker 行为，用临时 dataDir 测持久化恢复，不必等 40 分钟。

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import def, {
  ID, TICK_MS, MIN_INTERVAL_MS, REMINDER_MS, ReminderWorld,
  normalize, isDue, nextAtOf, dayKey, hhmm, dailyTimestamp,
} from '../src/index.js';

let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('大肥鱼提醒事项 · 回归测试\n');

const TZ = 'Asia/Shanghai';

console.log('契约');
check('id 正确', def.id === ID && ID === 'bigfish-reminder');
check('label 非空', typeof def.label === 'string' && def.label.length > 0);
check('defaults 返回 enabled:true', def.defaults()?.enabled === true);
check('create 返回 World 实例', def.create({}) instanceof ReminderWorld);
check('默认调度间隔 30 秒', TICK_MS === 30 * 1000);
check('默认最小间隔 1 分钟', MIN_INTERVAL_MS === 60 * 1000);
check('久坐间隔 40 分钟', REMINDER_MS === 40 * 60 * 1000);

const pkg = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../package.json', import.meta.url), 'utf8'));
check('keywords 含 cortico-world（WebUI 可搜到）', (pkg.keywords ?? []).includes('cortico-world'));

const probe = def.create({ timezone: TZ });
check('envPromptVars 返回 null（不注入提示）', probe.envPromptVars() === null);
const tools = probe.tools();
check('工具表有且仅有两个只读工具', tools.length === 2 && tools.every((t) => t.tags.includes('read')));
check('工具名为 reminder_list / reminder_status',
  tools.some((t) => t.name === 'reminder_list') && tools.some((t) => t.name === 'reminder_status'));
check('describe 声明了 reminder.due 事件', def.describe.events.some((e) => e.type === 'reminder.due' && e.trigger === 'flush'));
check('describe 声明了两个工具', def.describe.tools.length === 2);

console.log('\n数据模型 normalize');
const ok = normalize({ title: '喝水', kind: 'interval', intervalMs: 5 * 60 * 1000 }, { minIntervalMs: 1 });
check('合法 interval 归一化', ok.kind === 'interval' && ok.intervalMs === 300000 && ok.atTime === null);
check('persist 默认 true', ok.persist === true && normalize({ title: 'x', kind: 'daily', atTime: '09:00' }).persist === true);
check('interval 默认 lastFiredAt 为 null', ok.lastFiredAt === null);
check('daily 归一化', normalize({ title: 'x', kind: 'daily', atTime: '09:00' }).atTime === '09:00');
check('once 归一化为 ISO', (() => {
  const t = new Date(Date.now() + 60000).toISOString();
  return normalize({ title: 'x', kind: 'once', atTime: t }).atTime === t;
})());
let threw = false; try { normalize({ title: '', kind: 'interval', intervalMs: 1000 }, { minIntervalMs: 1 }); } catch { threw = true; }
check('空标题被拒', threw);
threw = false; try { normalize({ title: 'x', kind: 'cron', atTime: '09:00' }); } catch { threw = true; }
check('未知类型被拒', threw);
threw = false; try { normalize({ title: 'x', kind: 'interval', intervalMs: 1000 }); } catch { threw = true; }
check('间隔小于下限被拒（默认 1 分钟）', threw);
threw = false; try { normalize({ title: 'x', kind: 'daily', atTime: '9点' }); } catch { threw = true; }
check('daily 非法时间被拒', threw);
threw = false; try { normalize({ title: 'x', kind: 'once', atTime: '不是时间' }); } catch { threw = true; }
check('once 非法时间被拒', threw);

console.log('\n调度纯函数 isDue / nextAtOf');
const now = Date.now();
const iv = { title: 'x', kind: 'interval', intervalMs: 1000, enabled: true, lastFiredAt: now - 2000, createdAt: now };
check('interval 已过期 → 到点', isDue(iv, now, TZ) === true);
check('interval 未过期 → 不到点', isDue({ ...iv, lastFiredAt: now - 500 }, now, TZ) === false);
check('禁用事项不到点', isDue({ ...iv, enabled: false }, now, TZ) === false);
check('interval 下次 = lastFiredAt + 间隔', nextAtOf(iv, now, TZ) === now - 2000 + 1000);

const dailyPast = { title: 'x', kind: 'daily', atTime: '00:00', enabled: true, lastFiredAt: null, createdAt: now };
check('daily 时刻已过且未触发 → 到点', isDue(dailyPast, now, TZ) === true);
check('daily 今天已触发 → 不到点', isDue({ ...dailyPast, lastFiredAt: now }, now, TZ) === false);
const dailyNext = nextAtOf(dailyPast, now, TZ);
check('daily 已过 → 下次是明天', dailyNext > now && dailyNext < now + 24 * 3600 * 1000);

const oncePast = { title: 'x', kind: 'once', atTime: new Date(now - 1000).toISOString(), enabled: true, lastFiredAt: null, createdAt: now };
check('once 已过 → 到点', isDue(oncePast, now, TZ) === true);
check('once 未到 → 不到点', isDue({ ...oncePast, atTime: new Date(now + 3600000).toISOString() }, now, TZ) === false);
check('once 下次 = 触发时刻', nextAtOf(oncePast, now, TZ) === Date.parse(oncePast.atTime));

check('dayKey 返回 YYYY-MM-DD', /^\d{4}-\d{2}-\d{2}$/.test(dayKey(now, TZ)));
check('hhmm 返回 HH:mm', /^\d{2}:\d{2}$/.test(hhmm(now, TZ)));
const dt = dailyTimestamp('09:00', TZ, now);
check('dailyTimestamp 落在 [今天 08:00, 明天 10:00) 区间', dt > now - 26 * 3600 * 1000 && dt < now + 26 * 3600 * 1000);

console.log('\n首次启动注入内置久坐项');
const w0 = new ReminderWorld({ timezone: TZ, dataDir: null });
w0.load();
check('注入一条久坐项', w0.items.length === 1 && w0.items[0].builtin === true);
check('久坐项 type=interval 且 40 分钟', w0.items[0].kind === 'interval' && w0.items[0].intervalMs === REMINDER_MS);
check('久坐项默认 persist', w0.items[0].persist === true);

console.log('\n增删改核心方法');
const host = { pushEvent: async () => ({}) };
const wc = new ReminderWorld({ timezone: TZ, dataDir: null }, { minIntervalMs: 1 });
await wc.start(host);
wc.items = []; // 清掉久坐，专注测增删改
const added = wc.addReminder({ title: '喝水', kind: 'interval', intervalMs: 60000, persist: false });
check('add 返回描述且入列', added.title === '喝水' && wc.items.length === 1);
check('interval add 后 lastFiredAt 已初始化', wc.items[0].lastFiredAt != null);
wc.addReminder({ title: '复盘', kind: 'daily', atTime: '21:00', persist: false });
check('add 第二条', wc.items.length === 2);
const toggled = wc.toggleReminder(added.id, false);
check('toggle 关闭', toggled.enabled === false && wc.items[0].enabled === false);
const updated = wc.updateReminder(added.id, { title: '喝水（改）' });
check('update 改标题', updated.title === '喝水（改）' && wc.items[0].title === '喝水（改）');
const removed = wc.removeReminder(added.id);
check('remove 删除', removed.id === added.id && wc.items.length === 1);
threw = false; try { wc.removeReminder('不存在'); } catch { threw = true; }
check('remove 不存在的 id 被拒', threw);
threw = false; try { wc.updateReminder('不存在', {}); } catch { threw = true; }
check('update 不存在的 id 被拒', threw);
// 恢复内置
const restored = wc.restoreBuiltin();
check('restoreBuiltin 注入久坐', restored === true && wc.items.some((x) => x.builtin));
check('restoreBuiltin 幂等（已存在返回 false）', wc.restoreBuiltin() === false);

console.log('\n持久化：persist 项重启恢复');
const tmpDir = mkdtempSync(join(tmpdir(), 'rm-test-'));
try {
  const w1 = new ReminderWorld({ timezone: TZ, dataDir: tmpDir }, { minIntervalMs: 1 });
  await w1.start(host);
  check('首次启动注入久坐', w1.items.some((x) => x.builtin));
  w1.addReminder({ title: '持久项', kind: 'interval', intervalMs: 5 * 60 * 1000, persist: true });
  w1.addReminder({ title: '临时项', kind: 'interval', intervalMs: 5 * 60 * 1000, persist: false });
  await w1.stop();

  const w2 = new ReminderWorld({ timezone: TZ, dataDir: tmpDir }, { minIntervalMs: 1 });
  await w2.start(host);
  check('重启恢复 persist 项', w2.items.some((x) => x.title === '持久项'));
  check('重启不恢复非 persist 项', !w2.items.some((x) => x.title === '临时项'));
  check('久坐项仍在', w2.items.some((x) => x.builtin));
  const sed = w2.items.find((x) => x.builtin);
  check('久坐项重启后计时起点重置', sed.lastFiredAt >= w2.startedAt - 1 && sed.lastFiredAt <= Date.now());
  await w2.stop();
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}

console.log('\n定时器行为（tick 20ms，注入 40ms 间隔）');
const events = [];
const host2 = { pushEvent: async (e, opts) => { events.push({ e, opts }); return {}; } };
const wt = new ReminderWorld({ timezone: TZ, dataDir: null }, { tickMs: 20, minIntervalMs: 1 });
await wt.start(host2);
wt.addReminder({ title: '测试间隔', kind: 'interval', intervalMs: 40, persist: false });
await sleep(150);
const n = events.length;
check('约 150ms 内触发 2~5 次', n >= 2 && n <= 5, `实到 ${n} 次`);
const first = events[0];
check('事件类型 reminder.due', first?.e.type === 'reminder.due');
check('origin=internal（内部唤醒路径）', first?.e.origin === 'internal');
check('trigger=flush（立即投递）', first?.opts.trigger === 'flush');
check('source 用 world id', first?.e.source === ID);
check('ts 是 ISO 时间', !Number.isNaN(Date.parse(first?.e.ts ?? '')));
check('meta 记了事项标题与次数', first?.e.meta?.title === '测试间隔' && first?.e.meta?.fired === 1);
check('事件正文只给角度、不给逐字稿', first?.e.text.includes('这次的角度是「') && first?.e.text.includes('用你自己的话'));
check('事件正文要求不设闹钟', first?.e.text.includes('不要调用 alarm_set'));
const angles = events.slice(0, 3).map((x) => x.e.meta?.angle);
check('角度轮换（三次不重样）', angles.every(Boolean) && new Set(angles).size === angles.length, angles.join(' / '));
const afterStop = events.length;
await wt.stop();
await sleep(60);
check('stop 后不再推事件', events.length === afterStop);

console.log('\nonce 项触发后删除');
const ev2 = [];
const host3 = { pushEvent: async (e, opts) => { ev2.push({ e, opts }); return {}; } };
const wo = new ReminderWorld({ timezone: TZ, dataDir: null }, { tickMs: 20, minIntervalMs: 1 });
await wo.start(host3);
wo.addReminder({ title: '一次性提醒', kind: 'once', atTime: new Date(Date.now() + 30).toISOString(), persist: false });
await sleep(90);
check('once 触发后从列表删除', !wo.items.some((x) => x.title === '一次性提醒'));
check('once 触发了一次事件', ev2.some((x) => x.e.meta?.kind === 'once' && x.e.meta?.title === '一次性提醒'));

console.log('\n只读工具回执');
const wr = new ReminderWorld({ timezone: TZ, dataDir: null }, { minIntervalMs: 1 });
const tools2 = wr.tools();
const beforeStart = await tools2[1].handler({});
check('未启动时说明清楚', beforeStart.includes('还没启动'));
await wr.start(host);
wr.items = [];
wr.addReminder({ title: '喝水', kind: 'interval', intervalMs: 60000, persist: false });
const listText = await tools2[0].handler({});
check('reminder_list 列出行项', listText.includes('「喝水」') && listText.includes('每隔'));
const statusText = await tools2[1].handler({});
check('reminder_status 显示共几条', statusText.includes('共 1 条'));

console.log('\nWebUI invoke');
const wui = new ReminderWorld({ timezone: TZ, dataDir: null }, { minIntervalMs: 1 });
const uiDecl = wui.webUi();
check('webUi 返回两个面板', uiDecl.panels?.some((p) => p.id === 'status' && p.getMethods?.includes('state')) && uiDecl.panels?.some((p) => p.id === 'manage'));
const snap0 = await uiDecl.invoke('status', 'state');
check('status.state 返回快照', snap0.running === false && 'items' in snap0 && 'nextAt' in snap0);
await wui.start(host);
const a = await uiDecl.invoke('manage', 'add', [{ title: '面板添加', kind: 'daily', atTime: '09:00', persist: false }]);
check('manage.add 返回描述', a.title === '面板添加');
const lst = await uiDecl.invoke('manage', 'list');
check('manage.list 含新项', lst.items.some((x) => x.title === '面板添加'));
const up = await uiDecl.invoke('manage', 'update', [{ id: a.id, patch: { title: '面板添加（改）' } }]);
check('manage.update 改标题', up.title === '面板添加（改）');
const tg = await uiDecl.invoke('manage', 'toggle', [{ id: a.id, enabled: false }]);
check('manage.toggle 关闭', tg.enabled === false);
const rm = await uiDecl.invoke('manage', 'remove', [{ id: a.id }]);
check('manage.remove 删除', rm.id === a.id);
const rs = await uiDecl.invoke('manage', 'restore');
check('manage.restore 返回 restored', typeof rs?.restored === 'boolean');
threw = false; try { await uiDecl.invoke('manage', 'bogus'); } catch { threw = true; }
check('未知方法被拒绝', threw);
threw = false; try { await uiDecl.invoke('nope', 'state'); } catch { threw = true; }
check('未知面板被拒绝', threw);

// 前端 bundle 与样式存在性
const fs = await import('node:fs/promises');
const clientUrl = new URL('../src/webui/client.js', import.meta.url);
const styleUrl = new URL('../src/webui/style.css', import.meta.url);
check('webUiClient 文件存在', await fs.access(clientUrl).then(() => true, () => false));
check('webUiStyle 文件存在', await fs.access(styleUrl).then(() => true, () => false));
const panelMod = (await import(clientUrl.href)).default;
check('前端 bundle 导出 panels.status/manage', typeof panelMod?.panels?.status?.mount === 'function' && typeof panelMod?.panels?.manage?.mount === 'function');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项。`);
process.exit(fail ? 1 : 0);
