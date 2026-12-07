(function () {
  'use strict';

  var STORE_KEY = 'lightmark.v1';
  var DAY = 86400000;

  var THEMES = {
    green: '青野绿',
    mist: '晨雾蓝',
    sand: '暖砂棕',
    sakura: '樱雾粉',
    teal: '竹影青',
    wisteria: '紫藤雾',
    graphite: '石墨灰',
    night: '夜墨绿'
  };

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  };

  var state = {
    profile: null,
    records: [],
    prefs: { unit: 'kg', decimals: 1, weekStart: 'mon', showGoal: true },
    range: 7,
    activeTab: 'today',
    calMonth: null,
    calDate: null,
    theme: 'green'
  };
  var chartPoints = [];
  var chartWidth = 340;
  var toastTimer = null;
  var confirmAction = null;
  var pendingImport = null;
  var welcomeRestore = false;
  var deferredPrompt = null;
  var REMIND_KEY = 'lightmark.reminders.v1';
  var reminders = {
    am: { on: false, time: '07:30' },
    pm: { on: false, time: '21:30' }
  };
  var firedSlots = {};

  /* ---------- 工具 ---------- */
  function pad(n) { return n < 10 ? '0' + n : String(n); }

  function toDateStr(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function parseDate(str) {
    var parts = String(str).split('-');
    return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  }

  function todayStr() { return toDateStr(new Date()); }

  function fmtCN(str) {
    var d = parseDate(str);
    return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日';
  }

  function weekdayCN(str) { return '日一二三四五六'.charAt(parseDate(str).getDay()); }

  function weightFactor() { return state.prefs.unit === 'jin' ? 2 : 1; }

  function unitShort() { return state.prefs.unit === 'jin' ? '斤' : 'kg'; }

  // 内部统一以公斤存储，展示时按偏好换算
  function fmt(w) {
    var v = Number(w) * weightFactor();
    return v.toFixed(state.prefs.decimals);
  }

  function fmtAxis(v) { return Number(v).toFixed(state.prefs.decimals); }

  function parseWeight(str) {
    var v = Number(String(str).trim());
    if (!isFinite(v) || v <= 0) return NaN;
    return Math.round(v / weightFactor() * 100) / 100;
  }

  function esc(str) {
    return String(str).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function toast(msg) {
    var el = $('#toast');
    el.textContent = msg;
    el.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('is-on'); }, 2400);
  }

  /* ---------- 时段 ---------- */
  function slotOf(r) { return r && r.slot === 'pm' ? 'pm' : 'am'; }
  function slotText(slot) { return slot === 'pm' ? '晚上' : '早上'; }
  function slotOfRec(r) { return slotText(slotOf(r)); }
  function defaultSlot() { return new Date().getHours() < 15 ? 'am' : 'pm'; }

  function findRec(date, slot) {
    for (var i = 0; i < state.records.length; i++) {
      if (state.records[i].date === date && slotOf(state.records[i]) === slot) {
        return state.records[i];
      }
    }
    return null;
  }

  /* ---------- 换肤 ---------- */
  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function applyTheme(id, persist) {
    if (!THEMES[id]) id = 'green';
    state.theme = id;
    document.documentElement.setAttribute('data-theme', id);
    $$('#themeList [data-theme-opt]').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.dataset.themeOpt === id);
    });
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', cssVar('--bg'));
    if (persist) save();
  }

  /* ---------- 单位与小数位 ---------- */
  function applyPrefs() {
    var unit = unitShort();
    var dec = state.prefs.decimals;
    var f = weightFactor();

    $$('.unit-label').forEach(function (el) { el.textContent = unit; });

    var legend = $('#calLegend');
    if (legend) legend.textContent = '数字为当天体重 ' + unit + '，早晚都有时显示晚上';

    var prefsMeta = $('#mePrefsVal');
    if (prefsMeta) {
      prefsMeta.textContent = (state.prefs.unit === 'jin' ? '斤' : '公斤') + ' · ' + dec + ' 位小数';
    }

    var goalToggle = $('#goalToggle');
    if (goalToggle) {
      var showGoal = state.prefs.showGoal !== false;
      goalToggle.classList.toggle('is-on', showGoal);
      goalToggle.setAttribute('aria-checked', showGoal ? 'true' : 'false');
    }

    [['#weightInput', 20, 300], ['#targetInput', 30, 200], ['#wTarget', 30, 200]]
      .forEach(function (row) {
        var el = $(row[0]);
        if (!el) return;
        el.min = row[1] * f;
        el.max = row[2] * f;
        el.step = dec === 2 ? 0.01 : 0.1;
        el.placeholder = dec === 2 ? '00.00' : '00.0';
      });

    $$('.js-unitSeg button').forEach(function (b) {
      b.classList.toggle('is-active', b.dataset.unit === state.prefs.unit);
    });
    $$('.js-decSeg button').forEach(function (b) {
      b.classList.toggle('is-active', Number(b.dataset.dec) === dec);
    });
    $$('#weekSeg button').forEach(function (b) {
      b.classList.toggle('is-active', b.dataset.week === state.prefs.weekStart);
    });

    var weekHead = $('#calWeek');
    if (weekHead) {
      var names = state.prefs.weekStart === 'sun'
        ? ['日', '一', '二', '三', '四', '五', '六']
        : ['一', '二', '三', '四', '五', '六', '日'];
      weekHead.innerHTML = names.map(function (n) { return '<span>' + n + '</span>'; }).join('');
    }
  }

  function setPrefs(unit, decimals) {
    // 先按旧单位把输入框里的值折算成公斤，切换后再按新单位显示
    var keep = [];
    [['#weightInput', 20, 300], ['#targetInput', 30, 200], ['#wTarget', 30, 200]]
      .forEach(function (row) {
        var el = $(row[0]);
        if (!el || !el.value) return;
        var kg = parseWeight(el.value);
        if (isFinite(kg)) keep.push([el, kg]);
      });

    if (unit) state.prefs.unit = unit === 'jin' ? 'jin' : 'kg';
    if (decimals) state.prefs.decimals = Number(decimals) === 2 ? 2 : 1;
    save();
    applyPrefs();
    keep.forEach(function (pair) { pair[0].value = fmt(pair[1]); });
    render();
  }

  function setWeekStart(v) {
    state.prefs.weekStart = v === 'sun' ? 'sun' : 'mon';
    save();
    applyPrefs();
    renderMarks();
  }

  /* ---------- 数据 ---------- */
  function load() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return;
      var data = JSON.parse(raw);
      if (!data || typeof data !== 'object') return;
      if (data.profile) {
        var h = Number(data.profile.height);
        var t = Number(data.profile.target);
        if (h > 0 || t > 0) {
          state.profile = { height: h > 0 ? h : 0, target: t > 0 ? t : 0 };
        }
      }
      if (Array.isArray(data.records)) {
        state.records = data.records
          .filter(function (r) { return r && r.date && isFinite(Number(r.weight)); })
          .map(function (r) {
            return {
              id: String(r.id || r.date),
              date: String(r.date),
              weight: Number(r.weight),
              note: String(r.note || ''),
              slot: r.slot === 'pm' ? 'pm' : 'am'
            };
          });
      }
      if (data.theme && THEMES[data.theme]) state.theme = data.theme;
      if (data.prefs) {
        state.prefs.unit = data.prefs.unit === 'jin' ? 'jin' : 'kg';
        state.prefs.decimals = Number(data.prefs.decimals) === 2 ? 2 : 1;
        state.prefs.weekStart = data.prefs.weekStart === 'sun' ? 'sun' : 'mon';
        state.prefs.showGoal = data.prefs.showGoal !== false;
      }
      sortRecords();
    } catch (err) {
      console.warn('本地数据读取失败', err);
    }
  }

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        profile: state.profile,
        records: state.records,
        theme: state.theme,
        prefs: state.prefs
      }));
    } catch (err) {
      toast('浏览器无法保存数据');
    }
  }

  function sortRecords() {
    state.records.sort(function (a, b) {
      var d = a.date.localeCompare(b.date);
      if (d) return d;
      if (slotOf(a) === slotOf(b)) return 0;
      return slotOf(a) === 'am' ? -1 : 1;
    });
  }

  function last() {
    return state.records.length ? state.records[state.records.length - 1] : null;
  }

  function target() {
    return state.profile && state.profile.target > 0 ? state.profile.target : null;
  }

  function goalInfo() {
    var l = last();
    var goal = target();
    var base = state.records.length ? state.records[0].weight : null;
    if (!l || !goal || !base) return null;
    var pct;
    if (base === goal) pct = l.weight <= goal ? 1 : 0;
    else pct = (base - l.weight) / (base - goal);
    pct = Math.max(0, Math.min(1, pct));
    return { pct: pct, left: l.weight - goal, base: base, target: goal, current: l.weight };
  }

  /* ---------- 今天 ---------- */
  function renderToday() {
    var now = new Date();
    var hour = now.getHours();
    var greet = hour < 5 ? '夜深了' : hour < 11 ? '早上好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
    $('#greetText').textContent = greet;
    $('#greetDate').textContent = (now.getMonth() + 1) + ' 月 ' + now.getDate() + ' 日 · 周' +
      '日一二三四五六'.charAt(now.getDay());

    var l = last();
    var isToday = l && l.date === todayStr();
    var goal = target();

    $('#todayLabel').textContent = l
      ? (isToday ? '今日体重' : '最近一次') + ' · ' + slotOfRec(l)
      : '今日体重';
    $('#todayWeight').textContent = l ? fmt(l.weight) : '—';

    var chip = $('#todayDelta');
    if (!l) {
      chip.className = 'chip chip--onDark';
      chip.textContent = '还没有记录';
    } else {
      var idx = state.records.indexOf(l);
      var prev = null;
      for (var pi = idx - 1; pi >= 0; pi--) {
        if (slotOf(state.records[pi]) === slotOf(l)) { prev = state.records[pi]; break; }
      }
      if (!prev && idx > 0) prev = state.records[idx - 1];
      if (prev) {
        var diff = l.weight - prev.weight;
        var cls = 'chip chip--onDark';
        if (diff > 0.001) cls += ' is-up';
        chip.className = cls;
        chip.textContent = '较上次 ' + (diff < 0 ? '−' : diff > 0 ? '+' : '') + fmt(Math.abs(diff)) + ' ' + unitShort();
      } else {
        chip.className = 'chip chip--onDark';
        chip.textContent = '第一枚印记';
      }
    }

    var note = l && l.note ? l.note.trim() : '';
    if (note) $('#todaySub').textContent = note;
    else if (!l) $('#todaySub').textContent = '从第一枚印记开始';
    else if (isToday) $('#todaySub').textContent = '第 ' + state.records.length + ' 枚印记';
    else $('#todaySub').textContent = '最近一次 · ' + fmtCN(l.date);

    var info = goalInfo();
    var pct = info ? info.pct : 0;
    $('#goalFill').style.width = (pct * 100).toFixed(1) + '%';
    $('#goalPct').textContent = Math.round(pct * 100) + '%';

    if (!goal) {
      $('#goalHint').textContent = '目标尚未设置';
      $('#goalLeft').textContent = '设一个目标，记录才有方向';
      $('#goalStart').textContent = '起始 —';
    } else if (!info) {
      $('#goalHint').textContent = '目标 ' + fmt(goal) + ' ' + unitShort();
      $('#goalLeft').textContent = '记录第一笔开始计算';
      $('#goalStart').textContent = '起始 —';
    } else {
      $('#goalHint').textContent = '目标 ' + fmt(goal) + ' ' + unitShort();
      $('#goalLeft').textContent = info.left > 0 ? '还差 ' + fmt(info.left) + ' ' + unitShort() : '目标已达成';
      $('#goalStart').textContent = '起始 ' + fmt(info.base) + ' ' + unitShort();
    }

    renderStats();
    renderSpark();
    renderRecent();
  }

  function renderStats() {
    var l = last();
    var first = state.records.length ? state.records[0] : null;

    var deltaEl = $('#statDelta');
    if (state.records.length >= 2) {
      var diff = l.weight - first.weight;
      deltaEl.textContent = (diff < 0 ? '−' : diff > 0 ? '+' : '') + fmt(Math.abs(diff));
      deltaEl.className = diff < -0.001 ? 'is-down' : diff > 0.001 ? 'is-up' : '';
    } else {
      deltaEl.textContent = '—';
      deltaEl.className = '';
    }

    var cutoff = parseDate(todayStr()).getTime() - 6 * DAY;
    var week = state.records.filter(function (r) { return parseDate(r.date).getTime() >= cutoff; });
    var weekEl = $('#statWeek');
    if (week.length >= 2) {
      var wd = week[week.length - 1].weight - week[0].weight;
      weekEl.textContent = (wd < 0 ? '−' : wd > 0 ? '+' : '') + fmt(Math.abs(wd));
      weekEl.className = wd < -0.001 ? 'is-down' : wd > 0.001 ? 'is-up' : '';
    } else {
      weekEl.textContent = '—';
      weekEl.className = '';
    }

    var bmiEl = $('#statBmi');
    var h = state.profile && state.profile.height;
    if (l && h) {
      bmiEl.textContent = (l.weight / Math.pow(h / 100, 2)).toFixed(1);
      bmiEl.className = '';
    } else {
      bmiEl.textContent = '—';
      bmiEl.className = '';
    }
  }

  function renderSpark() {
    var svg = $('#sparkSvg');
    var empty = $('#sparkEmpty');
    var list = state.records.slice(-8);

    if (list.length < 2) {
      svg.innerHTML = '';
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    var ws = list.map(function (r) { return r.weight; });
    var mn = Math.min.apply(null, ws);
    var mx = Math.max.apply(null, ws);
    var span = mx - mn || 1;
    var pts = list.map(function (r, i) {
      return {
        x: 6 + i * (288 / (list.length - 1)),
        y: 66 - ((r.weight - mn) / span) * 50
      };
    });
    var line = smoothPath(pts);
    var area = line + ' L' + pts[pts.length - 1].x.toFixed(2) + ',80 L' + pts[0].x.toFixed(2) + ',80 Z';

    var accent = cssVar('--accent') || '#4C7A5C';
    svg.innerHTML =
      '<defs><linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="' + accent + '" stop-opacity=".18"/>' +
      '<stop offset="100%" stop-color="' + accent + '" stop-opacity="0"/>' +
      '</linearGradient></defs>' +
      '<path d="' + area + '" fill="url(#sparkFill)"/>' +
      '<path d="' + line + '" fill="none" stroke="' + accent + '" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>';
  }

  function renderRecent() {
    var box = $('#recentMarks');
    var empty = $('#recentEmpty');
    var latest = state.records.slice(-3).reverse();

    empty.hidden = latest.length > 0;
    box.hidden = latest.length === 0;

    box.innerHTML = latest.map(function (r) {
      var idx = state.records.indexOf(r);
      var prev = idx > 0 ? state.records[idx - 1] : null;
      var diff = prev ? r.weight - prev.weight : null;
      var dotCls = diff !== null && diff < -0.001 ? ' is-down' : '';

      var chip = '<span class="chip chip--flat">首枚</span>';
      if (diff !== null) {
        if (diff < -0.001) chip = '<span class="chip chip--down">−' + fmt(Math.abs(diff)) + '</span>';
        else if (diff > 0.001) chip = '<span class="chip chip--up">+' + fmt(Math.abs(diff)) + '</span>';
        else chip = '<span class="chip chip--flat">持平</span>';
      }

      var meta = fmtCN(r.date) + ' · 周' + weekdayCN(r.date) + ' · ' + slotOfRec(r) +
        (r.note ? ' · ' + r.note : '');

      return '<div class="mini-row">' +
        '<span class="mini-row__dot' + dotCls + '"></span>' +
        '<div class="mini-row__main">' +
        '<div class="val">' + fmt(r.weight) + '<small>' + unitShort() + '</small></div>' +
        '<span class="meta">' + esc(meta) + '</span>' +
        '</div>' + chip + '</div>';
    }).join('');
  }

  /* ---------- 趋势 ---------- */
  function chartData() {
    if (state.range === 'all') return state.records.slice();
    var cutoff = parseDate(todayStr()).getTime() - (Number(state.range) - 1) * DAY;
    return state.records.filter(function (r) { return parseDate(r.date).getTime() >= cutoff; });
  }

  function rangeLabel() {
    if (state.range === 'all') return '全部记录';
    if (Number(state.range) === 180) return '最近半年';
    if (Number(state.range) === 365) return '最近一年';
    return '最近 ' + state.range + ' 天';
  }

  function renderChart() {
    var svg = $('#chartSvg');
    var box = $('#chartBox');
    var empty = $('#chartEmpty');
    if (!svg || !box) return;

    var width = Math.round(box.clientWidth);
    if (!width) return;

    var data = chartData();
    var goal = target();
    var showGoal = !!goal && state.prefs.showGoal !== false;
    var foot = $('#chartFoot');
    if (foot) foot.hidden = !goal;
    var accent = cssVar('--accent') || '#4C7A5C';
    var gridColor = cssVar('--chart-grid') || '#EDF1E9';
    var textColor = cssVar('--chart-text') || '#9AA69D';
    var guideColor = cssVar('--chart-guide') || '#C9D6C6';
    var surface = cssVar('--surface') || '#FFFFFF';

    $('#chartTitle').textContent = rangeLabel();
    $('#chartSub').textContent = data.length + ' 枚印记 · ' + unitShort();

    if (!data.length) {
      svg.innerHTML = '';
      svg.style.display = 'none';
      chartPoints = [];
      empty.hidden = false;
      empty.textContent = state.range === 'all'
        ? '还没有任何记录，先刻下第一枚印记吧。'
        : rangeLabel() + '还没有记录。';
      renderTrendTiles();
      return;
    }
    svg.style.display = '';
    empty.hidden = true;

    var height = 232;
    var pad = { l: state.prefs.decimals === 2 ? 44 : 38, r: 14, t: 24, b: 32 };
    var fs = 9.5;
    chartWidth = width;
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);

    var pw = width - pad.l - pad.r;
    var ph = height - pad.t - pad.b;

    var f = weightFactor();
    var ws = data.map(function (r) { return r.weight * f; });
    var lo = Math.min.apply(null, ws);
    var hi = Math.max.apply(null, ws);
    if (showGoal) { lo = Math.min(lo, goal * f); hi = Math.max(hi, goal * f); }

    var span = hi - lo;
    if (span < 2) {
      var mid = (hi + lo) / 2;
      lo = mid - 1;
      hi = mid + 1;
      span = 2;
    }

    var rawStep = (span + 0.6) / 4;
    var candidates = [0.2, 0.5, 1, 2, 5, 10];
    var stepVal = candidates[candidates.length - 1];
    for (var ci = 0; ci < candidates.length; ci++) {
      if (candidates[ci] >= rawStep) { stepVal = candidates[ci]; break; }
    }
    var domainMin = Math.floor((lo - 0.3) / stepVal) * stepVal;
    var domainMax = Math.ceil((hi + 0.3) / stepVal) * stepVal;

    var n = data.length;
    function xOf(i) { return n === 1 ? pad.l + pw / 2 : pad.l + (i / (n - 1)) * pw; }
    function yOf(w) { return pad.t + ph - (w - domainMin) / (domainMax - domainMin) * ph; }

    chartPoints = data.map(function (r, i) {
      var gi = state.records.indexOf(r);
      var prev = gi > 0 ? state.records[gi - 1] : null;
      return {
        x: xOf(i),
        y: yOf(r.weight * f),
        rec: r,
        delta: prev ? r.weight - prev.weight : null
      };
    });

    var out = [];
    out.push('<defs><linearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1">');
    out.push('<stop offset="0%" stop-color="' + accent + '" stop-opacity=".24"/>');
    out.push('<stop offset="100%" stop-color="' + accent + '" stop-opacity="0"/>');
    out.push('</linearGradient></defs>');

    var steps = Math.max(2, Math.round((domainMax - domainMin) / stepVal));
    for (var s = 0; s <= steps; s++) {
      var wv = domainMin + (domainMax - domainMin) * s / steps;
      var gy = yOf(wv);
      out.push('<line x1="' + pad.l + '" y1="' + gy.toFixed(1) + '" x2="' + (width - pad.r) +
        '" y2="' + gy.toFixed(1) + '" stroke="' + gridColor + '" stroke-width="1"/>');
      out.push('<text x="' + (pad.l - 8) + '" y="' + gy.toFixed(1) + '" text-anchor="end" dominant-baseline="middle" ' +
        'font-size="' + fs + '" fill="' + textColor + '">' + fmtAxis(wv) + '</text>');
    }

    var tickCount = Math.min(5, n);
    var usedTicks = {};
    for (var t = 0; t < tickCount; t++) {
      var ti = tickCount === 1 ? 0 : Math.round((n - 1) * t / (tickCount - 1));
      if (usedTicks[ti]) continue;
      usedTicks[ti] = true;
      var td = parseDate(data[ti].date);
      var anchorMode = ti === 0 ? 'start' : ti === n - 1 ? 'end' : 'middle';
      out.push('<text x="' + xOf(ti).toFixed(1) + '" y="' + (height - 11) + '" text-anchor="' + anchorMode + '" ' +
        'font-size="' + fs + '" fill="' + textColor + '">' + (td.getMonth() + 1) + '/' + td.getDate() + '</text>');
    }

    if (showGoal) {
      var ty = yOf(goal * f);
      out.push('<line x1="' + pad.l + '" y1="' + ty.toFixed(1) + '" x2="' + (width - pad.r) +
        '" y2="' + ty.toFixed(1) + '" stroke="#C79A5E" stroke-width="1.1" stroke-dasharray="4 5" opacity=".8"/>');
      out.push('<text x="' + (width - pad.r) + '" y="' + (ty - 6).toFixed(1) + '" text-anchor="end" ' +
        'font-size="' + fs + '" fill="#B0854E">目标 ' + fmt(goal) + '</text>');
    }

    var line = smoothPath(chartPoints);
    if (chartPoints.length > 1) {
      var baseY = pad.t + ph;
      var area = line + ' L' + chartPoints[chartPoints.length - 1].x.toFixed(2) + ',' + baseY +
        ' L' + chartPoints[0].x.toFixed(2) + ',' + baseY + ' Z';
      out.push('<path d="' + area + '" fill="url(#areaGrad)"/>');
    }
    out.push('<path d="' + line + '" fill="none" stroke="' + accent + '" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>');

    var showDots = chartPoints.length <= 18;
    chartPoints.forEach(function (p, i) {
      var isLast = i === chartPoints.length - 1;
      if (!showDots && !isLast) return;
      out.push('<circle cx="' + p.x.toFixed(2) + '" cy="' + p.y.toFixed(2) + '" r="' + (isLast ? 3.8 : 2.8) +
        '" fill="' + (isLast ? accent : surface) + '" stroke="' + accent + '" stroke-width="1.6"/>');
    });
    if (showDots && chartPoints.length) {
      var lp = chartPoints[chartPoints.length - 1];
      out.push('<circle cx="' + lp.x.toFixed(2) + '" cy="' + lp.y.toFixed(2) + '" r="8" fill="' + accent + '" opacity=".1"/>');
    }

    out.push('<line id="chartGuide" x1="0" y1="' + pad.t + '" x2="0" y2="' + (pad.t + ph) +
      '" stroke="' + guideColor + '" stroke-width="1" stroke-dasharray="3 4" opacity="0"/>');

    svg.innerHTML = out.join('');
    renderTrendTiles();
    renderInsight();
  }

  function smoothPath(pts) {
    if (!pts.length) return '';
    if (pts.length === 1) return 'M' + pts[0].x.toFixed(2) + ',' + pts[0].y.toFixed(2);

    var d = 'M' + pts[0].x.toFixed(2) + ',' + pts[0].y.toFixed(2);
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[i - 1] || pts[i];
      var p1 = pts[i];
      var p2 = pts[i + 1];
      var p3 = pts[i + 2] || p2;
      var c1x = p1.x + (p2.x - p0.x) / 6;
      var c1y = p1.y + (p2.y - p0.y) / 6;
      var c2x = p2.x - (p3.x - p1.x) / 6;
      var c2y = p2.y - (p3.y - p1.y) / 6;
      d += ' C' + c1x.toFixed(2) + ',' + c1y.toFixed(2) + ' ' + c2x.toFixed(2) + ',' + c2y.toFixed(2) +
        ' ' + p2.x.toFixed(2) + ',' + p2.y.toFixed(2);
    }
    return d;
  }

  function hideTip() {
    var tip = $('#chartTip');
    if (tip) tip.classList.remove('is-on');
    var guide = $('#chartGuide');
    if (guide) guide.setAttribute('opacity', '0');
  }

  function onChartMove(e) {
    if (!chartPoints.length) return;
    var svg = $('#chartSvg');
    var rect = svg.getBoundingClientRect();
    if (!rect.width) return;

    var scale = rect.width / chartWidth;
    var x = (e.clientX - rect.left) / scale;

    var best = 0;
    var distance = Infinity;
    chartPoints.forEach(function (p, i) {
      var d = Math.abs(p.x - x);
      if (d < distance) { distance = d; best = i; }
    });

    var p = chartPoints[best];
    var tip = $('#chartTip');
    var deltaHtml = '';
    if (p.delta !== null && Math.abs(p.delta) > 0.001) {
      var upper = p.delta > 0;
      deltaHtml = '<span class="tip__delta' + (upper ? ' is-up' : '') + '">' +
        (upper ? '+' : '−') + fmt(Math.abs(p.delta)) + '</span>';
    }
    tip.innerHTML = '<span class="tip__date">' + fmtCN(p.rec.date) + ' · ' + slotOfRec(p.rec) + '</span>' +
      '<b>' + fmt(p.rec.weight) + '<small>' + unitShort() + '</small></b>' + deltaHtml;
    tip.style.left = (p.x * scale).toFixed(1) + 'px';
    tip.style.top = (p.y * scale).toFixed(1) + 'px';
    tip.classList.add('is-on');

    var guide = $('#chartGuide');
    if (guide) {
      guide.setAttribute('x1', p.x);
      guide.setAttribute('x2', p.x);
      guide.setAttribute('opacity', '1');
    }
  }

  function shortRangeLabel() {
    if (state.range === 'all') return '全部';
    if (Number(state.range) === 180) return '近半年';
    if (Number(state.range) === 365) return '近一年';
    return '近 ' + state.range + ' 天';
  }

  function renderTrendTiles() {
    var l = last();
    var first = state.records.length ? state.records[0] : null;
    var dEl = $('#trendDelta');
    var wEl = $('#trendWeek');
    var rl = $('#trendRangeLabel');

    if (rl) rl.textContent = shortRangeLabel();

    if (state.records.length >= 2) {
      var diff = l.weight - first.weight;
      dEl.textContent = (diff < 0 ? '−' : diff > 0 ? '+' : '') + fmt(Math.abs(diff));
      dEl.className = diff < -0.001 ? 'is-down' : diff > 0.001 ? 'is-up' : '';
    } else {
      dEl.textContent = '—';
      dEl.className = '';
    }

    // 第二块跟随趋势选中的时间范围
    var data = chartData();
    if (data.length >= 2) {
      var wd = data[data.length - 1].weight - data[0].weight;
      wEl.textContent = (wd < 0 ? '−' : wd > 0 ? '+' : '') + fmt(Math.abs(wd));
      wEl.className = wd < -0.001 ? 'is-down' : wd > 0.001 ? 'is-up' : '';
    } else {
      wEl.textContent = '—';
      wEl.className = '';
    }

    var goal = target();
    var gEl = $('#trendGoal');
    if (goal && l) {
      gEl.textContent = l.weight > goal ? fmt(l.weight - goal) : '达成';
      gEl.className = l.weight > goal ? '' : 'is-down';
    } else {
      gEl.textContent = '—';
      gEl.className = '';
    }
  }

  function renderInsight() {
    var el = $('#insightText');
    var data = chartData();
    if (data.length < 2) {
      el.textContent = '记录几笔之后，这里会出现你的节奏。';
      return;
    }
    var first = data[0];
    var l = data[data.length - 1];
    var days = Math.max(1, Math.round((parseDate(l.date) - parseDate(first.date)) / DAY));
    var total = first.weight - l.weight;

    if (total > 0.05) {
      var perDay = total / days;
      el.textContent = '从 ' + fmtCN(first.date) + ' 到现在，你轻了 ' + fmt(total) + ' ' + unitShort() + '。' +
        '平均每天 ' + fmt(perDay) + ' ' + unitShort() + '，按这个节奏就很好。';
    } else if (total < -0.05) {
      el.textContent = '这段时间体重上升了 ' + fmt(Math.abs(total)) + ' ' + unitShort() + '。别急，先看看趋势，再决定下一步。';
    } else {
      el.textContent = '这段时间体重基本持平。能稳住，本身就是一种进步。';
    }
  }

  /* ---------- 印记（日历） ---------- */
  function recChip(r) {
    var idx = state.records.indexOf(r);
    var prev = state.records[idx - 1];
    if (!prev) return '<span class="chip chip--flat">首枚</span>';
    var diff = r.weight - prev.weight;
    if (diff < -0.001) return '<span class="chip chip--down">−' + fmt(Math.abs(diff)) + '</span>';
    if (diff > 0.001) return '<span class="chip chip--up">+' + fmt(Math.abs(diff)) + '</span>';
    return '<span class="chip chip--flat">持平</span>';
  }

  function pickDateInMonth(key) {
    var inMonth = state.records.filter(function (r) { return r.date.slice(0, 7) === key; });
    if (inMonth.length) return inMonth[inMonth.length - 1].date;
    if (key === todayStr().slice(0, 7)) return todayStr();
    return key + '-01';
  }

  function shiftMonth(delta) {
    var parts = (state.calMonth || todayStr().slice(0, 7)).split('-');
    var d = new Date(Number(parts[0]), Number(parts[1]) - 1 + delta, 1);
    var key = d.getFullYear() + '-' + pad(d.getMonth() + 1);
    if (key > todayStr().slice(0, 7)) return;
    state.calMonth = key;
    if ((state.calDate || todayStr()).slice(0, 7) !== key) state.calDate = pickDateInMonth(key);
    renderMarks();
  }

  function renderMarks() {
    var box = $('#marksGroups');
    var empty = $('#marksEmpty');
    var total = state.records.length;

    $('#marksCount').textContent = '共 ' + total + ' 枚印记' +
      (total ? ' · 最近 ' + fmtCN(last().date) : '');

    var today = todayStr();
    if (!state.calMonth) state.calMonth = today.slice(0, 7);
    if (!state.calDate) state.calDate = today;

    var parts = state.calMonth.split('-');
    var y = Number(parts[0]);
    var m = Number(parts[1]);
    var daysInMonth = new Date(y, m, 0).getDate();
    var firstDay = new Date(y, m - 1, 1).getDay();
    var lead = state.prefs.weekStart === 'sun' ? firstDay : (firstDay + 6) % 7;

    var byDay = {};
    state.records.forEach(function (r) {
      if (r.date.slice(0, 7) !== state.calMonth) return;
      (byDay[r.date] || (byDay[r.date] = [])).push(r);
    });

    $('#calTitle').textContent = y + ' 年 ' + m + ' 月';
    $('#calNext').disabled = state.calMonth >= today.slice(0, 7);

    var cells = [];
    for (var i = 0; i < lead; i++) cells.push('<span class="cal-cell is-blank"></span>');
    for (var d = 1; d <= daysInMonth; d++) {
      var ds = y + '-' + pad(m) + '-' + pad(d);
      var dayRecs = byDay[ds] || [];
      var cls = 'cal-cell';
      if (dayRecs.length) cls += ' has-rec';
      if (ds === today) cls += ' is-today';
      if (ds === state.calDate) cls += ' is-selected';

      var picked = null;
      dayRecs.forEach(function (r) {
        if (!picked || r.slot === 'pm') picked = r;
      });

      var label = fmtCN(ds);
      if (dayRecs.length) {
        label += '，' + dayRecs.map(function (r) {
          return slotOfRec(r) + ' ' + fmt(r.weight) + ' ' + unitShort();
        }).join('，');
      }

      cells.push('<button class="' + cls + '" type="button" data-cal-date="' + ds + '"' +
        ' aria-label="' + label + '">' +
        '<span class="cal-cell__num">' + d + '</span>' +
        '<span class="cal-cell__val">' + (picked ? fmt(picked.weight) : '') + '</span>' +
        '</button>');
    }
    $('#calGrid').innerHTML = cells.join('');

    var items = byDay[state.calDate] || [];
    $('#calDayTitle').textContent = fmtCN(state.calDate) + ' · 周' + weekdayCN(state.calDate);
    $('#calDaySub').textContent = items.length ? items.length + ' 枚印记' : '';

    box.innerHTML = items.length
      ? '<div class="panel panel--list">' + items.map(function (r) {
        return '<div class="rec-row">' +
          '<div class="rec-row__left">' +
          '<b>' + fmt(r.weight) + '<small>' + unitShort() + '</small></b>' +
          '<time>' + slotOfRec(r) + '</time>' +
          (r.note ? '<p>' + esc(r.note) + '</p>' : '') +
          '</div>' +
          '<div class="rec-row__right">' + recChip(r) +
          '<button class="rec-del" type="button" data-del="' + esc(r.id) + '">删除</button>' +
          '</div></div>';
      }).join('') + '</div>'
      : '';

    empty.hidden = items.length > 0;
    empty.textContent = total
      ? '这天还没有印记。'
      : '还没有印记。刻下第一笔，时间会替你说话。';
  }

  /* ---------- 我的 ---------- */
  function renderMe() {
    var h = state.profile && state.profile.height;
    var goal = target();
    var l = last();

    // 身高只在设置里填写（用于算 BMI），页面上不展示数值
    $('#meMeta').textContent = goal
      ? '目标 ' + fmt(goal) + ' ' + unitShort()
      : (h ? '已设置身高，再定个目标吧' : '还没有设置身高与目标');

    $('#meProfileVal').textContent = goal
      ? '目标 ' + fmt(goal) + ' ' + unitShort()
      : (h ? '已设置' : '未设置');

    $('#meCount').textContent = state.records.length;

    if (l && h) {
      $('#meBmi').textContent = (l.weight / Math.pow(h / 100, 2)).toFixed(1);
    } else {
      $('#meBmi').textContent = '—';
    }

    $('#meSince').textContent = state.records.length ? fmtCN(state.records[0].date) : '—';
    $('#meThemeVal').textContent = THEMES[state.theme] || THEMES.green;
  }

  /* ---------- 导出 ---------- */
  function stamp() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function metaLine() {
    var h = state.profile && state.profile.height;
    var goal = target();
    var bits = [];
    if (h) bits.push('身高 ' + h + ' cm');
    if (goal) bits.push('目标 ' + fmt(goal) + ' ' + unitShort());
    return bits.length ? bits.join(' · ') : '尚未设置身高与目标';
  }

  function rangeLine() {
    if (!state.records.length) return '共 0 枚印记';
    return '共 ' + state.records.length + ' 枚印记 · ' +
      state.records[0].date + ' 至 ' + last().date;
  }

  function exportText() {
    var lines = [
      '轻刻·体重管理 · 数据导出',
      '导出时间：' + stamp(),
      metaLine(),
      rangeLine(),
      ''
    ];
    state.records.forEach(function (r) {
      lines.push(fmtCN(r.date) + ' 周' + weekdayCN(r.date) + ' · ' + slotOfRec(r) +
        ' · ' + fmt(r.weight) + ' ' + unitShort() + (r.note ? ' · ' + r.note : ''));
    });
    if (!state.records.length) lines.push('（还没有记录）');
    return lines.join('\n');
  }

  function exportJSON() {
    return JSON.stringify({
      app: 'lightmark',
      version: 1,
      exportedAt: new Date().toISOString(),
      prefs: state.prefs,
      profile: state.profile || null,
      records: state.records.map(function (r) {
        return { date: r.date, slot: slotOf(r), weight: r.weight, note: r.note };
      })
    }, null, 2);
  }

  function csvCell(v) {
    var s = String(v == null ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function exportCSV() {
    var rows = [['日期', '星期', '时段', '体重(' + unitShort() + ')', '备注']];
    state.records.forEach(function (r) {
      rows.push([r.date, '周' + weekdayCN(r.date), slotOfRec(r), fmt(r.weight), r.note]);
    });
    return '\ufeff' + rows.map(function (row) {
      return row.map(csvCell).join(',');
    }).join('\r\n');
  }

  function copyText(text, okMsg) {
    function done() { toast(okMsg); }
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-2000px;left:0;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      document.body.removeChild(ta);
      if (ok) done();
      else toast('复制失败，试试下载 CSV');
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else {
      fallback();
    }
  }

  function downloadFile(name, text, mime) {
    var blob = new Blob([text], { type: mime + ';charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function openExport() {
    $('#exportSummary').textContent = rangeLine() + ' · ' + metaLine();
    openSheet('#exportSheet');
  }

  function handleExport(kind) {
    if (!state.records.length) {
      toast('还没有可导出的数据');
      return;
    }
    if (kind === 'text') {
      copyText(exportText(), '文本已复制');
    } else if (kind === 'json') {
      copyText(exportJSON(), 'JSON 已复制');
    } else if (kind === 'csv') {
      downloadFile('lightmark-' + todayStr() + '.csv', exportCSV(), 'text/csv');
      toast('CSV 已开始下载');
    }
  }

  /* ---------- 导入 ---------- */
  function isValidDate(str) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
    return toDateStr(parseDate(str)) === str;
  }

  function readImport(raw) {
    var data;
    try {
      data = JSON.parse(raw);
    } catch (err) {
      return { error: '这不是有效的 JSON 文本' };
    }
    if (Array.isArray(data)) data = { records: data };
    if (!data || typeof data !== 'object' || !Array.isArray(data.records)) {
      return { error: '没有找到 records 记录列表' };
    }

    var recs = [];
    var skipped = 0;
    data.records.forEach(function (r) {
      var date = String((r && r.date) || '').slice(0, 10);
      var weight = Number(r && r.weight);
      if (!isValidDate(date) || !isFinite(weight) || weight < 20 || weight > 400) {
        skipped++;
        return;
      }
      recs.push({
        date: date,
        slot: r.slot === 'pm' ? 'pm' : 'am',
        weight: Math.round(weight * 100) / 100,
        note: String(r.note || '').slice(0, 120)
      });
    });
    if (!recs.length) return { error: '没有可导入的体重记录' };

    var profile = null;
    if (data.profile && typeof data.profile === 'object') {
      var h = Number(data.profile.height);
      var t = Number(data.profile.target);
      var okH = h >= 80 && h <= 250;
      var okT = t >= 20 && t <= 400;
      if (okH || okT) {
        profile = {
          height: okH ? Math.round(h) : 0,
          target: okT ? Math.round(t * 100) / 100 : 0
        };
      }
    }

    var prefs = null;
    if (data.prefs && typeof data.prefs === 'object') {
      prefs = {
        unit: data.prefs.unit === 'jin' ? 'jin' : 'kg',
        decimals: Number(data.prefs.decimals) === 2 ? 2 : 1,
        weekStart: data.prefs.weekStart === 'sun' ? 'sun' : 'mon',
        showGoal: data.prefs.showGoal !== false
      };
    }

    var add = 0;
    var upd = 0;
    recs.forEach(function (r) {
      if (findRec(r.date, r.slot)) upd++;
      else add++;
    });

    return { recs: recs, profile: profile, prefs: prefs, add: add, upd: upd, skipped: skipped };
  }

  function previewImport() {
    var prev = $('#importPrev');
    var btn = $('#importBtn');
    pendingImport = null;
    btn.disabled = true;

    var raw = $('#importText').value.trim();
    if (!raw) {
      prev.hidden = true;
      return;
    }

    var res = readImport(raw);
    prev.hidden = false;
    if (res.error) {
      prev.className = 'import-prev is-err';
      prev.textContent = res.error;
      return;
    }

    pendingImport = res;
    btn.disabled = false;

    var bits = ['可导入 ' + res.recs.length + ' 枚印记', '新增 ' + res.add + ' 枚'];
    if (res.upd) bits.push('更新 ' + res.upd + ' 枚');
    if (res.skipped) bits.push('跳过 ' + res.skipped + ' 条无效数据');
    if (res.profile) bits.push('含身高 / 目标');

    prev.className = 'import-prev';
    prev.textContent = bits.join(' · ');
  }

  function applyImport(res) {
    res.recs.forEach(function (nr) {
      var ex = findRec(nr.date, nr.slot);
      if (ex) {
        ex.weight = nr.weight;
        ex.note = nr.note;
      } else {
        state.records.push({
          id: 'm-' + nr.date + '-' + nr.slot + '-' + Math.random().toString(36).slice(2, 7),
          date: nr.date,
          slot: nr.slot,
          weight: nr.weight,
          note: nr.note
        });
      }
    });

    if (res.profile) {
      var cur = state.profile || { height: 0, target: 0 };
      state.profile = {
        height: res.profile.height || cur.height || 0,
        target: res.profile.target || cur.target || 0
      };
    }

    if (res.prefs) {
      state.prefs.unit = res.prefs.unit;
      state.prefs.decimals = res.prefs.decimals;
      state.prefs.weekStart = res.prefs.weekStart;
      state.prefs.showGoal = res.prefs.showGoal !== false;
      applyPrefs();
    }

    sortRecords();
    save();
    hideWelcome();
    render();
    switchTab('today');
    closeSheets();
    toast('已导入 ' + res.recs.length + ' 枚印记');
  }

  function openImport() {
    $('#importText').value = '';
    $('#importPrev').hidden = true;
    $('#importBtn').disabled = true;
    pendingImport = null;
    openSheet('#importSheet');
  }

  function render() {
    renderToday();
    renderMarks();
    renderMe();
    if (state.activeTab === 'trend') renderChart();
  }

  /* ---------- 页签 ---------- */
  function switchTab(name) {
    state.activeTab = name;

    $$('.view').forEach(function (v) {
      v.classList.toggle('is-active', v.dataset.view === name);
    });
    $$('.tab[data-tab]').forEach(function (t) {
      t.classList.toggle('is-active', t.dataset.tab === name);
    });

    $('#appMain').scrollTop = 0;

    if (name === 'trend') renderChart();
    if (name === 'marks') renderMarks();
    if (name === 'me') renderMe();
  }

  /* ---------- 弹层 ---------- */
  function lockScroll(locked) {
    $('#appMain').classList.toggle('is-locked', locked);
  }

  function openSheet(id) {
    var sheet = $(id);
    if (!sheet) return;
    sheet.classList.add('is-open');
    sheet.setAttribute('aria-hidden', 'false');
    lockScroll(true);
  }

  function closeSheets() {
    $$('.sheet').forEach(function (sheet) {
      sheet.classList.remove('is-open');
      sheet.setAttribute('aria-hidden', 'true');
    });
    lockScroll(false);

    if (welcomeRestore) {
      welcomeRestore = false;
      if (!state.records.length && !state.profile) showWelcome();
    }
  }

  /* ---------- 二次确认 ---------- */
  function openConfirm(opts) {
    $('#confirmTitle').textContent = opts.title;
    $('#confirmText').textContent = opts.text;
    var ok = $('#confirmOk');
    ok.textContent = opts.okText || '确认';
    ok.className = 'btn ' + (opts.danger === false ? 'btn--primary' : 'btn--danger');
    confirmAction = opts.onConfirm || null;
    $('#confirmDialog').hidden = false;
    lockScroll(true);
    setTimeout(function () {
      var cancel = $('.confirm__actions [data-confirm-cancel]');
      if (cancel) cancel.focus();
    }, 60);
  }

  function closeConfirm() {
    $('#confirmDialog').hidden = true;
    confirmAction = null;
    lockScroll(!!$('.sheet.is-open'));
  }

  function runConfirm() {
    var fn = confirmAction;
    closeConfirm();
    if (fn) fn();
  }

  function currentSlot() {
    var el = $('#slotInput');
    return el && el.value === 'pm' ? 'pm' : 'am';
  }

  function setSlot(slot) {
    $('#slotInput').value = slot === 'pm' ? 'pm' : 'am';
    $$('#slotRow .slot-btn').forEach(function (btn) {
      var on = btn.dataset.slot === currentSlot();
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function referenceWeight(date) {
    for (var i = state.records.length - 1; i >= 0; i--) {
      if (state.records[i].date <= date) return state.records[i];
    }
    return null;
  }

  function prefillRecordForm(dateStr) {
    var dateInput = $('#dateInput');
    var date = dateStr && dateStr <= todayStr() ? dateStr : todayStr();
    dateInput.max = todayStr();
    dateInput.value = date;

    var recs = state.records.filter(function (r) { return r.date === date; });
    var rec = recs.length ? recs[recs.length - 1] : null;
    setSlot(rec ? slotOf(rec) : (date === todayStr() ? defaultSlot() : 'am'));

    var base = rec || referenceWeight(date);
    $('#weightInput').value = base ? fmt(base.weight) : '';
    $('#noteInput').value = rec ? rec.note : '';
  }

  function syncRecordPrefill() {
    var date = $('#dateInput').value || todayStr();
    var rec = findRec(date, currentSlot());
    if (!rec) return;
    $('#weightInput').value = fmt(rec.weight);
    $('#noteInput').value = rec.note;
  }

  function openAdd(dateStr) {
    prefillRecordForm(dateStr);
    openSheet('#addSheet');
    setTimeout(function () {
      var w = $('#weightInput');
      w.focus();
      w.select();
    }, 260);
  }

  function openSettings() {
    if (state.profile) {
      $('#heightInput').value = state.profile.height || '';
      $('#targetInput').value = state.profile.target ? fmt(state.profile.target) : '';
    } else {
      $('#heightInput').value = '';
      $('#targetInput').value = '';
    }
    applyPrefs();
    openSheet('#settingsSheet');
  }

  /* ---------- 首次进入 ---------- */
  function showWelcome() {
    var w = $('#welcome');
    w.hidden = false;
    $('#wHeight').value = '';
    $('#wTarget').value = '';
    setTimeout(function () { $('#wHeight').focus(); }, 300);
  }

  function hideWelcome() {
    $('#welcome').hidden = true;
  }

  function seedDemo() {
    var notes = [
      '早餐吃得很认真',
      '慢跑 3 公里',
      '今天有点水肿',
      '早睡，没有吃夜宵',
      '和朋友吃了火锅，很开心',
      '晚饭七分饱',
      '下雨，没出门',
      '称重前先去了趟洗手间'
    ];
    var total = 24;
    var records = [];
    var today = new Date();
    today.setHours(0, 0, 0, 0);

    for (var i = total - 1; i >= 0; i--) {
      if (i >= 5 && i % 9 === 4) continue;
      var d = new Date(today.getTime() - i * DAY);
      var progress = (total - 1 - i) / (total - 1);
      var w = 68.6 - progress * 3.7 + Math.sin(i * 0.8) * 0.24 + Math.sin(i * 2.3) * 0.09;
      records.push({
        id: 'demo-' + toDateStr(d),
        date: toDateStr(d),
        slot: 'am',
        weight: Math.round(w * 10) / 10,
        note: i % 6 === 0 ? notes[(i / 6) % notes.length] : ''
      });

      if (i % 3 === 1) {
        var wp = w + 0.55 + Math.sin(i * 1.7) * 0.12;
        records.push({
          id: 'demo-' + toDateStr(d) + '-pm',
          date: toDateStr(d),
          slot: 'pm',
          weight: Math.round(wp * 10) / 10,
          note: i % 6 === 1 ? '晚饭后的数字，看看就好' : ''
        });
      }
    }

    state.profile = { height: 168, target: 64 };
    state.records = records;
    state.range = 7;
    sortRecords();
    save();
    hideWelcome();
    switchTab('today');
    render();
    toast('示例数据已载入');
  }

  /* ---------- 安装 ---------- */
  function setupInstall() {
    var icon = $('#installBtn');
    var row = $('#installRow');

    var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
    var ua = navigator.userAgent || '';
    var isIOS = /iPad|iPhone|iPod/.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var isSafari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|Android/.test(ua);
    var isPhone = /Android|iPhone|iPad|iPod|Windows Phone|Mobile/i.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

    function show(on) {
      if (icon) icon.hidden = !on;
      if (row) row.hidden = !on;
    }

    if (standalone) {
      show(false);
      return;
    }

    // 电脑端：不安装到电脑，改为引导用手机添加到桌面
    if (!isPhone) {
      if (icon) {
        icon.hidden = false;
        icon.setAttribute('aria-label', '在手机上使用');
        icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
          'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<rect x="7" y="2.5" width="10" height="19" rx="2.6"/>' +
          '<path d="M10.6 18.4h2.8"/></svg>';
        icon.addEventListener('click', function () { openSheet('#phoneSheet'); });
      }
      if (row) {
        row.hidden = false;
        row.querySelector('span').textContent = '在手机上使用';
        row.querySelector('em').textContent = '扫码添加桌面';
        row.addEventListener('click', function () { openSheet('#phoneSheet'); });
      }
      return;
    }

    if (isIOS && isSafari) show(true);

    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredPrompt = e;
      show(true);
    });

    window.addEventListener('appinstalled', function () {
      deferredPrompt = null;
      show(false);
      toast('已添加到桌面');
    });

    function trigger() {
      if (deferredPrompt) {
        deferredPrompt.prompt();
        deferredPrompt.userChoice.then(function (choice) {
          if (choice && choice.outcome === 'accepted') toast('已添加到桌面');
          deferredPrompt = null;
          show(false);
        });
        return;
      }
      toast(isIOS ? '点底部「共享」，再选「添加到主屏幕」' : '在浏览器菜单里选择「安装应用」');
    }

    if (icon) icon.addEventListener('click', trigger);
    if (row) row.addEventListener('click', trigger);
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    var local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (location.protocol !== 'https:' && !local) return;
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    });
  }

  /* ---------- 提醒 ---------- */
  function isTime(t) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(t)); }

  function loadReminders() {
    try {
      var raw = localStorage.getItem(REMIND_KEY);
      if (!raw) return;
      var data = JSON.parse(raw);
      if (!data) return;
      ['am', 'pm'].forEach(function (slot) {
        var item = data[slot];
        if (!item) return;
        reminders[slot].on = !!item.on;
        if (isTime(item.time)) reminders[slot].time = item.time;
      });
    } catch (err) { /* 忽略 */ }
  }

  function saveReminders() {
    try {
      localStorage.setItem(REMIND_KEY, JSON.stringify(reminders));
    } catch (err) { /* 忽略 */ }
  }

  function remindSummary() {
    var parts = [];
    if (reminders.am.on) parts.push('早 ' + reminders.am.time);
    if (reminders.pm.on) parts.push('晚 ' + reminders.pm.time);
    return parts.length ? parts.join(' · ') : '未开启';
  }

  function renderRemindMeta() {
    var el = $('#remindMeta');
    if (el) el.textContent = remindSummary();
  }

  function openRemind() {
    $('#remindAmTime').value = reminders.am.time;
    $('#remindPmTime').value = reminders.pm.time;
    $('#remindAmOn').checked = reminders.am.on;
    $('#remindPmOn').checked = reminders.pm.on;
    updateNotifyState();
    openSheet('#remindSheet');
  }

  function syncRemindFromForm() {
    var am = $('#remindAmTime').value;
    var pm = $('#remindPmTime').value;
    if (isTime(am)) reminders.am.time = am;
    if (isTime(pm)) reminders.pm.time = pm;
    reminders.am.on = $('#remindAmOn').checked;
    reminders.pm.on = $('#remindPmOn').checked;
    saveReminders();
    renderRemindMeta();
  }

  function notifySupported() { return 'Notification' in window; }

  function updateNotifyState() {
    var el = $('#notifyState');
    var btn = $('#notifyBtn');
    if (!el || !btn) return;
    if (!notifySupported()) {
      el.textContent = '当前浏览器不支持系统通知，可用下方日历提醒';
      btn.textContent = '系统通知不可用';
      btn.disabled = true;
      return;
    }
    var perm = Notification.permission;
    if (perm === 'granted') {
      el.textContent = '系统通知已开启';
      btn.textContent = '通知已开启';
      btn.disabled = true;
    } else if (perm === 'denied') {
      el.textContent = '通知被浏览器禁用，可在站点设置里恢复';
      btn.textContent = '系统通知被禁用';
      btn.disabled = true;
    } else {
      el.textContent = '尚未开启系统通知';
      btn.textContent = '开启系统通知';
      btn.disabled = false;
    }
  }

  function requestNotify() {
    if (!notifySupported()) { toast('当前浏览器不支持通知'); return; }
    var settled = false;
    var done = function (perm) {
      if (settled) return;
      settled = true;
      updateNotifyState();
      toast(perm === 'granted' ? '通知已开启' : '未获得通知权限');
    };
    try {
      var p = Notification.requestPermission(done);
      if (p && typeof p.then === 'function') p.then(done);
    } catch (err) {
      toast('无法请求通知权限');
    }
  }

  function slotLabel(slot) { return slot === 'am' ? '早上' : '晚上'; }

  function hasTodaySlot(slot) {
    return state.records.some(function (r) {
      return r.date === todayStr() && slotOfRec(r) === slotLabel(slot);
    });
  }

  function startReminderLoop() {
    checkReminder();
    setInterval(checkReminder, 20000);
  }

  function minutesNow() {
    var now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  }

  function toMinutes(t) {
    var p = String(t).split(':');
    return Number(p[0]) * 60 + Number(p[1]);
  }

  function checkReminder() {
    var now = minutesNow();
    var day = todayStr();
    ['am', 'pm'].forEach(function (slot) {
      var item = reminders[slot];
      if (!item.on) return;
      // 允许迟到 2 分钟，避免后台标签页计时器被节流而错过
      var diff = now - toMinutes(item.time);
      if (diff < 0 || diff > 2) return;
      var key = day + ':' + slot;
      if (firedSlots[key]) return;
      firedSlots[key] = true;
      if (hasTodaySlot(slot)) return;
      fireReminder(slot);
    });
  }

  function fireReminder(slot) {
    var title = slot === 'am' ? '早上好，该称重了' : '晚上好，记一笔今天的体重';
    var body = slot === 'am'
      ? '排空后、进食前，一分钟就好。'
      : '睡前、衣着相近，今天最后一枚印记。';
    if (document.visibilityState === 'visible' ||
        !notifySupported() || Notification.permission !== 'granted') {
      toast(title);
      return;
    }
    pushNotification(title, body, 'lightmark-' + slot);
  }

  function pushNotification(title, body, tag) {
    var opts = {
      body: body,
      icon: './icons/icon-192.png',
      badge: './icons/icon-192.png',
      tag: tag
    };
    if (navigator.serviceWorker) {
      navigator.serviceWorker.ready.then(function (reg) {
        return reg.showNotification(title, opts);
      }).catch(function () { fallbackNotification(title, opts); });
      return;
    }
    fallbackNotification(title, opts);
  }

  function fallbackNotification(title, opts) {
    try { new Notification(title, opts); } catch (err) { /* 忽略 */ }
  }

  function icsStamp() {
    return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  }

  function icsDate(hhmm) {
    var p = hhmm.split(':');
    var now = new Date();
    var at = new Date(now.getFullYear(), now.getMonth(), now.getDate(),
      Number(p[0]), Number(p[1]), 0, 0);
    if (at.getTime() <= now.getTime()) at = new Date(at.getTime() + DAY);
    return '' + at.getFullYear() + pad(at.getMonth() + 1) + pad(at.getDate());
  }

  function buildIcs() {
    var stamp = icsStamp();
    var lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//LightMark//Reminder//CN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH'
    ];
    [
      ['am', '早上测量', '排空大小便后、进食前，衣着相近。'],
      ['pm', '晚上测量', '睡前、衣着相近，和早上用同一台秤。']
    ].forEach(function (row) {
      var slot = row[0];
      var item = reminders[slot];
      if (!item.on) return;
      lines.push('BEGIN:VEVENT');
      lines.push('UID:lightmark-' + slot + '@v5pc.com');
      lines.push('DTSTAMP:' + stamp);
      lines.push('DTSTART:' + icsDate(item.time) + 'T' + item.time.replace(':', '') + '00');
      lines.push('RRULE:FREQ=DAILY');
      lines.push('SUMMARY:轻刻·体重管理 · ' + row[1]);
      lines.push('DESCRIPTION:' + row[2]);
      lines.push('BEGIN:VALARM');
      lines.push('TRIGGER:-PT5M');
      lines.push('ACTION:DISPLAY');
      lines.push('DESCRIPTION:轻刻·体重管理 · ' + row[1]);
      lines.push('END:VALARM');
      lines.push('END:VEVENT');
    });
    lines.push('END:VCALENDAR');
    return lines.join('\r\n') + '\r\n';
  }

  function downloadIcs() {
    if (!reminders.am.on && !reminders.pm.on) {
      toast('先开启一个提醒时段');
      return;
    }
    var blob = new Blob([buildIcs()], { type: 'text/calendar;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'lightmark-reminder.ics';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    toast('已生成日历文件');
  }

  function bindEvents() {
    // 页签
    $$('.tab[data-tab]').forEach(function (tab) {
      tab.addEventListener('click', function () { switchTab(tab.dataset.tab); });
    });

    document.addEventListener('click', function (e) {
      var jump = e.target.closest('[data-tab-jump]');
      if (jump) switchTab(jump.dataset.tabJump);
    });

    // 记录弹层
    $$('[data-open-add]').forEach(function (btn) {
      btn.addEventListener('click', function () { openAdd(); });
    });
    $('#addBtn').addEventListener('click', function () { openAdd(); });

    // 首页体重：点数字直接修改当天记录
    var weightEdit = $('#weightEdit');
    weightEdit.addEventListener('click', function () { openAdd(todayStr()); });
    weightEdit.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openAdd(todayStr());
      }
    });

    $$('[data-close-sheet]').forEach(function (el) {
      el.addEventListener('click', closeSheets);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (!$('#confirmDialog').hidden) closeConfirm();
      else closeSheets();
    });

    $('#confirmOk').addEventListener('click', runConfirm);
    $$('[data-confirm-cancel]').forEach(function (el) {
      el.addEventListener('click', closeConfirm);
    });

    $('#settingsBtn').addEventListener('click', openSettings);
    $('#editProfileBtn').addEventListener('click', openSettings);

    // 换肤
    $('#themeRow').addEventListener('click', function () { openSheet('#themeSheet'); });

    // 偏好设置
    $('#prefsRow').addEventListener('click', function () {
      applyPrefs();
      openSheet('#prefsSheet');
    });
    $('#themeList').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-theme-opt]');
      if (!btn) return;
      applyTheme(btn.dataset.themeOpt, true);
      render();
      toast('已换成' + THEMES[state.theme]);
    });

    // 电脑端引导
    $('#copyUrlBtn').addEventListener('click', function () {
      copyText('https://v5pc.com/qingke/', '链接已复制');
    });

    // 提醒
    $('#remindRow').addEventListener('click', openRemind);
    ['#remindAmTime', '#remindPmTime', '#remindAmOn', '#remindPmOn'].forEach(function (sel) {
      $(sel).addEventListener('change', syncRemindFromForm);
    });
    $('#notifyBtn').addEventListener('click', requestNotify);
    $('#icsBtn').addEventListener('click', downloadIcs);

    // 导出
    $('#exportRow').addEventListener('click', openExport);
    $('#exportSheet').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-export]');
      if (btn) handleExport(btn.dataset.export);
    });

    // 导入
    $('#importRow').addEventListener('click', openImport);
    $('#wRestore').addEventListener('click', function () {
      welcomeRestore = true;
      hideWelcome();
      openImport();
    });
    $('#importText').addEventListener('input', previewImport);
    $('#importFile').addEventListener('change', function () {
      var file = this.files && this.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        $('#importText').value = String(reader.result || '');
        previewImport();
      };
      reader.readAsText(file);
      this.value = '';
    });
    $('#importBtn').addEventListener('click', function () {
      if (!pendingImport) return;
      var res = pendingImport;
      openConfirm({
        title: '导入 ' + res.recs.length + ' 枚印记？',
        text: '新增 ' + res.add + ' 枚' +
          (res.upd ? '，更新 ' + res.upd + ' 枚' : '') +
          (res.skipped ? '\n跳过 ' + res.skipped + ' 条无效数据' : '') +
          '\n同一时段已有记录会被覆盖，其余保持不动。',
        okText: '导入',
        danger: false,
        onConfirm: function () { applyImport(res); }
      });
    });

    // 步进（按当前单位）
    $$('.stepper__btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var input = $('#weightInput');
        var f = weightFactor();
        var cur = parseFloat(input.value);
        if (!isFinite(cur)) cur = (last() ? last().weight : 60) * f;
        var step = Number(btn.dataset.step) * f;
        var next = Math.round((cur + step) * 100) / 100;
        next = Math.max(20 * f, Math.min(300 * f, next));
        input.value = next.toFixed(state.prefs.decimals);
      });
    });

    // 时段切换 / 日期变化：若该时段已有记录则带出
    $('#slotRow').addEventListener('click', function (e) {
      var btn = e.target.closest('.slot-btn');
      if (!btn) return;
      setSlot(btn.dataset.slot);
      syncRecordPrefill();
    });
    $('#dateInput').addEventListener('change', syncRecordPrefill);

    // 保存记录
    $('#recordForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var weight = parseWeight($('#weightInput').value);
      var date = $('#dateInput').value || todayStr();
      var note = $('#noteInput').value.trim();
      var slot = currentSlot();
      var f = weightFactor();

      if (!isFinite(weight) || weight < 20 || weight > 300) {
        toast('请输入 ' + (20 * f) + '–' + (300 * f) + ' ' + unitShort() + ' 之间的体重');
        return;
      }
      if (date > todayStr()) {
        toast('还不能记录未来的体重');
        return;
      }

      var existing = findRec(date, slot);
      var slotName = slotText(slot);

      if (existing) {
        existing.weight = Math.round(weight * 100) / 100;
        existing.note = note;
        toast('已更新 ' + fmtCN(date) + slotName + '的印记');
      } else {
        state.records.push({
          id: 'm-' + date + '-' + slot + '-' + Math.random().toString(36).slice(2, 7),
          date: date,
          slot: slot,
          weight: Math.round(weight * 100) / 100,
          note: note
        });
        toast('已刻下 ' + fmtCN(date) + slotName + '的印记');
      }

      sortRecords();
      save();
      closeSheets();
      state.calMonth = date.slice(0, 7);
      state.calDate = date;
      render();
    });

    // 保存身高与目标
    $('#profileForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var h = parseFloat($('#heightInput').value);
      var t = parseWeight($('#targetInput').value);
      var f = weightFactor();

      if (!isFinite(h) || h < 100 || h > 250) {
        toast('身高请填写 100–250 cm');
        return;
      }
      if (!isFinite(t) || t < 30 || t > 200) {
        toast('目标体重请填写 ' + Math.round(30 * f) + '–' + Math.round(200 * f) + ' ' + unitShort());
        return;
      }

      state.profile = { height: Math.round(h * 10) / 10, target: Math.round(t * 100) / 100 };
      save();
      closeSheets();
      render();
      toast('目标已更新');
    });

    // 单位与小数位（记录弹层与偏好设置里都有）
    $$('.js-unitSeg').forEach(function (seg) {
      seg.addEventListener('click', function (e) {
        var btn = e.target.closest('button[data-unit]');
        if (!btn) return;
        setPrefs(btn.dataset.unit, null);
      });
    });
    $$('.js-decSeg').forEach(function (seg) {
      seg.addEventListener('click', function (e) {
        var btn = e.target.closest('button[data-dec]');
        if (!btn) return;
        setPrefs(null, Number(btn.dataset.dec));
      });
    });
    $('#weekSeg').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-week]');
      if (!btn) return;
      setWeekStart(btn.dataset.week);
    });

    // 趋势范围
    $('#chartRange').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-range]');
      if (!btn) return;
      state.range = btn.dataset.range === 'all' ? 'all' : Number(btn.dataset.range);
      $$('#chartRange button').forEach(function (b) {
        b.classList.toggle('is-active', b === btn);
      });
      renderChart();
    });

    // 目标线开关
    $('#goalToggle').addEventListener('click', function () {
      state.prefs.showGoal = state.prefs.showGoal === false;
      save();
      applyPrefs();
      renderChart();
    });

    // 图表悬停
    var chartBox = $('#chartBox');
    chartBox.addEventListener('pointermove', onChartMove);
    chartBox.addEventListener('pointerleave', hideTip);

    // 日历：点某天即新增或修改那天的记录
    $('#calGrid').addEventListener('click', function (e) {
      var cell = e.target.closest('[data-cal-date]');
      if (!cell) return;
      state.calDate = cell.dataset.calDate;
      renderMarks();
      openAdd(state.calDate);
    });
    $('#calPrev').addEventListener('click', function () { shiftMonth(-1); });
    $('#calNext').addEventListener('click', function () { shiftMonth(1); });

    // 删除印记
    $('#marksGroups').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-del]');
      if (!btn) return;

      var id = btn.dataset.del;
      var rec = null;
      for (var i = 0; i < state.records.length; i++) {
        if (state.records[i].id === id) { rec = state.records[i]; break; }
      }
      if (!rec) return;

      openConfirm({
        title: '删除这枚印记？',
        text: fmtCN(rec.date) + ' · ' + slotOfRec(rec) + ' · ' + fmt(rec.weight) + ' ' + unitShort() +
          (rec.note ? '\n' + rec.note : '') + '\n删除后无法恢复。',
        okText: '删除',
        onConfirm: function () {
          state.records = state.records.filter(function (r) { return r.id !== rec.id; });
          save();
          render();
          toast('已删除这枚印记');
        }
      });
    });

    // 清空数据
    $('#clearRow').addEventListener('click', function () {
      if (!state.records.length && !state.profile) {
        toast('还没有可清空的数据');
        return;
      }
      var count = state.records.length;
      openConfirm({
        title: '清空全部数据？',
        text: '将删除 ' + count + ' 枚印记' +
          (state.profile ? '，以及身高与目标设置' : '') +
          '。此操作无法撤销，建议先导出备份。',
        okText: '确认清空',
        onConfirm: function () {
          state.records = [];
          state.profile = null;
          save();
          render();
          switchTab('today');
          showWelcome();
          toast('数据已清空');
        }
      });
    });

    // 欢迎页
    $('#welcomeForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var h = parseFloat($('#wHeight').value);
      var t = parseWeight($('#wTarget').value);
      var f = weightFactor();

      if (!isFinite(h) || h < 100 || h > 250) {
        toast('身高请填写 100–250 cm');
        return;
      }
      if (!isFinite(t) || t < 30 || t > 200) {
        toast('目标体重请填写 ' + Math.round(30 * f) + '–' + Math.round(200 * f) + ' ' + unitShort());
        return;
      }

      state.profile = { height: Math.round(h * 10) / 10, target: Math.round(t * 100) / 100 };
      save();
      hideWelcome();
      switchTab('today');
      render();
      toast('开始记录第一笔吧');
    });

    $('#wSeed').addEventListener('click', seedDemo);

    // 尺寸变化
    var resizeTimer = null;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        if (state.activeTab === 'trend') renderChart();
      }, 180);
    });
  }

  /* ---------- 启动 ---------- */
  load();
  applyTheme(state.theme, false);
  applyPrefs();
  loadReminders();
  renderRemindMeta();
  bindEvents();
  render();
  switchTab('today');
  setupInstall();
  startReminderLoop();
  registerServiceWorker();

  if (!state.profile && !state.records.length) {
    showWelcome();
  }

  try {
    var params = new URLSearchParams(location.search);
    if (params.get('view') === 'trend') switchTab('trend');
    if (params.get('add') === '1') {
      setTimeout(function () { openAdd(); }, 240);
      history.replaceState(null, '', location.pathname);
    }
  } catch (err) { /* 忽略 */ }
})();
