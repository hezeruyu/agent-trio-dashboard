// Shared by the local dashboard and the self-contained demonstration.
(() => {
  'use strict';
  const templates = [
    ['复核 Windows 安装说明', '只阅读项目说明，列出首次安装前需要准备的依赖和验证步骤，不修改文件。'],
    [
      '审查本次改动',
      '只读审查当前工作区的改动。按影响排序列出可复现的问题、文件位置、建议修复和需要补充的测试。区分已验证事实与推测。',
    ],
    [
      '设计回归测试',
      '根据现有代码和测试，列出正常流程、边界条件、失败恢复三个方面的回归用例。每项说明准备条件、操作和预期结果。先给方案，不修改文件。',
    ],
    [
      '定位失败原因',
      '查看当前项目已有的测试结果和相关代码。指出最早可定位的失败、可能原因和最小验证步骤。不要改文件或输出任何凭据。',
    ],
    [
      '整理先行版说明',
      '根据项目说明和最近改动，为 Windows 用户起草先行版更新说明。分开列出可用功能、已知限制和回退步骤，不执行发布操作。',
    ],
  ];
  const advice = {
    'check-login': '请在本机检查 Codex 版本并确认登录。',
    'check-catalog': '请在 ZCode 中启用模型，并核对提供方配置。',
    'agy-missing': '请安装官方 agy CLI 并完成首次登录。',
    'check-cli-version': '请更新 agy，当前版本未通过流式输入输出检查。',
    'probe-failed': '检查未完成。请在终端运行本地 doctor 查看详情。',
  };
  function explain(agent, code) {
    if (code === 'missing')
      return agent === 'codex' ? '未找到 Codex 可执行文件。' : '请检查 ZCode 安装目录和 Node 版本。';
    if (code === 'ready')
      return agent === 'codex' ? '版本及登录状态检查通过。' : '已找到启用的模型，未验证额度。';
    if (code === 'cli-ready') return '命令行可用，尚未验证账号登录。';
    return advice[code] ?? advice['probe-failed'];
  }
  function installHealth({ byId, node, text, auth, agents, isDemo }) {
    const panel = byId('health-list'),
      button = byId('check-health');
    button.onclick = async () => {
      button.disabled = true;
      panel.hidden = false;
      text(panel, '正在检查三个客户端…');
      try {
        let report;
        if (isDemo())
          report = {
            checkedAt: new Date().toISOString(),
            backends: { codex: 'ready', zcode: 'check-catalog', gemini: 'cli-ready' },
          };
        else {
          const res = await fetch('/api/health', {
            method: 'POST',
            headers: { ...auth, 'X-Trio-Action': 'health' },
            signal: AbortSignal.timeout(23000),
          });
          if (!res.ok) throw Error('unavailable');
          report = await res.json();
        }
        const when = new Date(report.checkedAt).toLocaleTimeString('zh-CN');
        panel.replaceChildren(
          node('p', '', (isDemo() ? '模拟结果' : '检查完成') + ' · ' + when + ' · 未发起模型请求')
        );
        for (const name of ['codex', 'zcode', 'gemini']) {
          const code = report.backends[name];
          const row = node('div', 'health-row');
          const good = ['ready', 'cli-ready'].includes(code);
          const status = node('span', 'chip', good ? '通过' : '待检查');
          status.dataset.state = good ? 'completed' : 'failed';
          row.append(node('strong', '', agents[name].name), status, node('p', '', explain(name, code)));
          panel.append(row);
        }
      } catch {
        text(panel, '暂时无法检查。请确认本机 Skill 路径、Node 版本及派单链接有效。');
      } finally {
        button.disabled = false;
      }
    };
  }

  // Never persist job contents. Limit even explicitly retained drafts in size and time.
  function createDrafts() {
    const drafts = new Map();
    function drop(id) {
      clearTimeout(drafts.get(id)?.timer);
      drafts.delete(id);
    }
    function remember(id, job) {
      drop(id);
      if (drafts.size >= 20) drop(drafts.keys().next().value);
      const ttl = 15 * 60 * 1000;
      drafts.set(id, { job, until: Date.now() + ttl, timer: setTimeout(() => drop(id), ttl) });
    }
    function get(id) {
      if (Date.now() >= drafts.get(id)?.until) drop(id);
      return drafts.get(id)?.job;
    }
    window.addEventListener('pagehide', () => {
      for (const id of drafts.keys()) drop(id);
    });
    return { remember, get, drop };
  }
  const hints = {
    'idle-timeout': '客户端长时间没有上报活动。请先核对原任务，重试时可调长或关闭无活动超时。',
    timeout: '已超时。先检查客户端是否仍在运行，再考虑增加超时时间。',
    interrupted: '任务被中断，请先核对本地改动和客户端状态。',
    launch: '客户端启动失败，请运行「检查客户端」并核对安装路径。',
    limit: '可能已达速率或额度限制，请核对用量和重置时间。',
    auth: '可能需要登录或授权，请在官方客户端检查账号。',
    balance: '供应商报告余额不足，请核对计费状态。',
    network: '连接异常，请检查网络和代理设置后再尝试。',
    model: '模型或提供方不可用，请确认当前账号可以使用该模型。',
    config: '客户端配置异常，请在对应客户端检查配置。',
  };
  function failureHint(run) {
    if (run.status === 'interrupted') return hints.interrupted;
    if (run.status !== 'failed') return '';
    if (Object.hasOwn(hints, run.failureKind)) return hints[run.failureKind];
    return (
      {
        2: '等待原会话释放后再尝试。',
        3: '请先运行「检查客户端」。',
        4: '检查调用链，避免重复调用同一接收端。',
        5: '检查模型、权限和工作目录是否与接收端匹配。',
      }[run.exitCode] || ''
    );
  }
  function installCatalog({ byId, text, fields, auth, isDemo }) {
    const button = byId('load-models'),
      box = byId('model-options'),
      list = byId('model-list'),
      hint = byId('model-hint');
    let controller;
    function reset() {
      controller?.abort();
      button.disabled = false;
      button.hidden = fields.target.value === 'gemini';
      box.hidden = true;
      list.replaceChildren();
      fields.model.placeholder = button.hidden ? '默认或手填 ID' : '客户端默认';
    }
    button.onclick = async () => {
      controller?.abort();
      const request = (controller = new AbortController());
      const target = fields.target.value;
      button.disabled = true;
      box.hidden = false;
      list.hidden = true;
      text(hint, '正在读取本机模型列表…');
      try {
        let result;
        if (isDemo())
          result = {
            target,
            models: target === 'codex' ? ['demo-codex', 'demo-codex-mini'] : ['demo/fast', 'demo/review'],
          };
        else {
          const reply = await fetch('/api/catalog/' + target, {
            method: 'POST',
            headers: { ...auth, 'X-Trio-Action': 'catalog' },
            signal: AbortSignal.any([request.signal, AbortSignal.timeout(23000)]),
          });
          if (!reply.ok) throw Error('unavailable');
          result = await reply.json();
        }
        if (request.signal.aborted || result.target !== fields.target.value) return;
        if (!result.models.length) return text(hint, '未找到支持的模型，可手动填写或保留默认值。');
        list.replaceChildren(
          new Option('选择模型，或手动填写', ''),
          ...result.models.map((id) => new Option(id, id))
        );
        list.hidden = false;
        const source = isDemo() ? '模拟目录' : target === 'codex' ? 'Codex 内置目录' : 'ZCode 已启用模型';
        text(
          hint,
          source +
            ' · ' +
            (result.truncated ? '前 ' : '') +
            result.models.length +
            ' 项。可用性以客户端为准。'
        );
      } catch {
        if (!request.signal.aborted) text(hint, '读取失败。请检查客户端，或手动填写模型 ID。');
      } finally {
        if (controller === request) button.disabled = false;
      }
    };
    list.onchange = () => {
      fields.model.value = list.value;
      fields.model.dispatchEvent(new Event('input', { bubbles: true }));
    };
    fields.model.oninput = () => {
      list.value = fields.model.value;
    };
    return reset;
  }
  window.trioJobTools = { templates, installHealth, installCatalog, createDrafts, failureHint };
})();
