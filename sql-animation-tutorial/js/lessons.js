/* =====================================================================
 * lessons.js — 38 节课配置数据
 * 每课：id / title / group / tables / sql / editable / executionOrder /
 *      steps / notes / result，进阶课可选 examples、clauseJumps
 * steps 由统一原语驱动，H 为步骤生成助手。
 * ===================================================================== */
(function (global) {
  'use strict';

  /* ---------- 可复用的数据表 ---------- */
  function Emp() {
    return { name: 'employees', columns: ['id', 'name', 'dept_id', 'city_id', 'salary'], rows: [
      [1, '张三', 1, 1, 8000], [2, '李四', 2, 2, 9500], [3, '王五', 1, 2, 7000],
      [4, '赵六', 3, 1, 12000], [5, '钱七', 2, 3, 9500], [6, '孙八', 1, 3, 6800]
    ] };
  }
  /* 供窗口函数课程使用：行已按薪资排好序，避免连线/帧框坐标与实时排序错位 */
  function EmpDesc() {
    return { name: 'employees（按薪资降序）', columns: ['id', 'name', 'dept_id', 'city_id', 'salary'], rows: [
      [4, '赵六', 3, 1, 12000], [2, '李四', 2, 2, 9500], [5, '钱七', 2, 3, 9500],
      [1, '张三', 1, 1, 8000], [3, '王五', 1, 2, 7000], [6, '孙八', 1, 3, 6800]
    ] };
  }
  function EmpAsc() {
    return { name: 'employees（按薪资升序）', columns: ['id', 'name', 'dept_id', 'city_id', 'salary'], rows: [
      [6, '孙八', 1, 3, 6800], [3, '王五', 1, 2, 7000], [1, '张三', 1, 1, 8000],
      [2, '李四', 2, 2, 9500], [5, '钱七', 2, 3, 9500], [4, '赵六', 3, 1, 12000]
    ] };
  }
  function Dept() {
    return { name: 'departments', columns: ['id', 'name'], rows: [
      [1, '技术部'], [2, '市场部'], [3, '财务部']
    ] };
  }
  function City() {
    return { name: 'cities', columns: ['id', 'name'], rows: [
      [1, '北京'], [2, '上海'], [3, '深圳']
    ] };
  }
  function Visits() {
    return { name: 'visit_log', columns: ['id', 'city'], rows: [
      [1, '北京'], [2, '上海'], [3, '北京'], [4, '深圳'], [5, '上海'], [6, '北京']
    ] };
  }
  /* 第 9 课专用：city 重复、channel 也重复，但组合起来的整行并不完全相同 */
  function VisitChannels() {
    return { name: 'visit_log', columns: ['id', 'city', 'channel'], rows: [
      [1, '北京', '搜索'], [2, '上海', '直接'], [3, '北京', '搜索'],
      [4, '深圳', '直接'], [5, '上海', '搜索'], [6, '北京', '直接'], [7, '上海', '直接']
    ] };
  }

  /* ---------- 步骤生成助手 ---------- */
  var H = {
    enter: function (t) { return [{ type: 'tableEnter', table: t }]; },
    phase: function (phase, token) { return [{ type: 'executionOrderBadge', phase: phase, token: token }]; },
    fade: function () { return [{ type: 'resultFade' }]; },

    /* 聚合函数逐行计算：COUNT / SUM / AVG / MIN / MAX
     * cfgs: [{ expr, kind, col, resultCol, values?, chipLabels?, hint? }]
     * opts: { rows?, resultRow?, groupLabel?, total?, seqStart? } */
    agg: function (cfgs, opts) {
      opts = opts || {};
      var emp = Emp();
      var rowIdxs = opts.rows || [0, 1, 2, 3, 4, 5];
      var rowLabels = rowIdxs.map(function (r) { return emp.rows[r][1]; });
      var specs = cfgs.map(function (c) {
        var col = c.col === undefined ? null : c.col;
        var vals = rowIdxs.map(function (r, k) {
          if (c.values) return c.values[k];
          if (c.kind === 'countstar') return 1;
          return emp.rows[r][col];
        });
        return {
          t: 0, expr: c.expr, kind: c.kind, col: col,
          rows: rowIdxs, vals: vals, rowLabels: rowLabels,
          chipLabels: c.chipLabels || (c.kind === 'countstar' ? vals.map(function () { return '✓'; }) : null),
          hint: c.hint || null,
          resultRow: opts.resultRow || 0, resultCol: c.resultCol,
          groupLabel: opts.groupLabel || null
        };
      });
      return global.AggregateKit.steps(specs, {
        total: opts.total || specs.length, seqStart: opts.seqStart || 1
      });
    },

    /* 逐行扫描 + 条件级比较 + 总气泡 + 判定 + 淘汰 + 气泡消失 */
    filter: function (cfg) {
      var steps = [], t = cfg.t || 0, n = cfg.n;
      for (var r = 0; r < n; r++) {
        var ok = cfg.test(r);
        steps.push({ type: 'rowScan', t: t, r: r });
        var conds = cfg.conditions ? cfg.conditions(r) : null;
        if (conds && conds.length) {
          conds.forEach(function (cond, k) {
            var key = 'cond-' + t + '-' + r + '-' + k;
            if (cond.kind === 'in') {
              var values = cond.values || [];
              steps.push({ type: 'inProbe', t: t, r: r, c: cond.c, expr: cond.expr,
                column: cond.column, value: cond.value, values: values,
                result: cond.result, op: cond.op || 'IN', key: key });
              var stopped = false;
              values.forEach(function (v, vi) {
                if (stopped) return;
                var eq = String(v).toLowerCase() === String(cond.value).toLowerCase();
                steps.push({ type: 'inTest', key: key, i: vi, eq: eq, stop: eq && vi < values.length - 1 });
                if (eq) stopped = true;
              });
              steps.push({ type: 'inVerdict', key: key, result: cond.result });
              steps.push({ type: 'inClear', key: key, t: t, r: r, c: cond.c });
            } else if (cond.kind === 'like') {
              steps.push({ type: 'likeProbe', t: t, r: r, c: cond.c, expr: cond.expr,
                pattern: cond.pattern, value: cond.value, result: cond.result,
                op: cond.op || 'LIKE', key: key });
              steps.push({ type: 'likeMatch', key: key });
              steps.push({ type: 'likeVerdict', key: key, result: cond.result });
              steps.push({ type: 'likeClear', key: key, t: t, r: r, c: cond.c });
            } else {
              steps.push({ type: 'condProbe', t: t, r: r, c: cond.c, expr: cond.expr, result: cond.result, key: key });
              steps.push({ type: 'condVerdict', key: key, result: cond.result });
              steps.push({ type: 'condClear', key: key, t: t, r: r, c: cond.c });
            }
          });
        }
        var parts = conds && conds.length > 1 ? conds.map(function (cond) {
          return { text: cond.expr, pass: cond.result === '✓' || cond.result === true };
        }) : null;
        steps.push({ type: 'compareBubble', t: t, r: r, c: cfg.cell || 0,
          expr: typeof cfg.expr === 'function' ? cfg.expr(r) : cfg.expr,
          parts: parts, result: ok, hold: cfg.hold });
        steps.push({ type: ok ? 'rowKeep' : 'rowDrop', t: t, r: r });
        steps.push({ type: 'bubbleHide', t: t, r: r });
      }
      return steps;
    },

    /* 投影连线：rowsMap [[源行,结果行]] × colsMap [[源列,结果列]] */
    proj: function (rowsMap, colsMap, t, color) {
      var steps = [];
      rowsMap.forEach(function (rr) {
        colsMap.forEach(function (cc) {
          steps.push({ type: 'projectLine', from: { t: t || 0, r: rr[0], c: cc[0] },
            to: { r: rr[1], c: cc[1] }, color: color });
        });
      });
      return steps;
    },

    /* 列高亮：SELECT 具体列时先扫描整列 */
    cols: function (columns, t, hold) {
      return [{ type: 'columnHighlight', columns: columns, t: t || 0, hold: hold }];
    },

    /* 别名：结果表头重命名 */
    rename: function (items) {
      return [{ type: 'renameHeader', items: items }];
    },

    /* 通用行标记：CASE / EXISTS / 分支判断 */
    marks: function (cfg) {
      var steps = [], t = cfg.t || 0;
      cfg.items.forEach(function (it) {
        steps.push({ type: 'rowScan', t: t, r: it.r });
        steps.push({ type: 'rowMark', t: t, r: it.r, c: cfg.cell || 0,
          expr: it.expr, result: it.result, color: it.color, bar: it.bar });
      });
      return steps;
    },

    /* DISTINCT 去重：逐行算整行键 → 与登记册比较 → 新行登记 / 重复行划掉 */
    distinct: function (cfg) {
      var rows = cfg.rows || [];
      var selCols = cfg.cols || [];
      var colNames = cfg.columns || [];
      var t = cfg.t || 0;
      var entries = [], kept = [], seen = {};
      rows.forEach(function (row, r) {
        var vals = selCols.map(function (c) { return row[c]; });
        var k = JSON.stringify(vals);
        var e = { r: r, vals: vals, dup: false };
        if (seen[k] === undefined) { seen[k] = kept.length; e.no = kept.length; kept.push(e); }
        else { e.dup = true; e.match = kept[seen[k]]; e.matchNo = seen[k]; }
        entries.push(e);
      });
      var steps = [{ type: 'distinctBoard', columns: colNames,
        chips: kept.map(function (e) { return { r: e.r, label: e.vals.join(' · ') }; }) }];
      entries.forEach(function (e) {
        var key = 'd-' + t + '-' + e.r;
        var keyExpr = e.vals.length > 1 ? '(' + e.vals.join(', ') + ')' : String(e.vals[0]);
        steps.push({ type: 'rowScan', t: t, r: e.r });
        steps.push({ type: 'distinctProbe', t: t, r: e.r, cols: selCols, key: key, keyExpr: keyExpr,
          anchorC: Math.max.apply(null, selCols),
          subText: colNames.length > 1
            ? '整行键 = ' + colNames.join(' + ') + '（所有选中列一起比较）'
            : '只选了一列 → 只按 ' + colNames[0] + ' 判重' });
        steps.push({ type: 'distinctJudge', t: t, r: e.r, key: key, dup: e.dup,
          chipR: e.dup ? e.match.r : e.r,
          resultText: e.dup
            ? '与 #' + (e.matchNo + 1) + ' 行 (' + e.match.vals.join(', ') + ') 完全相同 → 去掉'
            : '登记册中没有 → 保留为 #' + (e.no + 1) });
        steps.push({ type: 'distinctHide', t: t, r: e.r, cols: selCols, key: key });
      });
      return steps;
    },

    /* 字段级连接动画：conn = { left, right, cond, cardinality, color, lane,
     *   leftField, rightField, leftVal, rightVal, match, fanCells, op, keep, resultRow } */
    join: function (items) {
      var steps = [];
      items.forEach(function (it) {
        steps.push({
          type: 'joinLink', left: it.left, right: it.right,
          cond: it.cond, cardinality: it.cardinality, color: it.color, lane: it.lane,
          leftField: it.leftField, rightField: it.rightField,
          leftVal: it.leftVal, rightVal: it.rightVal, op: it.op,
          match: it.match, noLine: it.noLine, fanCells: it.fanCells, keep: it.keep,
          resultRow: it.resultRow
        });
      });
      return steps;
    }
  };

  var O1 = { SELECT: 3, FROM: 1, WHERE: 2 };
  var O2 = { SELECT: 5, FROM: 1, WHERE: 2, 'GROUP BY': 3, HAVING: 4, DISTINCT: 6, 'ORDER BY': 7, LIMIT: 8 };
  var O3 = { SELECT: 4, FROM: 1, WHERE: 2, 'GROUP BY': 3, HAVING: 4, 'ORDER BY': 5 };
  var O4 = { WITH: 1, SELECT: 4, FROM: 2, WHERE: 3, 'ORDER BY': 5, LIMIT: 6 };

  var L = [];

  /* ==================== 零基础 1 – 20 ==================== */
  L.push({
    id: 1, title: '先认识表', group: 'basic', editable: true,
    tables: [Emp()],
    sql: 'SELECT * FROM employees;',
    executionOrder: O1,
    notes: ['表（table）是数据库里存放数据的基本结构，由<strong>列</strong>（字段）和<strong>行</strong>（记录）组成。', '这一课先认识 employees 表：id、name、dept_id、city_id、salary 五列，六行数据。', '动画里每一行第一次出现时会依次滑入，这就是后面所有查询动画的起点。'],
    result: { name: 'employees（原表）', columns: ['id', 'name', 'dept_id', 'city_id', 'salary'], rows: Emp().rows },
    steps: [].concat(H.phase('① FROM — 找到 employees 表', 'FROM'), H.enter(),
      H.phase('③ SELECT * — 取出所有列', 'SELECT'),
      H.proj([[0, 0], [1, 1], [2, 2]], [[0, 0], [1, 1], [2, 2]], 0, 'blue'),
      H.fade())
  });

  L.push({
    id: 2, title: '一条查询在做什么', group: 'basic', editable: true,
    tables: [Emp()],
    sql: 'SELECT name, salary FROM employees WHERE salary > 8000;',
    executionOrder: O1,
    notes: ['一条 SELECT 语句并不是“从头读到尾”执行的，数据库先确定数据来源（FROM），再过滤行（WHERE），最后才挑选列（SELECT）。', '注意：书写顺序里 SELECT 在最前面，实际执行顺序里它排在 WHERE 之后。', '这一课把这个过程完整走一遍：扫描 → 比较 → 淘汰/保留 → 投影。'],
    result: { name: '查询结果', columns: ['name', 'salary'], rows: [['李四', 9500], ['赵六', 12000], ['钱七', 9500]] },
    steps: [].concat(H.phase('① FROM — 载入表', 'FROM'), H.enter(),
      H.phase('② WHERE — 逐行判断 salary > 8000', 'WHERE'),
      H.filter({ n: 6, cell: 4, expr: function (r) { return 'salary > 8000  →  ' + Emp().rows[r][4]; },
        test: function (r) { return Emp().rows[r][4] > 8000; } }),
      H.phase('③ SELECT — 投影 name, salary', 'SELECT'),
      H.proj([[1, 0], [3, 1], [4, 2]], [[1, 0], [4, 1]]), H.fade())
  });

  L.push({
    id: 3, title: '选择列：SELECT 与 *', group: 'basic', editable: true,
    tables: [Emp()], sql: 'SELECT id, name, salary FROM employees;',
    executionOrder: O1,
    notes: ['SELECT 后面列出想要返回的列，列之间用逗号分隔。', '星号 <code>*</code> 表示“所有列”，写起来方便，但在真实项目里通常建议显式列出需要的列。', '绿色曲线从源单元格生长到结果单元格，这就是“投影”——纵向筛选列。'],
    result: { name: '查询结果', columns: ['id', 'name', 'salary'], rows: Emp().rows.map(function (r) { return [r[0], r[1], r[4]]; }) },
    examples: [
      { label: 'SELECT *（所有列）', sql: 'SELECT * FROM employees;' },
      { label: 'SELECT name, city_id（指定两列）', sql: 'SELECT name, city_id FROM employees;' }
    ],
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(), H.phase('③ SELECT 三列', 'SELECT'),
      H.cols([0, 1, 4], 0, 0.32),
      H.proj(Emp().rows.map(function (_, i) { return [i, i]; }), [[0, 0], [1, 1], [4, 2]]), H.fade())
  });

  L.push({
    id: 4, title: '起别名：AS', group: 'basic', editable: true,
    tables: [Emp()], sql: 'SELECT name AS 姓名, salary AS 月薪 FROM employees;',
    executionOrder: O1,
    notes: ['AS 给列或表起一个临时名字，只影响结果展示，不改变表本身。', '<strong>AS 可以用空格代替</strong>：列名后空一格直接写别名也可以，例如 <code>SELECT name 姓名 FROM employees;</code>，效果与 <code>name AS 姓名</code> 相同。', '别名可以让结果更易读，尤其在聚合和连接之后。', '这一课观察源列名如何“改名”进入结果表的表头。'],
    result: { name: '查询结果（别名）', columns: ['name', 'salary'], rows: Emp().rows.map(function (r) { return [r[1], r[4]]; }) },
    examples: [
      { label: 'AS 显式别名', sql: 'SELECT name AS 姓名, salary AS 月薪 FROM employees;' },
      { label: '空格代替 AS', sql: 'SELECT name 姓名, salary 月薪 FROM employees;' }
    ],
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(),
      H.phase('③ SELECT 选中 name, salary', 'SELECT'), H.cols([1, 4], 0, 0.3),
      H.proj([[0, 0], [1, 1], [2, 2], [3, 3], [4, 4], [5, 5]], [[1, 0], [4, 1]]),
      H.phase('③ AS — 表头改名', 'AS'),
      H.rename([{ c: 0, from: 'name', to: '姓名' }, { c: 1, from: 'salary', to: '月薪' }]), H.fade())
  });

  L.push({
    id: 5, title: '过滤行：WHERE 与比较', group: 'basic', editable: true,
    tables: [Emp()], sql: 'SELECT * FROM employees WHERE salary > 8000;',
    executionOrder: O1,
    notes: ['WHERE 在 SELECT 之前执行，它决定“哪些行有资格进入结果”。', '比较运算符包括 <code>=</code>、<code>&gt;</code>、<code>&gt;=</code>、<code>&lt;</code>、<code>&lt;=</code>、<code>&lt;&gt;</code> / <code>!=</code>。', '动画会先高亮条件字段（如 salary 的 8000），弹出该条件气泡显示 ✓ 或 ✗，最后再给出整行结论并决定保留或淘汰。'],
    result: { name: '查询结果', columns: ['id', 'name', 'dept_id', 'city_id', 'salary'], rows: [Emp().rows[1], Emp().rows[3], Emp().rows[4]] },
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(),
      H.phase('② WHERE salary > 8000', 'WHERE'),
      H.filter({ n: 6, cell: 4, expr: function (r) { return 'salary > 8000  [' + Emp().rows[r][4] + ']'; },
        test: function (r) { return Emp().rows[r][4] > 8000; },
        conditions: function (r) {
          var x = Emp().rows[r];
          return [{ c: 4, expr: 'salary > 8000', result: x[4] > 8000 }];
        } }),
      H.phase('③ SELECT *', 'SELECT'),
      H.proj([[1, 0], [3, 1], [4, 2]], [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]]), H.fade())
  });

  L.push({
    id: 6, title: '组合条件：AND / OR / NOT', group: 'basic', editable: true,
    tables: [Emp()], sql: 'SELECT name, salary FROM employees\nWHERE (dept_id = 1 AND salary > 7000)\n   OR city_id = 1;',
    executionOrder: O1,
    notes: ['AND 要求两边都成立，OR 只要一边成立，NOT 取反。', '括号可以改变优先级：数据库先算括号里的表达式。动画里的气泡完整保留 <code>(A AND B) OR C</code> 的结构，不会被压平成 AND。', '逐行判断时会按书写顺序逐个条件比较：先高亮 dept_id 的值并判定，再高亮 salary，再高亮 city_id，最后用总气泡给出整行结论。'],
    result: { name: '查询结果', columns: ['name', 'salary'], rows: [['张三', 8000], ['赵六', 12000], ['孙八', 6800]] },
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(),
      H.phase('② WHERE (dept_id = 1 AND salary > 7000) OR city_id = 1', 'WHERE'),
      H.filter({ n: 6, cell: 2, expr: function () { return '((dept_id = 1 AND salary > 7000) OR city_id = 1)'; },
        test: function (r) { var x = Emp().rows[r]; return (x[2] === 1 && x[4] > 7000) || x[3] === 1; },
        conditions: function (r) {
          var x = Emp().rows[r];
          return [
            { c: 2, expr: 'dept_id = 1', result: x[2] === 1 },
            { c: 4, expr: 'salary > 7000', result: x[4] > 7000 },
            { c: 3, expr: 'city_id = 1', result: x[3] === 1 }
          ];
        } }),
      H.phase('③ SELECT', 'SELECT'),
      H.proj([[0, 0], [3, 1], [5, 2]], [[1, 0], [4, 1]]), H.fade())
  });

  L.push({
    id: 7, title: '范围、集合、模糊：BETWEEN / IN / LIKE', group: 'basic', editable: true,
    tables: [Emp()], sql: "SELECT name, salary FROM employees\nWHERE salary BETWEEN 7000 AND 9500\n  AND city_id IN (1, 3)\n  AND name LIKE '张%';",
    executionOrder: O1,
    notes: ['<code>BETWEEN a AND b</code> 等价于 <code>&gt;= a AND &lt;= b</code>，包含边界。', '<code>IN (…)</code> 本质是拿字段值和集合元素<b>逐个做等值比较</b>，一旦碰到相等项就立即停止比较（命中即停）；全部不相等才算不在集合里。', '<code>LIKE</code> 按字符逐段匹配：普通字符一对一比较，<code>%</code> 代表任意长度（可以为 0 个）的字符，<code>_</code> 代表任意单个字符。', '动画会依次演示：IN 逐个比较集合元素 1、3；LIKE 把 <code>张%</code> 拆成「张」和「%」两段，先比首字符「张」，再用 % 吃掉剩余字符。'],
    result: { name: '查询结果', columns: ['name', 'salary'], rows: [['张三', 8000]] },
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(),
      H.phase('② WHERE 三个条件取交集', 'WHERE'),
      H.filter({ n: 6, cell: 4, expr: function () { return "salary BETWEEN 7000 AND 9500 AND city_id IN (1, 3) AND name LIKE '张%'"; },
        test: function (r) { var x = Emp().rows[r]; return x[4] >= 7000 && x[4] <= 9500 && [1, 3].indexOf(x[3]) >= 0 && x[1].indexOf('张') === 0; },
        conditions: function (r) {
          var x = Emp().rows[r];
          return [
            { c: 4, expr: 'salary BETWEEN 7000 AND 9500', result: x[4] >= 7000 && x[4] <= 9500 },
            { c: 3, kind: 'in', op: 'IN', column: 'city_id', value: x[3], values: [1, 3],
              expr: 'city_id IN (1, 3)', result: [1, 3].indexOf(x[3]) >= 0 },
            { c: 1, kind: 'like', op: 'LIKE', pattern: '张%', value: x[1],
              expr: "name LIKE '张%'", result: x[1].indexOf('张') === 0 }
          ];
        } }),
      H.phase('③ SELECT', 'SELECT'), H.proj([[0, 0]], [[1, 0], [4, 1]]), H.fade())
  });

  L.push({
    id: 8, title: '空值：NULL', group: 'basic', editable: true,
    tables: [{ name: 'customers', columns: ['id', 'name', 'phone', 'remark'], rows: [
      [1, '张三', '13800000001', null], [2, '李四', null, 'VIP'],
      [3, '王五', '13800000003', '普通'], [4, '赵六', null, null]
    ] }],
    sql: 'SELECT name, remark FROM customers WHERE phone IS NULL;',
    executionOrder: O1,
    notes: ['NULL 表示“未知/没有值”，它不等于任何值，甚至不等于另一个 NULL。', '所以不能用 <code>phone = NULL</code>，必须用 <code>IS NULL</code> 或 <code>IS NOT NULL</code>。', '动画里 NULL 单元格用紫色斜体标出，比较气泡显示的是 IS NULL 而不是普通等号。'],
    result: { name: '查询结果', columns: ['name', 'remark'], rows: [['李四', 'VIP'], ['赵六', null]] },
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(),
      H.phase('② WHERE phone IS NULL', 'WHERE'),
      H.filter({ n: 4, cell: 2, expr: function (r) {
        var p = [ '13800000001', null, '13800000003', null ][r];
        return 'phone IS NULL  [' + (p === null ? 'NULL' : p) + ']';
      }, test: function (r) { return [ '13800000001', null, '13800000003', null ][r] === null; },
        conditions: function (r) {
          var p = [ '13800000001', null, '13800000003', null ][r];
          return [{ c: 2, expr: 'phone IS NULL', result: p === null }];
        } }),
      H.phase('③ SELECT', 'SELECT'), H.proj([[1, 0], [3, 1]], [[1, 0], [3, 1]]), H.fade())
  });

  L.push({
    id: 9, title: '去重：DISTINCT', group: 'basic', editable: true,
    tables: [VisitChannels()],
    sql: 'SELECT DISTINCT city, channel\nFROM visit_log;',
    executionOrder: { SELECT: 3, FROM: 1, DISTINCT: 4 },
    notes: [
      '<code>DISTINCT</code> 去重的是 <strong>SELECT 选出的整行（所有列的组合）</strong>，不是某一个字段。本课写成 <code>SELECT DISTINCT city, channel</code>：要 city 和 channel 两列都相同，才算重复。',
      '看结果就会发现：city 里的“北京”出现了 3 次、channel 里的“搜索”也出现了多次，但它们没有被单独去重——只有一模一样的 <code>(city, channel)</code> 组合（如两行都是 北京+搜索）才会被去掉。',
      '动画中每行会先算出“整行键”（把选中的列拼在一起），再去紫色登记册里查重：查不到就变绿登记，查到了就变红划掉。登记册只记录“已保留的行”。',
      '如果想按 city 单列去重，必须只选这一列：<code>SELECT DISTINCT city FROM visit_log</code>。只要多选了一列，判重范围就跟着变大。',
      '执行顺序：FROM → WHERE → SELECT → DISTINCT → ORDER BY → LIMIT，所以 DISTINCT 是在过滤和选列之后、排序之前生效的。'
    ],
    result: { name: '查询结果', columns: ['city', 'channel'], rows: [
      ['北京', '搜索'], ['上海', '直接'], ['深圳', '直接'], ['上海', '搜索'], ['北京', '直接']
    ] },
    examples: [
      { label: '两列判重（整行）', sql: 'SELECT DISTINCT city, channel\nFROM visit_log;' },
      { label: '只选一列 city', sql: 'SELECT DISTINCT city\nFROM visit_log;' },
      { label: '去掉 DISTINCT 对比', sql: 'SELECT city, channel\nFROM visit_log;' }
    ],
    steps: [].concat(
      H.phase('① FROM visit_log — 7 行原始记录', 'FROM'), H.enter(),
      H.phase('③ SELECT city, channel — 选出要比较的两列', 'SELECT'),
      H.cols([1, 2], 0, 0.5),
      H.phase('④ DISTINCT — 按 (city, channel) 整行判重', 'DISTINCT'),
      H.distinct({ rows: VisitChannels().rows, cols: [1, 2], columns: ['city', 'channel'] }),
      H.proj([[0, 0], [1, 1], [3, 2], [4, 3], [5, 4]], [[1, 0], [2, 1]]))
  });

  L.push({
    id: 10, title: '排序：ORDER BY', group: 'basic', editable: true,
    tables: [Emp()], sql: 'SELECT name, salary FROM employees ORDER BY salary DESC;',
    executionOrder: { SELECT: 2, FROM: 1, 'ORDER BY': 3 },
    notes: [
      'ORDER BY 决定结果行的顺序：<code>ASC</code> 升序（默认），<code>DESC</code> 降序。',
      '排序发生在 SELECT 之后，所以可以按别名或聚合结果排序。',
      '动画先高亮排序依据列 <code>salary</code>，再把每一行从原位置平滑滑到新位置；9500 并列时保持它们原来的先后顺序（稳定排序）。',
      '结果表在排序前保持 SELECT 的投影顺序，排序动画只是把这些行搬到了正确位置。'
    ],
    result: { name: '查询结果', columns: ['name', 'salary'], rows: [
      ['张三', 8000], ['李四', 9500], ['王五', 7000], ['赵六', 12000], ['钱七', 9500], ['孙八', 6800]
    ] },
    examples: [
      { label: '降序 DESC（默认示例）', sql: 'SELECT name, salary FROM employees\nORDER BY salary DESC;' },
      { label: '升序 ASC', sql: 'SELECT name, salary FROM employees\nORDER BY salary ASC;' }
    ],
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(), H.phase('② SELECT', 'SELECT'),
      H.proj(Emp().rows.map(function (_, i) { return [i, i]; }), [[1, 0], [4, 1]]),
      H.phase('③ ORDER BY salary DESC', 'ORDER BY'),
      [{ type: 'sortReorder', order: [3, 1, 4, 0, 2, 5], col: 1, label: 'ORDER BY salary DESC' }])
  });

  L.push({
    id: 11, title: '限制行数：LIMIT / OFFSET', group: 'basic', editable: true,
    tables: [Emp()], sql: 'SELECT name, salary FROM employees\nORDER BY salary DESC\nLIMIT 3 OFFSET 1;',
    executionOrder: { SELECT: 2, FROM: 1, 'ORDER BY': 3, LIMIT: 4, OFFSET: 4 },
    notes: ['LIMIT 限制返回的行数，OFFSET 跳过前面的若干行。', '典型用途是分页：第 n 页 = <code>LIMIT 每页条数 OFFSET (n-1)*每页条数</code>。', 'LIMIT 是执行顺序的最后一步（在 ORDER BY 之后），所以它截取的是排好序的结果。'],
    result: { name: '查询结果', columns: ['name', 'salary'], rows: [['李四', 9500], ['钱七', 9500], ['张三', 8000]] },
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(), H.phase('② SELECT', 'SELECT'),
      H.phase('③ ORDER BY', 'ORDER BY'),
      H.filter({ n: 6, cell: 4, expr: function (r) { return '排序后位置 ' + (r + 1) + ' → 跳过第 1 名，取随后 3 名'; },
        test: function (r) { return [3, 1, 4, 0].indexOf(r) >= 0; } }),
      H.phase('④ LIMIT 3 OFFSET 1', 'LIMIT'),
      H.proj([[1, 0], [4, 1], [0, 2]], [[1, 0], [4, 1]]), H.fade())
  });

  L.push({
    id: 12, title: '聚合：COUNT / SUM / AVG / MIN / MAX', group: 'basic', editable: true,
    tables: [Emp()],
    sql: 'SELECT COUNT(*), SUM(salary), AVG(salary), MIN(salary), MAX(salary)\nFROM employees;',
    executionOrder: { SELECT: 2, FROM: 1 },
    notes: ['聚合函数把多行压缩成一个值：COUNT 计数、SUM 求和、AVG 平均、MIN/MAX 取极值。', '动画在源表下方展开「聚合计算台」：COUNT(*) 逐行数数；SUM 把每个 salary 依次加进总和；AVG 先累加出总和，再除以值的个数；MIN/MAX 逐个打擂台，只有更小/更大的值才替换当前纪录。', '聚合查询不产生逐列投影连线：每算完一个函数，就把结果值填入结果表对应的格子。', 'AVG 会忽略 NULL；COUNT(*) 统计行数，COUNT(列) 统计非 NULL 值个数。'],
    result: { name: '查询结果', columns: ['COUNT(*)', 'SUM(salary)', 'AVG(salary)', 'MIN(salary)', 'MAX(salary)'], rows: [[6, 52800, 8800, 6800, 12000]] },
    steps: [].concat(H.phase('① FROM — 载入全部 6 行', 'FROM'), H.enter(),
      H.phase('② SELECT — 逐行计算 5 个聚合函数', 'SELECT'),
      H.agg([
        { expr: 'COUNT(*)', kind: 'countstar', col: null, resultCol: 0 },
        { expr: 'SUM(salary)', kind: 'sum', col: 4, resultCol: 1 },
        { expr: 'AVG(salary)', kind: 'avg', col: 4, resultCol: 2 },
        { expr: 'MIN(salary)', kind: 'min', col: 4, resultCol: 3 },
        { expr: 'MAX(salary)', kind: 'max', col: 4, resultCol: 4 }
      ]))
  });

  L.push({
    id: 13, title: '分组：GROUP BY', group: 'basic', editable: true,
    tables: [Emp()],
    sql: 'SELECT dept_id, COUNT(*) AS cnt, AVG(salary) AS avg_salary\nFROM employees\nGROUP BY dept_id;',
    executionOrder: O3,
    notes: ['GROUP BY 把相同 dept_id 的行折叠成一组，聚合函数对“每一组”分别计算。', '结果表的行数 = 分组的数量，而不是源表的行数。', '动画里每组先用蓝色虚线框圈住，再在聚合计算台里逐行算出这一组的 COUNT(*) 与 AVG(salary)，最后写入该组所在的结果行。'],
    result: { name: '查询结果', columns: ['dept_id', 'cnt', 'avg_salary'], rows: [[1, 3, 7266.67], [2, 2, 9500], [3, 1, 12000]] },
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(), H.phase('② WHERE（无）', 'WHERE'),
      H.phase('③ GROUP BY dept_id', 'GROUP BY'),
      [{ type: 'groupCollapse', rows: [0, 2, 5], groupLabel: 'dept_id = 1', resultRow: 0, bright: true }],
      H.agg([
        { expr: 'COUNT(*)', kind: 'countstar', col: null, resultCol: 1 },
        { expr: 'AVG(salary)', kind: 'avg', col: 4, resultCol: 2 }
      ], { rows: [0, 2, 5], resultRow: 0, groupLabel: 'dept_id = 1', total: 6, seqStart: 1 }),
      [{ type: 'groupCollapse', rows: [1, 4], groupLabel: 'dept_id = 2', resultRow: 1, bright: true }],
      H.agg([
        { expr: 'COUNT(*)', kind: 'countstar', col: null, resultCol: 1 },
        { expr: 'AVG(salary)', kind: 'avg', col: 4, resultCol: 2 }
      ], { rows: [1, 4], resultRow: 1, groupLabel: 'dept_id = 2', total: 6, seqStart: 3 }),
      [{ type: 'groupCollapse', rows: [3], groupLabel: 'dept_id = 3', resultRow: 2, bright: true }],
      H.agg([
        { expr: 'COUNT(*)', kind: 'countstar', col: null, resultCol: 1 },
        { expr: 'AVG(salary)', kind: 'avg', col: 4, resultCol: 2 }
      ], { rows: [3], resultRow: 2, groupLabel: 'dept_id = 3', total: 6, seqStart: 5 }))
  });

  L.push({
    id: 14, title: '分组后再过滤：HAVING', group: 'basic', editable: true,
    tables: [Emp()],
    sql: 'SELECT dept_id, COUNT(*) AS cnt\nFROM employees\nGROUP BY dept_id\nHAVING COUNT(*) > 1;',
    executionOrder: O3,
    notes: ['WHERE 过滤的是“行”，HAVING 过滤的是“分组后的结果”。', '因此 HAVING 里可以使用 COUNT(*) 这类聚合表达式，而 WHERE 里不行。', '执行顺序：FROM → WHERE → GROUP BY → HAVING → SELECT。', '动画里每个分组先算出 COUNT(*)，再逐组代入 HAVING 条件比较：✓ 保留并写入结果表，✗ 的分组框与数据行变红淘汰（dept 3 只有 1 人，不满足 > 1）。'],
    result: { name: '查询结果', columns: ['dept_id', 'cnt'], rows: [[1, 3], [2, 2]] },
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(), H.phase('③ GROUP BY dept_id', 'GROUP BY'),
      [{ type: 'groupCollapse', rows: [0, 2, 5], groupLabel: 'dept 1', resultRow: 0, bright: true }],
      H.agg([{ expr: 'COUNT(*)', kind: 'countstar', col: null, resultCol: 1 }],
        { rows: [0, 2, 5], resultRow: 0, groupLabel: 'dept 1', total: 3, seqStart: 1 }),
      [{ type: 'groupCollapse', rows: [1, 4], groupLabel: 'dept 2', resultRow: 1, bright: true }],
      H.agg([{ expr: 'COUNT(*)', kind: 'countstar', col: null, resultCol: 1 }],
        { rows: [1, 4], resultRow: 1, groupLabel: 'dept 2', total: 3, seqStart: 2 }),
      [{ type: 'groupCollapse', rows: [3], groupLabel: 'dept 3', bright: true }],
      H.agg([{ expr: 'COUNT(*)', kind: 'countstar', col: null, resultCol: 1 }],
        { rows: [3], resultRow: -1, groupLabel: 'dept 3', total: 3, seqStart: 3 }),
      H.phase('④ HAVING COUNT(*) > 1', 'HAVING'),
      [{ type: 'havingProbe', g: 0, key: 'hv-p0', expr: 'COUNT(*) > 1', pass: true,
         items: [{ calc: 'COUNT(*) = 3', cmp: '3 > 1', pass: true }] },
       { type: 'havingItem', key: 'hv-p0', i: 0, pass: true },
       { type: 'havingVerdict', key: 'hv-p0', g: 0, pass: true },
       { type: 'havingClear', key: 'hv-p0', g: 0, pass: true },
       { type: 'havingProbe', g: 1, key: 'hv-p1', expr: 'COUNT(*) > 1', pass: true,
         items: [{ calc: 'COUNT(*) = 2', cmp: '2 > 1', pass: true }] },
       { type: 'havingItem', key: 'hv-p1', i: 0, pass: true },
       { type: 'havingVerdict', key: 'hv-p1', g: 1, pass: true },
       { type: 'havingClear', key: 'hv-p1', g: 1, pass: true },
       { type: 'havingProbe', g: 2, key: 'hv-p2', expr: 'COUNT(*) > 1', pass: false,
         items: [{ calc: 'COUNT(*) = 1', cmp: '1 > 1', pass: false }] },
       { type: 'havingItem', key: 'hv-p2', i: 0, pass: false },
       { type: 'havingVerdict', key: 'hv-p2', g: 2, pass: false },
       { type: 'havingClear', key: 'hv-p2', g: 2, pass: false }],
      H.phase('⑤ SELECT', 'SELECT'), H.fade())
  });

  L.push({
    id: 15, title: '两表连接在做什么', group: 'basic', editable: false,
    tables: [
      { name: 'emp_small', columns: ['id', 'name', 'dept_id'], rows: [[1, '张三', 1], [2, '李四', 2], [3, '王五', 1]] },
      { name: 'dept_small', columns: ['id', 'dname'], rows: [[1, '技术部'], [2, '市场部'], [3, '财务部']] }
    ],
    sql: 'SELECT e.name, d.dname\nFROM emp_small e, dept_small d\nWHERE e.dept_id = d.id;',
    executionOrder: O1,
    notes: ['连接的本质是：把两张表按某个条件配对，生成更宽的结果行。', '条件 <code>e.dept_id = d.id</code>：员工表的 dept_id 字段，连到部门表的 id 字段，两边值相等才算匹配。', '这是“多对一”：张三、王五的 dept_id 都是 1，两条线都汇向部门 id=1（技术部）。', '每条连线的气泡同时显示字段名、两边的值和 ✓，一眼看清“哪个字段连哪个字段”。'],
    result: { name: '查询结果', columns: ['name', 'dname'], rows: [['张三', '技术部'], ['李四', '市场部'], ['王五', '技术部']] },
    steps: [].concat(H.phase('① FROM — 两张表入场', 'FROM'), H.enter(),
      H.phase('② WHERE e.dept_id = d.id', 'WHERE'),
      H.join([
        { left: { t: 0, r: 0, c: 2 }, right: { t: 1, r: 0, c: 0 }, cond: 'e.dept_id = d.id', cardinality: '多 : 1', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: 0 },
        { left: { t: 0, r: 1, c: 2 }, right: { t: 1, r: 1, c: 0 }, cond: 'e.dept_id = d.id', cardinality: '多 : 1', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: 1 },
        { left: { t: 0, r: 2, c: 2 }, right: { t: 1, r: 0, c: 0 }, cond: 'e.dept_id = d.id', cardinality: '多 : 1', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: 2 }
      ]), H.phase('③ SELECT', 'SELECT'))
  });

  L.push({
    id: 16, title: 'INNER JOIN', group: 'basic', editable: false,
    tables: [Emp(), Dept()],
    sql: 'SELECT e.name, d.name AS dept\nFROM employees e\nINNER JOIN departments d ON e.dept_id = d.id;',
    executionOrder: { SELECT: 4, FROM: 1, JOIN: 2, ON: 2 },
    notes: ['INNER JOIN 只保留左右两边都能匹配上的行；匹配不上的直接丢掉。', 'ON 条件 e.dept_id = d.id：员工表的 dept_id 字段连到部门表的 id 字段，值相等才匹配。', '这是一对多/多对一的典型：技术部(id=1) 同时匹配张三、王五、孙八 3 名员工。动画先从“部门 1 → 多名员工”扇形展开演示一对多，再逐行写入结果。', '每条连线气泡显示字段名、两边的值和 ✓；6 个员工都能匹配到部门，结果是 6 行。'],
    result: { name: '查询结果', columns: ['name', 'dept'], rows: [
      ['张三', '技术部'], ['李四', '市场部'], ['王五', '技术部'],
      ['赵六', '财务部'], ['钱七', '市场部'], ['孙八', '技术部']
    ] },
    steps: [].concat(H.phase('① FROM / JOIN', 'FROM'), H.enter(),
      H.phase('② 一对多：部门 1 → 多名员工', 'JOIN'),
      [{ type: 'joinLink', left: { t: 1, r: 0, c: 0 }, right: { t: 0, r: 0, c: 2 },
        cond: '一对多  d.id = e.dept_id', cardinality: '1 : 多', color: 'purple',
        leftField: 'id', rightField: 'dept_id', leftVal: '1',
        fanCells: [{ t: 0, r: 0, c: 2 }, { t: 0, r: 2, c: 2 }, { t: 0, r: 5, c: 2 }], lane: 0 }],
      H.phase('③ 逐行配对 e.dept_id = d.id', 'ON'),
      H.join([
        { left: { t: 0, r: 0, c: 2 }, right: { t: 1, r: 0, c: 0 }, cond: 'e.dept_id = d.id', cardinality: '多 : 1', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: 0 },
        { left: { t: 0, r: 1, c: 2 }, right: { t: 1, r: 1, c: 0 }, cond: 'e.dept_id = d.id', cardinality: '多 : 1', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: 1 },
        { left: { t: 0, r: 2, c: 2 }, right: { t: 1, r: 0, c: 0 }, cond: 'e.dept_id = d.id', cardinality: '多 : 1', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: 2 },
        { left: { t: 0, r: 3, c: 2 }, right: { t: 1, r: 2, c: 0 }, cond: 'e.dept_id = d.id', cardinality: '多 : 1', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: 3 },
        { left: { t: 0, r: 4, c: 2 }, right: { t: 1, r: 1, c: 0 }, cond: 'e.dept_id = d.id', cardinality: '多 : 1', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: 4 },
        { left: { t: 0, r: 5, c: 2 }, right: { t: 1, r: 0, c: 0 }, cond: 'e.dept_id = d.id', cardinality: '多 : 1', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: 5 }
      ]), H.phase('④ SELECT', 'SELECT'))
  });

  L.push({
    id: 17, title: 'LEFT JOIN', group: 'basic', editable: false,
    tables: [
      { name: 'sales', columns: ['id', 'name', 'dept_id'], rows: [[1, '张三', 1], [2, '李四', 2], [3, '王五', 4]] },
      { name: 'dept2', columns: ['id', 'dname'], rows: [[1, '技术部'], [2, '市场部'], [3, '财务部']] }
    ],
    sql: 'SELECT s.name, d.dname\nFROM sales s\nLEFT JOIN dept2 d ON s.dept_id = d.id;',
    executionOrder: { SELECT: 4, FROM: 1, JOIN: 2, ON: 2 },
    notes: ['LEFT JOIN 保留左表的全部行；右表匹配不到时，右表列填 NULL。', '本例王五的 dept_id=4，部门表里 id 只有 1/2/3，找不到 4 → 气泡显示 ✗ 不匹配，dname 填 NULL（紫色斜体）。', '注意气泡里 dept_id=4 与 id=1/2/3 逐一对比都不相等，所以不画连线；但王五这一行仍保留在结果中。', '把 LEFT 换成 RIGHT 就保留右表全部行，FULL OUTER 则两边都保留（MySQL 需用 UNION 模拟）。'],
    result: { name: '查询结果', columns: ['name', 'dname'], rows: [['张三', '技术部'], ['李四', '市场部'], ['王五', null]] },
    steps: [].concat(H.phase('① FROM / LEFT JOIN', 'FROM'), H.enter(),
      H.phase('② ON s.dept_id = d.id', 'ON'),
      H.join([
        { left: { t: 0, r: 0, c: 2 }, right: { t: 1, r: 0, c: 0 }, cond: 's.dept_id = d.id', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: 0 },
        { left: { t: 0, r: 1, c: 2 }, right: { t: 1, r: 1, c: 0 }, cond: 's.dept_id = d.id', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: 1 },
        { left: { t: 0, r: 2, c: 2 }, right: { t: 1, r: 1, c: 0 }, cond: 'd.id ∈ {1,2,3}，无 4', cardinality: '未匹配', color: 'rose',
          leftField: 'dept_id', rightField: 'id', leftVal: '4', rightVal: '无 4', match: false, noLine: true, resultRow: 2 }
      ]),
      H.phase('③ SELECT', 'SELECT'))
  });

  L.push({
    id: 18, title: '多表连接', group: 'basic', editable: false,
    tables: [Emp(), Dept(), City()],
    sql: 'SELECT e.name, d.name AS dept, c.name AS city\nFROM employees e\nJOIN departments d ON e.dept_id = d.id\nJOIN cities c ON e.city_id = c.id;',
    examples: [
      { label: '写法 B：多对多（中间表）', sql: 'SELECT s.name, c.title\nFROM students s\nJOIN enrollments e ON s.id = e.student_id\nJOIN courses c ON e.course_id = c.id;', variant: (function () {
        var students = { name: 'students 学生', columns: ['id', 'name'], rows: [[1, '张三'], [2, '李四'], [3, '王五']] };
        var enroll = { name: 'enrollments 选课（中间表）', columns: ['student_id', 'course_id'], rows: [[1, 1], [1, 2], [2, 2], [2, 3], [3, 1]] };
        var courses = { name: 'courses 课程', columns: ['id', 'title'], rows: [[1, 'SQL 入门'], [2, 'Python'], [3, '数据分析']] };
        var ER = enroll.rows;
        var join1 = ER.map(function (e, i) {
          return { left: { t: 0, r: e[0] - 1, c: 0 }, right: { t: 1, r: i, c: 0 },
            cond: '第 1 跳  s.id = e.student_id', cardinality: '1 : 多', color: 'blue', leftField: 'id', rightField: 'student_id' };
        });
        var join2 = ER.map(function (e, i) {
          return { left: { t: 1, r: i, c: 1 }, right: { t: 2, r: e[1] - 1, c: 0 },
            cond: '第 2 跳  e.course_id = c.id', cardinality: '多 : 1', color: 'amber', leftField: 'course_id', rightField: 'id', resultRow: i };
        });
        return {
          tables: [students, enroll, courses],
          executionOrder: { SELECT: 4, FROM: 1, JOIN: 2, ON: 2 },
          result: { name: '查询结果', columns: ['name', 'title'], rows: [
            ['张三', 'SQL 入门'], ['张三', 'Python'], ['李四', 'Python'], ['李四', '数据分析'], ['王五', 'SQL 入门']
          ] },
          steps: [].concat(
            H.phase('① FROM 三张表（学生 / 选课 / 课程）', 'FROM'), H.enter(),
            H.phase('② 第 1 跳：学生 id → 选课 student_id（蓝）', 'JOIN'),
            H.join(join1),
            H.phase('③ 第 2 跳：选课 course_id → 课程 id（琥珀）', 'JOIN'),
            H.join(join2),
            H.phase('④ SELECT — 多对多结果', 'SELECT'))
        };
      })() }
    ],
    executionOrder: { SELECT: 4, FROM: 1, JOIN: 2, ON: 2 },
    notes: ['多表连接 = 连续做两次 JOIN：先按 dept_id 配部门（蓝色线），再按 city_id 配城市（琥珀色线）。', '每一步都用不同颜色，连线气泡写明“哪个字段连哪个字段”：dept_id→部门 id，city_id→城市 id。', '只有两跳都匹配上，这一行才写入结果；条件没写清楚会产生笛卡尔积（行数爆炸）。', '点击「写法 B：多对多」可看经典多对多：学生通过选课中间表连课程——学生 id→student_id，course_id→课程 id，一个学生选多门课、一门课有多个学生。'],
    result: { name: '查询结果', columns: ['name', 'dept', 'city'], rows: [
      ['张三', '技术部', '北京'], ['李四', '市场部', '上海'], ['王五', '技术部', '上海'],
      ['赵六', '财务部', '北京'], ['钱七', '市场部', '深圳'], ['孙八', '技术部', '深圳']
    ] },
    steps: [].concat(H.phase('① FROM 三张表', 'FROM'), H.enter(),
      H.phase('② JOIN departments — dept_id → id（蓝）', 'JOIN'),
      H.join(Emp().rows.map(function (r, i) {
        return { left: { t: 0, r: i, c: 2 }, right: { t: 1, r: r[2] - 1, c: 0 },
          cond: '第 1 跳  e.dept_id = d.id', cardinality: '多 : 1', color: 'blue', leftField: 'dept_id', rightField: 'id' };
      })),
      H.phase('③ JOIN cities — city_id → id（琥珀）', 'JOIN'),
      H.join(Emp().rows.map(function (r, i) {
        return { left: { t: 0, r: i, c: 3 }, right: { t: 2, r: r[3] - 1, c: 0 },
          cond: '第 2 跳  e.city_id = c.id', cardinality: '多 : 1', color: 'amber', leftField: 'city_id', rightField: 'id', resultRow: i };
      })),
      H.phase('④ SELECT', 'SELECT'))
  });

  L.push({
    id: 19, title: '表别名与列歧义', group: 'basic', editable: false,
    tables: [
      { name: 'employees e', columns: ['id', 'name', 'dept_id'], rows: [[1, '张三', 1], [2, '李四', 2]] },
      { name: 'departments d', columns: ['id', 'name'], rows: [[1, '技术部'], [2, '市场部']] }
    ],
    sql: 'SELECT e.name AS emp_name, d.name AS dept_name\nFROM employees e\nJOIN departments d ON e.dept_id = d.id;',
    executionOrder: { SELECT: 4, FROM: 1, JOIN: 2, ON: 2 },
    notes: ['两张表都有 name 列，直接写 name 会产生“列歧义”错误。', '用表别名限定：<code>e.name</code> 是员工名，<code>d.name</code> 是部门名。', '别名用 AS 或直接在表名后写，连接查询里几乎是必需写法。'],
    result: { name: '查询结果', columns: ['emp_name', 'dept_name'], rows: [['张三', '技术部'], ['李四', '市场部']] },
    steps: [].concat(H.phase('① FROM + 别名', 'FROM'), H.enter(),
      H.phase('② ON e.dept_id = d.id', 'ON'),
      [{ type: 'rowMark', t: 0, r: 0, c: 1, expr: 'e.name ≠ d.name（消除歧义）', result: 'OK' },
       { type: 'joinLink', left: { t: 0, r: 0, c: 2 }, right: { t: 1, r: 0, c: 0 }, cond: 'e.dept_id = d.id', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: 0 },
       { type: 'joinLink', left: { t: 0, r: 1, c: 2 }, right: { t: 1, r: 1, c: 0 }, cond: 'e.dept_id = d.id', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: 1 }],
      H.phase('③ SELECT 分别投影', 'SELECT'))
  });

  L.push({
    id: 20, title: '书写顺序 vs 实际执行顺序', group: 'basic', editable: false,
    tables: [Emp()],
    sql: 'SELECT DISTINCT dept_id\nFROM employees\nWHERE salary > 6800\nGROUP BY dept_id\nHAVING COUNT(*) >= 1\nORDER BY dept_id DESC\nLIMIT 2;',
    executionOrder: O2,
    clauseJumps: { FROM: 's0_phase', WHERE: 's4_expr', 'GROUP BY': 's28_group', HAVING: 's31_mark', SELECT: 's32_phase', DISTINCT: 's35_phase', 'ORDER BY': 's37_reorder', LIMIT: 's39_cut' },
    notes: ['书写顺序（人写的）：SELECT → FROM → WHERE → GROUP BY → HAVING → ORDER BY → LIMIT。', '实际执行顺序（数据库算的）：FROM → WHERE → GROUP BY → HAVING → SELECT → DISTINCT → ORDER BY → LIMIT。', '点击上方 SQL 里的关键字，可以直接跳到对应的动画阶段；数字角标标注的就是实际执行序号。', '理解这一点，才能明白为什么 WHERE 里不能用 SELECT 定义的别名，而 ORDER BY 可以。'],
    result: { name: '查询结果', columns: ['dept_id'], rows: [[2], [3]] },
    steps: [].concat(
      H.phase('① FROM', 'FROM'), H.enter(),
      H.phase('② WHERE salary > 6800', 'WHERE'),
      H.filter({ n: 6, cell: 4, expr: function (r) { return 'salary > 6800  [' + Emp().rows[r][4] + ']'; },
        test: function (r) { return Emp().rows[r][4] > 6800; } }),
      H.phase('③ GROUP BY dept_id', 'GROUP BY'),
      [{ type: 'groupCollapse', rows: [0, 1, 2, 4, 5], groupLabel: 'dept 1/2' },
       { type: 'groupCollapse', rows: [3], groupLabel: 'dept 3' }],
      H.phase('④ HAVING COUNT(*) >= 1', 'HAVING'),
      [{ type: 'rowMark', t: 0, r: 0, expr: 'COUNT(*) >= 1', result: '✓' }],
      H.phase('⑤ SELECT dept_id（此时才取值）', 'SELECT'),
      H.proj([[1, 0], [3, 1]], [[2, 0]]),
      H.phase('⑥ DISTINCT', 'DISTINCT'),
      H.phase('⑦ ORDER BY dept_id DESC', 'ORDER BY'),
      [{ type: 'sortReorder', order: [1, 0], col: 0, label: 'ORDER BY dept_id DESC' }],
      H.phase('⑧ LIMIT 2', 'LIMIT'),
      [{ type: 'limitCut', keep: [0, 1], skip: [] }])
  });

  /* ==================== 进阶 21 – 38 ==================== */
  L.push({
    id: 21, title: 'CASE 表达式', group: 'advanced', editable: false,
    tables: [Emp()],
    sql: "SELECT name,\n  CASE\n    WHEN salary >= 10000 THEN '高'\n    WHEN salary >= 8000 THEN '中'\n    ELSE '低'\n  END AS level\nFROM employees;",
    executionOrder: { CASE: 3, WHEN: 3, THEN: 3, ELSE: 3, SELECT: 3, FROM: 1 },
    notes: ['CASE 像 SQL 里的 if/else，按 WHEN 顺序判断，命中第一个就停止。', '简单 CASE 写 <code>CASE 列 WHEN 值 THEN …</code>，搜索 CASE 写 <code>CASE WHEN 条件 THEN …</code>。', '动画逐行显示分支判断气泡：先看 salary >= 10000，不满足再看 >= 8000，否则落到 ELSE。'],
    result: { name: '查询结果', columns: ['name', 'level'], rows: [
      ['张三', '中'], ['李四', '中'], ['王五', '低'], ['赵六', '高'], ['钱七', '中'], ['孙八', '低']
    ] },
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(), H.phase('③ CASE 逐行分支', 'CASE'),
      H.marks({ n: 6, cell: 4, items: Emp().rows.map(function (r) {
        return { r: Emp().rows.indexOf(r), expr: 'salary=' + r[4] + ' → ' + (r[4] >= 10000 ? '高' : r[4] >= 8000 ? '中' : '低'),
          result: r[4] >= 10000 ? '高' : r[4] >= 8000 ? '中' : '低',
          color: r[4] >= 10000 ? '#fee2e2' : r[4] >= 8000 ? '#fef3c7' : '#eef2ff',
          bar: r[4] >= 10000 ? '#ef4444' : r[4] >= 8000 ? '#f59e0b' : '#6366f1' };
      }) }), H.fade())
  });

  function scalarSteps() {
    return [].concat(H.phase('① FROM 外层', 'FROM'), H.enter(),
      H.phase('② 标量子查询：先算 AVG(salary)', 'SELECT'),
      [{ type: 'subqueryStage', title: 'SELECT AVG(salary)', columns: ['avg_salary'], rows: [[8800]],
        matches: [{ t: 0, r: 0 }, { t: 0, r: 1 }, { t: 0, r: 2 }, { t: 0, r: 3 }, { t: 0, r: 4 }, { t: 0, r: 5 }] }],
      H.phase('③ 外层 SELECT 把标量与每行组合', 'SELECT'), H.fade());
  }
  L.push({
    id: 22, title: '标量子查询', group: 'advanced', editable: false,
    tables: [Emp()],
    sql: 'SELECT name, salary,\n  (SELECT AVG(salary) FROM employees) AS avg_salary\nFROM employees;',
    executionOrder: { SELECT: 3, FROM: 1 },
    notes: ['标量子查询返回“一行一列”的单个值，可以像普通列一样出现在 SELECT 里。', '它对外层每一行都返回相同的值，本例是全公司平均薪资 8800。', '动画先开辟一个独立小舞台计算子查询，再把结果贴回外层每一行。'],
    result: { name: '查询结果', columns: ['name', 'salary', 'avg_salary'], rows: Emp().rows.map(function (r) { return [r[1], r[4], 8800]; }) },
    steps: scalarSteps()
  });

  L.push({
    id: 23, title: 'IN / NOT IN 子查询', group: 'advanced', editable: false,
    tables: [Emp(), Dept()],
    sql: "SELECT name, salary FROM employees\nWHERE dept_id IN (\n  SELECT id FROM departments WHERE name = '技术部'\n);",
    executionOrder: { SELECT: 4, FROM: 1, WHERE: 3 },
    notes: ['IN 子查询先执行内层，得到一个值集合，外层再判断列值是否在集合中。', 'NOT IN 取反。注意：如果子查询返回 NULL，NOT IN 的结果可能不符合直觉。', '本例子查询返回 {1}，所以只留下技术部的三名员工。'],
    result: { name: '查询结果', columns: ['name', 'salary'], rows: [['张三', 8000], ['王五', 7000], ['孙八', 6800]] },
    steps: [].concat(H.phase('① 先执行子查询', 'FROM'),
      [{ type: 'subqueryStage', title: "SELECT id WHERE name='技术部'", columns: ['id'], rows: [[1]] }],
      H.phase('② 外层 WHERE dept_id IN (1)', 'WHERE'),
      H.filter({ n: 6, cell: 2, expr: function (r) { return 'dept_id=' + Emp().rows[r][2] + ' IN (1)'; },
        test: function (r) { return Emp().rows[r][2] === 1; } }),
      H.phase('③ SELECT', 'SELECT'), H.proj([[0, 0], [2, 1], [5, 2]], [[1, 0], [4, 1]]), H.fade())
  });

  L.push({
    id: 24, title: 'EXISTS / NOT EXISTS', group: 'advanced', editable: false,
    tables: [Dept(), Emp()],
    sql: 'SELECT d.name\nFROM departments d\nWHERE EXISTS (\n  SELECT 1 FROM employees e WHERE e.dept_id = d.id\n);',
    executionOrder: { SELECT: 4, FROM: 1, WHERE: 3 },
    notes: ['EXISTS 只关心子查询“有没有行”，不关心具体值，通常写成 <code>SELECT 1</code>。', '它是半连接（semi-join）：一旦找到第一条匹配就停止，效率往往比 IN 更好。', 'NOT EXISTS 常用于“找出没有关联记录的”场景，例如没有员工的部门。'],
    result: { name: '查询结果', columns: ['name'], rows: [['技术部'], ['市场部'], ['财务部']] },
    steps: [].concat(H.phase('① FROM 外层 departments', 'FROM'), H.enter(),
      H.phase('② EXISTS 逐部门探测', 'WHERE'),
      [{ type: 'subqueryStage', title: 'EXISTS 探测结果', columns: ['dept', 'exists'], rows: [['技术部', '✓'], ['市场部', '✓'], ['财务部', '✓']],
        matches: [{ t: 0, r: 0 }, { t: 0, r: 1 }, { t: 0, r: 2 }] }],
      H.phase('③ SELECT', 'SELECT'), H.proj([[0, 0], [1, 1], [2, 2]], [[1, 0]]), H.fade())
  });

  L.push({
    id: 25, title: '相关子查询', group: 'advanced', editable: false,
    tables: [Emp()],
    sql: 'SELECT name, salary\nFROM employees e\nWHERE salary > (\n  SELECT AVG(salary) FROM employees e2\n  WHERE e2.dept_id = e.dept_id\n);',
    executionOrder: { SELECT: 4, FROM: 1, WHERE: 3 },
    notes: ['相关子查询引用了外层表的列（这里 e.dept_id），因此不能只算一次，外层每一行都要重新执行一次内层。', '这就像“外层行触发一个内层小舞台”。本例计算每个员工是否高于本部门平均工资。', '相关子查询强大但可能较慢，很多场景可以用窗口函数改写。'],
    result: { name: '查询结果', columns: ['name', 'salary'], rows: [['李四', 9500], ['赵六', 12000], ['钱七', 9500]] },
    steps: [].concat(H.phase('① FROM 外层', 'FROM'), H.enter(),
      H.phase('② 每行触发内层子查询', 'WHERE'),
      [{ type: 'subqueryStage', title: 'dept 1 平均 = 7266.67', columns: ['avg'], rows: [[7266.67]], matches: [{ t: 0, r: 0 }] },
       { type: 'rowMark', t: 0, r: 0, c: 4, expr: '8000 > 7266.67?', result: '✓' },
       { type: 'subqueryStage', title: 'dept 2 平均 = 9500', columns: ['avg'], rows: [[9500]], matches: [{ t: 0, r: 1 }] },
       { type: 'rowMark', t: 0, r: 1, c: 4, expr: '9500 > 9500?', result: '✗', color: '#fee2e2', bar: '#ef4444' },
       { type: 'subqueryStage', title: 'dept 3 平均 = 12000', columns: ['avg'], rows: [[12000]], matches: [{ t: 0, r: 3 }] },
       { type: 'rowMark', t: 0, r: 3, c: 4, expr: '12000 > 12000?', result: '✗', color: '#fee2e2', bar: '#ef4444' }],
      H.phase('③ SELECT', 'SELECT'), H.fade())
  });

  L.push({
    id: 26, title: '派生表（FROM 里的子查询）', group: 'advanced', editable: false,
    tables: [Emp()],
    sql: 'SELECT t.dept_id, t.avg_sal\nFROM (\n  SELECT dept_id, AVG(salary) AS avg_sal\n  FROM employees GROUP BY dept_id\n) t\nWHERE t.avg_sal > 7000;',
    executionOrder: { SELECT: 4, FROM: 2, WHERE: 3, 'GROUP BY': 1 },
    notes: ['FROM 里的子查询会产生一张“派生表”（临时表），必须用别名引用，本例叫 t。', '数据库先算内层 GROUP BY，得到三行中间结果，外层再对它做 WHERE。', '派生表让复杂查询可以分层书写，是 CTE 出现之前的常用手段。'],
    result: { name: '查询结果', columns: ['dept_id', 'avg_sal'], rows: [[1, 7266.67], [2, 9500], [3, 12000]] },
    steps: [].concat(H.phase('① 先算内层派生表', 'GROUP BY'),
      [{ type: 'subqueryStage', title: '派生表 t', columns: ['dept_id', 'avg_sal'], rows: [[1, 7266.67], [2, 9500], [3, 12000]] }],
      H.phase('② 外层 WHERE avg_sal > 7000', 'WHERE'),
      H.filter({ n: 6, cell: 4, expr: function (r) { var d = Emp().rows[r][2]; return 'dept ' + d + ' avg > 7000'; },
        test: function () { return true; } }),
      H.phase('③ SELECT', 'SELECT'), H.fade())
  });

  L.push({
    id: 27, title: '公用表表达式 WITH / CTE 与递归', group: 'advanced', editable: false,
    tables: [{ name: '(递归锚点)', columns: ['n'], rows: [[1]] }],
    sql: 'WITH RECURSIVE nums(n) AS (\n  SELECT 1\n  UNION ALL\n  SELECT n + 1 FROM nums WHERE n < 5\n)\nSELECT n FROM nums;',
    executionOrder: O4,
    notes: ['WITH 定义一张命名的临时结果集（CTE），后面可以像普通表一样引用。', '递归 CTE 分两部分：锚点成员给出初始值，递归成员不断引用自身，直到没有新行。', '动画用多轮迭代帧展示 n 从 1 增长到 5，然后收敛停止。'],
    result: { name: '查询结果', columns: ['n'], rows: [[1], [2], [3], [4], [5]] },
    steps: [].concat(H.phase('① WITH RECURSIVE 锚点', 'WITH'), H.enter(),
      H.phase('② 递归迭代', 'SELECT'),
      [{ type: 'subqueryStage', title: '迭代 1：锚点', columns: ['n'], rows: [[1]] },
       { type: 'subqueryStage', title: '迭代 2：n+1', columns: ['n'], rows: [[1], [2]] },
       { type: 'subqueryStage', title: '迭代 3', columns: ['n'], rows: [[1], [2], [3]] },
       { type: 'subqueryStage', title: '迭代 4', columns: ['n'], rows: [[1], [2], [3], [4]] },
       { type: 'subqueryStage', title: '迭代 5：收敛', columns: ['n'], rows: [[1], [2], [3], [4], [5]] }],
      H.phase('③ SELECT n', 'SELECT'), H.fade())
  });

  L.push({
    id: 28, title: '自连接', group: 'advanced', editable: false,
    tables: [
      { name: 'staff e（员工）', columns: ['id', 'name', 'manager_id'], rows: [[1, '张三', null], [2, '李四', 1], [3, '王五', 1], [4, '赵六', 2]] },
      { name: 'staff m（经理）', columns: ['id', 'name', 'manager_id'], rows: [[1, '张三', null], [2, '李四', 1], [3, '王五', 1], [4, '赵六', 2]] }
    ],
    sql: 'SELECT e.name AS emp, m.name AS manager\nFROM staff e\nLEFT JOIN staff m ON e.manager_id = m.id;',
    executionOrder: { SELECT: 4, FROM: 1, JOIN: 2, ON: 2 },
    notes: ['自连接是把一张表和它自己连接，必须用两个不同别名（e 和 m）区分。', '常用于表示层级关系：员工表里存 manager_id 指向同一张表的 id。', '张三没有经理，LEFT JOIN 后 manager 为 NULL。'],
    result: { name: '查询结果', columns: ['emp', 'manager'], rows: [['张三', null], ['李四', '张三'], ['王五', '张三'], ['赵六', '李四']] },
    steps: [].concat(H.phase('① FROM staff 两个副本', 'FROM'), H.enter(),
      H.phase('② ON e.manager_id = m.id', 'ON'),
      H.join([
        { left: { t: 0, r: 1, c: 2 }, right: { t: 1, r: 0, c: 0 }, cond: 'e.manager_id = m.id', color: 'purple', leftField: 'manager_id', rightField: 'id', resultRow: 1 },
        { left: { t: 0, r: 2, c: 2 }, right: { t: 1, r: 0, c: 0 }, cond: 'e.manager_id = m.id', color: 'purple', leftField: 'manager_id', rightField: 'id', resultRow: 2 },
        { left: { t: 0, r: 3, c: 2 }, right: { t: 1, r: 1, c: 0 }, cond: 'e.manager_id = m.id', color: 'purple', leftField: 'manager_id', rightField: 'id', resultRow: 3 }
      ]), H.phase('③ 未匹配填 NULL', 'JOIN'), H.fade())
  });

  L.push({
    id: 29, title: 'UNION 与 UNION ALL', group: 'advanced', editable: false,
    tables: [
      Visits(),
      { name: 'more_cities', columns: ['name'], rows: [['北京'], ['广州'], ['上海']] }
    ],
    sql: 'SELECT city FROM visit_log\nUNION\nSELECT name FROM more_cities;',
    examples: [
      { label: 'UNION（去重）', sql: 'SELECT city FROM visit_log\nUNION\nSELECT name FROM more_cities;' },
      { label: 'UNION ALL（保留重复）', sql: 'SELECT city FROM visit_log\nUNION ALL\nSELECT name FROM more_cities;', variant: {
        executionOrder: { SELECT: 1, 'UNION ALL': 3 },
        result: { name: '查询结果（不去重）', columns: ['city'], rows: [
          ['北京'], ['上海'], ['北京'], ['深圳'], ['上海'], ['北京'], ['北京'], ['广州'], ['上海']
        ] },
        steps: [].concat(H.phase('① 两个 SELECT 各自执行', 'SELECT'), H.enter(),
          H.phase('③ UNION ALL 直接拼接，保留重复', 'UNION'),
          [{ type: 'setUnion', excluded: [], pairs: [
            { t: 0, r: 0, c: 1, res: 0 }, { t: 0, r: 1, c: 1, res: 1 },
            { t: 0, r: 2, c: 1, res: 2, dup: true }, { t: 0, r: 3, c: 1, res: 3 },
            { t: 0, r: 4, c: 1, res: 4, dup: true }, { t: 0, r: 5, c: 1, res: 5, dup: true },
            { t: 1, r: 0, c: 0, res: 6, dup: true }, { t: 1, r: 1, c: 0, res: 7 },
            { t: 1, r: 2, c: 0, res: 8, dup: true }
          ] }])
      } }
    ],
    executionOrder: { SELECT: 1, UNION: 3 },
    notes: ['UNION 把两个结果集纵向拼接，并自动去掉完全相同的行。', 'UNION ALL 不去重，因此更快；如果确定没有重复或需要保留重复，优先用它。', '参与 UNION 的查询列数和类型必须兼容。'],
    result: { name: '查询结果', columns: ['city'], rows: [['北京'], ['上海'], ['深圳'], ['广州']] },
    steps: [].concat(H.phase('① 两个 SELECT 各自执行', 'SELECT'), H.enter(),
      H.phase('③ UNION 合并并去重', 'UNION'),
      [{ type: 'setUnion', excluded: [{ t: 0, r: 2 }, { t: 0, r: 4 }, { t: 0, r: 5 }, { t: 1, r: 0 }, { t: 1, r: 2 }],
        pairs: [
          { t: 0, r: 0, c: 1, res: 0 }, { t: 0, r: 1, c: 1, res: 1 },
          { t: 0, r: 3, c: 1, res: 2 }, { t: 1, r: 1, c: 0, res: 3, dup: true }
        ] }])
  });

  L.push({
    id: 30, title: 'INTERSECT 与 EXCEPT', group: 'advanced', editable: false,
    tables: [
      { name: 'team_a', columns: ['name'], rows: [['张三'], ['李四'], ['王五'], ['赵六']] },
      { name: 'team_b', columns: ['name'], rows: [['李四'], ['王五'], ['钱七']] }
    ],
    sql: 'SELECT name FROM team_a\nINTERSECT\nSELECT name FROM team_b;',
    examples: [
      { label: 'INTERSECT 交集', sql: 'SELECT name FROM team_a\nINTERSECT\nSELECT name FROM team_b;' },
      { label: 'EXCEPT 差集', sql: 'SELECT name FROM team_a\nEXCEPT\nSELECT name FROM team_b;', variant: {
        executionOrder: { SELECT: 1, EXCEPT: 3 },
        result: { name: '查询结果（差集）', columns: ['name'], rows: [['张三'], ['赵六']] },
        steps: [].concat(H.phase('① 两个结果集', 'SELECT'), H.enter(),
          H.phase('③ EXCEPT 只保留左表独有的行', 'EXCEPT'),
          [{ type: 'setExcept', excluded: [
            { t: 0, r: 1 }, { t: 0, r: 2 }, { t: 1, r: 0 }, { t: 1, r: 1 }, { t: 1, r: 2 }
          ], pairs: [
            { t: 0, r: 0, c: 0, res: 0 }, { t: 0, r: 3, c: 0, res: 1 }
          ] }])
      } }
    ],
    executionOrder: { SELECT: 1, INTERSECT: 3 },
    notes: ['INTERSECT 取两个结果集的交集（两边都有的行）。', 'EXCEPT（Oracle/PostgreSQL 用 MINUS/EXCEPT）取差集：只出现在左边、不在右边的行。', 'MySQL 8.0 之前没有这两个运算符，需要用 INNER JOIN / NOT IN 模拟。'],
    result: { name: '查询结果', columns: ['name'], rows: [['李四'], ['王五']] },
    steps: [].concat(H.phase('① 两个结果集', 'SELECT'), H.enter(), H.phase('③ INTERSECT 取交集', 'INTERSECT'),
      [{ type: 'setIntersect', excluded: [{ t: 0, r: 0 }, { t: 0, r: 3 }, { t: 1, r: 2 }],
        pairs: [{ t: 0, r: 1, c: 0, res: 0 }, { t: 0, r: 2, c: 0, res: 1 }] }])
  });

  L.push({
    id: 31, title: '窗口函数概念：OVER / PARTITION BY', group: 'advanced', editable: false,
    tables: [Emp()],
    sql: 'SELECT name, dept_id, salary,\n  AVG(salary) OVER (PARTITION BY dept_id) AS dept_avg\nFROM employees;',
    executionOrder: { SELECT: 3, FROM: 1, OVER: 3, 'PARTITION BY': 3 },
    notes: ['窗口函数对“一组行”计算，但不会像 GROUP BY 那样把多行折叠成一行。', 'OVER() 定义窗口；PARTITION BY 把行切分成多个分区，类似 GROUP BY 的分组。', '动画先用彩色框圈出三个部门分区，再显示每个分区的平均值。'],
    result: { name: '查询结果', columns: ['name', 'dept_id', 'salary', 'dept_avg'], rows: Emp().rows.map(function (r) {
      return [r[1], r[2], r[4], r[2] === 1 ? 7266.67 : r[2] === 2 ? 9500 : 12000];
    }) },
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(), H.phase('③ OVER (PARTITION BY dept_id)', 'OVER'),
      [{ type: 'windowPartition', partitions: [
        { rows: [0, 2, 5], label: 'dept 1' }, { rows: [1, 4], label: 'dept 2' }, { rows: [3], label: 'dept 3' }
      ] }], H.fade())
  });

  L.push({
    id: 32, title: '排名：ROW_NUMBER / RANK / DENSE_RANK', group: 'advanced', editable: false,
    tables: [EmpDesc()],
    sql: 'SELECT name, salary,\n  ROW_NUMBER() OVER (ORDER BY salary DESC) AS rn,\n  RANK()       OVER (ORDER BY salary DESC) AS rk,\n  DENSE_RANK() OVER (ORDER BY salary DESC) AS dr\nFROM employees;',
    executionOrder: { SELECT: 3, FROM: 1, 'ORDER BY': 2 },
    notes: ['ROW_NUMBER 给每行一个连续序号：1,2,3,4…', 'RANK 遇到并列会跳号：1,2,2,4…；DENSE_RANK 并列不跳号：1,2,2,3…', '本例两个 9500 并列，正好能看出三者差异。'],
    result: { name: '查询结果', columns: ['name', 'salary', 'rn', 'rk', 'dr'], rows: [
      ['赵六', 12000, 1, 1, 1], ['李四', 9500, 2, 2, 2], ['钱七', 9500, 3, 2, 2],
      ['张三', 8000, 4, 4, 3], ['王五', 7000, 5, 5, 4], ['孙八', 6800, 6, 6, 5]
    ] },
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(), H.phase('② 已按 salary DESC 排列', 'ORDER BY'),
      H.phase('③ ROW_NUMBER', 'ROW_NUMBER'),
      [{ type: 'rowMark', t: 0, r: 0, c: 4, expr: 'ROW_NUMBER → 1,2,3,4,5,6', result: 'OK' }],
      H.phase('③ RANK（并列跳号）', 'RANK'),
      [{ type: 'rowMark', t: 0, r: 1, c: 4, expr: 'RANK → 1,2,2,4,5,6', result: '并列' }],
      H.phase('③ DENSE_RANK（并列不跳）', 'DENSE_RANK'),
      [{ type: 'rowMark', t: 0, r: 3, c: 4, expr: 'DENSE_RANK → 1,2,2,3,4,5', result: '不跳号' }], H.fade())
  });

  L.push({
    id: 33, title: '偏移：LAG / LEAD', group: 'advanced', editable: false,
    tables: [EmpAsc()],
    sql: 'SELECT name, salary,\n  LAG(salary)  OVER (ORDER BY salary) AS prev_sal,\n  LEAD(salary) OVER (ORDER BY salary) AS next_sal\nFROM employees;',
    executionOrder: { SELECT: 3, FROM: 1, 'ORDER BY': 2 },
    notes: ['LAG 取当前行“往前”第 n 行的值，LEAD 取“往后”第 n 行的值，默认偏移 1。', '常用于计算环比：本期值 - LAG(本期值)。', '第一行没有上一行，所以 LAG 返回 NULL；最后一行 LEAD 返回 NULL。'],
    result: { name: '查询结果', columns: ['name', 'salary', 'prev_sal', 'next_sal'], rows: [
      ['孙八', 6800, null, 7000], ['王五', 7000, 6800, 8000], ['张三', 8000, 7000, 9500],
      ['李四', 9500, 8000, 9500], ['钱七', 9500, 9500, 12000], ['赵六', 12000, 9500, null]
    ] },
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(), H.phase('② 已按 salary 升序排列', 'ORDER BY'),
      H.phase('③ LAG / LEAD 偏移连线', 'LAG'),
      [{ type: 'windowFrame', frames: [
        { rows: [0], label: 'LAG → NULL', value: 'prev=NULL' },
        { rows: [0, 1], label: 'LAG 6800 / LEAD 8000', value: 'prev=6800' },
        { rows: [1, 2], label: 'LAG 7000 / LEAD 9500', value: 'prev=7000' },
        { rows: [2, 3], label: '含并列 9500', value: 'next=9500' }
      ] }], H.fade())
  });

  L.push({
    id: 34, title: '分区聚合：SUM / AVG / COUNT OVER', group: 'advanced', editable: false,
    tables: [Emp()],
    sql: 'SELECT name, dept_id,\n  SUM(salary)  OVER (PARTITION BY dept_id) AS dept_sum,\n  AVG(salary)  OVER (PARTITION BY dept_id) AS dept_avg,\n  COUNT(*)     OVER (PARTITION BY dept_id) AS dept_cnt\nFROM employees;',
    executionOrder: { SELECT: 3, FROM: 1, 'PARTITION BY': 3 },
    notes: ['把聚合函数放进 OVER(PARTITION BY …) 就变成了窗口聚合：每一行都带着所属分区的聚合值。', '与 GROUP BY 不同，行数不变，方便同时看到明细和汇总。', '本例每个员工旁边都显示其部门的薪资总和、平均值与人数。'],
    result: { name: '查询结果', columns: ['name', 'dept_id', 'dept_sum', 'dept_avg', 'dept_cnt'], rows: Emp().rows.map(function (r) {
      return [r[1], r[2], r[2] === 1 ? 21800 : r[2] === 2 ? 19000 : 12000,
        r[2] === 1 ? 7266.67 : r[2] === 2 ? 9500 : 12000, r[2] === 1 ? 3 : r[2] === 2 ? 2 : 1];
    }) },
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(), H.phase('③ PARTITION BY dept_id', 'PARTITION BY'),
      [{ type: 'windowPartition', partitions: [
        { rows: [0, 2, 5], label: 'dept 1' }, { rows: [1, 4], label: 'dept 2' }, { rows: [3], label: 'dept 3' }
      ] },
       { type: 'aggregateBadge', r: 0, c: 2, text: 'dept1 SUM = 21800' },
       { type: 'aggregateBadge', r: 1, c: 2, text: 'dept2 SUM = 19000' },
       { type: 'aggregateBadge', r: 3, c: 2, text: 'dept3 SUM = 12000' }], H.fade())
  });

  L.push({
    id: 35, title: '帧：ROWS BETWEEN', group: 'advanced', editable: false,
    tables: [EmpAsc()],
    sql: 'SELECT name, salary,\n  SUM(salary) OVER (\n    ORDER BY salary\n    ROWS BETWEEN 1 PRECEDING AND CURRENT ROW\n  ) AS rolling_sum\nFROM employees;',
    executionOrder: { SELECT: 3, FROM: 1, 'ORDER BY': 2 },
    notes: ['帧（frame）定义窗口内具体包含哪些行。<code>ROWS BETWEEN 1 PRECEDING AND CURRENT ROW</code> 表示“上一行到当前行”。', '如果把 CURRENT ROW 换成 UNBOUNDED FOLLOWING，就变成从上一行到最后一行。', '动画里紫色框随行滑动，徽章同步显示当前帧的求和值——这就是滑动窗口。'],
    result: { name: '查询结果', columns: ['name', 'salary', 'rolling_sum'], rows: [
      ['孙八', 6800, 6800], ['王五', 7000, 13800], ['张三', 8000, 15000],
      ['李四', 9500, 17500], ['钱七', 9500, 19000], ['赵六', 12000, 21500]
    ] },
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(), H.phase('② 已按 salary 升序排列', 'ORDER BY'),
      H.phase('③ ROWS BETWEEN 1 PRECEDING AND CURRENT ROW', 'ROWS'),
      [{ type: 'windowFrame', frames: [
        { rows: [0], label: 'frame 1', value: '6800' },
        { rows: [0, 1], label: 'frame 2', value: '13800' },
        { rows: [1, 2], label: 'frame 3', value: '15000' },
        { rows: [2, 3], label: 'frame 4', value: '17500' },
        { rows: [3, 4], label: 'frame 5', value: '19000' },
        { rows: [4, 5], label: 'frame 6', value: '21500' }
      ] }], H.fade())
  });

  L.push({
    id: 36, title: '条件聚合：FILTER 或 SUM(CASE)', group: 'advanced', editable: false,
    tables: [Emp()],
    sql: 'SELECT dept_id,\n  COUNT(*) FILTER (WHERE salary >= 9000) AS high_cnt,\n  SUM(CASE WHEN salary >= 9000 THEN salary ELSE 0 END) AS high_sum\nFROM employees\nGROUP BY dept_id;',
    executionOrder: { SELECT: 4, FROM: 1, WHERE: 2, 'GROUP BY': 3 },
    notes: ['条件聚合只统计满足条件的行。PostgreSQL 支持 <code>FILTER (WHERE …)</code>，通用写法是 SUM(CASE WHEN … THEN … ELSE 0 END)。', '本例统计每个部门薪资 >= 9000 的人数与薪资总和。动画先在源表标出满足条件的行，再在聚合计算台里逐行把「满足记 1 / 不满足记 0」或「满足取 salary / 不满足取 0」累加起来。', '注意 dept 3 只有 12000 一人，满足条件；dept 1 没有人满足，所以计数与总和都是 0。'],
    result: { name: '查询结果', columns: ['dept_id', 'high_cnt', 'high_sum'], rows: [[1, 0, 0], [2, 2, 19000], [3, 1, 12000]] },
    steps: [].concat(H.phase('① FROM', 'FROM'), H.enter(), H.phase('② 条件判断 salary >= 9000', 'WHERE'),
      H.marks({ cell: 4, items: Emp().rows.map(function (r, i) {
        return { r: i, expr: 'salary=' + r[4] + ' >= 9000?', result: r[4] >= 9000 ? '✓' : '✗',
          color: r[4] >= 9000 ? '#dcfce7' : '#eef2ff', bar: r[4] >= 9000 ? '#22c55e' : '#6366f1' };
      }) }),
      H.phase('③ GROUP BY dept_id + 条件聚合', 'GROUP BY'),
      [{ type: 'groupCollapse', rows: [0, 2, 5], groupLabel: 'dept 1', resultRow: 0, bright: true }],
      H.agg([
        { expr: 'COUNT(*) FILTER (WHERE salary >= 9000)', kind: 'sum', col: 4, resultCol: 1,
          values: [0, 0, 0], chipLabels: ['0', '0', '0'], hint: '满足条件记 1，否则记 0，再求和' },
        { expr: 'SUM(CASE WHEN salary >= 9000 THEN salary ELSE 0 END)', kind: 'sum', col: 4, resultCol: 2,
          values: [0, 0, 0], chipLabels: ['0', '0', '0'], hint: '不满足条件的行按 0 计入总和' }
      ], { rows: [0, 2, 5], resultRow: 0, groupLabel: 'dept 1', total: 6, seqStart: 1 }),
      [{ type: 'groupCollapse', rows: [1, 4], groupLabel: 'dept 2', resultRow: 1, bright: true }],
      H.agg([
        { expr: 'COUNT(*) FILTER (WHERE salary >= 9000)', kind: 'sum', col: 4, resultCol: 1,
          values: [1, 1], chipLabels: ['1', '1'], hint: '满足条件记 1，否则记 0，再求和' },
        { expr: 'SUM(CASE WHEN salary >= 9000 THEN salary ELSE 0 END)', kind: 'sum', col: 4, resultCol: 2,
          values: [9500, 9500], chipLabels: ['9500', '9500'], hint: '不满足条件的行按 0 计入总和' }
      ], { rows: [1, 4], resultRow: 1, groupLabel: 'dept 2', total: 6, seqStart: 3 }),
      [{ type: 'groupCollapse', rows: [3], groupLabel: 'dept 3', resultRow: 2, bright: true }],
      H.agg([
        { expr: 'COUNT(*) FILTER (WHERE salary >= 9000)', kind: 'sum', col: 4, resultCol: 1,
          values: [1], chipLabels: ['1'], hint: '满足条件记 1，否则记 0，再求和' },
        { expr: 'SUM(CASE WHEN salary >= 9000 THEN salary ELSE 0 END)', kind: 'sum', col: 4, resultCol: 2,
          values: [12000], chipLabels: ['12000'], hint: '不满足条件的行按 0 计入总和' }
      ], { rows: [3], resultRow: 2, groupLabel: 'dept 3', total: 6, seqStart: 5 }))
  });

  L.push({
    id: 37, title: '同一题的三种写法', group: 'advanced', editable: false,
    tables: [Emp(), Dept()],
    sql: '-- 写法 A：标量子查询\nSELECT name, (SELECT name FROM departments d\n  WHERE d.id = e.dept_id) AS dept\nFROM employees e;',
    examples: [
      { label: '写法 A：子查询', sql: '-- 写法 A：标量子查询\nSELECT name, (SELECT name FROM departments d\n  WHERE d.id = e.dept_id) AS dept\nFROM employees e;' },
      { label: '写法 B：JOIN', sql: '-- 写法 B：INNER JOIN\nSELECT e.name, d.name AS dept\nFROM employees e\nJOIN departments d ON e.dept_id = d.id;', variant: {
        executionOrder: { SELECT: 4, FROM: 1, JOIN: 2, ON: 2 },
        steps: [].concat(H.phase('写法 B：INNER JOIN', 'FROM'), H.enter(),
          H.phase('ON e.dept_id = d.id', 'ON'),
          H.join(Emp().rows.map(function (r, i) {
            return { left: { t: 0, r: i, c: 2 }, right: { t: 1, r: r[2] - 1, c: 0 },
              cond: 'e.dept_id = d.id', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: i };
          })), H.fade())
      } },
      { label: '写法 C：CTE', sql: '-- 写法 C：CTE + JOIN\nWITH x AS (SELECT id, name FROM departments)\nSELECT e.name, x.name AS dept\nFROM employees e JOIN x ON e.dept_id = x.id;', variant: {
        executionOrder: { WITH: 1, SELECT: 4, FROM: 2, JOIN: 3 },
        steps: [].concat(H.phase('写法 C：WITH x AS (…)', 'WITH'), H.enter(),
          [{ type: 'subqueryStage', title: 'CTE x（临时表）', columns: ['id', 'name'],
            rows: [[1, '技术部'], [2, '市场部'], [3, '财务部']] }],
          H.phase('JOIN x ON e.dept_id = x.id', 'JOIN'),
          H.join(Emp().rows.map(function (r, i) {
            return { left: { t: 0, r: i, c: 2 }, right: { t: 1, r: r[2] - 1, c: 0 },
              cond: 'e.dept_id = d.id', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: i };
          })), H.fade())
      } }
    ],
    executionOrder: { SELECT: 3, FROM: 1, WITH: 1 },
    notes: ['同一个问题常有多种写法：相关子查询、INNER JOIN、CTE + JOIN。', '结果相同，但执行计划和性能可能不同。一般 JOIN 更容易被优化器处理。', '点击上方三个快捷按钮可以切换写法对比；动画展示三种思路如何得到同一张结果表。'],
    result: { name: '查询结果（三种写法相同）', columns: ['name', 'dept'], rows: [
      ['张三', '技术部'], ['李四', '市场部'], ['王五', '技术部'],
      ['赵六', '财务部'], ['钱七', '市场部'], ['孙八', '技术部']
    ] },
    steps: [].concat(H.phase('写法 A：相关子查询', 'SELECT'), H.enter(),
      [{ type: 'subqueryStage', title: '写法A 内层按 dept_id 取值', columns: ['dept'], rows: [['技术部'], ['市场部'], ['财务部']],
        matches: [{ t: 0, r: 0 }, { t: 0, r: 1 }] }],
      H.phase('外层 SELECT 把子查询结果贴回每一行', 'SELECT'), H.fade())
  });

  L.push({
    id: 38, title: '读懂一条长查询', group: 'advanced', editable: false,
    tables: [Emp(), Dept()],
    sql: 'WITH high_paid AS (\n  SELECT e.*, d.name AS dept\n  FROM employees e\n  JOIN departments d ON e.dept_id = d.id\n  WHERE e.salary >= 8000\n)\nSELECT dept, COUNT(*) AS cnt, AVG(salary) AS avg_sal\nFROM high_paid\nGROUP BY dept\nHAVING COUNT(*) >= 1\nORDER BY avg_sal DESC\nLIMIT 3;',
    clauseJumps: { WITH: 's0_phase', FROM: 's2_enter', JOIN: 's4_match', WHERE: 's9_expr',
      'GROUP BY': 's32_phase', HAVING: 's34_mark', SELECT: 's35_phase', 'ORDER BY': 's40_reorder', LIMIT: 's42_cut' },
    executionOrder: { WITH: 1, SELECT: 6, FROM: 2, WHERE: 4, JOIN: 3, 'GROUP BY': 5, HAVING: 5, DISTINCT: 7, 'ORDER BY': 7, LIMIT: 8 },
    notes: ['读长查询的诀窍：先找 WITH / FROM 确定数据来源，再找 JOIN 和 WHERE，最后看 GROUP / HAVING / SELECT / ORDER / LIMIT。', '本例拆解：CTE 先连接员工与部门并过滤薪资 ≥ 8000，外层按部门分组统计人数和平均薪资，最后排序取前三。', '点击上方任意关键字，动画会跳到对应子句的处理阶段，右侧同步展示那一刻的中间结果。'],
    result: { name: '查询结果', columns: ['dept', 'cnt', 'avg_sal'], rows: [['技术部', 1, 8000], ['市场部', 2, 9500], ['财务部', 1, 12000]] },
    steps: [].concat(
      H.phase('① WITH high_paid — 定义 CTE', 'WITH'),
      H.phase('② FROM employees / departments', 'FROM'), H.enter(),
      H.phase('③ JOIN ON e.dept_id = d.id', 'JOIN'),
      H.join([
        { left: { t: 0, r: 0, c: 2 }, right: { t: 1, r: 0, c: 0 }, cond: 'e.dept_id = d.id', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: null },
        { left: { t: 0, r: 1, c: 2 }, right: { t: 1, r: 1, c: 0 }, cond: 'e.dept_id = d.id', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: null },
        { left: { t: 0, r: 4, c: 2 }, right: { t: 1, r: 1, c: 0 }, cond: 'e.dept_id = d.id', color: 'blue', leftField: 'dept_id', rightField: 'id', resultRow: null }
      ]),
      H.phase('④ WHERE salary >= 8000', 'WHERE'),
      H.filter({ n: 6, cell: 4, expr: function (r) { return 'salary >= 8000  [' + Emp().rows[r][4] + ']'; },
        test: function (r) { return Emp().rows[r][4] >= 8000; } }),
      H.phase('⑤ GROUP BY dept', 'GROUP BY'),
      H.phase('⑤ HAVING COUNT(*) >= 1', 'HAVING'),
      [{ type: 'rowMark', t: 0, r: 0, expr: 'COUNT(*) >= 1', result: '✓' }],
      H.phase('⑥ SELECT dept, COUNT, AVG', 'SELECT'),
      H.proj([[0, 0], [1, 1], [3, 2]], [[2, 0]]),
      H.phase('⑦ ORDER BY avg_sal DESC', 'ORDER BY'),
      [{ type: 'sortReorder', order: [2, 1, 0], col: 2, label: 'ORDER BY avg_sal DESC' }],
      H.phase('⑧ LIMIT 3', 'LIMIT'),
      [{ type: 'limitCut', keep: [0, 1, 2], skip: [] }])
  });

  global.LESSONS = L;
})(window);
