// 大肥鱼提醒事项 · World 入口。
// 一个程序级的提醒事项调度引擎：多条事项，各自按 interval / daily / once 三种类型到点触发，
// 到点把桌宠叫醒、让它用自己的话提醒用户。久坐提醒是其中一条内置预置事项。
//
// 设计要点：
//   - 计时是程序级的（统一低频率 ticker 扫描），不依赖模型记性、不依赖闹钟持久化；
//   - 勾选「重启后保留」的事项落盘到宿主 dataDir，重启后照常触发；不勾选的只在本次会话有效；
//   - 增删改的核心逻辑（add/remove/update/toggle/list）放在类里、与入口无关：
//     WebUI 面板是入口之一，未来若开放「让桌宠自己加提醒」，只需在 tools() 加声明 + handler，
//     核心零改动。当前只给模型暴露只读工具（reminder_list / reminder_status）。
//   - 系统休眠时 ticker 被挂起，唤醒后到点的事项补触发一次、不会堆积一串。
// 不注入系统提示（envPromptVars 返回 null），不占用日常对话。

import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const ID = 'bigfish-reminder';
export const TICK_MS = 1 * 1000;               // 调度扫描间隔（1 秒，精确到秒）
export const MIN_INTERVAL_MS = 60 * 1000;       // 间隔型的最小间隔（1 分钟）
export const REMINDER_MS = 40 * 60 * 1000;      // 内置久坐提醒的间隔（40 分钟）
const SEDENTARY_TITLE = '起身活动一下';

const KINDS = ['interval', 'daily', 'once'];
const REPEATS = ['daily', 'weekly', 'weekday', 'monthly', 'everyN'];

// 间隔型事项到点只给一个「提醒角度」，措辞交给她自己组织——她的说话风格已在 CONSTITUTION.md 里。
// 主题轮换由程序保证（不依赖模型记性），但不写逐字稿，别剥夺她的表达。
const TOPICS = [
  '倒杯水喝',
  '站起来伸个懒腰',
  '扭扭脖子、看看远处',
  '离开椅子走一圈',
  '舒展一下肩背',
  '活动活动手脚',
];

function nowIso() {
  return new Date().toISOString();
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 该时区下的「今天」日期键 YYYY-MM-DD，用于 daily 型判重。 */
export function dayKey(ts, tz) {
  try {
    const p = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date(ts));
    const get = (t) => p.find((x) => x.type === t)?.value ?? '00';
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return new Date(ts).toISOString().slice(0, 10);
  }
}

/** 该时区下的墙钟 HH:mm（24 小时、补零），用于 daily 型到点比较。 */
export function hhmm(ts, tz) {
  try {
    const p = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz || 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(ts));
    const get = (t) => p.find((x) => x.type === t)?.value ?? '00';
    return `${get('hour')}:${get('minute')}`;
  } catch {
    const d = new Date(ts);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
}

/** 某时区相对 UTC 的偏移（分钟，东为正）。拿不到就退化为进程时区。 */
function tzOffsetMinutes(tz, ts) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, timeZoneName: 'longOffset',
    }).formatToParts(new Date(ts));
    const name = parts.find((x) => x.type === 'timeZoneName')?.value || 'GMT';
    const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(name);
    if (m) {
      const sign = m[1] === '-' ? -1 : 1;
      return sign * (Number(m[2]) * 60 + Number(m[3] || 0));
    }
  } catch {
    /* 退化到进程时区 */
  }
  return -new Date(ts).getTimezoneOffset();
}

/** 把 YYYY-MM-DD 加 n 天。 */
function addDaysKey(dateKey, n) {
  const d = new Date(`${dateKey}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** dateKey 是周几（1=周一 ~ 7=周日）。 */
function dayOfWeek(dateKey) {
  const dow = new Date(`${dateKey}T00:00:00Z`).getUTCDay();
  return dow === 0 ? 7 : dow;
}

/** dateKey 所在月份的天数。 */
function daysInMonth(dateKey) {
  const [y, m] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** a、b 两个 YYYY-MM-DD 之间相差的天数（b - a）。 */
function daysBetweenKey(a, b) {
  return Math.round((new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime()) / 86400000);
}

/** dateKey 这一天在该时区下 atTime 的绝对时间戳。 */
function dateKeyTimestamp(dateKey, atTime, tz) {
  const [hh, mm] = String(atTime).split(':').map(Number);
  const [y, mo, d] = dateKey.split('-').map(Number);
  const utcGuess = Date.UTC(y, mo - 1, d, hh, mm, 0, 0);
  return utcGuess - tzOffsetMinutes(tz, utcGuess) * 60_000;
}

/** 该时区「今天 atTime」的绝对时间戳（毫秒）。 */
export function dailyTimestamp(atTime, tz, now) {
  return dateKeyTimestamp(dayKey(now, tz), atTime, tz);
}

/** 判断某一天（YYYY-MM-DD）是否命中 daily 型事项的重复规则。 */
export function matchesRepeat(item, dateKey, tz) {
  const r = item.repeat ?? 'daily';
  if (r === 'daily') return true;
  if (r === 'weekday') return dayOfWeek(dateKey) <= 5;                 // 周一~周五
  if (r === 'weekly') return dayOfWeek(dateKey) === item.weekday;
  if (r === 'monthly') {
    const last = daysInMonth(dateKey);
    return Number(dateKey.slice(8, 10)) === Math.min(item.monthday, last); // 月末顺延到该月最后一天
  }
  if (r === 'everyN') {
    const anchor = Number.isFinite(item.createdAt) ? item.createdAt : Date.now();
    const diff = daysBetweenKey(dayKey(anchor, tz), dateKey);
    return diff >= 0 && diff % item.everyNDays === 0;
  }
  return true;
}

/** 校验 + 归一化一条事项输入；非法时抛错，供 add/update 共用同一道闸。 */
export function normalize(input, opts = {}) {
  const minIntervalMs = opts.minIntervalMs ?? MIN_INTERVAL_MS;
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) throw new Error('标题不能为空');
  const kind = input.kind;
  if (!KINDS.includes(kind)) throw new Error(`未知的类型: ${kind}`);

  const item = {
    id: typeof input.id === 'string' && input.id ? input.id : randomUUID(),
    title,
    kind,
    enabled: input.enabled !== false,
    deliveryFailed: input.deliveryFailed === true,
    persist: input.persist !== false,
    builtin: !!input.builtin,
    lastFiredAt: Number.isFinite(input.lastFiredAt) ? input.lastFiredAt : null,
    createdAt: Number.isFinite(input.createdAt) ? input.createdAt : Date.now(),
  };

  if (kind === 'interval') {
    const ms = Number(input.intervalMs);
    if (!Number.isFinite(ms) || ms < minIntervalMs) {
      throw new Error(`间隔至少 ${Math.round(minIntervalMs / 1000)} 秒`);
    }
    item.intervalMs = Math.floor(ms);
    item.atTime = null;
  } else if (kind === 'daily') {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(input.atTime || ''))) {
      throw new Error('每天的时间需为 HH:mm（24 小时制）');
    }
    item.atTime = input.atTime;
    item.intervalMs = null;
    // 重复周期：默认每天，向后兼容旧数据（无 repeat 字段即每天）。
    const repeat = input.repeat ?? 'daily';
    if (!REPEATS.includes(repeat)) throw new Error(`未知的重复周期: ${repeat}`);
    item.repeat = repeat;
    if (repeat === 'weekly') {
      const wd = Number(input.weekday);
      if (!Number.isInteger(wd) || wd < 1 || wd > 7) throw new Error('每周需要指定 1~7（周一~周日）');
      item.weekday = wd;
    } else if (repeat === 'monthly') {
      const md = Number(input.monthday);
      if (!Number.isInteger(md) || md < 1 || md > 31) throw new Error('每月需要指定 1~31 号');
      item.monthday = md;
    } else if (repeat === 'everyN') {
      const n = Number(input.everyNDays);
      if (!Number.isInteger(n) || n < 2) throw new Error('每 N 天需要 N ≥ 2');
      item.everyNDays = n;
    }
  } else {
    const ts = Date.parse(input.atTime);
    if (!Number.isFinite(ts)) throw new Error('一次性提醒需要一个有效的时间');
    item.atTime = new Date(ts).toISOString();
    item.intervalMs = null;
  }
  return item;
}

/** 该事项在 now 这个时刻是否已到点。纯函数，便于测试。 */
export function isDue(item, now, tz) {
  if (!item || item.enabled === false) return false;
  if (item.kind === 'interval') {
    const base = item.lastFiredAt ?? item.createdAt ?? now;
    return base + item.intervalMs <= now;
  }
  if (item.kind === 'daily') {
    const firedToday = item.lastFiredAt != null && dayKey(item.lastFiredAt, tz) === dayKey(now, tz);
    return !firedToday && matchesRepeat(item, dayKey(now, tz), tz) && hhmm(now, tz) >= item.atTime;
  }
  if (item.kind === 'once') {
    return Date.parse(item.atTime) <= now;
  }
  return false;
}

/** 该事项下一次触发的绝对时间戳；已禁用返回 null。 */
export function nextAtOf(item, now, tz) {
  if (!item || item.enabled === false) return null;
  if (item.kind === 'interval') {
    const base = item.lastFiredAt ?? item.createdAt ?? now;
    return base + item.intervalMs;
  }
  if (item.kind === 'daily') {
    const repeat = item.repeat ?? 'daily';
    const todayKey = dayKey(now, tz);
    const firedToday = item.lastFiredAt != null && dayKey(item.lastFiredAt, tz) === todayKey;
    if (repeat === 'daily') {
      const ts = dailyTimestamp(item.atTime, tz, now);
      return !firedToday && ts >= now ? ts : ts + 24 * 60 * 60 * 1000;
    }
    // 其他重复周期：从今天（若今天已触发则从明天）起逐日找下一个命中日。
    let cursor = firedToday ? addDaysKey(todayKey, 1) : todayKey;
    for (let i = 0; i < 400; i++) {
      if (matchesRepeat(item, cursor, tz)) {
        const ts = dateKeyTimestamp(cursor, item.atTime, tz);
        if (ts >= now) return ts;
      }
      cursor = addDaysKey(cursor, 1);
    }
    return null;
  }
  if (item.kind === 'once') return Date.parse(item.atTime);
  return null;
}

/** 内置久坐项。每次启动重置计时起点，语义是「上线后满 40 分钟」。 */
function makeSedentary(now) {
  return {
    id: randomUUID(),
    title: SEDENTARY_TITLE,
    kind: 'interval',
    intervalMs: REMINDER_MS,
    enabled: true,
    persist: true,
    builtin: true,
    lastFiredAt: now,
    createdAt: now,
  };
}

function clock(tz, ms) {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(11, 16);
  }
}

function minutesText(ms) {
  const n = Math.max(0, Math.round(ms / 60_000));
  return n >= 60 ? `${Math.floor(n / 60)} 小时 ${n % 60} 分钟` : `${n} 分钟`;
}

const KIND_TEXT = { interval: '每隔', daily: '定时', once: '一次性' };
const WEEKDAY_TEXT = { 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日' };
function repeatText(it) {
  const r = it.repeat ?? 'daily';
  if (r === 'daily') return '每天';
  if (r === 'weekly') return `每${WEEKDAY_TEXT[it.weekday] ?? '周'}`;
  if (r === 'weekday') return '每个工作日';
  if (r === 'monthly') return `每月 ${it.monthday} 号`;
  if (r === 'everyN') return `每 ${it.everyNDays} 天`;
  return '每天';
}

const LIST_TOOL = {
  name: 'reminder_list',
  description:
    '列出大肥鱼提醒事项里的所有提醒：每条的名字、类型（间隔/定时/一次性）、是否启用、下一次什么时候触发。' +
    '想看看有哪些提醒、或确认某条提醒还在不在，就调这个。只读，不增删改任何事项。',
  tags: ['read'],
  parameters: { type: 'object', additionalProperties: false, properties: {} },
};

const STATUS_TOOL = {
  name: 'reminder_status',
  description:
    '查提醒事项引擎的运行状态：计时器是否在跑、一共有几条、已经提醒过几次、下一次提醒什么时候。' +
    '想确认提醒系统是不是还正常走时，就调这个。只读，不改变任何设置。',
  tags: ['read'],
  parameters: { type: 'object', additionalProperties: false, properties: {} },
};

export class ReminderWorld {
  constructor(ctx, opts = {}) {
    this.id = ID;
    this.ctx = ctx;
    this.timezone = ctx?.timezone || 'Asia/Shanghai';
    this.tickMs = opts.tickMs ?? TICK_MS;
    this.minIntervalMs = opts.minIntervalMs ?? MIN_INTERVAL_MS;
    this.host = null;
    this.timer = null;
    this.startedAt = null;
    this.fired = 0;
    this.archived = 0;
    this.attempts = 0;
    this.pending = new Map();
    this.topicIndex = 0;
    this.writeError = null;
    this.loaded = false;
    this.items = [];
    // 持久化路径；没有 dataDir（单测里的假 ctx）就退成内存模式。
    const dataDir = ctx?.dataDir;
    this.filePath = dataDir ? join(dataDir, 'bigfish-reminder', 'reminders.json') : null;
  }

  envPromptVars() {
    // 不进系统前缀：提醒只在到点的事件里出现，日常对话零影响。
    return null;
  }

  /** 只读快照：工具回执和 WebUI 面板共用同一份，避免两处口径漂移。 */
  snapshot() {
    return {
      startedAt: this.startedAt,
      fired: this.fired,
      archived: this.archived,
      total: this.items.length,
      running: this.startedAt !== null && this.timer !== null,
      enabled: this.ctx?.cfg?.enabled !== false,
      timezone: this.timezone,
      now: Date.now(),
      nextAt: this.nextAt(),
      items: this.items.map((it) => this.describeItem(it)),
      writeError: this.writeError,
      mode: this.filePath ? 'file' : 'memory',
    };
  }

  describeItem(it) {
    return {
      id: it.id,
      title: it.title,
      kind: it.kind,
      enabled: it.enabled,
      deliveryFailed: it.deliveryFailed === true,
      persist: it.persist,
      builtin: !!it.builtin,
      intervalMs: it.intervalMs ?? null,
      atTime: it.atTime ?? null,
      lastFiredAt: it.lastFiredAt ?? null,
      repeat: it.repeat ?? 'daily',
      weekday: it.weekday ?? null,
      monthday: it.monthday ?? null,
      everyNDays: it.everyNDays ?? null,
      nextAt: nextAtOf(it, Date.now(), this.timezone),
    };
  }

  /** 最近一条到点时间（用于状态展示）。 */
  nextAt() {
    let min = null;
    for (const it of this.items) {
      const t = nextAtOf(it, Date.now(), this.timezone);
      if (t != null && (min === null || t < min)) min = t;
    }
    return min;
  }

  // -------------------------------------------------------------------------
  // 增删改核心（入口无关：WebUI 与未来模型工具共用这一套）
  // -------------------------------------------------------------------------

  addReminder(input) {
    const item = normalize({
      ...input, deliveryFailed: false, id: randomUUID(), builtin: false, createdAt: Date.now(), lastFiredAt: null,
    }, { minIntervalMs: this.minIntervalMs });
    if (item.kind === 'interval' && item.lastFiredAt == null) item.lastFiredAt = Date.now();
    this.commitItems([...this.items, item], item.persist);
    return this.describeItem(item);
  }

  removeReminder(id) {
    if (this.pending.has(id)) throw new Error('正在投递，请稍后再操作');
    const idx = this.items.findIndex((x) => x.id === id);
    if (idx < 0) throw new Error(`找不到事项: ${id}`);
    const removed = this.items[idx];
    this.commitItems(this.items.toSpliced(idx, 1), removed.persist);
    return this.describeItem(removed);
  }

  updateReminder(id, patch = {}) {
    if (this.pending.has(id)) throw new Error('正在投递，请稍后再操作');
    const idx = this.items.findIndex((x) => x.id === id);
    if (idx < 0) throw new Error(`找不到事项: ${id}`);
    const cur = this.items[idx];
    const next = normalize({ ...cur, ...patch, id: cur.id }, { minIntervalMs: this.minIntervalMs });
    // 保留不该被 patch 覆盖的内部字段。
    const changedKind = next.kind !== cur.kind;
    next.builtin = cur.builtin && !changedKind;
    next.lastFiredAt = changedKind
      ? (next.kind === 'interval' ? Date.now() : null)
      : cur.lastFiredAt;
    next.deliveryFailed = !next.enabled && cur.deliveryFailed === true;
    next.createdAt = cur.createdAt;
    this.commitItems(this.items.with(idx, next), next.persist || cur.persist);
    return this.describeItem(next);
  }

  toggleReminder(id, enabled) {
    return this.updateReminder(id, { enabled });
  }

  listReminders() {
    return this.items.map((it) => this.describeItem(it));
  }

  /** 恢复内置久坐项（用户删掉后可用它找回）。返回是否真的注入了一条。 */
  restoreBuiltin() {
    if (this.items.some((x) => x.builtin)) return false;
    this.commitItems([...this.items, makeSedentary(Date.now())], true);
    return true;
  }

  // -------------------------------------------------------------------------
  // 持久化
  // -------------------------------------------------------------------------

  /** 读盘恢复 persist 项；首次启动（文件不存在）注入内置久坐项。 */
  load() {
    const now = Date.now();
    this.loaded = false;
    let raw;
    if (this.filePath) {
      let text;
      try {
        text = readFileSync(this.filePath, 'utf8');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (text !== undefined) raw = JSON.parse(text);
    }
    if (raw !== undefined && !Array.isArray(raw)) throw new Error('提醒存档必须是数组');
    const ids = new Set();
    const items = raw === undefined ? [makeSedentary(now)] : raw.map((rec, index) => {
      const it = normalize(rec, { minIntervalMs: this.minIntervalMs });
      if (!it.persist) throw new Error(`提醒存档第 ${index + 1} 条标记为临时项`);
      if (ids.has(it.id)) throw new Error(`提醒存档第 ${index + 1} 条 ID 重复`);
      ids.add(it.id);
      if (it.kind === 'interval' && (it.builtin || it.lastFiredAt == null)) it.lastFiredAt = now;
      return it;
    });
    if (raw === undefined) this.save(items);
    this.items = items;
    this.loaded = true;
  }

  // 手动操作只在落盘成功后更新快照，失败由调用面板展示。
  commitItems(items, persist) {
    if (this.filePath && !this.loaded) throw new Error('提醒存档尚未成功加载');
    if (persist) this.save(items);
    this.items = items;
  }

  save(items) {
    if (!this.filePath) return;
    try {
      const persist = items.filter((x) => x.persist);
      mkdirSync(dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      writeFileSync(tmp, JSON.stringify(persist, null, 2), 'utf8');
      renameSync(tmp, this.filePath);
      this.writeError = null;
    } catch (error) {
      this.writeError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // 调度
  // -------------------------------------------------------------------------

  startTicker() {
    this.stopTicker();
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.timer.unref?.();
  }

  stopTicker() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** 扫一遍所有启用事项，到点的触发。一次 tick 只对每条到点项触发一次。 */
  tick() {
    if (!this.host) return;
    const now = Date.now();
    for (const item of this.items) {
      if (this.pending.has(item.id) || !isDue(item, now, this.timezone)) continue;
      const task = this.fire(item, now).finally(() => this.pending.delete(item.id));
      this.pending.set(item.id, task);
      void task.catch((error) => console.error('[reminder] 提醒状态更新失败', item.id, error));
    }
  }

  async fire(item, now) {
    const angle = item.kind === 'interval' ? TOPICS[this.topicIndex++ % TOPICS.length] : null;
    const text =
      `【提醒事项·到点了】「${item.title}」到点了。现在开口提醒用户——\n` +
      (angle ? `这次的角度是「${angle}」。\n` : '') +
      `用你自己的话一两句说完就收，别把这句当稿子念。\n` +
      `不要调用 alarm_set / alarm_cancel，也不要设任何闹钟——下一次由我（提醒事项）自己计时。`;
    const event = {
      type: 'reminder.due',
      ts: nowIso(),
      source: this.id,
      origin: 'internal',
      senderKey: this.id,
      text,
      meta: {
        id: item.id,
        title: item.title,
        kind: item.kind,
        fired: ++this.attempts,
        angle: angle ?? null,
      },
    };
    // 宿主拒绝时无法判断事件是否已归档。暂停并保留该项，交给用户决定是否重试。
    const host = this.host;
    const result = await Promise.resolve().then(() =>
      host.pushEvent(event, { trigger: 'flush' })
    ).then(
      (receipt) => receipt.contextDelivery ?? 'deliver',
      (error) => {
        console.error('[reminder] 事件投递失败，已暂停该项', item.id, error);
        item.enabled = false;
        item.deliveryFailed = true;
        return 'failed';
      },
    );
    if (result === 'deliver' || result === 'archive-only') {
      if (result === 'archive-only') this.archived++;
      else this.fired++;
      item.lastFiredAt = now;
      if (item.kind === 'once') this.items = this.items.filter((it) => it !== item);
    } else if (result !== 'failed') {
      item.enabled = false;
      item.deliveryFailed = true;
      console.error('[reminder] 无法识别宿主回执，已暂停该项', item.id, result);
    }
    // 宿主已经处理完，不能因磁盘失败回滚并再次投递。保留内存结果，停止时重试写盘。
    if (item.persist) this.save(this.items);
  }

  // -------------------------------------------------------------------------
  // 工具（当前只读）与 WebUI 入口
  // -------------------------------------------------------------------------

  tools() {
    return [
      {
        ...LIST_TOOL,
        handler: async () => {
          const s = this.snapshot();
          if (!s.running) return '提醒事项引擎还没启动（扩展可能未加载或未启用）。';
          if (!this.items.length) return '当前没有任何提醒事项。可以在控制台的「事项管理」面板里添加。';
          const lines = this.items.map((it) => {
            const kind = KIND_TEXT[it.kind] ?? it.kind;
            const state = it.deliveryFailed ? '投递失败，已暂停' : it.enabled ? '启用' : '已关闭';
            let when;
            if (it.kind === 'interval') when = `${kind} ${minutesText(it.intervalMs)}`;
            else if (it.kind === 'daily') when = `${repeatText(it)} ${it.atTime}`;
            else when = `${kind} ${clock(this.timezone, Date.parse(it.atTime))}`;
            const next = nextAtOf(it, Date.now(), this.timezone);
            const nextText = it.enabled && next != null
              ? `下次约 ${clock(this.timezone, next)}`
              : '已关闭，不触发';
            return `- 「${it.title}」：${when}，${state}，${nextText}。`;
          });
          return ['当前有这些提醒事项：', ...lines, '', '到点我会叫醒大肥鱼提醒你。只读，不增删改。'].join('\n');
        },
      },
      {
        ...STATUS_TOOL,
        handler: async () => {
          const s = this.snapshot();
          if (!s.running) return '提醒事项引擎还没启动（扩展可能未加载或未启用）。';
          const next = s.nextAt;
          return [
            `提醒事项引擎运行中：共 ${s.total} 条事项，已投递 ${s.fired} 次，仅归档 ${s.archived} 次。`,
            next != null
              ? `下一次约 ${clock(s.timezone, next)}，还有 ${minutesText(next - s.now)}。`
              : '当前没有会触发的事项。',
            '到点会叫醒大肥鱼提醒，不用、也不要自己设闹钟。',
          ].join('\n');
        },
      },
    ];
  }

  webUi() {
    return {
      label: '大肥鱼提醒事项',
      panels: [
        { id: 'status', title: '运行状态', description: '引擎是否在走时、有多少条事项、下次什么时候提醒。', getMethods: ['state'] },
        { id: 'manage', title: '事项管理', description: '新建、开关、删除提醒事项，或恢复内置久坐提醒。' },
      ],
      invoke: async (panel, method, args) => {
        const a = Array.isArray(args) ? args[0] : args;
        if (panel === 'status') {
          if (method !== 'state') throw new Error(`未知的方法: ${method}`);
          return this.snapshot();
        }
        if (panel === 'manage') {
          if (method === 'list') return this.snapshot();
          if (method === 'add') return this.addReminder(a ?? {});
          if (method === 'remove') return this.removeReminder(a?.id);
          if (method === 'toggle') return this.toggleReminder(a?.id, a?.enabled);
          if (method === 'update') return this.updateReminder(a?.id, a?.patch ?? {});
          if (method === 'restore') return { restored: this.restoreBuiltin() };
          throw new Error(`未知的方法: ${method}`);
        }
        throw new Error(`未知的面板: ${panel}`);
      },
    };
  }

  async start(host) {
    this.load();
    this.host = host;
    this.startedAt = Date.now();
    this.startTicker();
  }

  async stop() {
    this.stopTicker();
    this.host = null;
    await Promise.allSettled(this.pending.values());
    const retry = this.loaded && this.writeError;
    this.loaded = false;
    if (retry) this.save(this.items);
  }
}

export default {
  id: ID,
  label: '大肥鱼提醒事项',
  defaults: () => ({ enabled: true }),
  create: (ctx) => new ReminderWorld(ctx),
  describe: {
    tools: [LIST_TOOL, STATUS_TOOL],
    events: [
      {
        type: 'reminder.due',
        description: { zh: '某条提醒事项到点了，提醒用户处理这件事。', en: 'A reminder is due: remind the user about this item.' },
        trigger: 'flush',
      },
    ],
  },
};
