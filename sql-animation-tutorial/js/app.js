/* =====================================================================
 * app.js — 页面壳、课程切换、SQL 解析、回放控制
 * ===================================================================== */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var lessons = window.LESSONS || [];
  var current = null;
  var engine = null;
  var currentSQL = null;

  /* ---------------- 工具 ---------------- */
  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  var KEYWORDS = [
    'UNION ALL', 'GROUP BY', 'ORDER BY', 'PARTITION BY', 'ROWS BETWEEN',
    'DENSE_RANK', 'ROW_NUMBER', 'INNER JOIN', 'LEFT JOIN', 'FULL JOIN', 'RIGHT JOIN',
    'CURRENT ROW', 'UNBOUNDED PRECEDING', 'UNBOUNDED FOLLOWING',
    'SELECT', 'DISTINCT', 'WHERE', 'FROM', 'HAVING', 'LIMIT', 'OFFSET', 'BETWEEN',
    'LIKE', 'JOIN', 'AND', 'OR', 'NOT', 'NULL', 'CASE', 'WHEN', 'THEN', 'ELSE',
    'END', 'WITH', 'RECURSIVE', 'AS', 'ON', 'IN', 'IS', 'UNION', 'INTERSECT',
    'EXCEPT', 'EXISTS', 'ASC', 'DESC', 'OVER', 'COUNT', 'SUM', 'AVG', 'MIN',
    'MAX', 'FILTER', 'LAG', 'LEAD', 'RANK', 'PRECEDING', 'FOLLOWING', 'ROW'
  ].sort(function (a, b) { return b.length - a.length; });

  var KW_RE = new RegExp('(--[^\\n]*)|(\'(?:[^\']|\'\')*\')|(\\b\\d+(?:\\.\\d+)?\\b)|(' +
    KEYWORDS.map(function (k) { return k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'); }).join('|') + ')', 'gi');

  /* SQL 展示：保留原始书写顺序，给关键字加执行顺序角标 */
  function renderSQL(sql) {
    var out = '', last = 0, m;
    KW_RE.lastIndex = 0;
    while ((m = KW_RE.exec(sql)) !== null) {
      out += esc(sql.slice(last, m.index));
      if (m[1]) {
        out += '<span class="tok-comment">' + esc(m[1]) + '</span>';
      } else if (m[2]) {
        out += '<span class="tok-str">' + esc(m[2]) + '</span>';
      } else if (m[3]) {
        out += '<span class="tok-num">' + esc(m[3]) + '</span>';
      } else {
        var kw = m[4].toUpperCase().replace(/\s+/g, ' ');
        var order = current.executionOrder && current.executionOrder[kw];
        var cj = current.clauseJumps && current.clauseJumps[kw];
        var cls = 'tok-kw' + (cj ? ' clause-link' : '');
        var mark = order ? '<span class="tok-mark">' + order + '</span>' : '<span class="tok-mark"></span>';
        out += '<span class="' + cls + '" data-kw="' + esc(kw) + '"' + (cj ? ' data-jump="' + esc(cj) + '"' : '') + '>' +
          esc(m[4]) + mark + '</span>';
      }
      last = KW_RE.lastIndex;
    }
    out += esc(sql.slice(last));
    $('sqlDisplay').innerHTML = out;

    var links = $('sqlDisplay').querySelectorAll('.clause-link');
    for (var i = 0; i < links.length; i++) {
      links[i].addEventListener('click', function () {
        var label = this.dataset.jump;
        if (!engine || !engine.tl || !engine.tl.labels[label]) return;
        engine.pause();
        engine.seekProgress(engine.tl.labels[label] / engine.tl.duration());
      });
    }
  }

  function renderOrderCompare() {
    var exec = current.executionOrder || {};
    var writeOrder = ['WITH', 'SELECT', 'FROM', 'JOIN', 'WHERE', 'GROUP BY', 'HAVING',
      'DISTINCT', 'ORDER BY', 'LIMIT', 'OFFSET'].filter(function (k) { return exec[k]; });
    var realOrder = Object.keys(exec).filter(function (k, i, arr) {
      return arr.indexOf(k) === i;
    }).sort(function (a, b) { return exec[a] - exec[b]; });
    $('orderCompare').innerHTML =
      '<div class="order-col"><h4>书写顺序（人写的）</h4>' +
        writeOrder.map(function (k) { return '<span class="order-chip">' + esc(k) + '</span>'; }).join('') +
      '</div><div class="order-col"><h4>实际执行顺序（数据库算的）</h4>' +
        realOrder.map(function (k) { return '<span class="order-chip real">' + exec[k] + ' ' + esc(k) + '</span>'; }).join('') +
      '</div>';
  }

  function renderTOC() {
    var basic = '', adv = '';
    lessons.forEach(function (l) {
      var html = '<div class="toc-item" data-id="' + l.id + '"><span class="toc-num">' +
        String(l.id).padStart(2, '0') + '</span><span>' + esc(l.title) + '</span></div>';
      if (l.group === 'basic') basic += html; else adv += html;
    });
    $('tocBasic').innerHTML = basic;
    $('tocAdvanced').innerHTML = adv;
    var items = document.querySelectorAll('.toc-item');
    for (var i = 0; i < items.length; i++) {
      items[i].addEventListener('click', function () {
        selectLesson(parseInt(this.dataset.id, 10));
      });
    }
  }

  function markTOC(id) {
    var items = document.querySelectorAll('.toc-item');
    for (var i = 0; i < items.length; i++) {
      items[i].classList.toggle('active', parseInt(items[i].dataset.id, 10) === id);
    }
  }

  /* ---------------- AST → 表达式（保留 AND/OR 结构） ---------------- */
  function colName(node) {
    if (!node) return '';
    if (node.type === 'column_ref') return (node.table ? node.table + '.' : '') + node.column;
    return '';
  }
  function literal(node) {
    if (!node) return '';
    if (node.type === 'string' || node.type === 'single_quote_string') return "'" + node.value + "'";
    return String(node.value);
  }
  function funcName(node) {
    var n = node && node.name;
    if (n && n.name && n.name[0]) return String(n.name[0].value || '').toUpperCase();
    if (typeof n === 'string') return n.toUpperCase();
    return '';
  }
  function funcArgs(node) {
    return (node && node.args && node.args.value) || [];
  }
  function exprString(node) {
    if (!node) return '?';
    switch (node.type) {
      case 'column_ref': return colName(node);
      case 'number':
      case 'string':
      case 'single_quote_string': return literal(node);
      case 'null': return 'NULL';
      case 'star': return '*';
      case 'bool': return String(node.value);
      case 'expr_list': return '(' + (node.value || []).map(exprString).join(', ') + ')';
      case 'unary_expr':
        return '(' + String(node.operator || 'NOT').toUpperCase() + ' ' + exprString(node.expr) + ')';
      case 'function': {
        var fn = funcName(node), fa = funcArgs(node);
        if (fn === 'NOT') return '(NOT ' + exprString(fa[0]) + ')';
        return fn + '(' + fa.map(exprString).join(', ') + ')';
      }
      case 'aggr_func':
        return String(node.name || '?').toUpperCase() + '(' + (node.args && node.args.expr ? exprString(node.args.expr) : '*') + ')';
      case 'binary_expr': {
        var op = String(node.operator || '?').toUpperCase();
        var l = exprString(node.left), r = exprString(node.right);
        if (op === 'AND' || op === 'OR') return '(' + l + ' ' + op + ' ' + r + ')';
        if (op === 'IN' || op === 'NOT IN') return l + ' ' + op + ' ' + r;
        if (op === 'BETWEEN' || op === 'NOT BETWEEN') {
          var vals = node.right && node.right.value ? node.right.value : [];
          return l + ' ' + op + ' ' + exprString(vals[0]) + ' AND ' + exprString(vals[1]);
        }
        if (op === 'IS' || op === 'IS NOT') return l + ' ' + op + ' ' + r;
        return l + ' ' + op + ' ' + r;
      }
      default:
        if (node.expr) return exprString(node.expr);
        return '?';
    }
  }

  function evalExpr(node, row, colMap) {
    if (!node) return true;
    switch (node.type) {
      case 'column_ref': {
        var idx = colMap[node.column];
        return idx === undefined ? undefined : row[idx];
      }
      case 'number':
      case 'string':
      case 'single_quote_string': return node.value;
      case 'null': return null;
      case 'star': return '*';
      case 'bool': return Boolean(node.value);
      case 'expr_list': return (node.value || []).map(function (n) { return evalExpr(n, row, colMap); });
      case 'function': {
        var fn = funcName(node), fa = funcArgs(node);
        if (fn === 'NOT') return !evalExpr(fa[0], row, colMap);
        return true;
      }
      case 'unary_expr': {
        var op = String(node.operator || 'NOT').toUpperCase();
        var v = evalExpr(node.expr, row, colMap);
        if (op === 'NOT' || op === '!') return !v;
        if (op === '-') return -v;
        return v;
      }
      case 'binary_expr': {
        var o = String(node.operator || '').toUpperCase();
        var L = evalExpr(node.left, row, colMap);
        var R;
        if (o === 'AND') return Boolean(L) && Boolean(evalExpr(node.right, row, colMap));
        if (o === 'OR') return Boolean(L) || Boolean(evalExpr(node.right, row, colMap));
        if (o === 'IN' || o === 'NOT IN') {
          R = evalExpr(node.right, row, colMap);
          var arr = Array.isArray(R) ? R : [R];
          var hit = arr.some(function (x) { return x === L; });
          return o === 'IN' ? hit : !hit;
        }
        if (o === 'BETWEEN' || o === 'NOT BETWEEN') {
          R = evalExpr(node.right, row, colMap) || [];
          var ok = L >= R[0] && L <= R[1];
          return o === 'BETWEEN' ? ok : !ok;
        }
        if (o === 'IS' || o === 'IS NOT') {
          var isNull = R === null || (node.right && node.right.type === 'null');
          var res = isNull ? (L === null || L === undefined) : L === R;
          return o === 'IS NOT' ? !res : res;
        }
        if (o === 'LIKE' || o === 'NOT LIKE') {
          R = evalExpr(node.right, row, colMap);
          var pat = String(R === null || R === undefined ? '' : R)
            .replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.');
          var re = new RegExp('^' + pat + '$', 'i');
          var m = re.test(String(L === null || L === undefined ? '' : L));
          return o === 'LIKE' ? m : !m;
        }
        R = evalExpr(node.right, row, colMap);
        if (o === '=') return L === R;
        if (o === '>' || o === '>=') return o === '>' ? L > R : L >= R;
        if (o === '<' || o === '<=') return o === '<' ? L < R : L <= R;
        if (o === '<>' || o === '!=') return L !== R;
        return false;
      }
      default: return true;
    }
  }

  /* ---------------- AST → 结果 + 步骤 ---------------- */
  function colIndexFromNode(node, colMap) {
    if (!node) return 0;
    if (node.type === 'column_ref') {
      var i = colMap[node.column];
      return i === undefined ? 0 : i;
    }
    if (node.left) return colIndexFromNode(node.left, colMap);
    if (node.expr) return colIndexFromNode(node.expr, colMap);
    if (node.args && node.args.expr) return colIndexFromNode(node.args.expr, colMap);
    if (node.args && node.args.value && node.args.value[0]) return colIndexFromNode(node.args.value[0], colMap);
    if (node.value && Array.isArray(node.value) && node.value[0]) return colIndexFromNode(node.value[0], colMap);
    return 0;
  }

  /* 把 WHERE 拆成按书写顺序排列的原子条件（AND/OR 递归展开，NOT/BETWEEN/IN/LIKE 保持完整） */
  function collectAtoms(node, out) {
    if (!node) return out;
    if (node.type === 'binary_expr') {
      var op = String(node.operator || '').toUpperCase();
      if (op === 'AND' || op === 'OR') {
        collectAtoms(node.left, out);
        collectAtoms(node.right, out);
        return out;
      }
    }
    out.push(node);
    return out;
  }

  /* 判断聚合函数类型：COUNT(*) / COUNT(col) / SUM / AVG / MIN / MAX / 其他 */
  function aggrInfo(node, colMap) {
    var name = String(node.name || '').toUpperCase();
    var arg = node.args && node.args.expr;
    var star = !arg || arg.type === 'star' || (arg.type === 'column_ref' && arg.column === '*');
    var col = null;
    if (!star && arg && arg.type === 'column_ref' && colMap[arg.column] !== undefined) col = colMap[arg.column];
    var kind = 'other';
    if (name === 'COUNT') kind = star ? 'countstar' : (col === null ? 'countstar' : 'count');
    else if (name === 'SUM') kind = 'sum';
    else if (name === 'AVG') kind = 'avg';
    else if (name === 'MIN') kind = 'min';
    else if (name === 'MAX') kind = 'max';
    return { kind: kind, col: star ? null : col };
  }

  function aggregate(node, rows, colMap) {
    var name = String(node.name || '').toUpperCase();
    var arg = node.args && node.args.expr;
    var vals;
    if (!arg || arg.type === 'star' || (arg.type === 'column_ref' && arg.column === '*')) {
      vals = rows.map(function () { return 1; });
    } else {
      var idx = colMap[arg.column];
      vals = rows.map(function (r) { return idx === undefined ? null : r[idx]; })
        .filter(function (v) { return v !== null && v !== undefined; });
    }
    if (name === 'COUNT') return vals.length;
    if (!vals.length) return null;
    if (name === 'SUM') return vals.reduce(function (a, b) { return a + Number(b); }, 0);
    if (name === 'AVG') return Math.round(vals.reduce(function (a, b) { return a + Number(b); }, 0) / vals.length * 100) / 100;
    if (name === 'MIN') return vals.reduce(function (a, b) { return a < b ? a : b; });
    if (name === 'MAX') return vals.reduce(function (a, b) { return a > b ? a : b; });
    return null;
  }

  /* HAVING：在“分组”维度上求值。ctx = { rows: 组内原始行, rep: 组代表行, colMap, aliasMap }
   * 聚合函数按组内行计算，分组列取组代表行的值，SELECT 别名解析回对应表达式 */
  function evalGroupExpr(node, ctx) {
    if (!node) return true;
    switch (node.type) {
      case 'column_ref': {
        var alias = ctx.aliasMap && ctx.aliasMap[String(node.column || '').toLowerCase()];
        if (alias !== undefined) return evalGroupExpr(alias, ctx);
        var idx = ctx.colMap[node.column];
        if (idx === undefined) return null;
        return ctx.rep ? ctx.rep[idx] : null;
      }
      case 'aggr_func': return aggregate(node, ctx.rows, ctx.colMap);
      case 'number':
      case 'string':
      case 'single_quote_string': return node.value;
      case 'null': return null;
      case 'bool': return Boolean(node.value);
      case 'expr_list': return (node.value || []).map(function (n) { return evalGroupExpr(n, ctx); });
      case 'function': {
        var fn = funcName(node), fa = funcArgs(node);
        if (fn === 'NOT') return !evalGroupExpr(fa[0], ctx);
        return true;
      }
      case 'unary_expr': {
        var uop = String(node.operator || 'NOT').toUpperCase();
        var uv = evalGroupExpr(node.expr, ctx);
        if (uop === 'NOT' || uop === '!') return !uv;
        if (uop === '-') return -uv;
        return uv;
      }
      case 'binary_expr': {
        var o = String(node.operator || '').toUpperCase();
        var L = evalGroupExpr(node.left, ctx), R;
        if (o === 'AND') return Boolean(L) && Boolean(evalGroupExpr(node.right, ctx));
        if (o === 'OR') return Boolean(L) || Boolean(evalGroupExpr(node.right, ctx));
        if (o === 'IN' || o === 'NOT IN') {
          R = evalGroupExpr(node.right, ctx);
          var arr = Array.isArray(R) ? R : [R];
          var hit = arr.some(function (x) { return x === L; });
          return o === 'IN' ? hit : !hit;
        }
        if (o === 'BETWEEN' || o === 'NOT BETWEEN') {
          R = evalGroupExpr(node.right, ctx) || [];
          var okb = L >= R[0] && L <= R[1];
          return o === 'BETWEEN' ? okb : !okb;
        }
        if (o === 'IS' || o === 'IS NOT') {
          R = evalGroupExpr(node.right, ctx);
          var isNull = R === null || (node.right && node.right.type === 'null');
          var resIs = isNull ? (L === null || L === undefined) : L === R;
          return o === 'IS NOT' ? !resIs : resIs;
        }
        if (o === 'LIKE' || o === 'NOT LIKE') {
          R = evalGroupExpr(node.right, ctx);
          var pat = String(R === null || R === undefined ? '' : R)
            .replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.');
          var liked = new RegExp('^' + pat + '$', 'i').test(String(L === null || L === undefined ? '' : L));
          return o === 'LIKE' ? liked : !liked;
        }
        R = evalGroupExpr(node.right, ctx);
        if (o === '=') return L === R;
        if (o === '>') return L > R;
        if (o === '>=') return L >= R;
        if (o === '<') return L < R;
        if (o === '<=') return L <= R;
        if (o === '<>' || o === '!=') return L !== R;
        return false;
      }
      default: return true;
    }
  }

  /* HAVING 条件拆成“左值计算 → 代入比较”的可读片段，供气泡展示 */
  function groupCondParts(atom, ctx) {
    if (atom && atom.type === 'binary_expr') {
      var op = String(atom.operator || '').toUpperCase();
      if (op === 'AND' || op === 'OR') return { calc: exprString(atom), cmp: '' };
      var L = evalGroupExpr(atom.left, ctx);
      var lTxt = fmtVal(L);
      var calc = exprString(atom.left) + ' = ' + lTxt;
      var cmp;
      if (op === 'IN' || op === 'NOT IN') {
        var arr = evalGroupExpr(atom.right, ctx);
        cmp = lTxt + ' ' + op + ' (' + (Array.isArray(arr) ? arr : [arr]).map(fmtVal).join(', ') + ')';
      } else if (op === 'BETWEEN' || op === 'NOT BETWEEN') {
        var bb = evalGroupExpr(atom.right, ctx) || [];
        cmp = lTxt + ' ' + op + ' ' + fmtVal(bb[0]) + ' AND ' + fmtVal(bb[1]);
      } else {
        var R = evalGroupExpr(atom.right, ctx);
        cmp = lTxt + ' ' + op + ' ' + fmtVal(R);
      }
      return { calc: calc, cmp: cmp };
    }
    return { calc: exprString(atom), cmp: fmtVal(evalGroupExpr(atom, ctx)) };
  }

  function circ(n) { return '①②③④⑤⑥⑦⑧⑨'[n - 1] || ('(' + n + ')'); }
  function fmtVal(v) { return v === null || v === undefined ? 'NULL' : String(v); }

  function buildFromAST(ast, lesson) {
    var srcTable = null;
    var fromName = ast.from && ast.from[0] && ast.from[0].table;
    (lesson.tables || []).forEach(function (t) {
      if (t.name.toLowerCase() === String(fromName).toLowerCase()) srcTable = t;
    });
    if (!srcTable) srcTable = lesson.tables && lesson.tables[0];
    if (!srcTable) throw new Error('找不到对应的数据表（' + fromName + '）');

    var colMap = {};
    srcTable.columns.forEach(function (c, i) { colMap[c] = i; });
    var nameIdx = colMap.name !== undefined ? colMap.name : (colMap.title !== undefined ? colMap.title : -1);

    var rows = srcTable.rows.slice();
    var steps = [];

    var cols0 = ast.columns || [];
    var hasAggrFlag = cols0.some(function (c) { return c.expr && c.expr.type === 'aggr_func'; });
    var gb0 = ast.groupby || [];
    if (!Array.isArray(gb0)) gb0 = gb0.columns || [];
    var execOrder = O_FALLBACK(ast, gb0.length > 0, hasAggrFlag);

    steps.push({ type: 'executionOrderBadge', phase: '① FROM — ' + srcTable.name, token: 'FROM' });
    steps.push({ type: 'tableEnter' });

    if (ast.where) {
      var cell = colIndexFromNode(ast.where, colMap);
      steps.push({ type: 'executionOrderBadge', phase: circ(execOrder.WHERE) + ' WHERE ' + exprString(ast.where), token: 'WHERE' });
      var atoms = collectAtoms(ast.where, []);
      rows.forEach(function (row, r) {
        var ok = !!evalExpr(ast.where, row, colMap);
        steps.push({ type: 'rowScan', t: 0, r: r });
        atoms.forEach(function (atom, k) {
          var ac = colIndexFromNode(atom, colMap);
          var aok = !!evalExpr(atom, row, colMap);
          var key = 'cond-0-' + r + '-' + k;
          var op = atom.type === 'binary_expr' ? String(atom.operator || '').toUpperCase() : '';
          if ((op === 'IN' || op === 'NOT IN') && atom.right && atom.right.type === 'expr_list') {
            var leftVal = evalExpr(atom.left, row, colMap);
            var inVals = (atom.right.value || []).map(function (n) { return evalExpr(n, row, colMap); });
            steps.push({ type: 'inProbe', t: 0, r: r, c: ac, expr: exprString(atom), column: exprString(atom.left),
              value: leftVal, values: inVals, result: aok, op: op, key: key });
            var stopped = false;
            inVals.forEach(function (v, vi) {
              if (stopped) return;
              var eq = v !== null && v !== undefined && leftVal !== null && leftVal !== undefined &&
                String(v).toLowerCase() === String(leftVal).toLowerCase();
              steps.push({ type: 'inTest', key: key, i: vi, eq: eq, stop: eq && vi < inVals.length - 1 });
              if (eq) stopped = true;
            });
            steps.push({ type: 'inVerdict', key: key, result: aok });
            steps.push({ type: 'inClear', key: key, t: 0, r: r, c: ac });
          } else if ((op === 'LIKE' || op === 'NOT LIKE') && atom.right &&
              (atom.right.type === 'string' || atom.right.type === 'single_quote_string')) {
            var leftVal2 = evalExpr(atom.left, row, colMap);
            steps.push({ type: 'likeProbe', t: 0, r: r, c: ac, expr: exprString(atom),
              pattern: String(atom.right.value), value: leftVal2,
              result: aok, matched: op === 'NOT LIKE' ? !aok : aok, op: op, key: key });
            steps.push({ type: 'likeMatch', key: key });
            steps.push({ type: 'likeVerdict', key: key, result: aok });
            steps.push({ type: 'likeClear', key: key, t: 0, r: r, c: ac });
          } else {
            steps.push({ type: 'condProbe', t: 0, r: r, c: ac, expr: exprString(atom), result: aok, key: key });
            steps.push({ type: 'condVerdict', key: key, result: aok });
            steps.push({ type: 'condClear', key: key, t: 0, r: r, c: ac });
          }
        });
        var parts = atoms.length > 1 ? atoms.map(function (atom, k) {
          return { text: exprString(atom), pass: !!evalExpr(atom, row, colMap) };
        }) : null;
        steps.push({ type: 'compareBubble', t: 0, r: r, c: cell, expr: exprString(ast.where), parts: parts, result: ok });
        steps.push({ type: ok ? 'rowKeep' : 'rowDrop', t: 0, r: r });
        steps.push({ type: 'bubbleHide', t: 0, r: r });
      });
      rows = rows.filter(function (row) { return !!evalExpr(ast.where, row, colMap); });
    }

    /* 列：普通列 + 聚合列 */
    var cols = ast.columns || [];
    var isStar = cols.length === 1 && cols[0].expr && cols[0].expr.type === 'column_ref' && cols[0].expr.column === '*';
    if (isStar) {
      cols = srcTable.columns.map(function (c) { return { expr: { type: 'column_ref', column: c }, as: null }; });
    }
    var outCols = cols.map(function (c) {
      return c.as || (c.expr && c.expr.type === 'aggr_func' ? exprString(c.expr) : colName(c.expr) || exprString(c.expr));
    });
    /* 表头先显示原列名，再由 renameHeader 动画改成别名 */
    var displayCols = cols.map(function (c) {
      return c.expr && c.expr.type === 'aggr_func' ? exprString(c.expr) : (colName(c.expr) || exprString(c.expr));
    });
    var renames = [];
    cols.forEach(function (c, i) {
      if (c.as && c.as !== displayCols[i]) renames.push({ c: i, from: displayCols[i], to: c.as });
    });
    var aggrCols = cols.filter(function (c) { return c.expr && c.expr.type === 'aggr_func'; });
    var gb = ast.groupby || [];
    if (!Array.isArray(gb)) gb = gb.columns || [];
    var groupCols = gb.map(function (g) { return g.column || (g.expr && g.expr.column); }).filter(Boolean);

    var resultRows;
    if (groupCols.length || aggrCols.length) {
      /* 聚合查询：不画投影连线，用分组折叠 + 聚合徽章 */
      steps.push({ type: 'executionOrderBadge', phase: circ(execOrder['GROUP BY']) + ' GROUP BY / 聚合', token: groupCols.length ? 'GROUP BY' : 'SELECT' });
      var groups;
      if (groupCols.length) {
        var map = {};
        rows.forEach(function (row) {
          var key = groupCols.map(function (g) { return row[colMap[g]]; }).join('|');
          (map[key] = map[key] || []).push(row);
        });
        groups = Object.keys(map).map(function (k) { return { key: k, rows: map[k] }; });
      } else {
        groups = [{ key: 'ALL', rows: rows }];
      }
      /* 每组先算出各列结果（GROUP BY 之后、HAVING 之前） */
      var allResultRows = groups.map(function (g) {
        return cols.map(function (c) {
          if (c.expr && c.expr.type === 'aggr_func') return aggregate(c.expr, g.rows, colMap);
          if (c.expr && c.expr.type === 'column_ref') return g.rows[0][colMap[c.expr.column]];
          return null;
        });
      });

      /* HAVING：在“分组”维度上求值，决定每组保留还是淘汰 */
      var aliasMap = {};
      cols.forEach(function (c) { if (c.as) aliasMap[String(c.as).toLowerCase()] = c.expr; });
      var groupCtx = function (gi) {
        return { rows: groups[gi].rows, rep: groups[gi].rows[0], colMap: colMap, aliasMap: aliasMap };
      };
      var havingExpr = ast.having || null;
      var keepFlag = groups.map(function (g, gi) {
        return havingExpr ? !!evalGroupExpr(havingExpr, groupCtx(gi)) : true;
      });
      var keptIndex = [], keptRows = [];
      groups.forEach(function (g, gi) {
        if (keepFlag[gi]) { keptIndex[gi] = keptRows.length; keptRows.push(allResultRows[gi]); }
        else keptIndex[gi] = -1;
      });
      resultRows = keptRows;   /* 结果表只渲染 HAVING 保留的分组 */

      /* 用原始行索引给分组框定位；每组折叠后，在聚合计算台里逐行算出各聚合列 */
      var totalAgg = groups.length * aggrCols.length;
      var aggSeq = 1;
      groups.forEach(function (g, gi) {
        var idxs = g.rows.map(function (r) { return srcTable.rows.indexOf(r); }).filter(function (i) { return i >= 0; });
        var resIdx = keptIndex[gi];   /* -1 = 被 HAVING 淘汰：计算台照算，但不写入结果表 */
        steps.push({ type: 'groupCollapse', rows: idxs, groupLabel: groupCols.length ? g.key : 'ALL',
          resultRow: resIdx >= 0 ? resIdx : null, bright: true });
        var specs = [];
        aggrCols.forEach(function (c) {
          var info = aggrInfo(c.expr, colMap);
          var ci = cols.indexOf(c);
          var vals = g.rows.map(function (row) {
            if (info.kind === 'countstar') return 1;
            if (info.col === null || info.col === undefined) return null;
            var v = row[info.col];
            return v === undefined ? null : v;
          });
          var labels = g.rows.map(function (row, k) {
            if (nameIdx >= 0) return fmtVal(row[nameIdx]);
            return '#' + (idxs[k] !== undefined ? idxs[k] + 1 : k + 1);
          });
          specs.push({
            t: 0, expr: exprString(c.expr), kind: info.kind, col: info.col,
            rows: idxs, vals: vals, rowLabels: labels,
            chipLabels: info.kind === 'countstar' ? vals.map(function () { return '✓'; }) : null,
            hint: (window.AggregateKit && window.AggregateKit.hints[info.kind]) || null,
            resultRow: resIdx, resultCol: ci,
            groupLabel: groupCols.length ? g.key : null,
            value: allResultRows[gi][ci]
          });
        });
        if (specs.length && window.AggregateKit) {
          steps = steps.concat(window.AggregateKit.steps(specs, { total: totalAgg, seqStart: aggSeq }));
          aggSeq += specs.length;
        } else {
          specs.forEach(function (sp) {
            if (sp.resultRow >= 0) steps.push({ type: 'aggregateBadge', r: sp.resultRow, c: sp.resultCol, text: sp.expr + ' = ' + fmtVal(sp.value) });
          });
        }
      });

      /* HAVING 阶段：逐个分组把聚合结果代入条件比较，✓ 保留 / ✗ 淘汰 */
      if (havingExpr) {
        var hvNo = execOrder.HAVING || 4;
        steps.push({ type: 'executionOrderBadge', phase: circ(hvNo) + ' HAVING ' + exprString(havingExpr), token: 'HAVING' });
        groups.forEach(function (g, gi) {
          var ctx = groupCtx(gi);
          var atoms = collectAtoms(havingExpr, []);
          var items = atoms.map(function (atom) {
            var parts = groupCondParts(atom, ctx);
            return { text: exprString(atom), calc: parts.calc, cmp: parts.cmp, pass: !!evalGroupExpr(atom, ctx) };
          });
          var key = 'hv-0-' + gi;
          var ok = keepFlag[gi];
          steps.push({ type: 'havingProbe', g: gi, t: 0, key: key, expr: exprString(havingExpr),
            pass: ok, items: items, hold: 0.45 });
          items.forEach(function (it, k) {
            steps.push({ type: 'havingItem', key: key, i: k, pass: it.pass });
          });
          steps.push({ type: 'havingVerdict', key: key, g: gi, t: 0, pass: ok });
          steps.push({ type: 'havingClear', key: key, g: gi, t: 0, pass: ok });
        });
      }
      if (renames.length) steps.push({ type: 'renameHeader', items: renames });
    } else {
      var selectPhase = circ(execOrder.SELECT) + ' SELECT — 投影列';
      var colPairs = cols.map(function (c, i) { return [colMap[c.expr && c.expr.column] || 0, i]; });
      var selCols = cols.map(function (c) { return colMap[c.expr && c.expr.column]; });
      var originalIdx = rows.map(function (r) { return srcTable.rows.indexOf(r); });
      steps.push({ type: 'executionOrderBadge', phase: selectPhase, token: 'SELECT' });
      if (!isStar) {
        var picked = colPairs.map(function (p) { return p[0]; }).filter(function (c, i, a) { return a.indexOf(c) === i; });
        if (picked.length) steps.push({ type: 'columnHighlight', t: 0, columns: picked, hold: 0.32 });
      }

      if (ast.distinct) {
        /* DISTINCT：按“所有选中列拼成的整行”判重，逐行登记 / 去掉重复行 */
        var seenKeys = {}, entries = [], keptEntries = [];
        rows.forEach(function (row, i) {
          var vals = selCols.map(function (ci) { return ci === undefined ? null : row[ci]; });
          var k = JSON.stringify(vals);
          var e = { row: row, origR: originalIdx[i], vals: vals, dup: false };
          if (seenKeys[k] === undefined) {
            seenKeys[k] = keptEntries.length; e.no = keptEntries.length; keptEntries.push(e);
          } else {
            e.dup = true; e.match = keptEntries[seenKeys[k]]; e.matchNo = seenKeys[k];
          }
          entries.push(e);
        });
        steps.push({ type: 'executionOrderBadge',
          phase: circ(execOrder.DISTINCT) + ' DISTINCT — 按整行判重', token: 'DISTINCT' });
        steps.push({ type: 'distinctBoard', columns: displayCols,
          chips: keptEntries.map(function (e) { return { r: e.origR, label: e.vals.map(fmtVal).join(' · ') }; }) });
        var anchorC = Math.max.apply(null, selCols);
        entries.forEach(function (e) {
          var key = 'd-0-' + e.origR;
          var keyExpr = e.vals.length > 1 ? '(' + e.vals.map(fmtVal).join(', ') + ')' : fmtVal(e.vals[0]);
          steps.push({ type: 'rowScan', t: 0, r: e.origR });
          steps.push({ type: 'distinctProbe', t: 0, r: e.origR, cols: selCols, anchorC: anchorC, key: key,
            keyExpr: keyExpr,
            subText: displayCols.length > 1
              ? '整行键 = ' + displayCols.join(' + ') + '（所有选中列一起比较）'
              : '只选了一列 → 只按 ' + displayCols[0] + ' 判重' });
          steps.push({ type: 'distinctJudge', t: 0, r: e.origR, key: key, dup: e.dup,
            chipR: e.dup ? e.match.origR : e.origR,
            resultText: e.dup
              ? '与 #' + (e.matchNo + 1) + ' 行 (' + e.match.vals.map(fmtVal).join(', ') + ') 完全相同 → 去掉'
              : '登记册中没有 → 保留为 #' + (e.no + 1) });
          steps.push({ type: 'distinctHide', t: 0, r: e.origR, cols: selCols, key: key });
        });
        resultRows = keptEntries.map(function (e) {
          return cols.map(function (c) {
            var i = colMap[c.expr && c.expr.column];
            return i === undefined ? null : e.row[i];
          });
        });
        keptEntries.forEach(function (e, resR) {
          colPairs.forEach(function (cc) {
            steps.push({ type: 'projectLine', from: { t: 0, r: e.origR, c: cc[0] }, to: { r: resR, c: cc[1] }, color: 'green' });
          });
        });
      } else {
        resultRows = rows.map(function (row) {
          return cols.map(function (c) {
            var i = colMap[c.expr && c.expr.column];
            return i === undefined ? null : row[i];
          });
        });
        var pairs = resultRows.map(function (_, i) { return [originalIdx[i], i]; });
        pairs.forEach(function (rr) {
          colPairs.forEach(function (cc) {
            steps.push({ type: 'projectLine', from: { t: 0, r: rr[0], c: cc[0] }, to: { r: rr[1], c: cc[1] }, color: 'green' });
          });
        });
      }
      if (renames.length) steps.push({ type: 'renameHeader', items: renames });
    }

    /* ORDER BY：结果表 DOM 保持“排序前（投影）顺序”，由 sortReorder 动画滑到新位置 */
    var sortOrder = null;
    if (ast.orderby && ast.orderby.length) {
      var ob = ast.orderby[0];
      var obName = colName(ob.expr) || (ob.expr && ob.expr.column);
      var obIdx = outCols.indexOf(obName);
      if (obIdx < 0) obIdx = colMap[obName];
      var desc = String(ob.type || ob.direction || 'ASC').toUpperCase() === 'DESC';
      var obLabel = 'ORDER BY ' + obName + (desc ? ' DESC' : ' ASC');
      steps.push({ type: 'executionOrderBadge', phase: circ(execOrder['ORDER BY']) + ' ' + obLabel, token: 'ORDER BY' });
      var keyOf = function (i) {
        if (obIdx >= 0 && resultRows[i] && obIdx < resultRows[i].length) return resultRows[i][obIdx];
        if (obName && colMap[obName] !== undefined && rows[i]) return rows[i][colMap[obName]];
        return null;
      };
      var order = resultRows.map(function (_, i) { return i; });
      order.sort(function (a, b) {
        var x = keyOf(a), y = keyOf(b);
        if (x === y) return a - b;
        if (x === null || x === undefined) return 1;
        if (y === null || y === undefined) return -1;
        var c = (typeof x === 'number' && typeof y === 'number') ? x - y : (String(x) < String(y) ? -1 : 1);
        if (c === 0) return a - b;
        return desc ? -c : c;
      });
      sortOrder = order;
      steps.push({ type: 'sortReorder', order: order, col: obIdx, label: obLabel });
    }

    /* LIMIT / OFFSET */
    if (ast.limit) {
      var lv = ast.limit.value || [];
      var lim = Number(lv[0] && lv[0].value);
      var off = lv.length > 1 ? Number(lv[1].value) : 0;
      steps.push({ type: 'executionOrderBadge', phase: circ(execOrder.LIMIT) + ' LIMIT ' + lim + ' OFFSET ' + off, token: 'LIMIT' });
      var allPos = resultRows.map(function (_, i) { return i; });
      var keepPos = allPos.slice(off, off + lim);
      var keepSet = {};
      keepPos.forEach(function (p) { keepSet[p] = true; });
      if (sortOrder) {
        // 排序后的行号 → 排序前 DOM 行号；结果表保留全部行，用标记表示被 LIMIT 截掉的行
        var domAt = function (p) { return sortOrder[p]; };
        steps.push({ type: 'limitCut', keep: keepPos.map(domAt),
          skip: allPos.filter(function (p) { return !keepSet[p]; }).map(domAt) });
      } else {
        steps.push({ type: 'limitCut', keep: keepPos,
          skip: allPos.slice(off + lim) });
        resultRows = resultRows.slice(off, off + lim);
      }
    }

    return {
      steps: steps,
      result: { name: '查询结果（实时解析）', columns: displayCols, rows: resultRows },
      executionOrder: execOrder
    };
  }

  function O_FALLBACK(ast, hasGroup, hasAggr) {
    var o = { FROM: 1, WHERE: 2 };
    var n;
    if (hasGroup || hasAggr) {
      o['GROUP BY'] = 3; o.HAVING = 4; o.SELECT = 4; n = 4;
    } else {
      o.SELECT = 3; n = 3;
    }
    if (ast.distinct) o.DISTINCT = ++n;
    if (ast.orderby && ast.orderby.length) o['ORDER BY'] = ++n;
    if (ast.limit) o.LIMIT = ++n;
    return o;
  }

  /* ---------------- 装载课程 ---------------- */
  function loadStage() {
    if (engine) engine.destroy();
    engine = new window.SQLEngine({
      stage: $('stage'), badgeEl: $('phaseBadge'),
      onUpdate: function (p, paused) {
        $('progress').value = Math.round(p * 1000);
        $('btnPlay').textContent = paused ? '▶' : '⏸';
        document.querySelector('.phase-box').classList.toggle('running', !paused);
      },
      onLabel: function (idx, name, desc) {
        $('stepInfo').textContent = '步骤 ' + Math.min(idx + 1, engine.labels.length - 1) + ' / ' + (engine.labels.length - 1) + (desc ? ' · ' + desc : '');
      }
    });
    engine.render(current);
    engine.build(current.steps);
    window.__sqlEduEngine = engine; /* 便于扩展与调试 */
    engine.setSpeed(parseFloat(document.querySelector('.speed-btn.active').dataset.speed));
    $('stepCount').textContent = (engine.labels.length - 1) + ' 个动画微步骤';
  }

  function selectLesson(id, customSQL) {
    var found = lessons.filter(function (l) { return l.id === id; })[0];
    if (!found) return;
    current = clone(found);
    currentSQL = customSQL || null;
    var sql = customSQL || found.sql;

    $('lessonNo').textContent = String(id).padStart(2, '0');
    $('lessonTitle').textContent = found.title;
    $('lessonGroup').textContent = found.group === 'basic' ? '零基础' : '进阶';
    $('notesText').innerHTML = found.notes.map(function (p) { return '<p>' + p + '</p>'; }).join('');
    $('phaseBadge').textContent = '准备就绪';
    markTOC(id);

    renderSQL(sql);
    renderOrderCompare();

    var editable = !!found.editable;
    $('sqlDisplay').hidden = editable;
    $('sqlEditor').hidden = !editable;
    $('parseMsg').textContent = '';
    $('parseMsg').className = 'parse-msg';
    if (editable) {
      $('sqlInput').value = sql;
      var exs = found.examples || [];
      $('examples').hidden = exs.length === 0;
      $('examples').innerHTML = '<span class="examples-label">换一条示例试试：</span>' + exs.map(function (e, i) {
        return '<button class="example-btn" data-i="' + i + '">' + esc(e.label) + '</button>';
      }).join('');
      var btns = $('examples').querySelectorAll('.example-btn');
      for (var i = 0; i < btns.length; i++) {
        btns[i].addEventListener('click', function () {
          var ex = found.examples[parseInt(this.dataset.i, 10)];
          $('sqlInput').value = ex.sql;
          doParse();
        });
      }
    } else {
      $('examples').hidden = !(found.examples && found.examples.length);
      if (found.examples && found.examples.length) {
        $('examples').innerHTML = '<span class="examples-label">切换写法：</span>' + found.examples.map(function (e, i) {
          return '<button class="example-btn" data-i="' + i + '">' + esc(e.label) + '</button>';
        }).join('');
        var abs = $('examples').querySelectorAll('.example-btn');
        for (var j = 0; j < abs.length; j++) {
          abs[j].addEventListener('click', function () {
            var ex = found.examples[parseInt(this.dataset.i, 10)];
            currentSQL = ex.sql;
            if (ex.variant) {
              current.steps = clone(ex.variant.steps);
              if (ex.variant.tables) current.tables = clone(ex.variant.tables);
              else current.tables = clone(found.tables);
              if (ex.variant.result) current.result = clone(ex.variant.result);
              else current.result = clone(found.result);
              if (ex.variant.executionOrder) current.executionOrder = ex.variant.executionOrder;
              else current.executionOrder = clone(found.executionOrder);
            } else {
              current.steps = clone(found.steps);
              current.tables = clone(found.tables);
              current.result = clone(found.result);
              current.executionOrder = clone(found.executionOrder);
            }
            current.sql = ex.sql;
            renderSQL(ex.sql);
            renderOrderCompare();
            loadStage();
          });
        }
      }
    }

    loadStage();
  }

  function doParse() {
    var sql = $('sqlInput').value.trim();
    if (!sql) { showMsg('请输入 SQL 语句', true); return; }
    if (!window.Parser) { showMsg('解析器未加载，请检查网络后刷新', true); return; }
    try {
      var parser = new window.Parser();
      var ast = parser.astify(sql);
      if (Array.isArray(ast)) ast = ast[0];
      if (!ast || ast.type !== 'select') throw new Error('目前只支持 SELECT 查询');
      var built = buildFromAST(ast, current);
      current.steps = built.steps;
      current.result = built.result;
      current.executionOrder = built.executionOrder;
      current.sql = sql;
      renderSQL(sql);
      renderOrderCompare();
      loadStage();
      showMsg('解析成功，动画已重新生成（' + built.steps.length + ' 步）', false, true);
    } catch (e) {
      showMsg('解析失败：' + (e && e.message ? e.message : e) + '（已保留原动画，可继续播放）', true);
    }
  }

  function showMsg(text, isError, ok) {
    var el = $('parseMsg');
    el.textContent = text;
    el.className = 'parse-msg' + (isError ? ' error' : ok ? ' ok' : '');
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindControls() {
    $('btnPlay').addEventListener('click', function () { engine && engine.toggle(); });
    $('btnPrev').addEventListener('click', function () { engine && engine.prev(); });
    $('btnNext').addEventListener('click', function () { engine && engine.next(); });
    $('btnStart').addEventListener('click', function () { engine && engine.restart(); });
    $('btnEnd').addEventListener('click', function () { engine && engine.end(); });
    $('progress').addEventListener('input', function () {
      engine && engine.seekProgress(parseInt(this.value, 10) / 1000);
    });
    var sb = document.querySelectorAll('.speed-btn');
    for (var i = 0; i < sb.length; i++) {
      sb[i].addEventListener('click', function () {
        for (var j = 0; j < sb.length; j++) sb[j].classList.remove('active');
        this.classList.add('active');
        engine && engine.setSpeed(parseFloat(this.dataset.speed));
      });
    }
    $('parseBtn').addEventListener('click', doParse);
    $('resetSqlBtn').addEventListener('click', function () {
      if (!current) return;
      var found = lessons.filter(function (l) { return l.id === current.id; })[0];
      selectLesson(current.id, found.sql);
    });
    document.addEventListener('keydown', function (e) {
      if (!engine) return;
      if (e.target && e.target.tagName === 'TEXTAREA') return;
      if (e.code === 'Space') { e.preventDefault(); engine.toggle(); }
      if (e.code === 'ArrowLeft') { e.preventDefault(); engine.prev(); }
      if (e.code === 'ArrowRight') { e.preventDefault(); engine.next(); }
    });
    var t = null;
    window.addEventListener('resize', function () {
      clearTimeout(t);
      t = setTimeout(function () {
        if (current) selectLesson(current.id, currentSQL);
      }, 300);
    });
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    if (!window.gsap) {
      $('stage').innerHTML = '<div style="padding:40px;color:#ef4444">GSAP 加载失败，请检查网络连接后刷新页面。</div>';
      return;
    }
    renderTOC();
    bindControls();
    selectLesson(1);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
