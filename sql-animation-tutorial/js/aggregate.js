/* =====================================================================
 * aggregate.js — 聚合函数动画步骤生成器
 * 把每个聚合函数拆成一段可读的“计算过程”：
 *   aggOpen（展开计算台/高亮参与计算的行或列）
 *   → aggRow × N（逐行读取值 → 更新中间结果，一行一个微步骤）
 *   → aggDone（展示公式 → 结果飞入结果格）
 * 支持 COUNT(*) / COUNT(col) / SUM / AVG / MIN / MAX，其余函数退化为逐行扫描。
 * ===================================================================== */
(function (global) {
  'use strict';

  var HINTS = {
    countstar: '逐行数数：每一行算 1 个',
    count: '忽略 NULL，只数有值的行',
    sum: '逐行读取，累加到总和',
    avg: '逐行累加求和 → 再除以个数',
    min: '打擂台：遇到更小的值才替换',
    max: '打擂台：遇到更大的值才替换',
    other: '逐行读取参与计算'
  };

  var SEED_LABELS = {
    countstar: '已数行数', count: '有效个数', sum: '累计和', avg: '累计和',
    min: '当前最小', max: '当前最大', other: '当前值'
  };

  var seq = 0;

  function round2(n) { return Math.round(Number(n) * 100) / 100; }

  function fmt(n) {
    if (n === null || n === undefined) return 'NULL';
    if (typeof n === 'number') {
      return Math.abs(n - Math.round(n)) < 1e-9 ? String(Math.round(n)) : String(round2(n));
    }
    return String(n);
  }

  function isNull(v) { return v === null || v === undefined; }

  function sumOf(vals) {
    return vals.reduce(function (a, b) { return a + Number(b); }, 0);
  }

  function compute(kind, vals) {
    var nums = vals.filter(function (v) { return !isNull(v); });
    switch (kind) {
      case 'countstar': return vals.length;
      case 'count': return nums.length;
      case 'sum': return nums.length ? sumOf(nums) : null;
      case 'avg': return nums.length ? round2(sumOf(nums) / nums.length) : null;
      case 'min': return nums.length ? nums.reduce(function (a, b) { return Number(a) < Number(b) ? a : b; }) : null;
      case 'max': return nums.length ? nums.reduce(function (a, b) { return Number(a) > Number(b) ? a : b; }) : null;
      default: return null;
    }
  }

  function buildOne(spec, seqNo, total) {
    var kind = spec.kind || 'sum';
    var rows = spec.rows || [];
    var vals = spec.vals || [];
    var labels = spec.rowLabels || rows.map(function (_, k) { return '第' + (k + 1) + '行'; });
    var key = spec.key || ('agg' + (++seq));
    var value = spec.value !== undefined ? spec.value : compute(kind, vals);
    var expr = spec.expr || '';
    var isExtreme = kind === 'min' || kind === 'max';

    var initRun = isExtreme ? '—' : '0';
    var initNote = kind === 'countstar' ? '从 0 开始逐行计数'
      : kind === 'count' ? '从 0 开始，NULL 不计数'
      : isExtreme ? '从第一个值开始打擂台'
      : kind === 'other' ? '逐行扫描'
      : '从 0 开始逐行累加';

    var runNotes = [];
    var running = 0, best = null, bestTrace = [], count = 0;

    for (var k = 0; k < vals.length; k++) {
      var v = vals[k];
      var nm = labels[k];
      var verdict, runText, note;

      if (kind === 'countstar') {
        count++;
        verdict = 'add'; runText = String(count);
        note = '第' + (k + 1) + '行 ' + nm + ' → 计数 ' + count;
      } else if (kind === 'count') {
        if (isNull(v)) {
          verdict = 'skip'; runText = String(count);
          note = nm + ' 是 NULL → 跳过，不计数';
        } else {
          count++; verdict = 'add'; runText = String(count);
          note = nm + ' 有值 → 计数 ' + count;
        }
      } else if (kind === 'sum' || kind === 'avg') {
        if (isNull(v)) {
          verdict = 'skip'; runText = fmt(running);
          note = nm + ' 是 NULL → 跳过';
        } else {
          running = round2(running + Number(v));
          verdict = 'add'; runText = fmt(running);
          note = nm + ' +' + fmt(v) + ' → ' + fmt(running);
        }
      } else if (isExtreme) {
        if (best === null) {
          best = v; bestTrace.push(v); verdict = 'replace'; runText = fmt(best);
          note = nm + ' ' + fmt(v) + ' → 初始' + (kind === 'min' ? '最小' : '最大') + ' ' + fmt(best);
        } else if (isNull(v)) {
          verdict = 'skip'; runText = fmt(best);
          note = nm + ' 是 NULL → 跳过';
        } else {
          var a = Number(v), b = Number(best);
          var isBetter = kind === 'min' ? a < b : a > b;
          if (isBetter) {
            var prev = best;
            best = v; bestTrace.push(v);
            verdict = 'replace'; runText = fmt(best);
            note = nm + ' ' + fmt(v) + (kind === 'min' ? ' < ' : ' > ') + fmt(prev) + ' → 更新为 ' + fmt(best);
          } else {
            verdict = 'keep'; runText = fmt(best);
            var rel = a === b ? ' = ' : (kind === 'min' ? ' > ' : ' < ');
            note = nm + ' ' + fmt(v) + rel + fmt(best) + ' → 保留 ' + fmt(best);
          }
        }
      } else {
        verdict = 'add'; runText = fmt(v);
        note = nm + ' → ' + fmt(v);
      }

      runNotes.push({ label: SEED_LABELS[kind] || '中间值', runText: runText, note: note, verdict: verdict });
    }

    /* 最终公式说明 */
    var nonNull = vals.filter(function (v) { return !isNull(v); });
    var formula = '';
    if (kind === 'countstar') {
      formula = '共数了 ' + vals.length + ' 行（COUNT(*) 数的是行数）';
    } else if (kind === 'count') {
      formula = '非 NULL 的行共 ' + nonNull.length + ' 个（NULL 不计入）';
    } else if (kind === 'sum') {
      formula = nonNull.map(fmt).join(' + ') + ' = ' + fmt(value);
    } else if (kind === 'avg') {
      formula = fmt(nonNull.length ? sumOf(nonNull) : 0) + ' ÷ ' + nonNull.length + ' 个值 = ' + fmt(value);
    } else if (isExtreme) {
      formula = '更新轨迹：' + bestTrace.map(fmt).join(' → ') + '，最终 ' + fmt(value);
    } else {
      formula = spec.formula || '';
    }
    var resultText = expr + ' = ' + fmt(value);

    var open = {
      type: 'aggOpen', key: key, seq: seqNo, total: total,
      expr: expr, kind: kind, hint: spec.hint || HINTS[kind] || HINTS.other,
      groupLabel: spec.groupLabel || null,
      t: spec.t || 0,
      col: spec.col === undefined ? null : spec.col,
      rows: rows.slice(), vals: vals.slice(), rowLabels: labels.slice(),
      chipLabels: spec.chipLabels || vals.map(function (v) { return isNull(v) ? 'NULL' : fmt(v); }),
      initLabel: SEED_LABELS[kind] || '中间值',
      initRun: initRun, initNote: initNote,
      runNotes: runNotes,
      resultText: resultText, formula: formula,
      resultRow: spec.resultRow === undefined ? 0 : spec.resultRow,
      resultCol: spec.resultCol === undefined ? 0 : spec.resultCol
    };

    var out = [open];
    for (var j = 0; j < runNotes.length; j++) {
      out.push({
        type: 'aggRow', key: key, k: j, t: spec.t || 0, r: rows[j],
        col: open.col, verdict: runNotes[j].verdict
      });
    }
    out.push({
      type: 'aggDone', key: key, t: spec.t || 0,
      resultRow: open.resultRow, resultCol: open.resultCol,
      valueText: resultText
    });
    return out;
  }

  /* specs: [{ expr, kind, col, rows, vals, rowLabels, chipLabels, hint, t,
   *           resultRow, resultCol, groupLabel, value, formula }]
   * opts: { total, seqStart } */
  function steps(specs, opts) {
    opts = opts || {};
    var total = opts.total || specs.length;
    var start = opts.seqStart || 1;
    var out = [];
    specs.forEach(function (spec, i) {
      out = out.concat(buildOne(spec, start + i, total));
    });
    return out;
  }

  global.AggregateKit = {
    steps: steps,
    compute: compute,
    hints: HINTS,
    seedLabels: SEED_LABELS,
    fmt: fmt
  };
})(window);
