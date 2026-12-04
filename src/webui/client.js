// 大肥鱼提醒事项 · 控制台面板（手写 ESM，零构建零依赖）。
// 两个页签：
//   status —— 运行状态：只读，实时倒计时 + 事项清单。
//   manage —— 事项管理：新建表单 + 列表（开关 / 删除）+ 恢复内置久坐提醒。
// 增删改都走 ctx.invoke（后端 webUi().invoke），与给模型的只读工具是两条独立通道。
// 只拉一次绝对时间戳，倒计时在前端本地算，不每秒打后端。

const KIND_LABEL = { interval: '间隔', daily: '每天', once: '一次性' };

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
  if (!it.enabled) return '已关闭';
  if (it.kind === 'interval') return `每 ${minutes(it.intervalMs)} 分钟 · 下次 ${whenClock(it.nextAt, tz)}`;
  if (it.kind === 'daily') return `每天 ${it.atTime}（${tzLabel(tz)}）`;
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
        ui.stat({ k: '已提醒', v: state.fired, unit: '次' }),
        ui.stat({ k: '下次提醒', v: left !== null && left <= 0 ? '马上' : duration(left), accent }),
        ui.stat({
          k: '状态',
          v: !state.enabled ? '已关闭' : state.running ? '运行中' : '未启动',
          accent: state.running && state.enabled,
        }),
      );
      note.textContent = state.nextAt
        ? `下次约 ${whenClock(state.nextAt, state.timezone)}`
        : '当前没有会触发的事项。';
      note.classList.toggle('bad', !state.running || !state.enabled);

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
          chips.appendChild(ui.chip(KIND_LABEL[it.kind] || it.kind));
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

    // —— 新建表单（默认收起，点「＋ 新建提醒」展开，把空间让给「已有提醒事项」）——
    const newBar = ui.rowbar();
    const newBtn = ui.button('＋ 新建提醒', { variant: 'primary', onClick: () => toggleNew() });
    newBar.appendChild(newBtn);
    card.body.appendChild(newBar);

    const newBody = ui.h('div', 'rm-new-body');
    newBody.style.display = 'none';
    card.body.appendChild(newBody);

    const titleInput = ui.input({ placeholder: '比如「起身活动一下」' });
    newBody.appendChild(ui.field('标题 *', titleInput));

    let kind = 'interval';
    let persist = true;
    let editingId = null; // 非 null 表示正在编辑这条
    const kindSeg = ui.segmented(
      [
        { value: 'interval', label: '间隔' },
        { value: 'daily', label: '每天' },
        { value: 'once', label: '一次性' },
      ],
      {
        value: 'interval',
        onSelect: (v) => {
          kind = v;
          renderTimeField();
        },
      },
    );
    newBody.appendChild(ui.field('类型', kindSeg.el));

    const timeSlot = ui.h('div', 'rm-timeslot');
    newBody.appendChild(timeSlot);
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
    let timeEl = null;                 // interval/daily 主控件；once「定时器」的小时 /「时间点」的时间
    let minuteEl = null;               // once「定时器」的分钟
    let dateEl = null;                 // once「时间点」的日期控件
    let onceMode = 'datetime';         // once 子模式：'timer' 定时器 | 'datetime' 时间点
    let onceSub = null;                // once 子模式容器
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
    const renderTimeField = () => {
      timeSlot.replaceChildren();
      timeEl = null;
      minuteEl = null;
      dateEl = null;
      onceSub = null;
      if (kind === 'interval') {
        timeEl = ui.input({ type: 'number', value: '40', placeholder: '分钟数' });
        timeEl.min = '1';
        timeSlot.appendChild(ui.field('间隔（分钟）*', timeEl));
      } else if (kind === 'daily') {
        timeEl = ui.input({ type: 'time', value: '21:00' });
        timeSlot.appendChild(ui.field('每天时刻 *', timeEl));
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
    renderTimeField();

    const persistCb = ui.checkbox('重启后保留', {
      checked: true,
      title: '勾选后落盘保存，重启桌宠仍会触发；不勾选只在本次会话有效。',
      onChange: (v) => { persist = v; },
    });
    newBody.appendChild(persistCb.el);

    const actions = ui.actions();
    const saveBtn = ui.button('添加提醒', { variant: 'primary', onClick: () => void save() });
    const cancelBtn = ui.button('取消编辑', { size: 'sm', onClick: () => cancelEdit() });
    cancelBtn.style.display = 'none';
    actions.append(saveBtn, cancelBtn);
    newBody.appendChild(actions);

    const editHint = ui.h('div', 'rm-edit-hint');
    editHint.style.display = 'none';
    newBody.appendChild(editHint);

    const formMsg = ui.msgline();
    newBody.appendChild(formMsg);

    // —— 列表 ——
    card.body.appendChild(ui.section('已有提醒事项'));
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

    const toggleNew = (show) => {
      const open = show === undefined ? newBody.style.display === 'none' : !!show;
      newBody.style.display = open ? '' : 'none';
      newBtn.textContent = open ? '收起' : '＋ 新建提醒';
    };

    const resetForm = () => {
      editingId = null;
      titleInput.value = '';
      kind = 'interval';
      kindSeg.setValue('interval');
      persist = true;
      persistCb.setChecked(true);
      onceMode = 'datetime';
      renderTimeField();
      editHint.style.display = 'none';
      saveBtn.textContent = '添加提醒';
      cancelBtn.style.display = 'none';
      formMsg.textContent = '';
      formMsg.classList.remove('bad');
      toggleNew(false);
    };

    const startEdit = (it) => {
      editingId = it.id;
      titleInput.value = it.title;
      kind = it.kind;
      kindSeg.setValue(it.kind);
      persist = it.persist;
      persistCb.setChecked(it.persist);
      if (it.kind === 'once') onceMode = 'datetime'; // 回填一律按「时间点」，后端只存了绝对时间、区分不了原来的定时器
      renderTimeField();
      if (it.kind === 'interval') timeEl.value = String(minutes(it.intervalMs));
      else if (it.kind === 'daily') timeEl.value = it.atTime;
      else {
        dateEl.value = toLocalDate(it.atTime);
        timeEl.value = toLocalTime(it.atTime);
      }
      editHint.textContent = `正在编辑「${it.title}」— 改完点「保存修改」${it.kind === 'once' ? '（一次性统一按时间点编辑）' : ''}`;
      editHint.style.display = '';
      saveBtn.textContent = '保存修改';
      cancelBtn.style.display = '';
      formMsg.textContent = '';
      formMsg.classList.remove('bad');
      toggleNew(true);
    };

    const cancelEdit = () => resetForm();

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
        input.intervalMs = mins * 60 * 1000;
      } else if (kind === 'daily') {
        if (!timeEl.value) {
          formMsg.textContent = '请选择每天的时刻。';
          formMsg.classList.add('bad');
          return;
        }
        input.atTime = timeEl.value;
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
      try {
        if (editingId) {
          await ctx.invoke('update', [{ id: editingId, patch: input }]);
          ui.toast(`已保存「${title}」`, 'ok');
        } else {
          await ctx.invoke('add', [input]);
          ui.toast(`已添加「${title}」`, 'ok');
        }
        resetForm();
        void load();
      } catch (error) {
        formMsg.textContent = `保存失败：${error instanceof Error ? error.message : String(error)}`;
        formMsg.classList.add('bad');
      }
    };

    const toggle = async (id, enabled) => {
      try {
        await ctx.invoke('toggle', [{ id, enabled }]);
        void load();
      } catch (error) {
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
        list.appendChild(ui.placeholder('还没有提醒事项。用上面的表单添加一条。'));
        return;
      }
      for (const it of state.items) {
        const row = ui.h('div', 'rm-row');
        const info = ui.h('div', 'rm-row-info');
        const title = ui.h('div', 'rm-row-title', it.title);
        if (!it.enabled) title.classList.add('off');
        const meta = ui.h('div', 'rm-row-meta');
        meta.appendChild(ui.chip(KIND_LABEL[it.kind] || it.kind));
        if (it.builtin) meta.appendChild(ui.chip('内置'));
        if (it.persist) meta.appendChild(ui.chip('重启保留'));
        meta.appendChild(ui.h('span', 'rm-row-when', whenText(it, state.timezone)));
        info.append(title, meta);
        row.appendChild(info);

        const cb = ui.checkbox('启用', { checked: it.enabled, onChange: (v) => void toggle(it.id, v) });
        row.appendChild(cb.el);
        row.appendChild(ui.button('编辑', { size: 'sm', onClick: () => startEdit(it) }));
        row.appendChild(ui.button('删除', { size: 'sm', variant: 'danger', onClick: () => void remove(it) }));
        list.appendChild(row);
      }
    };

    const load = async () => {
      try {
        state = await ctx.invoke('list');
        if (failed) { failed = false; listMsg.classList.remove('bad'); }
        renderList();
      } catch (error) {
        failed = true;
        listMsg.textContent = `读取失败：${error instanceof Error ? error.message : String(error)}`;
        listMsg.classList.add('bad');
      }
    };

    await load();
  },
};

export default { panels: { status: statusPanel, manage: managePanel } };
