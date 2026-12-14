(() => {
  'use strict';
  const data = window.trioArchive;
  window.installArchive = ({
    trace,
    byId,
    node,
    text,
    isDemo,
    getSnapshot,
    auth,
    routeLabel,
    statusLabels,
  }) => {
    const form = byId('archive-form');
    const dialog = byId('archive-dialog');
    const results = byId('archive-results');
    const message = byId('archive-message');
    const reportBox = byId('archive-report');
    const csv = byId('archive-csv');
    const previous = byId('archive-prev'),
      next = byId('archive-next');
    const formatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
    const fmt = (n) => n.toLocaleString('zh-CN');
    let request, report, params, stack, more;

    function query() {
      const options = new URLSearchParams();
      for (const [key, value] of new FormData(form)) {
        if (!value) continue;
        if (key === 'start' || key === 'end') {
          const day = new Date(value + 'T00:00:00');
          if (key === 'end') day.setDate(day.getDate() + 1);
          options.set(key, day.getTime());
        } else options.set(key, value);
      }
      data.filters(options);
      return options;
    }
    function mock(options) {
      const filters = data.filters(options);
      const runs = (getSnapshot()?.runs || []).filter((run) => data.matches(run, filters));
      const report = data.createReport();
      for (const row of runs) data.count(report, row);
      const offset = Number(options.get('before')) || 0;
      const next = offset + 20 < runs.length ? String(offset + 20) : null;
      return { report, history: { next }, runs: runs.slice(offset, offset + 20) };
    }
    function summary(report) {
      const all = report.total;
      const counters = node('div', 'report-metrics');
      const metric = (label, value, caption) => {
        const box = node('div');
        box.append(node('span', '', label), node('strong', '', value), node('span', '', caption));
        counters.append(box);
      };
      metric('匹配记录', fmt(all.count), fmt(all.completed) + ' 条已回报');
      metric(
        '平均耗时',
        all.timed ? (all.duration / all.timed / 1000).toFixed(1) + ' 秒' : '—',
        fmt(all.timed) + ' 条有耗时'
      );
      metric('输入 + 输出', all.metered ? fmt(all.input + all.output) : '—', fmt(all.metered) + ' 条有用量');
      const distribution = node('div', 'report-dist');
      for (const [key, name] of Object.entries(data.names)) {
        const g = report[key];
        const line = node('div', 'report-row');
        const bar = node('span', 'report-track');
        const completed = node('i', 'done');
        const other = node('i', 'other');
        completed.style.width = (100 * g.completed) / (all.count || 1) + '%';
        other.style.width = (100 * (g.count - g.completed)) / (all.count || 1) + '%';
        bar.append(completed, other);
        bar.setAttribute('aria-hidden', 'true');
        line.append(node('strong', '', name), bar, node('span', '', fmt(g.completed) + ' / ' + fmt(g.count)));
        distribution.append(line);
      }
      reportBox.replaceChildren(
        counters,
        distribution,
        node('p', 'report-legend', '接收方 · 已回报 / 共计。仅累加同时提供输入和输出的记录。')
      );
    }
    function entry(run) {
      const detail = node('details', 'history-entry');
      const top = node('summary');
      const info = node('span', 'entry-top');
      const status = node('span', 'chip', statusLabels[run.status]);
      status.dataset.state = run.status;
      info.append(node('span', 'entry-route', routeLabel(run.from, run.to)), status);
      top.append(info, node('span', 'entry-title', run.title));
      const content = node('div', 'entry-content');
      const date = formatter.format(new Date(run.finishedAt || run.updatedAt));
      const model = run.modelId || run.requestedModel;
      content.append(node('p', 'entry-date', [date, model, run.permissionMode].filter(Boolean).join(' · ')));
      const id = node('p', 'archive-id', '任务 ' + run.id);
      content.append(id);
      if (run.flow)
        content.append(node('p', 'archive-id', '接力 ' + run.flow.id + ' · 第 ' + run.flow.step + ' 步'));
      if (run.sessionId) content.append(node('p', 'archive-id', '会话 ' + run.sessionId));
      content.append(
        node(
          'p',
          'entry-reply',
          run.response ||
            run.error ||
            (run.metadataOnly ? '仅记录调用信息，未保存回复正文。' : '没有可用回复。')
        )
      );
      if (run.truncated) content.append(node('p', 'failure-hint', '历史仅保留回复的开头部分。'));
      content.append(trace.link(run));
      detail.append(top, content);
      return detail;
    }
    function invalidate() {
      request?.abort();
      report = null;
      csv.disabled = previous.disabled = next.disabled = true;
      text(message, '条件已更改，请点「查询」更新结果。');
      reportBox.hidden = results.hidden = true;
    }
    async function load(pages) {
      request?.abort();
      const controller = (request = new AbortController());
      const options = new URLSearchParams(params);
      if (pages.at(-1)) options.set('before', pages.at(-1));
      csv.disabled = previous.disabled = next.disabled = true;
      text(message, '正在读取历史…');
      try {
        let answer;
        if (isDemo()) answer = mock(options);
        else {
          const response = await fetch('/api/archive?' + options, {
            headers: auth,
            cache: 'no-store',
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
          });
          if (!response.ok) throw Error('unavailable');
          answer = await response.json();
        }
        if (controller.signal.aborted) return;
        stack = pages;
        more = answer.history.next;
        report = answer.report;
        summary(report);
        results.replaceChildren(...answer.runs.map(entry));
        results.hidden = reportBox.hidden = false;
        previous.disabled = stack.length < 2;
        next.disabled = !more;
        csv.disabled = !report.total.count;
        const details = report.total.count
          ? '第 ' + stack.length + ' 页 · 本页 ' + answer.runs.length + ' 条'
          : '没有匹配的记录';
        text(
          message,
          (isDemo() ? '模拟数据 · ' : '') +
            details +
            (answer.history.shortPage ? ' · 长记录分批显示' : '') +
            (answer.history.unreadable ? ' · 部分日志无法读取' : '')
        );
        dialog.scrollTop = 0;
      } catch {
        if (controller.signal.aborted) return;
        results.hidden = reportBox.hidden = true;
        text(message, '暂时无法查询，请确认本机服务已连接后重试。');
      }
    }
    function refresh() {
      try {
        params = query();
      } catch {
        invalidate();
        text(message, '请检查起止日期和搜索条件。');
        return;
      }
      load([null]);
    }
    form.oninput = invalidate;
    form.onsubmit = (e) => {
      e.preventDefault();
      refresh();
    };
    byId('archive-reset').onclick = () => {
      form.reset();
      refresh();
    };
    byId('archive-open').onclick = () => {
      dialog.showModal();
      refresh();
    };
    byId('archive-close').onclick = () => dialog.close();
    dialog.onclose = () => {
      request?.abort();
      results.replaceChildren();
      reportBox.replaceChildren();
      report = null;
    };
    previous.onclick = () => load(stack.slice(0, -1));
    next.onclick = () => load([...stack, more]);
    csv.onclick = () => {
      if (!report?.total.count) return;
      const link = document.createElement('a');
      const url = URL.createObjectURL(new Blob([data.csv(report)], { type: 'text/csv;charset=utf-8' }));
      link.href = url;
      link.download = 'Agent-Trio-' + (isDemo() ? 'Demo-' : '') + 'Summary.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    };
  };
})();
