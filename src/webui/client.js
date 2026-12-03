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

function whenText(it, tz) {
  if (!it.enabled) return '已关闭';
  if (it.kind === 'interval') return `每 ${minutes(it.intervalMs)} 分钟 · 下次 ${clockOf(it.nextAt, tz)}`;
  if (it.kind === 'daily') return `每天 ${it.atTime}`;
  if (it.kind === 'once') return `${clockOf(it.nextAt, tz)} · 一次性`;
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
      en: 'cortico-world-reminder',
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
        ? `下次约 ${clockOf(state.nextAt, state.timezone)}`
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
          chips.appendChild(ui.chip(KIND_LABEL[it.kind] || it.kind, 'plain'));
          if (it.builtin) chips.appendChild(ui.chip('内置', 'plain'));
          if (it.persist) chips.appendChild(ui.chip('重启保留', 'plain'));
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
      en: 'cortico-world-reminder',
      desc: '新建提醒事项；已建的可开关、删除。这里的增删改不会经过桌宠，由你直接操作。',
    });
    card.el.classList.add('rm-manage');
    ctx.root.appendChild(card.el);

    // —— 新建表单 ——
    card.body.appendChild(ui.section('新建提醒事项', '标题 + 类型 + 时间。间隔按分钟填，每天 / 一次性选具体时刻。'));

    const titleInput = ui.input({ placeholder: '比如「起身活动一下」' });
    card.body.appendChild(ui.field('标题 *', titleInput));

    let kind = 'interval';
    let persist = true;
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
          // 一次性提醒默认用完即弃，其余默认重启后保留。
          persist = v !== 'once';
          persistCb.setChecked(persist);
          renderTimeField();
        },
      },
    );
    card.body.appendChild(ui.field('类型', kindSeg.el));

    const timeSlot = ui.h('div', 'rm-timeslot');
    card.body.appendChild(timeSlot);
    let timeEl = null;
    const renderTimeField = () => {
      timeSlot.replaceChildren();
      if (kind === 'interval') {
        timeEl = ui.input({ type: 'number', value: '40', placeholder: '分钟数' });
        timeSlot.appendChild(ui.field('间隔（分钟）*', timeEl));
      } else if (kind === 'daily') {
        timeEl = ui.input({ type: 'time', value: '21:00' });
        timeSlot.appendChild(ui.field('每天时刻 *', timeEl));
      } else {
        timeEl = ui.input({ type: 'datetime-local' });
        timeSlot.appendChild(ui.field('触发时刻 *', timeEl));
      }
    };
    renderTimeField();

    const persistCb = ui.checkbox('重启后保留', {
      checked: true,
      title: '勾选后落盘保存，重启桌宠仍会触发；不勾选只在本次会话有效。',
      onChange: (v) => { persist = v; },
    });
    card.body.appendChild(persistCb.el);

    const actions = ui.actions();
    actions.appendChild(ui.button('添加提醒', { variant: 'primary', onClick: () => void add() }));
    card.body.appendChild(actions);

    const formMsg = ui.msgline();
    card.body.appendChild(formMsg);

    // —— 列表 ——
    card.body.appendChild(ui.section('已有提醒事项'));
    const listMsg = ui.msgline();
    card.body.appendChild(listMsg);
    const list = ui.h('div', 'rm-list');
    card.body.appendChild(list);

    const restoreBar = ui.rowbar();
    restoreBar.appendChild(ui.button('恢复内置久坐提醒', { size: 'sm', onClick: () => void restore() }));
    card.body.appendChild(restoreBar);

    let state = null;
    let failed = false;

    const add = async () => {
      const title = titleInput.value.trim();
      if (!title) {
        formMsg.textContent = '标题不能为空。';
        formMsg.classList.add('bad');
        return;
      }
      const input = { title, kind, persist };
      if (kind === 'interval') {
        const mins = Number(timeEl.value);
        if (!Number.isFinite(mins) || mins <= 0) {
          formMsg.textContent = '间隔需为正整数分钟。';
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
      } else {
        const d = new Date(timeEl.value);
        if (Number.isNaN(d.getTime())) {
          formMsg.textContent = '请选择一次性提醒的时刻。';
          formMsg.classList.add('bad');
          return;
        }
        input.atTime = d.toISOString();
      }
      try {
        await ctx.invoke('add', [input]);
        formMsg.textContent = `已添加「${title}」`;
        formMsg.classList.remove('bad');
        titleInput.value = '';
        void load();
      } catch (error) {
        formMsg.textContent = `添加失败：${error instanceof Error ? error.message : String(error)}`;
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
        meta.appendChild(ui.chip(KIND_LABEL[it.kind] || it.kind, 'plain'));
        if (it.builtin) meta.appendChild(ui.chip('内置', 'plain'));
        if (it.persist) meta.appendChild(ui.chip('重启保留', 'plain'));
        meta.appendChild(ui.h('span', 'rm-row-when', whenText(it, state.timezone)));
        info.append(title, meta);
        row.appendChild(info);

        const cb = ui.checkbox('启用', { checked: it.enabled, onChange: (v) => void toggle(it.id, v) });
        row.appendChild(cb.el);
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
