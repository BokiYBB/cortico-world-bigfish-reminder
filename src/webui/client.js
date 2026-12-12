// 大肥鱼提醒事项 · 控制台面板（手写 ESM，零构建零依赖）。
// 两个页签：
//   status —— 运行状态：只读，实时倒计时 + 事项清单。
//   manage —— 事项管理：新建表单 + 列表（开关 / 删除）+ 恢复内置久坐提醒。
// 增删改都走 ctx.invoke（后端 webUi().invoke），与给模型的只读工具是两条独立通道。
// 只拉一次绝对时间戳，倒计时在前端本地算，不每秒打后端。

const KIND_LABEL = { interval: '间隔', daily: '定时', once: '一次性' };
const WEEKDAY_TEXT = { 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六', 7: '日' };
function repeatText(it) {
  const r = it.repeat || 'daily';
  if (r === 'daily') return '每天';
  if (r === 'weekly') return `每周${WEEKDAY_TEXT[it.weekday] || ''}`;
  if (r === 'weekday') return '工作日';
  if (r === 'monthly') return `每月 ${it.monthday} 号`;
  if (r === 'everyN') return `每 ${it.everyNDays} 天`;
  return '每天';
}

function clockOf(ts, timezone) {
  if (!ts) return '—';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: timezone || 'Asia/Shanghai',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString().slice(11, 16);
  }
}

function duration(ms) {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return '—';
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function minutes(ms) {
  return Math.round((ms || 0) / 60000);
}

function dayKeyOf(ts, tz) {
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

function sameDay(a, b, tz) {
  return dayKeyOf(a, tz) === dayKeyOf(b, tz);
}

/** 带日期的时刻，如「12月25日 09:00」，用于跨天的一次性/长间隔事项。 */
function dateClockOf(ts, tz) {
  try {
    const p = new Intl.DateTimeFormat('zh-CN', {
      timeZone: tz || 'Asia/Shanghai', month: 'numeric', day: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(new Date(ts));
    const get = (t) => p.find((x) => x.type === t)?.value ?? '';
    return `${get('month')}月${get('day')}日 ${get('hour')}:${get('minute')}`;
  } catch {
    return new Date(ts).toISOString().slice(0, 16).replace('T', ' ');
  }
}

function tzLabel(tz) {
  return tz === 'Asia/Shanghai' ? '北京时间' : (tz || '本地时区');
}

/** 今天只显 HH:MM，跨天显完整日期+时刻。 */
function whenClock(ts, tz) {
  return sameDay(ts, Date.now(), tz) ? clockOf(ts, tz) : dateClockOf(ts, tz);
}

function whenText(it, tz) {
  if (it.deliveryFailed) return '投递失败，已暂停。重新启用可重试';
  if (!it.enabled) return '已关闭';
  if (it.kind === 'interval') return `每 ${minutes(it.intervalMs)} 分钟 · 下次 ${whenClock(it.nextAt, tz)}`;
  if (it.kind === 'daily') return `${it.atTime}（${tzLabel(tz)}）`;
  if (it.kind === 'once') return `${whenClock(it.nextAt, tz)} · 一次性`;
  return '—';
}

// ---------------------------------------------------------------------------
// 运行状态页签
// ---------------------------------------------------------------------------
const statusPanel = {
  async mount(ctx) {
    const { ui } = ctx;
    const card = ui.sheet({
      title: '运行状态',
      en: 'cortico-world-bigfish-reminder',
      desc: '提醒引擎是否还在走时、有多少条事项、下次什么时候提醒。',
    });
    card.el.classList.add('rm-status');
    ctx.root.appendChild(card.el);

    const stats = ui.statgrid();
    card.body.appendChild(stats);

    const note = ui.msgline();
    card.body.appendChild(note);

    const list = ui.h('div', 'rm-list');
    card.body.appendChild(list);

    const hint = ui.h('div', 'rm-hint', '到点会叫她提醒一句；不用、也不要自己设闹钟。');
    card.body.appendChild(hint);

    let state = null;
    let failed = false;

    const render = () => {
      if (!state) return;
      const now = Date.now();
      const left = state.nextAt ? state.nextAt - now : null;
      const accent = left !== null && left <= 60_000;
      stats.replaceChildren(
        ui.stat({ k: '事项', v: state.total, unit: '条' }),
        ui.stat({ k: '已投递', v: state.fired, unit: '次' }),
        ui.stat({ k: '下次提醒', v: left !== null && left <= 0 ? '马上' : duration(left), accent }),
        ui.stat({
          k: '状态',
          v: !state.enabled ? '已关闭' : state.running ? '运行中' : '未启动',
          accent: state.running && state.enabled,
        }),
      );
      if (failed) return;
      note.textContent = state.nextAt
        ? `下次约 ${whenClock(state.nextAt, state.timezone)}`
        : '当前没有会触发的事项。';
      if (state.archived) note.textContent += ` · 仅归档 ${state.archived} 次`;
      if (state.writeError) note.textContent += ' · 存档写入失败，重启后可能重复提醒或丢失更改';
      note.classList.toggle('bad', !!state.writeError || !state.running || !state.enabled);

      list.replaceChildren();
      if (!state.items.length) {
        list.appendChild(ui.placeholder('还没有提醒事项。去「事项管理」页签添加一条。'));
      } else {
        for (const it of state.items) {
          const row = ui.h('div', 'rm-item');
          const title = ui.h('span', 'rm-item-title', it.title);
          if (!it.enabled) title.classList.add('off');
          row.appendChild(title);
          const chips = ui.h('span', 'rm-item-chips');
          chips.appendChild(ui.chip(it.kind === 'daily' ? repeatText(it) : (KIND_LABEL[it.kind] || it.kind)));
          if (it.builtin) chips.appendChild(ui.chip('内置'));
          if (it.persist) chips.appendChild(ui.chip('重启保留'));
          row.appendChild(chips);
          row.appendChild(ui.h('span', 'rm-item-when', whenText(it, state.timezone)));
          list.appendChild(row);
        }
      }
    };

    const load = async () => {
      try {
        state = await ctx.invoke('state');
        if (failed) { failed = false; note.classList.remove('bad'); }
        render();
      } catch (error) {
        failed = true;
        note.textContent = `读取状态失败：${error instanceof Error ? error.message : String(error)}`;
        note.classList.add('bad');
      }
    };

    await load();
    // 每秒重绘倒计时；每 30 秒回后端对一次表，兼顾准点与省请求。
    let ticks = 0;
    ctx.interval(() => {
      render();
      if (++ticks % 30 === 0) void load();
    }, 1000);
  },
};

// ---------------------------------------------------------------------------
// 事项管理页签
// ---------------------------------------------------------------------------
const managePanel = {
  async mount(ctx) {
    const { ui } = ctx;
    const card = ui.sheet({
      title: '事项管理',
      en: 'cortico-world-bigfish-reminder',
      desc: '开关、编辑、删除或新增提醒事项。这里的增删改不经过桌宠，由你直接操作。',
    });
    card.el.classList.add('rm-manage');
    ctx.root.appendChild(card.el);

    // —— 新建 / 编辑通过抽屉弹出（背景毛玻璃），列表是主角 ——
    const newBar = ui.rowbar();
    newBar.appendChild(ui.button('＋ 新建提醒', { variant: 'primary', onClick: () => openForm() }));
    card.body.appendChild(newBar);

    const pad2 = (n) => String(n).padStart(2, '0');
    const todayStr = () => {
      const d = new Date();
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    };
    const toLocalDate = (iso) => {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    };
    const toLocalTime = (iso) => {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    };

    // 每次打开抽屉都新建一份表单（独立状态，关闭即销毁，不会残留上次的值）。
    const buildForm = (editItem, onDone) => {
      const editingId = editItem ? editItem.id : null;
      const node = ui.h('div', 'rm-form');

      const titleInput = ui.input({ placeholder: '比如「起身活动一下」' });
      node.appendChild(ui.field('标题 *', titleInput));

      let kind = editItem ? editItem.kind : 'interval';
      let persist = editItem ? editItem.persist : true;
      let timeEl = null;                 // interval/daily 主控件；once「定时器」的小时 /「时间点」的时间
      let minuteEl = null;               // once「定时器」的分钟
      let dateEl = null;                 // once「时间点」的日期控件
      let onceMode = 'datetime';         // once 子模式：'timer' 定时器 | 'datetime' 时间点
      let onceSub = null;                // once 子模式容器
      let repeat = editItem ? (editItem.repeat || 'daily') : 'daily';  // daily 型的重复周期
      let repeatSub = null;              // 重复周期参数容器（每周几 / 几号 / 每 N 天）
      let repeatParamEl = null;          // 重复周期的参数控件
      const timeSlot = ui.h('div', 'rm-timeslot');

      const renderOnceSub = () => {
        onceSub.replaceChildren();
        timeEl = null;
        minuteEl = null;
        dateEl = null;
        if (onceMode === 'timer') {
          timeEl = ui.input({ type: 'number', value: '0', placeholder: '0' });
          timeEl.min = '0';
          minuteEl = ui.input({ type: 'number', value: '30', placeholder: '0' });
          minuteEl.min = '0';
          minuteEl.max = '59';
          const row = ui.h('div', 'rm-once-datetime');
          row.appendChild(ui.field('小时', timeEl));
          row.appendChild(ui.field('分钟', minuteEl));
          onceSub.appendChild(row);
          onceSub.appendChild(ui.h('div', 'rm-hint', '合计至少 1 分钟，比如 0 小时 30 分钟。'));
        } else {
          dateEl = ui.input({ type: 'date' });
          dateEl.min = todayStr();
          timeEl = ui.input({ type: 'time' });
          const row = ui.h('div', 'rm-once-datetime');
          row.appendChild(ui.field('日期 *', dateEl));
          row.appendChild(ui.field('时间 *', timeEl));
          onceSub.appendChild(row);
        }
      };

      // daily 型「重复周期」的附加参数（每周几 / 每月几号 / 每 N 天）。
      const renderRepeatSub = () => {
        repeatSub.replaceChildren();
        repeatParamEl = null;
        if (repeat === 'weekly') {
          repeatParamEl = ui.select({
            options: [
              { value: '1', label: '周一' }, { value: '2', label: '周二' },
              { value: '3', label: '周三' }, { value: '4', label: '周四' },
              { value: '5', label: '周五' }, { value: '6', label: '周六' },
              { value: '7', label: '周日' },
            ],
            value: String(editItem ? (editItem.weekday || 1) : 1),
          });
          repeatSub.appendChild(ui.field('星期几 *', repeatParamEl));
        } else if (repeat === 'monthly') {
          repeatParamEl = ui.input({ type: 'number', value: String(editItem ? (editItem.monthday || 1) : 1), placeholder: '1~31' });
          repeatParamEl.min = '1';
          repeatParamEl.max = '31';
          repeatSub.appendChild(ui.field('每月几号 *', repeatParamEl));
        } else if (repeat === 'everyN') {
          repeatParamEl = ui.input({ type: 'number', value: String(editItem ? (editItem.everyNDays || 2) : 2), placeholder: '≥2' });
          repeatParamEl.min = '2';
          repeatSub.appendChild(ui.field('每隔几天 *', repeatParamEl));
        }
      };

      const renderTimeField = () => {
        timeSlot.replaceChildren();
        timeEl = null;
        minuteEl = null;
        dateEl = null;
        onceSub = null;
        repeatSub = null;
        if (kind === 'interval') {
          timeEl = ui.input({ type: 'number', value: '40', placeholder: '分钟数' });
          timeEl.min = '1';
          timeSlot.appendChild(ui.field('间隔（分钟）*', timeEl));
        } else if (kind === 'daily') {
          timeEl = ui.input({ type: 'time', value: '21:00' });
          timeSlot.appendChild(ui.field('时刻 *', timeEl));
          const repeatSel = ui.select({
            options: [
              { value: 'daily', label: '每天' },
              { value: 'weekly', label: '每周' },
              { value: 'weekday', label: '工作日（周一至周五）' },
              { value: 'monthly', label: '每月' },
              { value: 'everyN', label: '每 N 天' },
            ],
            value: repeat,
            onChange: (v) => { repeat = v; renderRepeatSub(); },
          });
          timeSlot.appendChild(ui.field('重复周期', repeatSel));
          repeatSub = ui.h('div', 'rm-once-sub');
          timeSlot.appendChild(repeatSub);
          renderRepeatSub();
        } else {
          const modeSeg = ui.segmented(
            [
              { value: 'timer', label: '定时器' },
              { value: 'datetime', label: '时间点' },
            ],
            {
              value: onceMode,
              onSelect: (v) => { onceMode = v; renderOnceSub(); },
            },
          );
          timeSlot.appendChild(ui.field('触发方式', modeSeg.el));
          onceSub = ui.h('div', 'rm-once-sub');
          timeSlot.appendChild(onceSub);
          renderOnceSub();
        }
      };

      const kindSeg = ui.segmented(
        [
          { value: 'interval', label: '间隔' },
          { value: 'daily', label: '定时' },
          { value: 'once', label: '一次性' },
        ],
        {
          value: kind,
          onSelect: (v) => { kind = v; renderTimeField(); },
        },
      );
      node.appendChild(ui.field('类型', kindSeg.el));
      node.appendChild(timeSlot);
      renderTimeField();

      const persistCb = ui.checkbox('重启后保留', {
        checked: persist,
        title: '勾选后落盘保存，重启桌宠仍会触发；不勾选只在本次会话有效。',
        onChange: (v) => { persist = v; },
      });
      node.appendChild(persistCb.el);

      const editHint = ui.h('div', 'rm-edit-hint');
      node.appendChild(editHint);

      const actions = ui.actions();
      const saveBtn = ui.button(editItem ? '保存修改' : '添加提醒', { variant: 'primary', onClick: () => void save() });
      const cancelBtn = ui.button('取消', { size: 'sm', onClick: () => onDone('cancelled') });
      actions.append(saveBtn, cancelBtn);
      node.appendChild(actions);

      const formMsg = ui.msgline();
      node.appendChild(formMsg);

      if (editItem) {
        titleInput.value = editItem.title;
        if (editItem.kind === 'interval') timeEl.value = String(editItem.intervalMs / 60000);
        else if (editItem.kind === 'daily') timeEl.value = editItem.atTime;
        else {
          // 一次性统一按「时间点」回填（onceMode 初始就是 datetime，后端只存了绝对时间）
          dateEl.value = toLocalDate(editItem.atTime);
          timeEl.value = toLocalTime(editItem.atTime);
        }
        editHint.textContent = `正在编辑「${editItem.title}」— 改完点「保存修改」${editItem.kind === 'once' ? '（一次性统一按时间点编辑）' : ''}`;
        editHint.style.display = '';
      } else {
        editHint.style.display = 'none';
      }

      const save = async () => {
        const title = titleInput.value.trim();
        if (!title) {
          formMsg.textContent = '标题不能为空。';
          formMsg.classList.add('bad');
          return;
        }
        const input = { title, kind, persist };
        if (kind === 'interval') {
          const mins = Number(timeEl.value);
          if (!Number.isFinite(mins) || mins < 1) {
            formMsg.textContent = '间隔至少 1 分钟。';
            formMsg.classList.add('bad');
            return;
          }
          input.intervalMs = editItem?.kind === 'interval' && mins === editItem.intervalMs / 60000
            ? editItem.intervalMs : mins * 60 * 1000;
        } else if (kind === 'daily') {
          if (!timeEl.value) {
            formMsg.textContent = '请选择时刻。';
            formMsg.classList.add('bad');
            return;
          }
          input.atTime = timeEl.value;
          input.repeat = repeat;
          if (repeat === 'weekly') {
            const wd = Number(repeatParamEl.value);
            if (!Number.isInteger(wd) || wd < 1 || wd > 7) {
              formMsg.textContent = '请选择星期几。';
              formMsg.classList.add('bad');
              return;
            }
            input.weekday = wd;
          } else if (repeat === 'monthly') {
            const md = Number(repeatParamEl.value);
            if (!Number.isInteger(md) || md < 1 || md > 31) {
              formMsg.textContent = '每月几号需在 1~31。';
              formMsg.classList.add('bad');
              return;
            }
            input.monthday = md;
          } else if (repeat === 'everyN') {
            const n = Number(repeatParamEl.value);
            if (!Number.isInteger(n) || n < 2) {
              formMsg.textContent = '每隔几天需 ≥ 2。';
              formMsg.classList.add('bad');
              return;
            }
            input.everyNDays = n;
          }
        } else if (onceMode === 'datetime' && editItem?.kind === 'once'
          && dateEl.value === toLocalDate(editItem.atTime) && timeEl.value === toLocalTime(editItem.atTime)) {
          input.atTime = editItem.atTime;
        } else if (onceMode === 'timer') {
          const h = Number(timeEl.value);
          const m = Number(minuteEl.value);
          if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || m < 0 || m > 59) {
            formMsg.textContent = '请输入有效的小时和分钟（分钟 0–59）。';
            formMsg.classList.add('bad');
            return;
          }
          const totalMin = Math.round(h * 60 + m);
          if (totalMin < 1) {
            formMsg.textContent = '定时器合计至少 1 分钟。';
            formMsg.classList.add('bad');
            return;
          }
          input.atTime = new Date(Date.now() + totalMin * 60 * 1000).toISOString();
        } else {
          if (!dateEl.value || !timeEl.value) {
            formMsg.textContent = '请选择日期和时间。';
            formMsg.classList.add('bad');
            return;
          }
          const d = new Date(`${dateEl.value}T${timeEl.value}`);
          if (Number.isNaN(d.getTime())) {
            formMsg.textContent = '请选择一次性提醒的时刻。';
            formMsg.classList.add('bad');
            return;
          }
          if (d.getTime() <= Date.now()) {
            formMsg.textContent = '请选择未来的时间点（不能是过去）。';
            formMsg.classList.add('bad');
            return;
          }
          input.atTime = d.toISOString();
        }
        if (saveBtn.disabled) return;
        saveBtn.disabled = true;
        try {
          if (editingId) {
            await ctx.invoke('update', [{ id: editingId, patch: input }]);
            ui.toast(`已保存「${title}」`, 'ok');
          } else {
            await ctx.invoke('add', [input]);
            ui.toast(`已添加「${title}」`, 'ok');
          }
          onDone('saved');
        } catch (error) {
          saveBtn.disabled = false;
          formMsg.textContent = `保存失败：${error instanceof Error ? error.message : String(error)}`;
          formMsg.classList.add('bad');
        }
      };

      return node;
    };

    // 打开抽屉：保存成功才关抽屉并刷新列表，取消/点遮罩/Esc 直接关、不刷新。
    const openForm = (editItem) => {
      let drawer = null;
      const done = (result) => {
        drawer?.close?.();
        if (result === 'saved') void load();
      };
      drawer = ui.drawer(
        editItem ? '编辑提醒事项' : '新建提醒事项',
        buildForm(editItem, done),
      );
      if (drawer?.el) {
        drawer.el.style.backdropFilter = 'blur(8px)';
        const cardEl = drawer.el.querySelector('.modalcard');
        if (cardEl) cardEl.style.width = 'min(480px, 92vw)';
      }
    };

    // —— 列表 ——
    card.body.appendChild(ui.section('已有提醒事项'));

    // 筛选 + 搜索（纯前端，不额外打后端）。
    let filter = 'all';   // 'all' | 'today' | 'enabled'
    let query = '';
    const filterSeg = ui.segmented(
      [
        { value: 'all', label: '全部' },
        { value: 'today', label: '今天' },
        { value: 'enabled', label: '已启用' },
      ],
      { value: 'all', onSelect: (v) => { filter = v; renderList(); } },
    );
    const searchInput = ui.input({ placeholder: '搜索标题…', onInput: () => { query = searchInput.value.trim().toLowerCase(); renderList(); } });
    const toolbar = ui.h('div', 'rm-toolbar');
    toolbar.append(filterSeg.el, searchInput);
    card.body.appendChild(toolbar);

    const listMsg = ui.msgline();
    card.body.appendChild(listMsg);
    const list = ui.h('div', 'rm-list rm-manage-list');
    card.body.appendChild(list);

    const restoreBar = ui.rowbar();
    restoreBar.appendChild(ui.button('恢复内置久坐提醒', { size: 'sm', onClick: () => void restore() }));
    restoreBar.style.display = 'none'; // 仅在内置久坐项缺失时显示
    card.body.appendChild(restoreBar);

    let state = null;
    let failed = false;

    // （新建/编辑表单已改为抽屉弹出，见上面的 buildForm / openForm）

    const toggle = async (id, enabled) => {
      try {
        await ctx.invoke('toggle', [{ id, enabled }]);
        void load();
      } catch (error) {
        renderList();
        ui.toast(`操作失败：${error instanceof Error ? error.message : String(error)}`, 'bad');
      }
    };

    const remove = async (it) => {
      const ok = await ui.confirm({ title: '删除提醒', body: `确定删除「${it.title}」吗？`, danger: true });
      if (!ok) return;
      try {
        await ctx.invoke('remove', [{ id: it.id }]);
        ui.toast('已删除', 'ok');
        void load();
      } catch (error) {
        ui.toast(`删除失败：${error instanceof Error ? error.message : String(error)}`, 'bad');
      }
    };

    const restore = async () => {
      try {
        const r = await ctx.invoke('restore', []);
        ui.toast(r?.restored ? '已恢复内置久坐提醒' : '久坐提醒已存在', r?.restored ? 'ok' : undefined);
        void load();
      } catch (error) {
        ui.toast(`恢复失败：${error instanceof Error ? error.message : String(error)}`, 'bad');
      }
    };

    const renderList = () => {
      list.replaceChildren();
      if (!state) return;
      // 内置久坐项被删掉时才显示「恢复」按钮，避免常驻一个无用按钮。
      restoreBar.style.display = state.items.some((x) => x.builtin) ? 'none' : '';
      if (!state.items.length) {
        list.appendChild(ui.placeholder('还没有提醒事项。点「＋ 新建提醒」添加一条。'));
        return;
      }
      // 先筛选、再搜索，两者组合生效。
      let items = state.items;
      if (filter === 'today') items = items.filter((it) => it.nextAt != null && sameDay(it.nextAt, Date.now(), state.timezone));
      else if (filter === 'enabled') items = items.filter((it) => it.enabled);
      if (query) items = items.filter((it) => it.title.toLowerCase().includes(query));
      if (!items.length) {
        list.appendChild(ui.placeholder('没有匹配的提醒。'));
        return;
      }
      for (const it of items) {
        const row = ui.h('div', 'rm-row');
        const info = ui.h('div', 'rm-row-info');
        const title = ui.h('div', 'rm-row-title', it.title);
        if (!it.enabled) title.classList.add('off');
        const meta = ui.h('div', 'rm-row-meta');
        meta.appendChild(ui.chip(it.kind === 'daily' ? repeatText(it) : (KIND_LABEL[it.kind] || it.kind)));
        if (it.builtin) meta.appendChild(ui.chip('内置'));
        if (it.persist) meta.appendChild(ui.chip('重启保留'));
        meta.appendChild(ui.h('span', 'rm-row-when', whenText(it, state.timezone)));
        info.append(title, meta);
        row.appendChild(info);

        const cb = ui.checkbox('启用', { checked: it.enabled, onChange: (v) => void toggle(it.id, v) });
        row.appendChild(cb.el);
        row.appendChild(ui.button('编辑', { size: 'sm', onClick: () => openForm(it) }));
        row.appendChild(ui.button('删除', { size: 'sm', variant: 'danger', onClick: () => void remove(it) }));
        list.appendChild(row);
      }
    };

    let revision = 0;
    const load = async () => {
      const request = ++revision;
      try {
        const fresh = await ctx.invoke('list');
        if (request !== revision) return;
        const changed = !state || JSON.stringify(state.items) !== JSON.stringify(fresh.items)
          || !sameDay(state.now, fresh.now, fresh.timezone);
        state = fresh;
        listMsg.textContent = state.writeError ? '存档写入失败，请检查磁盘与目录权限。' : '';
        listMsg.classList.toggle('bad', !!state.writeError);
        if (!changed && !failed) return;
        failed = false;
        renderList();
      } catch (error) {
        if (request !== revision) return;
        failed = true;
        listMsg.textContent = `读取失败：${error instanceof Error ? error.message : String(error)}`;
        listMsg.classList.add('bad');
      }
    };

    await load();
    // 调度器也会删除或暂停事项。保持抽屉中的草稿不变，只刷新列表。
    ctx.interval(() => void load(), 30_000);
  },
};

export default { panels: { status: statusPanel, manage: managePanel } };
