// The live service and the offline example must apply identical filters and totals.
// Summaries never contain user text, model names, paths or identifiers.
(() => {
  'use strict';
  const names = { codex: 'Codex', zcode: 'ZCode', gemini: 'Antigravity' };
  const states = ['completed', 'failed', 'cancelled', 'interrupted'];
  function filters(params) {
    function date(key) {
      const s = params.get(key);
      if (!s) return null;
      if (!/^-?\d{1,16}$/.test(s) || !Number.isFinite(new Date(Number(s)).getTime())) throw Error('date');
      return Number(s);
    }
    const q = (params.get('q') || '').trim().toLowerCase();
    const to = params.get('to'),
      state = params.get('state');
    const start = date('start'),
      end = date('end');
    if (
      q.length > 180 ||
      (to && !Object.hasOwn(names, to)) ||
      (state && !states.includes(state)) ||
      (start != null && end != null && start >= end)
    )
      throw Error('filters');
    return { q, to, state, start, end };
  }
  function matches(run, criteria) {
    if (!states.includes(run.status)) return false;
    if (criteria.to && criteria.to !== run.to) return false;
    if (criteria.state && criteria.state !== run.status) return false;
    const ms = run._atMs ?? Date.parse(run.finishedAt || run.updatedAt);
    if (criteria.start != null && ms < criteria.start) return false;
    if (criteria.end != null && ms >= criteria.end) return false;
    if (!criteria.q) return true;
    return [
      run.title,
      run.id,
      run.flow?.id,
      run.sessionId,
      run.modelId,
      run.requestedModel,
      run.parentId,
      run.retryOf,
      run.handoffOf,
      names[run.from],
      names[run.to],
    ].some((x) => typeof x === 'string' && x.toLowerCase().includes(criteria.q));
  }
  const empty = () => ({
    count: 0,
    completed: 0,
    failed: 0,
    interrupted: 0,
    cancelled: 0,
    timed: 0,
    duration: 0,
    metered: 0,
    input: 0,
    output: 0,
  });
  function createReport() {
    return { total: empty(), codex: empty(), zcode: empty(), gemini: empty() };
  }
  function count(report, run) {
    if (!Object.hasOwn(names, run.to) || !states.includes(run.status)) return;
    for (const group of [report.total, report[run.to]]) {
      group.count++;
      group[run.status]++;
      if (Number.isFinite(run.durationMs) && run.durationMs >= 0) {
        group.timed++;
        group.duration += run.durationMs;
      }
      const { inputTokens, outputTokens } = run.usage ?? {};
      if ([inputTokens, outputTokens].every((n) => Number.isSafeInteger(n) && n >= 0)) {
        group.metered++;
        group.input += inputTokens;
        group.output += outputTokens;
      }
    }
  }
  function csv(report) {
    const rows = [
      [
        '接收方',
        '共计',
        '已回报',
        '失败',
        '取消',
        '中断',
        '已知耗时条数',
        '平均秒数',
        '已知用量条数',
        '输入 tokens',
        '输出 tokens',
      ],
    ];
    for (const [key, name] of Object.entries({ ...names, total: '合计' })) {
      const g = report[key];
      rows.push([
        name,
        g.count,
        g.completed,
        g.failed,
        g.cancelled,
        g.interrupted,
        g.timed,
        g.timed ? (g.duration / g.timed / 1000).toFixed(2) : '',
        g.metered,
        g.metered ? g.input : '',
        g.metered ? g.output : '',
      ]);
    }
    // Only fixed labels and finite numeric cells may enter the export.
    return (
      '\uFEFF' +
      rows
        .map((row) =>
          row
            .map((value) =>
              typeof value === 'number' && Number.isFinite(value)
                ? value
                : typeof value === 'string' && !/^[=+@\-\s]|[\n\r,"]/.test(value)
                  ? value
                  : ''
            )
            .join(',')
        )
        .join('\r\n') +
      '\r\n'
    );
  }
  const api = { filters, matches, createReport, count, csv, names };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.trioArchive = api;
})();
