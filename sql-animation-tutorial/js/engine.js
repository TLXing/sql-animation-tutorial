/* =====================================================================
 * engine.js — 共享 SQL 动画引擎
 * 所有课程共用这一套原语；每节课只提供 steps 数组。
 * 设计要点：
 *  1. 全局只有一条 paused 的 GSAP Timeline；
 *  2. 每个微步骤（扫描 / 气泡出现 / 判定 / 行变色 / 气泡消失）单独打 label；
 *  3. 上一步/下一步通过 tl.tweenTo(label) 回放微步骤动画；
 *  4. DOM 元素只设置 opacity=0，绝不 display:none，保证连线坐标可测。
 * ===================================================================== */
(function (global) {
  'use strict';

  var gsap = global.gsap;
  var Flip = global.Flip;
  if (gsap && Flip) gsap.registerPlugin(Flip);

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var PROJ_TINTS = [
    'rgba(22,163,74,.10)', 'rgba(37,99,235,.10)', 'rgba(168,85,247,.10)', 'rgba(234,88,12,.10)',
    'rgba(8,145,178,.10)', 'rgba(219,39,119,.10)', 'rgba(124,58,237,.10)', 'rgba(13,148,136,.10)'
  ];
  var PROJ_FLASH = [
    'rgba(22,163,74,.22)', 'rgba(37,99,235,.22)', 'rgba(168,85,247,.22)', 'rgba(234,88,12,.22)',
    'rgba(8,145,178,.22)', 'rgba(219,39,119,.22)', 'rgba(124,58,237,.22)', 'rgba(13,148,136,.22)'
  ];
  /* JOIN 连线配色：蓝/琥珀/紫/绿，按连接阶段或基数区分 */
  var JOIN_EDGE = { blue: '#3b82f6', amber: '#f59e0b', purple: '#a855f7', green: '#22c55e', rose: '#e11d48' };
  var JOIN_TINT = {
    blue: 'rgba(59,130,246,.13)', amber: 'rgba(245,158,11,.13)',
    purple: 'rgba(168,85,247,.13)', green: 'rgba(34,197,94,.13)', rose: 'rgba(225,29,72,.13)'
  };
  var HOLD_SHORT = 0.12;

  function hold(tl, sec) {
    if (sec > 0) tl.to({}, { duration: sec });
  }

  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function cellText(v) {
    if (v === null || v === undefined) return '<span class="null-val">NULL</span>';
    return esc(v);
  }

  function displayVal(v) {
    if (v === null || v === undefined) return 'NULL';
    return String(v);
  }

  /* 等值比较（忽略字符串大小写，数字/字符串按文本比较） */
  function sameVal(a, b) {
    if (a === null || a === undefined || b === null || b === undefined) return false;
    return String(a).toLowerCase() === String(b).toLowerCase();
  }

  function chars(str) {
    var s = String(str === null || str === undefined ? '' : str);
    return Array.from ? Array.from(s) : s.split('');
  }

  /* 把 LIKE 模式拆成可逐段演示的匹配片段：
   * lit(字面字符) / any(_ 单个字符) / pct(% 任意长度) / extra(多余字符，导致不匹配) */
  function likePlan(pattern, value) {
    var p = String(pattern === null || pattern === undefined ? '' : pattern);
    var vc = chars(value);
    var n = vc.length;
    var items = [];

    function lit(ch, idx) {
      var cv = idx >= 0 && idx < n ? vc[idx] : undefined;
      items.push({ kind: 'lit', p: ch, v: cv, ok: cv !== undefined && sameVal(ch, cv) });
    }
    function any(idx) {
      var cv = idx >= 0 && idx < n ? vc[idx] : undefined;
      items.push({ kind: 'any', p: '_', v: cv, ok: cv !== undefined });
    }
    function pct(from, to) {
      var covered = vc.slice(Math.max(0, from), Math.max(0, Math.min(n, to))).join('');
      items.push({ kind: 'pct', p: '%', v: covered, ok: true });
    }
    function extra(from) {
      items.push({ kind: 'extra', p: '', v: vc.slice(from).join(''), ok: false });
    }
    function walk(body, start) {
      for (var i = 0; i < body.length; i++) {
        if (body.charAt(i) === '_') any(start + i);
        else lit(body.charAt(i), start + i);
      }
    }
    function matchAt(str, start) {
      for (var i = 0; i < str.length; i++) {
        var ch = str.charAt(i);
        if (start + i >= n) return false;
        if (ch !== '_' && !sameVal(ch, vc[start + i])) return false;
      }
      return true;
    }
    function findEnd(str, from) {
      for (var s = from; s + str.length <= n; s++) {
        if (matchAt(str, s)) return s;
      }
      return -1;
    }

    var pctCount = p.split('%').length - 1;

    if (pctCount === 0) {
      walk(p, 0);
      if (n > p.length) extra(p.length);
      return items;
    }

    if (pctCount === 1) {
      var cut = p.indexOf('%');
      var head = p.slice(0, cut);
      var tail = p.slice(cut + 1);
      if (!head && !tail) {
        pct(0, n);
      } else if (head && !tail) {
        walk(head, 0);
        pct(head.length, n);
      } else if (!head && tail) {
        var ts = Math.max(0, n - tail.length);
        pct(0, ts);
        walk(tail, ts);
      } else {
        // 中间有 %：先比对前缀，再在剩余部分里寻找后缀
        walk(head, 0);
        var at = findEnd(tail, head.length);
        if (at < 0) at = Math.max(head.length, n - tail.length);
        pct(head.length, at);
        walk(tail, at);
      }
      return items;
    }

    // 首尾都是 % 且中间没有 %：按“包含子串”演示
    if (p.charAt(0) === '%' && p.charAt(p.length - 1) === '%' && p.slice(1, -1).indexOf('%') < 0) {
      var body = p.slice(1, -1);
      var pos = findEnd(body, 0);
      var start = pos < 0 ? 0 : pos;
      pct(0, start);
      walk(body, start);
      pct(start + body.length, n);
      return items;
    }

    // 其它复杂模式：逐字符演示，% 用占位片段表示
    var cursor = 0;
    for (var i = 0; i < p.length; i++) {
      var ch = p.charAt(i);
      if (ch === '%') {
        var chunk = '';
        if (i < p.length - 1) {
          var next = p.charAt(i + 1);
          var found = next === '_' ? cursor : findEnd(next, cursor);
          if (found > cursor) { chunk = vc.slice(cursor, found).join(''); cursor = found; }
        } else {
          chunk = vc.slice(cursor).join('');
          cursor = n;
        }
        items.push({ kind: 'pct', p: '%', v: chunk, ok: true });
      } else if (ch === '_') {
        any(cursor); cursor++;
      } else {
        lit(ch, cursor); cursor++;
      }
    }
    if (cursor < n) extra(cursor);
    return items;
  }

  /* ------------------------------------------------------------------ */
  function Engine(opts) {
    this.stage = opts.stage;
    this.badgeEl = opts.badgeEl;
    this.onUpdate = opts.onUpdate || function () {};
    this.onLabel = opts.onLabel || function () {};
    this.tl = null;
    this.labels = [];
    this.bubbles = {};
    this.condBubbles = {};
    this.processed = new Set();
    this.speed = 1;
    this.playing = false;
    this._syncing = false;
    this._lastLabelIndex = -1;
    this._buildUpdateHook();
  }

  Engine.esc = esc;

  Engine.prototype._buildUpdateHook = function () {
    var self = this;
    this._onUpdate = function () {
      if (self._syncing || !self.tl) return;
      var p = self.tl.progress();
      self.onUpdate(p, self.tl.paused());
      var idx = self.labelIndexAt(self.tl.time());
      if (idx !== self._lastLabelIndex) {
        self._lastLabelIndex = idx;
        var name = self.labels[idx];
        self.onLabel(idx, name, self.stepDesc(name));
      }
    };
  };

  Engine.prototype.stepDesc = function (name) {
    if (!name) return '';
    var n = name.replace(/^s\d+_/, '');
    if (/^rename\d+$/.test(n)) return '列名改为别名';
    if (n === 'order_col') return '高亮排序依据列';
    if (n === 'lift') return '待排序行抬起';
    if (n === 'reorder') return '按新顺序滑动重排';
    if (n === 'settle') return '排序落定并清除高亮';
    if (n === 'cond_expr') return '高亮条件字段';
    if (n === 'cond_verdict') return '显示该条件结果';
    if (n === 'cond_clear') return '清除条件气泡';
    if (n === 'in_expr') return '列出 IN 集合元素';
    if (n === 'in_test') return '与集合元素逐个比较';
    if (n === 'in_verdict') return '显示 IN 结论';
    if (n === 'in_clear') return '清除 IN 气泡';
    if (n === 'like_expr') return '拆解 LIKE 模式';
    if (n === 'like_match') return '逐段匹配模式';
    if (n === 'like_verdict') return '显示 LIKE 结论';
    if (n === 'like_clear') return '清除 LIKE 气泡';
    if (n === 'board') return '打开去重登记册';
    if (n === 'dkey') return '计算整行键';
    if (n === 'djudge') return '与登记册比较判重';
    if (n === 'dhide') return '清除去重气泡';
    if (n === 'agg_open') return '展开聚合计算台，高亮参与计算的数据';
    if (n === 'agg_row') return '读取一行，更新聚合中间结果';
    if (n === 'agg_done') return '得出聚合值并写入结果格';
    if (n === 'having_expr') return '读取该组聚合值，显示 HAVING 条件';
    if (n === 'having_item') return '将聚合结果与 HAVING 条件比较';
    if (n === 'having_verdict') return '显示该组 HAVING 判定（保留 / 淘汰）';
    if (n === 'having_clear') return '清除 HAVING 气泡，检查下一组';
    if (n === 'key') return '高亮连接两端字段';
    if (n === 'cond') return '显示 ON 条件与字段值比较';
    if (n === 'match') return '绘制匹配连线并判定 ✓/✗';
    var map = {
      enter: '表入场', phase: '切换执行阶段', scan: '扫描行', expr: '显示比较表达式', verdict: '显示判断结果',
      hide: '气泡消失', keep: '保留该行', drop: '淘汰该行', line: '投影连线生长',
      cell: '结果格写入', cols: '列高亮', rename: '列名改为别名', match: '匹配连线', group: '分组折叠', result: '结果行出现',
      badge: '聚合值徽章', reorder: '排序重排', cut: 'LIMIT 截断', op: '集合运算'
    };
    return map[n] || n;
  };

  /* ---------- 渲染舞台 DOM ---------- */
  Engine.prototype.tableHTML = function (t, idx, kind) {
    var isResult = kind === 'result';
    var rows = t.rows || [];
    var cols = t.columns || [];
    var head = cols.map(function (c, i) { return '<th data-c="' + i + '">' + esc(c) + '</th>'; }).join('');
    var body = rows.map(function (row, r) {
      var attrs = isResult ? 'data-res="' + r + '"' : 'data-t="' + idx + '" data-r="' + r + '"';
      var tds = cols.map(function (_, c) {
        var cellAttr = isResult ? 'data-rc="' + c + '"' : 'data-c="' + c + '"';
        return '<td ' + cellAttr + '>' + cellText(row[c]) + '</td>';
      }).join('');
      return '<tr ' + attrs + '>' + tds + '</tr>';
    }).join('');
    if (!rows.length) body = '<tr><td class="result-empty">（空结果）</td></tr>';
    return '<div class="table-panel ' + (isResult ? 'result-panel' : '') + '"' +
      (isResult ? '' : ' data-t="' + idx + '"') + '>' +
      '<div class="table-title"><span>' + esc(t.name || (isResult ? '查询结果' : '表')) + '</span>' +
      '<span class="tag">' + rows.length + ' 行 × ' + cols.length + ' 列</span></div>' +
      '<table class="data"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>';
  };

  Engine.prototype.render = function (lesson) {
    this.lesson = lesson;
    var sourceHTML = (lesson.tables || []).map(function (t, i) {
      return this.tableHTML(t, i, 'source');
    }, this).join('');
    this.stage.innerHTML =
      '<div class="tables-row">' +
        '<div class="source-col">' + sourceHTML + '</div>' +
        '<div class="subquery-col"></div>' +
        '<div class="flow-gap"><div class="flow-arrow">→</div></div>' +
        '<div class="result-col">' + this.tableHTML(lesson.result || { name: '结果', columns: [], rows: [] }, -1, 'result') + '</div>' +
      '</div>' +
      '<svg class="overlay-svg"></svg>' +
      '<div class="bubble-layer" style="position:absolute;inset:0;pointer-events:none"></div>' +
      '<div class="box-layer" style="position:absolute;inset:0;pointer-events:none"></div>' +
      '<div class="badge-layer" style="position:absolute;inset:0;pointer-events:none"></div>';

    this._syncSvg();
    this.bubbles = {};
    this.condBubbles = {};
    this.processed = new Set();
    this.projPaths = [];
    this.projEnds = [];
    this.joinPaths = [];
    this.joinBubbles = [];
    this.joinCells = [];
    this.distinctBoard = null;
    this._dbEmpty = null;
    this._lastLabelIndex = -1;
    this.aggViews = {};
    this.aggBench = null;
    this.aggIdle = null;
    this._groupSeq = 0;
    this.groupRegistry = [];
    this.havingBubbles = {};
  };

  /* 让 SVG 坐标系与舞台实际像素 1:1（布局变化后需要重新同步，否则连线会整体偏移） */
  Engine.prototype._syncSvg = function () {
    var svg = this.layer('svg');
    if (!svg) return;
    var r = svg.getBoundingClientRect();
    var w = r.width || svg.clientWidth || this.stage.clientWidth;
    var h = r.height || svg.clientHeight || this.stage.clientHeight;
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    svg.setAttribute('preserveAspectRatio', 'none');
  };

  Engine.prototype.layer = function (name) {
    if (name === 'svg') return this.stage.querySelector('.overlay-svg');
    if (name === 'bubbles') return this.stage.querySelector('.bubble-layer');
    if (name === 'boxes') return this.stage.querySelector('.box-layer');
    if (name === 'badges') return this.stage.querySelector('.badge-layer');
    if (name === 'subquery') return this.stage.querySelector('.subquery-col');
    if (name === 'source') return this.stage.querySelector('.source-col');
    if (name === 'result') return this.stage.querySelector('.result-col');
    return this.stage;
  };

  Engine.prototype.srcRows = function (t) {
    if (t === undefined || t === null) return Array.prototype.slice.call(this.stage.querySelectorAll('.source-col tr[data-r]'));
    return Array.prototype.slice.call(this.stage.querySelectorAll('.source-col tr[data-t="' + t + '"]'));
  };
  Engine.prototype.srcRow = function (t, r) {
    return this.stage.querySelector('.source-col tr[data-t="' + (t || 0) + '"][data-r="' + r + '"]');
  };
  Engine.prototype.srcCell = function (t, r, c) {
    return this.stage.querySelector('.source-col tr[data-t="' + (t || 0) + '"][data-r="' + r + '"] td[data-c="' + c + '"]');
  };
  Engine.prototype.resRows = function () {
    return Array.prototype.slice.call(this.stage.querySelectorAll('.result-col tr[data-res]'));
  };
  Engine.prototype.resRow = function (r) {
    return this.stage.querySelector('.result-col tr[data-res="' + r + '"]');
  };
  Engine.prototype.resCell = function (r, c) {
    return this.stage.querySelector('.result-col tr[data-res="' + r + '"] td[data-rc="' + c + '"]');
  };
  Engine.prototype.resHeader = function (c) {
    return this.stage.querySelector('.result-col th[data-c="' + c + '"]');
  };
  Engine.prototype.srcHeader = function (t, c) {
    return this.stage.querySelector('.source-col .table-panel[data-t="' + (t || 0) + '"] th[data-c="' + c + '"]');
  };

  Engine.prototype.rectOf = function (el) {
    if (!el) return { x: 0, y: 0, w: 0, h: 0, right: 0, bottom: 0, cx: 0, cy: 0 };
    var o = this.layer('svg').getBoundingClientRect();
    var r = el.getBoundingClientRect();
    return {
      x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height,
      right: r.right - o.left, bottom: r.bottom - o.top,
      cx: r.left - o.left + r.width / 2, cy: r.top - o.top + r.height / 2
    };
  };

  Engine.prototype.label = function (tl, name) {
    tl.addLabel(name);
    return name;
  };

  Engine.prototype.setBadge = function (text) {
    if (this.badgeEl) this.badgeEl.textContent = text;
  };

  Engine.prototype.highlightToken = function (token) {
    var tokens = document.querySelectorAll('.tok-mark');
    for (var i = 0; i < tokens.length; i++) {
      var hit = token && tokens[i].parentNode && tokens[i].parentNode.dataset.kw === token;
      gsap.to(tokens[i], { opacity: hit ? 1 : 0, duration: 0.18 });
    }
    var kws = document.querySelectorAll('.tok-kw');
    for (var j = 0; j < kws.length; j++) {
      kws[j].classList.toggle('tok-hl', !!token && kws[j].dataset.kw === token);
    }
  };

  /* ---------- 构建整条 Timeline ---------- */
  Engine.prototype.build = function (steps) {
    var self = this;
    var tl = gsap.timeline({
      paused: true,
      onUpdate: this._onUpdate,
      onComplete: function () {
        self.playing = false;
        self._onUpdate();
      }
    });
    this.tl = tl;
    this.labels = [];

    /* 预扫描聚合步骤：先搭好计算台，并记下需要“算完才显示”的结果格 */
    var aggOpens = [], aggDones = [];
    steps.forEach(function (s) {
      if (s.type === 'aggOpen') aggOpens.push(s);
      if (s.type === 'aggDone') aggDones.push(s);
    });
    if (aggOpens.length) this._buildAggBench(aggOpens);
    var aggCells = [];
    aggDones.forEach(function (s) {
      var c = self.resCell(s.resultRow, s.resultCol);
      if (c && aggCells.indexOf(c) < 0) aggCells.push(c);
    });

    /* 初始状态：全部元素存在但透明，坐标可测。
       关键：跑步骤建坐标时行必须停在最终落位（y:0）。若带着初始位移（源表 +16 / 结果表 +8）测量，
       分组框、气泡、投影线都会整体偏下。流程：清零位移 → 建步骤 → 恢复初始隐藏态 → 补 t=0 起始值
       （纯零时长 set 在时间轴停在 0 时不会被渲染，所以用 0.01s 的 to 固定）。 */
    var src = this.srcRows();
    var res = this.resRows();
    var srcInit = { opacity: 0, y: 16, x: 0, backgroundColor: 'rgba(0,0,0,0)', boxShadow: '0 0 0 rgba(0,0,0,0)' };
    var resInit = { opacity: 0, y: 8, backgroundColor: '#ffffff', boxShadow: '0 0 0 rgba(0,0,0,0)' };
    if (src.length) gsap.set(src, { y: 0 });
    if (res.length) gsap.set(res, { y: 0 });
    if (aggCells.length) gsap.set(aggCells, { opacity: 0 });

    steps.forEach(function (step, i) {
      var fn = self.primitives[step.type];
      if (!fn) {
        console.warn('[SQL动画] 未知步骤类型：' + step.type);
        return;
      }
      var names = fn.call(self, tl, step, 's' + i) || [];
      names.forEach(function (n) { self.labels.push(n); });
    });

    if (src.length) {
      gsap.set(src, srcInit);
      tl.to(src, Object.assign({ duration: 0.01, ease: 'none' }, srcInit), 0);
    }
    if (res.length) {
      gsap.set(res, resInit);
      tl.to(res, Object.assign({ duration: 0.01, ease: 'none' }, resInit), 0);
    }
    if (aggCells.length) {
      tl.to(aggCells, { opacity: 0, duration: 0.01, ease: 'none' }, 0);
    }

    tl.addLabel('__end');
    this.labels.push('__end');
    this._syncSvg();
    tl.pause(0);
    this.onUpdate(0, true);
    this.onLabel(0, this.labels[0], this.stepDesc(this.labels[0]));
  };

  Engine.prototype.labelIndexAt = function (time) {
    var best = 0;
    for (var i = 0; i < this.labels.length; i++) {
      var t = this.tl.labels[this.labels[i]];
      if (t !== undefined && t <= time + 0.0001) best = i;
    }
    return best;
  };

  /* ---------- 回放控制 ---------- */
  Engine.prototype.play = function () {
    if (!this.tl) return;
    if (this.tl.progress() >= 1) this.tl.pause(0);
    this.playing = true;
    this.tl.timeScale(this.speed).play();
    this.onUpdate(this.tl.progress(), false);
  };
  Engine.prototype.pause = function () {
    if (!this.tl) return;
    this.playing = false;
    this.tl.pause();
    this.onUpdate(this.tl.progress(), true);
  };
  Engine.prototype.toggle = function () {
    if (this.playing) this.pause(); else this.play();
  };
  Engine.prototype.restart = function () {
    if (!this.tl) return;
    this.playing = false;
    this.tl.pause(0);
    this._lastLabelIndex = -1;
    this.highlightToken(null);
    this.setBadge('准备就绪');
    this.onUpdate(0, true);
    this.onLabel(0, this.labels[0], this.stepDesc(this.labels[0]));
  };
  Engine.prototype.end = function () {
    if (!this.tl) return;
    this.playing = false;
    this.tl.pause(this.tl.duration());
    this._onUpdate();
  };
  Engine.prototype.prev = function () {
    this._stepTo(-1);
  };
  Engine.prototype.next = function () {
    this._stepTo(1);
  };
  Engine.prototype._stepTo = function (dir) {
    if (!this.tl || this.labels.length < 2) return;
    var idx = this.labelIndexAt(this.tl.time());
    var target = Math.max(0, Math.min(this.labels.length - 1, idx + dir));
    var name = this.labels[target];
    if (name === '__end') target = this.labels.length - 2 < 0 ? 0 : this.labels.length - 2;
    name = this.labels[target];
    this.playing = false;
    var self = this;
    this._syncing = true;
    var tween = this.tl.tweenTo(name, {
      ease: 'none',
      duration: Math.max(0.12, Math.abs(this.tl.labels[name] - this.tl.time()) * 0.6 / this.speed),
      onComplete: function () {
        self._syncing = false;
        self._lastLabelIndex = target;
        self.onLabel(target, name, self.stepDesc(name));
        self.onUpdate(self.tl.progress(), true);
      }
    });
    tween.timeScale(this.speed);
  };
  Engine.prototype.seekProgress = function (p) {
    if (!this.tl) return;
    this.playing = false;
    this.tl.pause();
    this.tl.progress(p);
    this._onUpdate();
  };
  Engine.prototype.setSpeed = function (s) {
    this.speed = s;
    if (this.tl) this.tl.timeScale(s);
  };
  Engine.prototype.destroy = function () {
    if (this.tl) { this.tl.pause(0); this.tl.kill(); }
    this.tl = null;
    this.playing = false;
  };

  /* ---------- 通用小工具 ---------- */
  Engine.prototype._line = function (fromEl, toEl, color, offsetA, offsetB, lane) {
    var a = this.rectOf(fromEl), b = this.rectOf(toEl);
    var x1 = offsetA === 'left' ? a.x : a.right;
    var x2 = offsetB === 'right' ? b.right : b.x;
    var dx = Math.max(38, Math.abs(x2 - x1) * 0.5);
    var lift = lane || 0;
    var path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M ' + x1 + ' ' + a.cy +
      ' C ' + (x1 + dx) + ' ' + (a.cy + lift) + ', ' + (x2 - dx) + ' ' + (b.cy + lift) + ', ' + x2 + ' ' + b.cy);
    path.setAttribute('class', 'flow-line ' + (color || 'blue'));
    this.layer('svg').appendChild(path);
    var len = path.getTotalLength();
    path.style.strokeDasharray = len;
    path.style.strokeDashoffset = len;
    return path;
  };

  /* 投影连线：从源单元格右边缘出发，沿行边框走到表外，在空隙中过渡，再沿结果行边框接入目标单元格 */
  Engine.prototype._gapLine = function (fromEl, toEl, color, lane) {
    var a = this.rectOf(fromEl), b = this.rectOf(toEl);
    var srcPanel = fromEl.closest('.table-panel'), resPanel = toEl.closest('.table-panel');
    var pa = this.rectOf(srcPanel), pb = this.rectOf(resPanel);
    var lift = lane || 0;
    var sy = a.bottom - 1, ey = b.bottom - 1;
    var gx1 = pa.right + 2, gx2 = pb.x - 2;
    var jog = Math.min(10, Math.max(4, (gx2 - gx1) * 0.08));
    var y1 = sy + lift, y2 = ey + lift;
    var dx = Math.max(18, (gx2 - gx1) * 0.42);
    var d = 'M ' + a.right + ' ' + a.cy +
      ' L ' + a.right + ' ' + sy +
      ' L ' + gx1 + ' ' + sy +
      ' L ' + (gx1 + jog) + ' ' + y1 +
      ' C ' + (gx1 + jog + dx) + ' ' + y1 + ', ' + (gx2 - jog - dx) + ' ' + y2 + ', ' + (gx2 - jog) + ' ' + y2 +
      ' L ' + gx2 + ' ' + ey +
      ' L ' + b.x + ' ' + ey +
      ' L ' + b.x + ' ' + b.cy;
    var path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', 'flow-line ' + (color || 'blue'));
    this.layer('svg').appendChild(path);
    var len = path.getTotalLength();
    path.style.strokeDasharray = len;
    path.style.strokeDashoffset = len;
    return path;
  };

  /* JOIN 专用连线：从源单元格出发，沿两表右侧的公共通道竖直行进，再从通道折回目标单元格。
   * 线始终走表格外侧，不穿过表格数据；lane 让多次匹配的线在通道里前后错开，避免叠成线团。 */
  Engine.prototype._joinLine = function (fromEl, toEl, color, lane) {
    var a = this.rectOf(fromEl), b = this.rectOf(toEl);
    var pa = this.rectOf(fromEl.closest('.table-panel')), pb = this.rectOf(toEl.closest('.table-panel'));
    /* 公共通道：取两张表右边缘的较大值再右移，落进 tables-row 的空隙里 */
    var chX = Math.max(pa.right, pb.right) + 24 + (lane || 0) * 9;
    var x1 = a.right, y1 = a.cy;
    var x2 = b.right, y2 = b.cy;
    var r = 7;
    var dir = y2 >= y1 ? 1 : -1;
    var lead = 12;                       /* 出表后的水平short段 */
    var top = Math.min(y1, y2) - 6;
    var bot = Math.max(y1, y2) + 6;
    var path = document.createElementNS(SVG_NS, 'path');
    /* 起点单元格右缘 → 水平出表 → 竖向通道 → 折回目标单元格右缘 */
    var d = 'M ' + x1 + ' ' + y1 +
      ' L ' + (chX - r) + ' ' + y1 +
      ' Q ' + chX + ' ' + y1 + ', ' + chX + ' ' + (y1 + dir * r) +
      ' L ' + chX + ' ' + (y2 - dir * r) +
      ' Q ' + chX + ' ' + y2 + ', ' + (chX - r) + ' ' + y2 +
      ' L ' + x2 + ' ' + y2;
    path.setAttribute('d', d);
    path.setAttribute('class', 'flow-line join-line ' + (color || 'blue'));
    path.dataset.joinLane = lane || 0;
    this.layer('svg').appendChild(path);
    var len = path.getTotalLength();
    path.style.strokeDasharray = len;
    path.style.strokeDashoffset = len;
    gsap.set(path, { opacity: 0 });

    /* 两端圆点：精确锚定“哪个字段的哪个值”，强化字段到字段的对应 */
    var d1 = document.createElementNS(SVG_NS, 'circle');
    d1.setAttribute('cx', a.right); d1.setAttribute('cy', y1); d1.setAttribute('r', 3.2);
    d1.setAttribute('class', 'join-dot ' + (color || 'blue'));
    var d2 = document.createElementNS(SVG_NS, 'circle');
    d2.setAttribute('cx', x2); d2.setAttribute('cy', y2); d2.setAttribute('r', 3.2);
    d2.setAttribute('class', 'join-dot ' + (color || 'blue'));
    this.layer('svg').appendChild(d1); this.layer('svg').appendChild(d2);
    gsap.set([d1, d2], { opacity: 0 });
    path._joinDots = [d1, d2];
    return path;
  };

  /* JOIN 匹配气泡：顶部写条件（ON e.dept_id = d.id），下面把两端字段的值并排比较，并给出 ✓/✗。
   * 气泡锚定在公共通道顶端，多行匹配时按 lane 竖直错开。 */
  Engine.prototype._joinBubble = function (fromEl, toEl, opt) {
    opt = opt || {};
    var a = this.rectOf(fromEl), b = this.rectOf(toEl);
    var pa = this.rectOf(fromEl.closest('.table-panel')), pb = this.rectOf(toEl.closest('.table-panel'));
    var maxRight = Math.max(pa.right, pb.right);
    var d = document.createElement('div');
    d.className = 'join-bubble ' + (opt.color || 'blue') + (opt.match === false ? ' miss' : '');
    var verdict = opt.match === false ? '✗ 不匹配' : '✓ 匹配';
    d.innerHTML =
      '<div class="jb-top"><span class="jb-cond">' + esc(opt.cond || '') + '</span>' +
        (opt.cardinality ? '<span class="jb-card">' + esc(opt.cardinality) + '</span>' : '') + '</div>' +
      '<div class="jb-cmp">' +
        '<span class="jb-side"><i>' + esc(opt.leftField || '') + '</i><b>' + esc(opt.leftVal === undefined ? '' : opt.leftVal) + '</b></span>' +
        '<span class="jb-eq">' + (opt.op || '=') + '</span>' +
        '<span class="jb-side"><i>' + esc(opt.rightField || '') + '</i><b>' + esc(opt.rightVal === undefined ? '' : opt.rightVal) + '</b></span>' +
        '<span class="jb-verdict">' + verdict + '</span>' +
      '</div>';
    this.layer('bubbles').appendChild(d);
    var bw = d.offsetWidth || 210;
    var resPanel = this.stage.querySelector('.result-col .table-panel');
    var rp = resPanel ? this.rectOf(resPanel) : { x: 99999 };
    var x = maxRight + 20;
    /* 通道到结果表之间放不下时，把气泡收到两表右边缘外侧一点 */
    if (x + bw > rp.x - 6) x = Math.max(maxRight - bw - 8, 4);
    var y = Math.min(a.cy, b.cy) - 30 - (opt.lane || 0) * 2;
    d.style.left = Math.round(x) + 'px';
    d.style.top = Math.round(y) + 'px';
    gsap.set(d, { opacity: 0, y: 6, scale: 0.96 });
    return d;
  };

  Engine.prototype._box = function (rows, cls, text) {
    var boxes = this.layer('boxes');
    var r1 = this.rectOf(rows[0]), r2 = this.rectOf(rows[rows.length - 1]);
    var panelEl = rows[0] ? rows[0].closest('.table-panel') : null;
    var parent = panelEl ? panelEl.getBoundingClientRect() : null;
    var o = this.layer('svg').getBoundingClientRect();
    var box = document.createElement('div');
    box.className = cls;
    /* 纵向贴着首尾数据行（上下各内收 2px，相邻分组的框之间留缝不重叠）；横向贴合整张表（左右各外扩 7px） */
    box.style.left = (parent ? parent.left - o.left - 7 : r1.x - 7) + 'px';
    box.style.top = (r1.y + 2) + 'px';
    box.style.width = (parent ? parent.right - parent.left + 14 : r1.w + 14) + 'px';
    box.style.height = (r2.bottom - r1.y - 4) + 'px';
    if (text) {
      var lab = document.createElement('span');
      lab.className = 'box-label';
      lab.textContent = text;
      box.appendChild(lab);
    }
    boxes.appendChild(box);
    gsap.set(box, { opacity: 0 });
    return box;
  };

  /* 为不连续的行生成多个分组框（每个连续段一个框） */
  Engine.prototype._boxes = function (rows, cls, text) {
    var runs = [], cur = [];
    rows.forEach(function (row) {
      var ri = Number(row.dataset.r);
      if (cur.length && ri !== cur[cur.length - 1] + 1) { runs.push(cur); cur = []; }
      cur.push(row);
    });
    if (cur.length) runs.push(cur);
    return runs.map(function (run, i) {
      return this._box(run, cls, i === 0 ? text : '');
    }, this);
  };

  Engine.prototype._badge = function (anchorEl, text) {
    var b = document.createElement('div');
    b.className = 'agg-badge';
    b.textContent = text;
    this.layer('badges').appendChild(b);
    var r = this.rectOf(anchorEl);
    b.style.left = (r.x + r.w + 12) + 'px';
    b.style.top = r.cy + 'px';
    gsap.set(b, { yPercent: -50, opacity: 0, scale: 0.6 });
    return b;
  };

  /* ---------- 聚合计算台 ----------
   * 在源表下方预先搭好所有聚合视图（叠在同一网格单元里），时间轴只切换透明度，
   * 这样前进/后退/拖动进度条时文本与状态都能精确还原。 */
  Engine.prototype._buildAggBench = function (opens) {
    var self = this;
    var bench = document.createElement('div');
    bench.className = 'agg-bench';
    bench.innerHTML =
      '<div class="ab-head">' +
        '<span class="ab-title"><span class="ab-sigma">∑</span>聚合计算台</span>' +
        '<span class="ab-sub">逐行处理源表数据，算完后把结果填入右侧结果格</span>' +
      '</div>' +
      '<div class="ab-views">' +
        '<div class="ab-idle">播放到聚合阶段时，这里会逐行展示每个聚合函数的计算过程</div>' +
      '</div>';
    var views = bench.querySelector('.ab-views');
    this.aggViews = {};
    this.aggIdle = bench.querySelector('.ab-idle');

    opens.forEach(function (s) {
      var v = document.createElement('div');
      v.className = 'ab-view';
      var chips = (s.vals || []).map(function (val, k) {
        var rowName = (s.rowLabels || [])[k];
        var chipVal = (s.chipLabels || [])[k];
        if (chipVal === undefined) chipVal = (val === null || val === undefined) ? 'NULL' : val;
        return '<span class="ab-chip" data-k="' + k + '">' +
          '<i>' + esc(rowName === undefined ? ('#' + (k + 1)) : rowName) + '</i>' +
          '<b>' + esc(chipVal) + '</b></span>';
      }).join('');

      var runs = '<div class="ab-runrow" data-k="init">' +
        '<span class="ab-runlabel">' + esc(s.initLabel || '') + '</span>' +
        '<span class="ab-runval">' + esc(s.initRun === undefined ? '' : s.initRun) + '</span>' +
        '<span class="ab-runnote">' + esc(s.initNote || '') + '</span></div>';
      (s.runNotes || []).forEach(function (n, k) {
        runs += '<div class="ab-runrow" data-k="' + k + '">' +
          '<span class="ab-runlabel">' + esc(n.label || '') + '</span>' +
          '<span class="ab-runval">' + esc(n.runText === undefined ? '' : n.runText) + '</span>' +
          '<span class="ab-runnote">' + esc(n.note || '') + '</span></div>';
      });

      v.innerHTML =
        '<div class="ab-top">' +
          '<span class="ab-fn">' + esc(s.expr || '') + '</span>' +
          '<span class="ab-idx">第 ' + esc(s.seq || 1) + ' / ' + esc(s.total || 1) + ' 个聚合</span>' +
          (s.groupLabel ? '<span class="ab-group">分组 ' + esc(s.groupLabel) + '</span>' : '') +
          '<span class="ab-hint">' + esc(s.hint || '') + '</span>' +
        '</div>' +
        '<div class="ab-ledger">' + chips + '</div>' +
        '<div class="ab-runs">' + runs + '</div>' +
        '<div class="ab-final">' +
          '<span class="ab-value">' + esc(s.resultText || '') + '</span>' +
          '<span class="ab-formula">' + esc(s.formula || '') + '</span>' +
        '</div>';

      views.appendChild(v);

      var chipEls = Array.prototype.slice.call(v.querySelectorAll('.ab-chip'));
      var runEls = Array.prototype.slice.call(v.querySelectorAll('.ab-runrow'));
      var finalEl = v.querySelector('.ab-final');
      gsap.set(v, { opacity: 0, y: 8 });
      gsap.set(chipEls, { opacity: 0, y: 6, scale: 0.92 });
      gsap.set(runEls, { opacity: 0, y: 5 });
      gsap.set(finalEl, { opacity: 0, y: 6 });

      self.aggViews[s.key] = {
        view: v, chips: chipEls, runs: runEls, final: finalEl,
        valueEl: v.querySelector('.ab-value'), spec: s
      };
    });

    gsap.set(bench, { opacity: 1, y: 0 });
    this.layer('source').appendChild(bench);
    this.aggBench = bench;
    this._aggPrev = null;
    this._aggHot = null;
    this._aggIdleGone = false;
  };

  /* 某次聚合参与计算的所有源单元格（行 × 聚合列） */
  Engine.prototype._aggCells = function (s) {
    var t = s.t || 0;
    if (s.col === null || s.col === undefined) return [];
    return (s.rows || []).map(function (r) { return this.srcCell(t, r, s.col); }, this).filter(Boolean);
  };

  /* 整体表达式气泡：在每个原子条件后内联标出 ✓ / ✗，保留 AND/OR 与括号结构 */
  Engine.prototype._exprHTML = function (expr, parts) {
    var text = String(expr === undefined || expr === null ? '' : expr);
    if (!parts || !parts.length) return '<span class="bubble-expr">' + esc(text) + '</span>';
    var matches = [], cursor = 0, missing = 0;
    parts.forEach(function (p) {
      var t = String(p.text || '');
      if (!t) { missing++; return; }
      var idx = text.indexOf(t, cursor);
      if (idx < 0) idx = text.indexOf(t);
      var pass = p.pass === true || p.pass === '✓' || p.result === true || p.result === '✓';
      if (idx < 0) { missing++; matches.push({ start: idx, end: idx, pass: pass, text: t, ok: false }); return; }
      matches.push({ start: idx, end: idx + t.length, pass: pass, text: t, ok: true });
      cursor = idx + t.length;
    });
    var valid = matches.filter(function (m) { return m.ok; });
    if (!valid.length || missing > 0) return '<span class="bubble-expr">' + esc(text) + '</span>';
    valid.sort(function (a, b) { return a.start - b.start; });
    var html = '', pos = 0;
    valid.forEach(function (m) {
      if (m.start < pos) return;
      html += esc(text.slice(pos, m.start));
      html += '<span class="cond-part ' + (m.pass ? 'pass' : 'fail') + '">' + esc(m.text) +
        '<span class="cond-mark">' + (m.pass ? '✓' : '✗') + '</span></span>';
      pos = m.end;
    });
    html += esc(text.slice(pos));
    return '<span class="bubble-expr">' + html + '</span>';
  };

  /* ---------- 动画原语 ---------- */
  Engine.prototype.primitives = {

    /* 1. 表行依次滑入淡入 */
    tableEnter: function (tl, s, base) {
      var rows = s.table === undefined || s.table === null ? this.srcRows() : this.srcRows(s.table);
      if (!rows.length) return [];
      tl.to(rows, { opacity: 1, y: 0, duration: 0.32, stagger: 0.055, ease: 'power2.out' });
      hold(tl, 0.12);
      return [this.label(tl, base + '_enter')];
    },

    /* 2. 当前行变黄 */
    rowScan: function (tl, s, base) {
      var t = s.t || 0;
      var rows = this.srcRows(t);
      var unprocessed = rows.filter(function (el) {
        return !this.processed.has(t + '-' + el.dataset.r);
      }, this);
      if (unprocessed.length) {
        tl.to(unprocessed, { backgroundColor: 'rgba(0,0,0,0)', boxShadow: '0 0 0 rgba(0,0,0,0)', duration: 0.1 });
      }
      var row = this.srcRow(t, s.r);
      if (row) tl.to(row, { backgroundColor: '#fef3c7', boxShadow: 'inset 3px 0 0 #f59e0b', duration: 0.18 });
      hold(tl, HOLD_SHORT);
      return [this.label(tl, base + '_scan')];
    },

    /* 3. 比较气泡：表达式 → ✓/✗ */
    compareBubble: function (tl, s, base) {
      var cell = this.srcCell(s.t || 0, s.r, s.c === undefined ? 0 : s.c);
      var bubble = document.createElement('div');
      bubble.className = 'compare-bubble';
      var pass = s.result === '✓' || s.result === true;
      bubble.innerHTML = this._exprHTML(s.expr, s.parts) +
        '<span class="bubble-verdict ' + (pass ? 'pass' : 'fail') + '">' + (pass ? '✓' : '✗') + '</span>';
      this.layer('bubbles').appendChild(bubble);
      var r = this.rectOf(cell);
      bubble.style.left = (r.right + 10) + 'px';
      bubble.style.top = r.cy + 'px';
      gsap.set(bubble, { yPercent: -50, opacity: 0, scale: 0.85 });
      var key = s.key || ('b-' + (s.t || 0) + '-' + s.r);
      this.bubbles[key] = bubble;

      tl.to(bubble, { opacity: 1, scale: 1, duration: 0.22, ease: 'back.out(2)' });
      var l1 = this.label(tl, base + '_expr');
      hold(tl, s.hold === undefined ? 0.45 : s.hold);
      tl.to(bubble.querySelector('.bubble-verdict'), { opacity: 1, duration: 0.16 });
      var l2 = this.label(tl, base + '_verdict');
      hold(tl, 0.3);
      return [l1, l2];
    },

    /* 3.1 条件级比较：先高亮该条件对应的字段值，再弹条件气泡 */
    condProbe: function (tl, s, base) {
      var t = s.t || 0;
      var cell = this.srcCell(t, s.r, s.c);
      if (!cell) return [];
      var pass = s.result === '✓' || s.result === true;
      var bubble = document.createElement('div');
      bubble.className = 'compare-bubble cond-bubble';
      bubble.innerHTML = '<span class="bubble-expr">' + esc(s.expr) + '</span>' +
        '<span class="bubble-verdict ' + (pass ? 'pass' : 'fail') + '" style="opacity:0">' + (pass ? '✓' : '✗') + '</span>';
      this.layer('bubbles').appendChild(bubble);
      var r = this.rectOf(cell);
      bubble.style.left = (r.right + 10) + 'px';
      bubble.style.top = r.cy + 'px';
      gsap.set(bubble, { yPercent: -50, opacity: 0, scale: 0.85, x: -6 });
      var key = s.key || ('cond-' + t + '-' + s.r + '-' + s.c);
      this.condBubbles[key] = bubble;
      var targets = [cell];
      var hdr = this.srcHeader(t, s.c);
      if (hdr) targets.push(hdr);
      tl.to(targets, { boxShadow: 'inset 0 0 0 100px rgba(37,99,235,.18)', duration: 0.18 });
      tl.to(bubble, { opacity: 1, scale: 1, x: 0, duration: 0.22, ease: 'back.out(2)' });
      var l1 = this.label(tl, base + '_cond_expr');
      hold(tl, s.hold === undefined ? 0.35 : s.hold);
      return [l1];
    },

    /* 3.2 显示当前条件的 ✓ / ✗ */
    condVerdict: function (tl, s, base) {
      var b = this.condBubbles[s.key];
      if (!b) return [];
      var pass = s.result === '✓' || s.result === true;
      var verdict = b.querySelector('.bubble-verdict');
      if (verdict) {
        verdict.className = 'bubble-verdict ' + (pass ? 'pass' : 'fail');
        tl.to(verdict, { opacity: 1, duration: 0.16 });
      }
      hold(tl, 0.24);
      return [this.label(tl, base + '_cond_verdict')];
    },

    /* 3.3 清除当前条件气泡与字段高亮，准备比较下一个条件 */
    condClear: function (tl, s, base) {
      var b = this.condBubbles[s.key];
      if (!b) return [];
      tl.to(b, { opacity: 0, duration: 0.16 });
      var targets = [];
      var cell = this.srcCell(s.t || 0, s.r, s.c);
      var hdr = this.srcHeader(s.t || 0, s.c);
      if (cell) targets.push(cell);
      if (hdr) targets.push(hdr);
      if (targets.length) tl.to(targets, { boxShadow: 'inset 0 0 0 100px rgba(0,0,0,0)', duration: 0.18 });
      return [this.label(tl, base + '_cond_clear')];
    },

    /* 3.4 IN 集合比较：高亮字段，列出集合元素，逐个做等值比较 */
    inProbe: function (tl, s, base) {
      var t = s.t || 0;
      var cell = this.srcCell(t, s.r, s.c);
      if (!cell) return [];
      var pass = s.result === '✓' || s.result === true;
      var op = String(s.op || 'IN').toUpperCase();
      var note = op === 'NOT IN'
        ? (pass ? '集合内均不相等 → NOT IN 成立' : '存在相等项 → NOT IN 不成立')
        : (pass ? '找到相等项，立即停止比较' : '集合内没有相等的值 → 不在集合中');
      var chips = (s.values || []).map(function (v, i) {
        return '<span class="in-chip" data-i="' + i + '"><span class="in-eq">=</span>' +
          esc(displayVal(v)) + '<span class="in-mark" style="opacity:0"></span></span>';
      }).join('');
      var bubble = document.createElement('div');
      bubble.className = 'compare-bubble cond-bubble in-bubble';
      bubble.innerHTML =
        '<div class="bubble-head"><span class="bubble-expr">' + esc(s.expr) + '</span>' +
        '<span class="bubble-verdict ' + (pass ? 'pass' : 'fail') + '" style="opacity:0">' + (pass ? '✓' : '✗') + '</span></div>' +
        '<div class="in-track">' +
          '<span class="in-target">' + esc(s.column || '值') + ' = ' + esc(displayVal(s.value)) + '</span>' +
          '<span class="in-arrow">→</span>' +
          '<span class="in-set"><span class="in-set-label">集合</span>' + chips + '</span>' +
        '</div>' +
        '<div class="in-note" style="opacity:0">' + esc(note) + '</div>';
      this.layer('bubbles').appendChild(bubble);
      var r = this.rectOf(cell);
      bubble.style.left = (r.right + 10) + 'px';
      bubble.style.top = r.cy + 'px';
      gsap.set(bubble, { yPercent: -50, opacity: 0, scale: 0.85, x: -6 });
      this.condBubbles[s.key] = bubble;
      var targets = [cell];
      var hdr = this.srcHeader(t, s.c);
      if (hdr) targets.push(hdr);
      tl.to(targets, { boxShadow: 'inset 0 0 0 100px rgba(37,99,235,.18)', duration: 0.18 });
      tl.to(bubble, { opacity: 1, scale: 1, x: 0, duration: 0.22, ease: 'back.out(2)' });
      var l = this.label(tl, base + '_in_expr');
      hold(tl, s.hold === undefined ? 0.3 : s.hold);
      return [l];
    },

    /* 3.5 IN 比较一个集合元素：高亮 → 显示相等 ✓/✗ */
    inTest: function (tl, s, base) {
      var b = this.condBubbles[s.key];
      if (!b) return [];
      var chip = b.querySelector('.in-chip[data-i="' + s.i + '"]');
      if (!chip) return [];
      var mark = chip.querySelector('.in-mark');
      var eq = s.eq === true || s.eq === '✓';
      var target = b.querySelector('.in-target');
      tl.to(chip, { backgroundColor: '#fbbf24', color: '#1e293b', scale: 1.08, duration: 0.16, ease: 'power2.out' });
      if (target) tl.to(target, { scale: 1.06, duration: 0.14, yoyo: true, repeat: 1 });
      hold(tl, 0.16);
      tl.to(chip, { backgroundColor: eq ? '#16a34a' : '#475569', color: '#ffffff', scale: 1, duration: 0.18 });
      if (mark) {
        mark.textContent = eq ? '✓' : '✗';
        mark.className = 'in-mark ' + (eq ? 'pass' : 'fail');
        tl.to(mark, { opacity: 1, duration: 0.14 });
      }
      hold(tl, 0.22);
      if (s.stop) {
        var rest = b.querySelectorAll('.in-chip');
        for (var i = 0; i < rest.length; i++) {
          if (Number(rest[i].dataset.i) > s.i) tl.to(rest[i], { opacity: 0.35, duration: 0.2 });
        }
      }
      return [this.label(tl, base + '_in_test')];
    },

    /* 3.6 IN 总体结论 */
    inVerdict: function (tl, s, base) {
      var b = this.condBubbles[s.key];
      if (!b) return [];
      var verdict = b.querySelector('.bubble-verdict');
      if (verdict) tl.to(verdict, { opacity: 1, duration: 0.16 });
      var note = b.querySelector('.in-note');
      if (note) tl.to(note, { opacity: 1, duration: 0.16 });
      hold(tl, 0.3);
      return [this.label(tl, base + '_in_verdict')];
    },

    /* 3.7 IN 收尾：淡出气泡、清除字段高亮 */
    inClear: function (tl, s, base) {
      var b = this.condBubbles[s.key];
      if (!b) return [];
      tl.to(b, { opacity: 0, duration: 0.16 });
      var targets = [];
      var cell = this.srcCell(s.t || 0, s.r, s.c);
      var hdr = this.srcHeader(s.t || 0, s.c);
      if (cell) targets.push(cell);
      if (hdr) targets.push(hdr);
      if (targets.length) tl.to(targets, { boxShadow: 'inset 0 0 0 100px rgba(0,0,0,0)', duration: 0.18 });
      return [this.label(tl, base + '_in_clear')];
    },

    /* 3.8 LIKE 模糊匹配：拆出模式片段，逐段与字段值对齐 */
    likeProbe: function (tl, s, base) {
      var t = s.t || 0;
      var cell = this.srcCell(t, s.r, s.c);
      if (!cell) return [];
      var pass = s.result === '✓' || s.result === true;
      var op = String(s.op || 'LIKE').toUpperCase();
      var matched = s.matched === undefined ? pass : (s.matched === true || s.matched === '✓');
      var plan = likePlan(s.pattern, s.value);
      var chips = plan.map(function (it, i) {
        if (it.kind === 'pct') {
          var txt = it.v ? '任意长度 · 匹配 “' + it.v + '”' : '任意长度（可为空）';
          return '<span class="like-chip like-pct" data-i="' + i + '">' +
            '<span class="like-p">%</span><span class="like-pct-text">' + esc(txt) + '</span>' +
            '<span class="like-mark pass">✓</span></span>';
        }
        if (it.kind === 'extra') {
          return '<span class="like-chip like-lit like-extra" data-i="' + i + '">' +
            '<span class="like-p">多余</span><span class="like-vs">✗</span>' +
            '<span class="like-v">' + esc(it.v) + '</span><span class="like-mark fail">✗</span></span>';
        }
        var vText = it.v === undefined ? '∅' : it.v;
        return '<span class="like-chip like-' + (it.kind === 'any' ? 'any' : 'lit') + '" data-i="' + i + '">' +
          '<span class="like-p">' + esc(it.p) + '</span>' +
          '<span class="like-vs">' + (it.ok ? '=' : '≠') + '</span>' +
          '<span class="like-v">' + esc(vText) + '</span>' +
          '<span class="like-mark ' + (it.ok ? 'pass' : 'fail') + '">' + (it.ok ? '✓' : '✗') + '</span></span>';
      }).join('');
      var bubble = document.createElement('div');
      bubble.className = 'compare-bubble cond-bubble like-bubble';
      var likeNote = '“' + displayVal(s.value) + '” ' + (matched ? '符合' : '不符合') + '模式 “' + String(s.pattern) + '”' +
        (op === 'NOT LIKE' ? ' → NOT LIKE ' + (pass ? '✓' : '✗') : '');
      bubble.innerHTML =
        '<div class="bubble-head"><span class="bubble-expr">' + esc(s.expr) + '</span>' +
        '<span class="bubble-verdict ' + (pass ? 'pass' : 'fail') + '" style="opacity:0">' + (pass ? '✓' : '✗') + '</span></div>' +
        '<div class="like-value">字段值 <b>' + esc(displayVal(s.value)) + '</b></div>' +
        '<div class="like-track">' + chips + '</div>' +
        '<div class="like-note" style="opacity:0">' + esc(likeNote) + '</div>';
      this.layer('bubbles').appendChild(bubble);
      var r = this.rectOf(cell);
      bubble.style.left = (r.right + 10) + 'px';
      bubble.style.top = r.cy + 'px';
      gsap.set(bubble, { yPercent: -50, opacity: 0, scale: 0.85, x: -6 });
      this.condBubbles[s.key] = bubble;
      var targets = [cell];
      var hdr = this.srcHeader(t, s.c);
      if (hdr) targets.push(hdr);
      tl.to(targets, { boxShadow: 'inset 0 0 0 100px rgba(37,99,235,.18)', duration: 0.18 });
      tl.to(bubble, { opacity: 1, scale: 1, x: 0, duration: 0.22, ease: 'back.out(2)' });
      var l = this.label(tl, base + '_like_expr');
      hold(tl, s.hold === undefined ? 0.3 : s.hold);
      return [l];
    },

    /* 3.9 LIKE 逐段匹配：片段的字符与字段值对齐比较 */
    likeMatch: function (tl, s, base) {
      var b = this.condBubbles[s.key];
      if (!b) return [];
      var chips = b.querySelectorAll('.like-chip');
      for (var i = 0; i < chips.length; i++) {
        var chip = chips[i];
        var mark = chip.querySelector('.like-mark');
        var good = mark && mark.classList.contains('pass');
        tl.to(chip, { backgroundColor: '#fbbf24', color: '#1e293b', scale: 1.06, duration: 0.15, ease: 'power2.out' });
        hold(tl, 0.14);
        tl.to(chip, { backgroundColor: good ? 'rgba(22,163,74,.32)' : 'rgba(220,38,38,.34)', color: '#f8fafc', scale: 1, duration: 0.17 });
        if (mark) tl.to(mark, { opacity: 1, duration: 0.14 });
        hold(tl, 0.16);
      }
      return [this.label(tl, base + '_like_match')];
    },

    /* 3.10 LIKE 总体结论 */
    likeVerdict: function (tl, s, base) {
      var b = this.condBubbles[s.key];
      if (!b) return [];
      var verdict = b.querySelector('.bubble-verdict');
      if (verdict) tl.to(verdict, { opacity: 1, duration: 0.16 });
      var note = b.querySelector('.like-note');
      if (note) tl.to(note, { opacity: 1, duration: 0.16 });
      hold(tl, 0.3);
      return [this.label(tl, base + '_like_verdict')];
    },

    /* 3.11 LIKE 收尾 */
    likeClear: function (tl, s, base) {
      var b = this.condBubbles[s.key];
      if (!b) return [];
      tl.to(b, { opacity: 0, duration: 0.16 });
      var targets = [];
      var cell = this.srcCell(s.t || 0, s.r, s.c);
      var hdr = this.srcHeader(s.t || 0, s.c);
      if (cell) targets.push(cell);
      if (hdr) targets.push(hdr);
      if (targets.length) tl.to(targets, { boxShadow: 'inset 0 0 0 100px rgba(0,0,0,0)', duration: 0.18 });
      return [this.label(tl, base + '_like_clear')];
    },

    /* 3.12 DISTINCT 去重登记册：按所有选中列拼成的整行键判重 */
    distinctBoard: function (tl, s, base) {
      var cols = s.columns || [];
      var board = document.createElement('div');
      board.className = 'distinct-board';
      var keyLine = cols.length > 1
        ? '比较键 = (' + cols.join(', ') + ') → 所有选中列一起比较'
        : '比较键 = ' + cols[0] + ' → 只按这一列比较';
      var chips = (s.chips || []).map(function (c, i) {
        return '<span class="db-chip" data-chip-r="' + c.r + '"><span class="db-no">#' + (i + 1) + '</span>' + esc(c.label) + '</span>';
      }).join('');
      board.innerHTML =
        '<div class="db-title"><span>DISTINCT 去重登记册</span><span class="tag">已保留的行</span></div>' +
        '<div class="db-key">' + esc(keyLine) + '</div>' +
        '<div class="db-list"><span class="db-empty">还没有保留任何行</span>' + chips + '</div>';
      this.layer('source').appendChild(board);
      this.distinctBoard = board;
      this._dbEmpty = board.querySelector('.db-empty');
      var chipEls = board.querySelectorAll('.db-chip');
      gsap.set(board, { opacity: 0, y: 10 });
      if (chipEls.length) gsap.set(chipEls, { opacity: 0, x: -8, scale: 0.9 });
      tl.to(board, { opacity: 1, y: 0, duration: 0.28 });
      hold(tl, 0.16);
      return [this.label(tl, base + '_board')];
    },

    /* 3.13 DISTINCT 取出一行：高亮参与判重的字段，显示整行键 */
    distinctProbe: function (tl, s, base) {
      var t = s.t || 0;
      var cols = s.cols || [];
      var anchor = this.srcCell(t, s.r, s.anchorC === undefined ? cols[cols.length - 1] : s.anchorC);
      if (!anchor) return [];
      var targets = [];
      cols.forEach(function (c) {
        var cell = this.srcCell(t, s.r, c);
        var hdr = this.srcHeader(t, c);
        if (cell) targets.push(cell);
        if (hdr) targets.push(hdr);
      }, this);
      var bubble = document.createElement('div');
      bubble.className = 'compare-bubble distinct-bubble';
      bubble.innerHTML =
        '<div class="bubble-head"><span class="bubble-expr">' + esc('行键 = ' + s.keyExpr) + '</span>' +
        '<span class="bubble-verdict" style="opacity:0"></span></div>' +
        '<div class="distinct-sub">' + esc(s.subText || '') + '</div>' +
        '<div class="distinct-result" style="opacity:0"></div>';
      this.layer('bubbles').appendChild(bubble);
      var r = this.rectOf(anchor);
      bubble.style.left = (r.right + 10) + 'px';
      bubble.style.top = r.cy + 'px';
      gsap.set(bubble, { yPercent: -50, opacity: 0, scale: 0.85, x: -6 });
      var key = s.key || ('d-' + t + '-' + s.r);
      this.condBubbles[key] = bubble;
      if (targets.length) tl.to(targets, { boxShadow: 'inset 0 0 0 100px rgba(37,99,235,.18)', duration: 0.18 });
      tl.to(bubble, { opacity: 1, scale: 1, x: 0, duration: 0.22, ease: 'back.out(2)' });
      var l1 = this.label(tl, base + '_dkey');
      hold(tl, s.hold === undefined ? 0.32 : s.hold);
      return [l1];
    },

    /* 3.14 DISTINCT 判定：新行登记保留；重复行标红划掉并去掉 */
    distinctJudge: function (tl, s, base) {
      var b = this.condBubbles[s.key];
      if (!b) return [];
      var dup = !!s.dup;
      var verdict = b.querySelector('.bubble-verdict');
      if (verdict) {
        verdict.textContent = dup ? '✗' : '✓';
        verdict.className = 'bubble-verdict ' + (dup ? 'fail' : 'pass');
        tl.to(verdict, { opacity: 1, duration: 0.16 });
      }
      var resEl = b.querySelector('.distinct-result');
      if (resEl) {
        resEl.textContent = s.resultText || '';
        resEl.className = 'distinct-result ' + (dup ? 'dup' : 'new');
        tl.to(resEl, { opacity: 1, duration: 0.16 });
      }
      var row = this.srcRow(s.t || 0, s.r);
      var board = this.distinctBoard;
      var chip = board && s.chipR !== undefined
        ? board.querySelector('.db-chip[data-chip-r="' + s.chipR + '"]') : null;
      this.processed.add((s.t || 0) + '-' + s.r);
      if (dup) {
        if (row) {
          tl.to(row, { backgroundColor: '#fee2e2', boxShadow: 'inset 3px 0 0 #ef4444', opacity: 0.5, x: 10, duration: 0.28 });
          tl.to(Array.prototype.slice.call(row.children),
            { textDecoration: 'line-through', color: '#b91c1c', duration: 0.24 });
        }
        if (chip) {
          b.dataset.pulseChip = String(s.chipR);
          tl.to(chip, { backgroundColor: '#fecaca', borderColor: '#ef4444', color: '#991b1b', scale: 1.08, duration: 0.2, ease: 'power2.out' });
        }
      } else {
        if (row) tl.to(row, { backgroundColor: '#dcfce7', boxShadow: 'inset 3px 0 0 #22c55e', opacity: 1, x: 0, duration: 0.24 });
        if (chip) {
          if (this._dbEmpty) tl.to(this._dbEmpty, { opacity: 0, duration: 0.16 });
          tl.to(chip, { opacity: 1, x: 0, scale: 1, duration: 0.26, ease: 'back.out(2)' });
          tl.to(chip, { backgroundColor: '#bbf7d0', borderColor: '#22c55e', duration: 0.14, yoyo: true, repeat: 1 });
        }
      }
      hold(tl, 0.3);
      return [this.label(tl, base + '_djudge')];
    },

    /* 3.15 DISTINCT 收尾：清除气泡、字段高亮与登记册里的重复提示 */
    distinctHide: function (tl, s, base) {
      var b = this.condBubbles[s.key];
      if (!b) return [];
      tl.to(b, { opacity: 0, duration: 0.16 });
      var targets = [];
      (s.cols || []).forEach(function (c) {
        var cell = this.srcCell(s.t || 0, s.r, c);
        var hdr = this.srcHeader(s.t || 0, c);
        if (cell) targets.push(cell);
        if (hdr) targets.push(hdr);
      }, this);
      if (targets.length) tl.to(targets, { boxShadow: 'inset 0 0 0 100px rgba(0,0,0,0)', duration: 0.18 });
      var chipR = b.dataset.pulseChip;
      if (chipR && this.distinctBoard) {
        var chip = this.distinctBoard.querySelector('.db-chip[data-chip-r="' + chipR + '"]');
        if (chip) tl.to(chip, { backgroundColor: '#f1f5f9', borderColor: '#e2e8f0', color: '#334155', scale: 1, duration: 0.2 });
      }
      return [this.label(tl, base + '_dhide')];
    },

    /* 4a. 气泡消失（独立微步骤） */
    bubbleHide: function (tl, s, base) {
      var key = s.key || ('b-' + (s.t || 0) + '-' + s.r);
      var b = this.bubbles[key];
      if (!b) return [];
      tl.to(b, { opacity: 0, duration: 0.18 });
      return [this.label(tl, base + '_hide')];
    },

    /* 4b. 保留 / 淘汰 */
    rowKeep: function (tl, s, base) {
      var t = s.t || 0;
      var row = this.srcRow(t, s.r);
      this.processed.add(t + '-' + s.r);
      if (!row) return [];
      tl.to(row, { backgroundColor: '#dcfce7', boxShadow: 'inset 3px 0 0 #22c55e', opacity: 1, x: 0, duration: 0.24 });
      if (s.fillResult) tl.to(this.resRow(s.fillResult), { opacity: 1, y: 0, duration: 0.22 });
      hold(tl, 0.12);
      return [this.label(tl, base + '_keep')];
    },
    rowDrop: function (tl, s, base) {
      var t = s.t || 0;
      var row = this.srcRow(t, s.r);
      this.processed.add(t + '-' + s.r);
      if (!row) return [];
      tl.to(row, { backgroundColor: '#fee2e2', boxShadow: 'inset 3px 0 0 #ef4444', opacity: 0.42, x: 14, duration: 0.3 });
      hold(tl, 0.12);
      return [this.label(tl, base + '_drop')];
    },

    /* 4.5 列高亮：SELECT 具体列时先扫描整列 */
    columnHighlight: function (tl, s, base) {
      var panel = this.stage.querySelector('.source-col .table-panel[data-t="' + (s.t || 0) + '"]');
      if (!panel) return [];
      var cells = [];
      (s.columns || []).forEach(function (c) {
        var th = panel.querySelector('th[data-c="' + c + '"]');
        if (th) cells.push(th);
        Array.prototype.forEach.call(panel.querySelectorAll('tr[data-r] td[data-c="' + c + '"]'), function (td) { cells.push(td); });
      });
      if (!cells.length) return [];
      var tint = 'rgba(37,99,235,.13)';
      tl.to(cells, { boxShadow: 'inset 0 0 0 100px ' + tint, duration: 0.22, stagger: 0.015 });
      hold(tl, s.hold === undefined ? 0.3 : s.hold);
      tl.to(cells, { boxShadow: 'inset 0 0 0 100px rgba(0,0,0,0)', duration: 0.18 });
      return [this.label(tl, base + '_cols')];
    },

    /* 4.8 别名：结果表头由原列名渐变为别名 */
    renameHeader: function (tl, s, base) {
      var items = s.items || [];
      var labels = [];
      items.forEach(function (it, i) {
        var th = this.resHeader(it.c);
        if (!th) return;
        if (!th.dataset.aliasReady) {
          var oldName = it.from === undefined ? th.textContent : it.from;
          th.style.position = 'relative';
          th.innerHTML = '<span class="hdr-old">' + esc(oldName) + '</span>' +
            '<span class="hdr-new" style="position:absolute;left:8px;top:0;opacity:0;visibility:hidden;white-space:nowrap">' + esc(it.to) + '</span>';
          th.dataset.aliasReady = '1';
        }
        var oldEl = th.querySelector('.hdr-old'), newEl = th.querySelector('.hdr-new');
        if (!oldEl || !newEl) return;
        var at = base + '_rename' + i;
        tl.to(th, { backgroundColor: 'rgba(37,99,235,.13)', duration: 0.16 });
        tl.to(oldEl, { autoAlpha: 0, x: -5, duration: 0.16 });
        tl.fromTo(newEl, { autoAlpha: 0, x: 5 }, { autoAlpha: 1, x: 0, duration: 0.2 });
        tl.to(th, { backgroundColor: 'rgba(37,99,235,0)', duration: 0.18 });
        labels.push(this.label(tl, at));
      }, this);
      return labels;
    },

    /* 5. 投影连线：SVG 贝塞尔曲线生长 */
    projectLine: function (tl, s, base) {
      var from = this.srcCell((s.from.t || 0), s.from.r, s.from.c);
      var to = this.resCell(s.to.r, s.to.c);
      if (!from || !to) return [];
      // 按结果列着色、按列错开曲线通道；线直接连接源单元格与目标单元格
      var ci = (s.to.c || 0) % 8;
      var color = 'proj-' + ci;
      var tint = PROJ_TINTS[ci];
      var flash = PROJ_FLASH[ci];
      var lane = ((s.to.c || 0) - 2) * 9 + ((s.from.r || 0) % 2 ? 3 : -3);
      var path = this._line(from, to, color, undefined, undefined, lane);
      var key = s.from.r + '-' + s.to.r;
      path.dataset.projKey = key;
      // 新的一行开始投影时，让上一行的线与端点高亮淡出，避免整张图变成线团
      var oldPaths = this.projPaths.filter(function (p) { return p.dataset.projKey !== key; });
      if (oldPaths.length) tl.to(oldPaths, { opacity: 0, duration: 0.2 });
      var oldEnds = this.projEnds.filter(function (e) { return e.dataset.projEndKey !== key; });
      if (oldEnds.length) tl.to(oldEnds, { boxShadow: 'inset 0 0 0 100px rgba(0,0,0,0)', duration: 0.2 });
      // 用 timeline 的 set 应用高亮，避免构建阶段就提前显示色块
      tl.set([from, to], { boxShadow: 'inset 0 0 0 100px ' + tint });
      [from, to].forEach(function (el) { el.dataset.projEndKey = key; }, this);
      this.projPaths.push(path);
      this.projEnds.push(from, to);
      tl.to(path, { strokeDashoffset: 0, opacity: 1, duration: 0.4, ease: 'none' });
      var l1 = this.label(tl, base + '_line');
      tl.to(this.resRow(s.to.r), { opacity: 1, y: 0, duration: 0.2 });
      tl.to(to, { boxShadow: 'inset 0 0 0 100px ' + flash, duration: 0.14, yoyo: true, repeat: 1 });
      return [l1, this.label(tl, base + '_cell')];
    },

    /* 6. JOIN 匹配：字段级高亮 → 条件气泡 → 通道连线 → ✓/✗ → 结果行
     * step 字段：
     *   left / right : { t, r, c, field?, value? }，right 可为 null（左连接未匹配）
     *   cond / cardinality / color / lane / op 控制气泡与走线
     *   match : 显式指定是否匹配；未给时按 right 是否存在判定
     *   fanCells : [{t,r,c}...] 一对多时从同一键向这些格各画一条线
     *   resultRow : 命中后点亮的右侧结果行 */
    joinLink: function (tl, s, base) {
      var lc = s.left ? this.srcCell(s.left.t, s.left.r, s.left.c) : null;
      var rc = s.right ? this.srcCell(s.right.t, s.right.r, s.right.c) : null;
      if (!lc) return [];
      var color = s.color || 'blue';
      var lane = s.lane || 0;
      var lv = s.leftVal !== undefined ? s.leftVal : (lc ? displayVal(lc.textContent.trim()) : '');
      var rv = s.rightVal !== undefined ? s.rightVal : (rc ? displayVal(rc.textContent.trim()) : 'NULL');
      var match = s.match === undefined ? !!rc : s.match;
      var lField = s.leftField || '';
      var rField = s.rightField || '';
      var lHdr = this.srcHeader(s.left.t || 0, s.left.c);
      var rHdr = rc ? this.srcHeader(s.right.t || 0, s.right.c) : null;

      /* 新匹配开始时清掉上一组的高亮与气泡（避免线团/气泡堆叠）；
         一对多扇形演示用 keep 让同一键的连线累积显示。 */
      if (s.keep !== true) {
        if (this.joinCells.length) {
          tl.to(this.joinCells, { boxShadow: 'inset 0 0 0 100px rgba(0,0,0,0)', backgroundColor: 'rgba(0,0,0,0)', duration: 0.18 });
          this.joinCells = [];
        }
        if (this.joinPaths.length) {
          tl.to(this.joinPaths, { opacity: 0, duration: 0.16 });
          this.joinPaths = [];
        }
        if (this.joinBubbles.length) {
          tl.to(this.joinBubbles, { opacity: 0, y: -4, duration: 0.16 });
          this.joinBubbles = [];
        }
      }

      /* ① 两端字段高亮：列头 + 数据格 */
      if (lHdr) {
        tl.to(lHdr, { backgroundColor: JOIN_TINT[color], color: JOIN_EDGE[color], duration: 0.18 });
        this.joinCells.push(lHdr);
      }
      tl.to(lc, { boxShadow: 'inset 0 0 0 100px ' + JOIN_TINT[color], duration: 0.18 });
      this.joinCells.push(lc);
      var lrow = this.srcRow(s.left.t || 0, s.left.r);
      if (lrow) { tl.to(lrow, { backgroundColor: JOIN_TINT[color], duration: 0.18 }); this.joinCells.push(lrow); }
      if (rc) {
        if (rHdr) {
          tl.to(rHdr, { backgroundColor: JOIN_TINT[color], color: JOIN_EDGE[color], duration: 0.18 });
          this.joinCells.push(rHdr);
        }
        tl.to(rc, { boxShadow: 'inset 0 0 0 100px ' + JOIN_TINT[color], duration: 0.18 });
        this.joinCells.push(rc);
        var rrow = this.srcRow(s.right.t || 0, s.right.r);
        if (rrow) { tl.to(rrow, { backgroundColor: JOIN_TINT[color], duration: 0.18 }); this.joinCells.push(rrow); }
      }
      var l1 = this.label(tl, base + '_key');

      /* 一对多：把多端单元格与行一并高亮 */
      if (s.fanCells && s.fanCells.length) {
        s.fanCells.forEach(function (f) {
          var e = this.srcCell(f.t, f.r, f.c);
          if (!e) return;
          tl.to(e, { boxShadow: 'inset 0 0 0 100px ' + JOIN_TINT[color], duration: 0.16 });
          this.joinCells.push(e);
          var row = this.srcRow(f.t, f.r);
          if (row) { tl.to(row, { backgroundColor: JOIN_TINT[color], duration: 0.16 }); this.joinCells.push(row); }
        }, this);
      }

      /* ② 条件气泡（字段名 + 值 + 比较 + 基数标签） */
      var bubble = this._joinBubble(lc, rc || lc, {
        cond: s.cond || '', cardinality: s.cardinality || '', color: color, lane: lane,
        leftField: lField, rightField: rField, leftVal: lv, rightVal: rv,
        op: s.op || '=', match: match
      });
      tl.to(bubble, { opacity: 1, y: 0, scale: 1, duration: 0.22 });
      this.joinBubbles.push(bubble);
      var l2 = this.label(tl, base + '_cond');

      /* ③ 通道连线生长（未匹配端不画线，用气泡里的 ✗ + NULL 表达） */
      if (rc && s.noLine !== true) {
        var path = this._joinLine(lc, rc, color, lane);
        tl.to(path, { strokeDashoffset: 0, opacity: 1, duration: 0.38, ease: 'none' });
        tl.to(path._joinDots, { opacity: 1, duration: 0.16 }, '-=0.1');
        this.joinPaths.push(path);
        this.joinPaths.push(path._joinDots[0], path._joinDots[1]);
      }
      /* 一对多：从同一键向多端各画一条线 */
      if (s.fanCells && s.fanCells.length) {
        s.fanCells.forEach(function (f, i) {
          var fe = this.srcCell(f.t, f.r, f.c);
          if (!fe) return;
          var fp = this._joinLine(lc, fe, color, lane + i + 1);
          tl.to(fp, { strokeDashoffset: 0, opacity: 1, duration: 0.3, ease: 'none' });
          tl.to(fp._joinDots, { opacity: 1, duration: 0.14 }, '-=0.1');
          this.joinPaths.push(fp);
          this.joinPaths.push(fp._joinDots[0], fp._joinDots[1]);
        }, this);
      }
      var l3 = this.label(tl, base + '_match');
      hold(tl, 0.2);

      /* ④ 命中 → 点亮结果行；未命中 → 结果行以 NULL 行样式出现 */
      if (s.resultRow !== undefined && s.resultRow !== null) {
        var rr = this.resRow(s.resultRow);
        if (rr) {
          tl.to(rr, { opacity: 1, y: 0, duration: 0.26 });
          if (match === false) tl.to(rr, { backgroundColor: 'rgba(168,85,247,.07)', duration: 0.2 });
        }
        return [l1, l2, l3, this.label(tl, base + '_result')];
      }
      return [l1, l2, l3];
    },

    /* 7. GROUP BY 分组折叠 */
    groupCollapse: function (tl, s, base) {
      var t = s.t || 0;
      var rows = (s.rows || []).map(function (r) { return this.srcRow(t, r); }, this).filter(Boolean);
      if (!rows.length) return [];
      /* 每调用一次 = 一个分组，依次分配配色（6 色循环），多个分组的框同时在场时可区分 */
      if (this._groupSeq === undefined) this._groupSeq = 0;
      var tone = this._groupSeq++ % 6;
      var boxes = this._boxes(rows, 'group-box grp-' + tone, s.groupLabel || 'GROUP');
      if (!this.groupRegistry) this.groupRegistry = [];
      this.groupRegistry.push({ t: t, rows: (s.rows || []).slice(), boxes: boxes, label: s.groupLabel || 'GROUP', tone: tone });
      tl.to(boxes, { opacity: 1, duration: 0.3 });
      if (!s.bright) tl.to(rows, { opacity: 0.5, duration: 0.25 });
      var l1 = this.label(tl, base + '_group');
      hold(tl, 0.28);
      if (s.resultRow !== undefined && s.resultRow !== null) {
        tl.to(this.resRow(s.resultRow), { opacity: 1, y: 0, duration: 0.26 });
        return [l1, this.label(tl, base + '_result')];
      }
      return [l1];
    },

    /* 8. 聚合值徽章 */
    aggregateBadge: function (tl, s, base) {
      var anchor = this.resCell(s.r, s.c) || this.resRow(s.r);
      var badge = this._badge(anchor, s.text);
      tl.to(badge, { opacity: 1, scale: 1, duration: 0.3, ease: 'back.out(2)' });
      hold(tl, 0.18);
      return [this.label(tl, base + '_badge')];
    },

    /* 8.1 聚合计算台：展开某个聚合函数的计算视图，并高亮参与计算的行 / 列 */
    aggOpen: function (tl, s, base) {
      var rec = this.aggViews && this.aggViews[s.key];
      if (!rec) return [];

      /* 空闲提示第一次被真实计算替换 */
      if (this.aggIdle && !this._aggIdleGone) {
        this._aggIdleGone = true;
        tl.to(this.aggIdle, { opacity: 0, duration: 0.16 });
      }
      /* 收起上一个聚合的视图 */
      if (this._aggPrev && this._aggPrev !== rec) {
        tl.to(this._aggPrev.view, { opacity: 0, y: -6, duration: 0.16 });
      }
      this._aggPrev = rec;
      this._aggHot = null;

      var t = s.t || 0;

      /* 结果行先出现（格子里只有表头；聚合值格仍为空，算完才填） */
      var resRow = this.resRow(s.resultRow);
      if (resRow) tl.to(resRow, { opacity: 1, y: 0, duration: 0.22 });
      var resHdr = this.resHeader(s.resultCol);
      if (resHdr) tl.to(resHdr, { backgroundColor: '#dbeafe', duration: 0.2 });

      /* 高亮参与这次聚合的数据：有具体列时高亮该列，COUNT(*) 时高亮整行 */
      if (s.col !== null && s.col !== undefined) {
        var hdr = this.srcHeader(t, s.col);
        if (hdr) tl.to(hdr, { boxShadow: 'inset 0 0 0 100px rgba(37,99,235,.16)', duration: 0.2 });
        var cells = this._aggCells(s);
        if (cells.length) tl.to(cells, { boxShadow: 'inset 0 0 0 100px rgba(37,99,235,.10)', duration: 0.2, stagger: 0.02 });
      } else {
        var rows = (s.rows || []).map(function (r) { return this.srcRow(t, r); }, this).filter(Boolean);
        if (rows.length) tl.to(rows, { backgroundColor: 'rgba(37,99,235,.07)', boxShadow: 'inset 0 0 0 rgba(0,0,0,0)', duration: 0.2, stagger: 0.02 });
      }

      /* 展开该聚合函数的视图：标题 + 待处理值列表 + 初始中间值 */
      tl.to(rec.view, { opacity: 1, y: 0, duration: 0.26 });
      tl.to(rec.chips, { opacity: 1, y: 0, scale: 1, duration: 0.2, stagger: 0.025 });
      tl.to(rec.runs[0], { opacity: 1, y: 0, duration: 0.2 });
      hold(tl, 0.42);
      return [this.label(tl, base + '_agg_open')];
    },

    /* 8.2 聚合逐行处理：当前行 / 单元格变黄 → 对应值进入计算台 → 更新中间结果 */
    aggRow: function (tl, s, base) {
      var rec = this.aggViews && this.aggViews[s.key];
      if (!rec) return [];
      var k = s.k || 0;
      var chip = rec.chips[k], runPrev = rec.runs[k], runNow = rec.runs[k + 1];
      var t = s.t || 0;
      var cell = (s.col !== null && s.col !== undefined) ? this.srcCell(t, s.r, s.col) : null;
      var row = this.srcRow(t, s.r);

      /* 上一行的临时高亮还原：单元格回到淡蓝，行留下“已读取”的浅色轨迹 */
      if (this._aggHot) {
        this._aggHot.forEach(function (h) {
          tl.to(h.el, { backgroundColor: h.rest.backgroundColor, boxShadow: h.rest.boxShadow, duration: 0.1 });
        });
      }
      var hot = [];
      var restCell = { backgroundColor: 'rgba(0,0,0,0)', boxShadow: 'inset 0 0 0 100px rgba(37,99,235,.10)' };
      var restRow = { backgroundColor: 'rgba(37,99,235,.07)', boxShadow: 'inset 0 0 0 rgba(0,0,0,0)' };
      if (cell) {
        tl.to(cell, { boxShadow: 'inset 0 0 0 100px rgba(245,158,11,.42)', duration: 0.14 });
        hot.push({ el: cell, rest: restCell });
      }
      if (row) {
        tl.to(row, { backgroundColor: '#fef3c7', boxShadow: 'inset 3px 0 0 #f59e0b', duration: 0.14 });
        hot.push({ el: row, rest: restRow });
      }
      this._aggHot = hot.length ? hot : null;

      /* 计算台里对应的值被“消费”，按判定结果着色 */
      var CHIP = {
        add:     { backgroundColor: '#2563eb', borderColor: '#2563eb', color: '#ffffff' },
        replace: { backgroundColor: '#7c3aed', borderColor: '#7c3aed', color: '#ffffff' },
        keep:    { backgroundColor: '#dcfce7', borderColor: '#86efac', color: '#166534' },
        skip:    { backgroundColor: '#fee2e2', borderColor: '#fca5a5', color: '#b91c1c' }
      };
      var st = CHIP[s.verdict] || CHIP.add;
      if (chip) {
        tl.to(chip, {
          backgroundColor: st.backgroundColor, borderColor: st.borderColor, color: st.color,
          opacity: 1, scale: 1.1, duration: 0.16, ease: 'back.out(2)'
        });
        tl.to(chip, { scale: 1, duration: 0.14 });
      }

      /* 中间结果行切换：旧的一行上移淡出，新的一行淡入 */
      if (runPrev) tl.to(runPrev, { opacity: 0, y: -6, duration: 0.12 });
      if (runNow) tl.to(runNow, { opacity: 1, y: 0, duration: 0.18 });
      hold(tl, 0.34);
      return [this.label(tl, base + '_agg_row')];
    },

    /* 8.3 聚合收尾：展示最终公式，结果值从计算台飞入结果格并揭晓 */
    aggDone: function (tl, s, base) {
      var rec = this.aggViews && this.aggViews[s.key];
      if (!rec) return [];
      var sp = rec.spec;
      var t = s.t || 0;

      /* 清除源表上的高亮与“已读取”轨迹 */
      var hdr = (sp.col !== null && sp.col !== undefined) ? this.srcHeader(t, sp.col) : null;
      var cells = this._aggCells(sp);
      var rows = (sp.rows || []).map(function (r) { return this.srcRow(t, r); }, this).filter(Boolean);
      if (cells.length) tl.to(cells, { boxShadow: 'inset 0 0 0 100px rgba(0,0,0,0)', duration: 0.16 });
      if (hdr) tl.to(hdr, { boxShadow: 'inset 0 0 0 100px rgba(0,0,0,0)', duration: 0.16 });
      if (rows.length) tl.to(rows, { backgroundColor: 'rgba(0,0,0,0)', boxShadow: 'inset 0 0 0 rgba(0,0,0,0)', duration: 0.16 });
      this._aggHot = null;
      var resHdr = this.resHeader(s.resultCol);
      if (resHdr) tl.to(resHdr, { backgroundColor: '#fcfdff', duration: 0.18 });

      /* 计算台底部展示最终结果与公式 */
      tl.to(rec.final, { opacity: 1, y: 0, duration: 0.24, ease: 'back.out(1.6)' });
      hold(tl, 0.4);

      /* 结果值飞入结果表对应单元格 */
      var cell = this.resCell(s.resultRow, s.resultCol);
      if (cell) {
        var a = this.rectOf(rec.valueEl), b = this.rectOf(cell);
        var fly = document.createElement('div');
        fly.className = 'agg-fly';
        fly.textContent = s.valueText || sp.resultText || '';
        this.layer('badges').appendChild(fly);
        fly.style.left = a.cx + 'px';
        fly.style.top = a.cy + 'px';
        gsap.set(fly, { xPercent: -50, yPercent: -50, x: 0, y: 0, opacity: 0, scale: 0.86 });
        tl.to(fly, { opacity: 1, scale: 1, duration: 0.14 });
        tl.to(fly, { x: b.cx - a.cx, y: b.cy - a.cy, duration: 0.46, ease: 'power2.inOut' });
        tl.to(fly, { opacity: 0, scale: 0.92, duration: 0.12 });
        tl.set(fly, { display: 'none' });

        /* 结果格揭晓：绿色闪现 + 轻微放大回弹 */
        tl.to(cell, {
          opacity: 1, scale: 1.22, backgroundColor: '#bbf7d0',
          boxShadow: 'inset 0 0 0 100px rgba(34,197,94,.28)', duration: 0.14
        });
        hold(tl, 0.28);
        tl.to(cell, {
          scale: 1, backgroundColor: 'rgba(0,0,0,0)',
          boxShadow: 'inset 0 0 0 100px rgba(0,0,0,0)', duration: 0.24
        });
      }
      return [this.label(tl, base + '_agg_done')];
    },

    /* ---------- 8.4 HAVING 分组过滤 ----------
     * 分组聚合算完后，逐个分组把聚合结果代入 HAVING 条件做比较：
     * havingProbe（气泡出现，读取该组聚合值）→ havingItem × 条件数（逐条件代入并标 ✓/✗）
     * → havingVerdict（保留：绿框；淘汰：分组框与行变红）→ havingClear（收起气泡，检查下一组） */
    havingProbe: function (tl, s, base) {
      var key = s.key || ('hv-' + (s.g || 0));
      var group = (this.groupRegistry || [])[s.g];
      var bubble = document.createElement('div');
      bubble.className = 'compare-bubble having-bubble';
      var itemsHTML = (s.items || []).map(function (it, k) {
        return '<div class="having-item" data-k="' + k + '" style="opacity:0">' +
          '<span class="hi-expr">' + esc(it.calc || it.text || '') + '</span>' +
          '<span class="hi-arrow">→</span>' +
          '<span class="hi-detail">' + esc(it.cmp || '') + '</span>' +
          '<span class="hi-mark ' + (it.pass ? 'pass' : 'fail') + '" style="opacity:0">' + (it.pass ? '✓' : '✗') + '</span>' +
          '</div>';
      }).join('');
      bubble.innerHTML =
        '<div class="having-head"><span class="having-tag">HAVING</span>' +
          '<span class="bubble-expr">' + esc(s.expr || '') + '</span>' +
          '<span class="bubble-verdict ' + (s.pass ? 'pass' : 'fail') + '" style="opacity:0">' + (s.pass ? '✓' : '✗') + '</span>' +
        '</div>' +
        '<div class="having-items">' + itemsHTML + '</div>';
      var layer = this.layer('bubbles');
      layer.appendChild(bubble);
      if (!this.havingBubbles) this.havingBubbles = {};
      this.havingBubbles[key] = bubble;

      /* 定位：贴在分组框右侧（标签之后），垂直居中；空间不够时向左收，避免压住结果表 */
      var o = this.layer('svg').getBoundingClientRect();
      var firstBox = group && group.boxes && group.boxes[0];
      var boxR = firstBox ? this.rectOf(firstBox) : null;
      var lab = firstBox ? firstBox.querySelector('.box-label') : null;
      var afterLabel = lab ? (lab.getBoundingClientRect().right - o.left) : (boxR ? boxR.right : 0);
      var resPanel = this.stage.querySelector('.result-col .table-panel');
      var gapEnd = resPanel ? (resPanel.getBoundingClientRect().left - o.left - 12) : afterLabel + 420;
      var bw = bubble.offsetWidth || 170;
      var left = afterLabel + 12;
      var avail = gapEnd - left;
      /* 流道空间不够时收窄气泡、让内容换行，避免压住分组标签或结果表 */
      if (bw > avail) {
        var w = Math.max(132, Math.floor(avail));
        bubble.style.width = w + 'px';
        bw = bubble.offsetWidth || w;
        if (left + bw > gapEnd) left = Math.max((boxR ? boxR.right : 0) + 6, gapEnd - bw);
      }
      bubble.style.left = left + 'px';
      bubble.style.top = (boxR ? boxR.cy : 0) + 'px';
      gsap.set(bubble, { yPercent: -50, opacity: 0, scale: 0.86, x: -6 });

      if (group && group.boxes && group.boxes.length) {
        tl.to(group.boxes, { boxShadow: '0 0 0 3px rgba(245,158,11,.32)', duration: 0.2 });
      }
      tl.to(bubble, { opacity: 1, scale: 1, x: 0, duration: 0.24, ease: 'back.out(2)' });
      var l1 = this.label(tl, base + '_having_expr');
      hold(tl, s.hold === undefined ? 0.45 : s.hold);
      return [l1];
    },
    havingItem: function (tl, s, base) {
      var bubble = this.havingBubbles && this.havingBubbles[s.key];
      if (!bubble) return [];
      var item = bubble.querySelector('.having-item[data-k="' + s.i + '"]');
      if (item) {
        gsap.set(item, { x: -6 });
        tl.to(item, { opacity: 1, x: 0, duration: 0.16 });
        var mark = item.querySelector('.hi-mark');
        if (mark) tl.to(mark, { opacity: 1, duration: 0.12 });
      }
      hold(tl, 0.3);
      return [this.label(tl, base + '_having_item')];
    },
    havingVerdict: function (tl, s, base) {
      var bubble = this.havingBubbles && this.havingBubbles[s.key];
      if (!bubble) return [];
      var verdict = bubble.querySelector('.bubble-verdict');
      if (verdict) tl.to(verdict, { opacity: 1, scale: 1.15, duration: 0.16, ease: 'back.out(2)' });
      var group = (this.groupRegistry || [])[s.g];
      if (group && group.boxes && group.boxes.length) {
        if (s.pass) {
          tl.to(group.boxes, { boxShadow: '0 0 0 3px rgba(34,197,94,.36)', duration: 0.2 });
        } else {
          /* 淘汰：分组框与标签变红，组内数据行标红压暗 */
          tl.to(group.boxes, {
            borderColor: '#ef4444', backgroundColor: 'rgba(239,68,68,.10)',
            boxShadow: '0 0 0 3px rgba(239,68,68,.26)', duration: 0.24
          });
          var labels = group.boxes.map(function (b) { return b.querySelector('.box-label'); }).filter(Boolean);
          if (labels.length) tl.to(labels, { backgroundColor: '#ef4444', duration: 0.2 });
          var rows = (group.rows || []).map(function (r) { return this.srcRow(group.t || 0, r); }, this).filter(Boolean);
          if (rows.length) {
            tl.to(rows, {
              backgroundColor: '#fee2e2', boxShadow: 'inset 3px 0 0 #ef4444', opacity: 0.42, duration: 0.26
            });
          }
        }
      }
      hold(tl, 0.34);
      return [this.label(tl, base + '_having_verdict')];
    },
    havingClear: function (tl, s, base) {
      var bubble = this.havingBubbles && this.havingBubbles[s.key];
      if (bubble) tl.to(bubble, { opacity: 0, x: -6, duration: 0.16 });
      if (s.pass) {
        var group = (this.groupRegistry || [])[s.g];
        if (group && group.boxes && group.boxes.length) {
          tl.to(group.boxes, { boxShadow: '0 0 0 0 rgba(34,197,94,0)', duration: 0.2 });
        }
      }
      hold(tl, 0.1);
      return [this.label(tl, base + '_having_clear')];
    },

    /* 结果表整体淡入（聚合 / 子查询场景） */
    resultFade: function (tl, s, base) {
      var rows = this.resRows();
      if (!rows.length) return [];
      tl.to(rows, { opacity: 1, y: 0, duration: 0.3, stagger: 0.07 });
      return [this.label(tl, base + '_result')];
    },

    /* 9. ORDER BY 排序：高亮排序依据列 → 待排序行抬升 → 滑动到新位置 → 落定
       约定：结果表 DOM 按“排序前（投影）顺序”排列，order[新位置] = 原 DOM 行号 */
    sortReorder: function (tl, s, base) {
      var isSource = s.target === 'source';
      var rows = isSource ? this.srcRows(s.t || 0) : this.resRows();
      if (!rows.length || !s.order) return [];
      var order = s.order;
      var names = [];
      var cols = s.cols || (s.col !== undefined && s.col !== null ? [s.col] : []);
      var panel = isSource ? null : this.stage.querySelector('.result-col');
      var tag = null;
      var colCells = [];

      /* 9.1 高亮排序依据列（表头 + 整列）并标注排序方向 */
      if (!isSource && cols.length) {
        cols.forEach(function (c) {
          var hdr = this.resHeader(c);
          if (hdr) colCells.push(hdr);
          rows.forEach(function (_, r) {
            var cell = this.resCell(r, c);
            if (cell) colCells.push(cell);
          }, this);
        }, this);
      }
      if (panel && s.label) {
        tag = document.createElement('div');
        tag.className = 'sort-float';
        tag.textContent = s.label;
        panel.appendChild(tag);
        gsap.set(tag, { opacity: 0, y: -4 });
      }
      if (colCells.length || tag) {
        if (colCells.length) tl.to(colCells, { boxShadow: 'inset 0 0 0 100px rgba(245,158,11,.30)', duration: 0.22, stagger: 0.012 });
        if (tag) tl.to(tag, { opacity: 1, y: 0, duration: 0.22 });
        names.push(this.label(tl, base + '_order_col'));
        hold(tl, 0.42);
      }

      /* 9.2 计算位移：原位置 i → 新位置 order.indexOf(i) */
      var h = rows[0].getBoundingClientRect().height || 30;
      var movers = [];
      rows.forEach(function (row, i) {
        var newPos = order.indexOf(i);
        row._sortY = newPos < 0 ? 0 : (newPos - i) * h;
        if (Math.abs(row._sortY) > 0.5) movers.push(row);
      });

      /* 9.3 抬升要移动的行（浅蓝底 + 轻微放大），再滑到新位置 */
      if (movers.length) {
        tl.to(movers, { scale: 1.025, backgroundColor: '#eff6ff', duration: 0.16, stagger: 0.015 });
        names.push(this.label(tl, base + '_lift'));
        tl.to(rows, {
          y: function (i, el) { return el._sortY; },
          duration: 0.8, ease: 'power3.inOut', stagger: 0.035
        });
        names.push(this.label(tl, base + '_reorder'));
        hold(tl, 0.18);
        tl.to(movers, { scale: 1, backgroundColor: '#ffffff', duration: 0.22, stagger: 0.015 });
      } else {
        names.push(this.label(tl, base + '_reorder'));
      }

      /* 9.4 落定：排序列闪一下绿色确认，清除高亮与标题标签 */
      if (colCells.length) {
        tl.to(colCells, { boxShadow: 'inset 0 0 0 100px rgba(34,197,94,.24)', duration: 0.16, stagger: 0.01 });
        names.push(this.label(tl, base + '_settle'));
        hold(tl, 0.28);
        tl.to(colCells, { boxShadow: 'inset 0 0 0 100px rgba(0,0,0,0)', duration: 0.2 });
      }
      if (tag) tl.to(tag, { opacity: 0, y: -4, duration: 0.2 });
      return names;
    },

    /* 10. LIMIT / OFFSET 截断 */
    limitCut: function (tl, s, base) {
      var names = [];
      (s.skip || []).forEach(function (i) {
        var row = this.resRow(i);
        if (row) tl.to(row, { opacity: 0.28, backgroundColor: '#fee2e2', boxShadow: 'inset 3px 0 0 #ef4444', duration: 0.28 });
      }, this);
      names.push(this.label(tl, base + '_cut'));
      hold(tl, 0.2);
      (s.keep || []).forEach(function (i) {
        var row = this.resRow(i);
        if (row) tl.to(row, { boxShadow: 'inset 3px 0 0 #22c55e', duration: 0.2 });
      }, this);
      names.push(this.label(tl, base + '_keep'));
      return names;
    },

    /* 11. 集合运算 UNION / INTERSECT / EXCEPT */
    setUnion: function (tl, s, base) { return this.primitives._setOp.call(this, tl, s, base); },
    setIntersect: function (tl, s, base) { return this.primitives._setOp.call(this, tl, s, base); },
    setExcept: function (tl, s, base) { return this.primitives._setOp.call(this, tl, s, base); },
    _setOp: function (tl, s, base) {
      var names = [];
      (s.excluded || []).forEach(function (x, i) {
        var row = this.srcRow(x.t, x.r);
        if (row) tl.to(row, { opacity: 0.32, backgroundColor: '#fee2e2', duration: 0.22 });
        names.push(this.label(tl, base + '_ex' + i));
      }, this);
      (s.pairs || []).forEach(function (p, i) {
        var cell = this.srcCell(p.t, p.r, p.c || 0);
        var to = this.resCell(p.res, 0);
        if (cell && to) {
          var path = this._line(cell, to, p.dup ? 'purple' : 'blue');
          tl.to(path, { strokeDashoffset: 0, duration: 0.35, ease: 'none' });
        }
        if (this.resRow(p.res)) tl.to(this.resRow(p.res), { opacity: 1, y: 0, duration: 0.22 });
        names.push(this.label(tl, base + '_op' + i));
      }, this);
      return names;
    },

    /* 12. 窗口分区 / 帧 */
    windowPartition: function (tl, s, base) {
      var names = [];
      (s.partitions || []).forEach(function (p, i) {
        var rows = (p.rows || []).map(function (r) { return this.srcRow(s.t || 0, r); }, this).filter(Boolean);
        if (!rows.length) return;
        var box = this._boxes(rows, 'partition-box', p.label || ('PARTITION ' + (i + 1)));
        tl.to(box, { opacity: 1, duration: 0.28 });
        names.push(this.label(tl, base + '_p' + i));
        hold(tl, 0.14);
      }, this);
      return names;
    },
    windowFrame: function (tl, s, base) {
      var names = [];
      var prevBox = null, prevBadge = null;
      (s.frames || []).forEach(function (f, i) {
        var rows = (f.rows || []).map(function (r) { return this.srcRow(s.t || 0, r); }, this).filter(Boolean);
        if (!rows.length) return;
        var box = this._boxes(rows, 'frame-box', f.label || ('FRAME ' + (i + 1)));
        tl.to(box, { opacity: 1, duration: 0.24 });
        if (prevBox) tl.to(prevBox, { opacity: 0, duration: 0.18 });
        var badge = this._badge(rows[0], f.value || '');
        tl.to(badge, { opacity: 1, scale: 1, duration: 0.24, ease: 'back.out(2)' });
        if (prevBadge) tl.to(prevBadge, { opacity: 0, duration: 0.18 });
        names.push(this.label(tl, base + '_f' + i));
        hold(tl, 0.2);
        prevBox = box; prevBadge = badge;
      }, this);
      return names;
    },

    /* 13. 子查询 / CTE 独立小舞台 */
    subqueryStage: function (tl, s, base) {
      var host = this.layer('subquery');
      var cols = s.columns || ['result'];
      var rows = s.rows || [];
      var head = cols.map(function (c, i) { return '<th data-c="' + i + '">' + esc(c) + '</th>'; }).join('');
      var body = rows.map(function (row, r) {
        return '<tr data-sr="' + r + '">' + cols.map(function (_, c) { return '<td>' + cellText(row[c]) + '</td>'; }).join('') + '</tr>';
      }).join('');
      host.innerHTML = '<div class="table-panel"><div class="table-title"><span>' + esc(s.title || '子查询') +
        '</span><span class="tag">临时表</span></div><table class="data"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>';
      var panel = host.querySelector('.table-panel');
      var innerRows = Array.prototype.slice.call(host.querySelectorAll('tr[data-sr]'));
      gsap.set(panel, { opacity: 0, x: -16 });
      gsap.set(innerRows, { opacity: 0, x: -10 });
      tl.to(panel, { opacity: 1, x: 0, duration: 0.26 });
      tl.to(innerRows, { opacity: 1, x: 0, duration: 0.24, stagger: 0.08 });
      var l1 = this.label(tl, base + '_inner');
      hold(tl, 0.26);
      (s.matches || []).forEach(function (m, i) {
        var row = this.srcRow(m.t || 0, m.r);
        if (row) tl.to(row, { backgroundColor: '#f3e8ff', boxShadow: 'inset 3px 0 0 #a855f7', duration: 0.22 });
        this.label(tl, base + '_m' + i);
      }, this);
      if (s.resultRow !== undefined && s.resultRow !== null) {
        tl.to(this.resRow(s.resultRow), { opacity: 1, y: 0, duration: 0.24 });
        return [l1, this.label(tl, base + '_result')];
      }
      return [l1];
    },

    /* 14. 当前实际执行阶段 */
    executionOrderBadge: function (tl, s, base) {
      var self = this;
      tl.call(function () {
        self.setBadge(s.phase);
        self.highlightToken(s.token);
      });
      hold(tl, 0.2);
      return [this.label(tl, base + '_phase')];
    },

    /* 辅助：通用行标记（CASE / EXISTS / 条件聚合等） */
    rowMark: function (tl, s, base) {
      var row = this.srcRow(s.t || 0, s.r);
      if (!row) return [];
      tl.to(row, {
        backgroundColor: s.color || '#eef2ff',
        boxShadow: 'inset 3px 0 0 ' + (s.bar || '#6366f1'),
        duration: 0.24
      });
      if (s.expr) {
        var cell = this.srcCell(s.t || 0, s.r, s.c || 0);
        var bubble = document.createElement('div');
        bubble.className = 'compare-bubble';
        bubble.innerHTML = '<span class="bubble-expr">' + esc(s.expr) + '</span>' +
          (s.result ? '<span class="bubble-verdict pass">' + esc(s.result) + '</span>' : '');
        this.layer('bubbles').appendChild(bubble);
        var r = this.rectOf(cell);
        bubble.style.left = (r.right + 10) + 'px';
        bubble.style.top = r.cy + 'px';
        var key = 'm-' + (s.t || 0) + '-' + s.r + '-' + base;
        this.bubbles[key] = bubble;
        gsap.set(bubble, { yPercent: -50, opacity: 0, scale: 0.85 });
        tl.to(bubble, { opacity: 1, scale: 1, duration: 0.22 });
        if (s.result) tl.to(bubble.querySelector('.bubble-verdict'), { opacity: 1, duration: 0.14 });
        hold(tl, 0.3);
        this.bubbles[key] = bubble;
        tl.to(bubble, { opacity: 0, duration: 0.16 });
      }
      return [this.label(tl, base + '_mark')];
    }
  };

  global.SQLEngine = Engine;
})(window);
