// Shared by the browser demo, dashboard and queue. A step is a separate, confirmed task.
(() => {
  'use strict';
  const presets = {
    review: {
      name: '方案评审',
      steps: ['拆解', '复核', '汇总'],
      prompts: [
        '只读分析需求，列出可执行步骤、依赖和需要澄清的问题。',
        '独立检查方案的可行性、风险和遗漏。按重要性给出验证办法，不执行修改。',
        '整理已确认的结论、仍有分歧的事项和下一步计划。区分已验证事实与建议，不执行修改。',
      ],
    },
    release: {
      name: '发布前检查',
      steps: ['盘点', '验收', '发布说明'],
      prompts: [
        '只读检查当前版本的变更与测试结果，标注已验证项和未验证项。',
        '从首次安装、升级、回滚和权限四个角度检查发布风险，给出复现办法，不执行发布。',
        '起草给 Windows 用户的更新说明，附上已知限制与回退步骤。只提供文本，不执行发布。',
      ],
    },
  };
  const agents = ['codex', 'zcode', 'gemini'];
  const nextAgent = (from, to) => agents.find((agent) => agent !== from && agent !== to);
  const validId = (id) => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
  function clean(value) {
    if (
      !value ||
      !validId(value.id) ||
      typeof value.kind !== 'string' ||
      !Object.hasOwn(presets, value.kind) ||
      ![1, 2, 3].includes(value.step)
    )
      return null;
    return { id: value.id, kind: value.kind, step: value.step };
  }
  function plan(job, id, source) {
    const kind = job.workflow;
    if (kind === undefined || kind === '') return null;
    if (typeof kind !== 'string' || !Object.hasOwn(presets, kind) || !validId(id)) throw Error('workflow');
    if (!job.handoffOf && !job.retryOf) return { id, kind, step: 1 };
    const flow = clean(source?.flow);
    if (
      !flow ||
      flow.kind !== kind ||
      source.id !== (job.handoffOf || job.retryOf) ||
      (job.handoffOf && job.retryOf)
    )
      throw Error('workflow');
    if (job.retryOf) {
      if (
        !['failed', 'cancelled'].includes(source.status) ||
        source.from !== job.from ||
        source.to !== job.target
      )
        throw Error('workflow');
      return flow;
    }
    if (
      source.status !== 'completed' ||
      flow.step >= 3 ||
      job.from !== source.to ||
      job.target !== nextAgent(source.from, source.to)
    )
      throw Error('workflow');
    return { ...flow, step: flow.step + 1 };
  }
  const api = { presets, clean, plan, nextAgent, validId };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.trioFlow = api;
})();
