(() => {
  'use strict';
  const status = text => ({kind:'status', text});
  const issue = text => ({kind:'issue', text});

  // Only the already filtered final reply can supply an optional quote.
  function receipt(run, allowPreview) {
    if (run.status === 'cancelled') return status('任务已取消');
    if (run.status === 'failed') return issue('执行失败，请查看记录');
    if (run.status === 'interrupted') return issue('执行中断，请查看记录');
    if (run.status !== 'completed') return null;
    if (run.metadataOnly) return status('已回报，仅记录状态');
    const fallback = status('结果已交回');
    if (allowPreview !== true || typeof run.response !== 'string') return fallback;
    const first = run.response.split(/[\r\n\u2028\u2029]/, 1)[0].trim();
    if (!first || /[<>\\\/@\x60]|[\x00-\x1f\u202a-\u202e\u2066-\u2069]|https?:|www\.|^(?:~~~|[#>{\[])|[a-z0-9_-]{24,}/i.test(first)) return fallback;
    const points = Array.from(first);
    const text = points.length <= 18 ? first : points.slice(0,17).join('') + '…';
    return {kind:'reply', text};
  }

  const events = {
    session:'会话已连接', processing:'正在处理任务', command:'正在执行命令',
    files:'有新的文件改动', search:'正在检索资料', tool:'正在调用工具', reply:'正在返回内容',
  };
  const tools = {
    searching:'刚查找了资料', reading:'刚读取了内容', writing:'刚进行了编辑', running:'刚调用了工具',
  };

  function progress(job, pose, now) {
    if (job?.status !== 'running' || job.cancelling || job.position > 0) return null;
    const a = job.activity;
    const age = now - Date.parse(a?.at);
    if (!(age >= -1000 && age < 7000)) return null;
    let line;
    if (a.kind === 'event' && Object.hasOwn(events, a.phase)) line = events[a.phase];
    if (a.kind === 'tool' && Object.hasOwn(tools, pose)) line = tools[pose];
    if (a.kind === 'model') line = '已发起模型调用';
    if (a.kind === 'process') line = '任务进程已启动';
    return line ? {...status(line), until:now - age + 7000} : null;
  }

  function line({agent, job, run, phase, pose, allowPreview, now, target, cancelling}) {
    if (!run) return null;
    if (phase?.kind === 'dispatch' && !phase.landed) {
      if (agent === run.from) return status(phase.peer ? '两项任务，分头进行' : '这项交给 ' + target);
      if (agent === run.to || agent === phase.peer?.to) return null;
    }
    if (phase && phase.kind !== 'dispatch') {
      if (agent === run.to) return receipt(run, allowPreview);
      if (agent === run.from && phase.kind === 'return') return phase.landed ? status('收到回报了') : null;
    }
    if (agent === run.to && cancelling) return status('正在确认取消');
    if (phase?.kind === 'dispatch' && phase.landed && (agent === run.to || agent === phase.peer?.to))
      return status('已收到派单');
    return progress(job, pose, now);
  }

  window.trioSpeech = {receipt, progress, line};
})();
