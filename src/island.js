// No independent task stream. The capsule and the seats share one selection.
(() => {
  'use strict';
  const symbols = {
    dispatch:'M4 12h16m-6-6 6 6-6 6',
    return:'M20 12H4m6-6-6 6 6 6',
    completed:'m4 12 5 5L20 6',
    trouble:'M12 5v9m0 4v.5',
    cancelled:'M6 6l12 12M6 18 18 6',
    waiting:'M12 6v6l4 2M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
  };

  function mode(run, phase, cancelling) {
    if (!run) return 'idle';
    if (run.status === 'failed' || run.status === 'interrupted') return 'trouble';
    if (run.status === 'cancelled') return 'cancelled';
    if (cancelling || run.position > 0) return 'waiting';
    if (phase && !phase.landed && ['dispatch','return'].includes(phase.kind)) return phase.kind;
    if (run.status === 'completed') return 'completed';
    if (run.status === 'queued' || run.activity?.kind === 'unknown') return 'waiting';
    return 'working';
  }

  function mount({byId, text, company, motion, active}) {
    const root=byId('island'), idle=byId('island-idle'), invite=byId('island-invite');
    const bar=byId('task-bar'), panel=byId('island-panel'), counter=byId('island-count');
    const elapsed=byId('island-elapsed');
    let currentId;
    function expand(open, restore=false) {
      panel.hidden=!open;
      bar.setAttribute('aria-expanded',String(open));
      if (restore && !bar.hidden) bar.focus({preventScroll:true});
    }
    bar.onclick=()=>expand(panel.hidden);
    document.addEventListener('keydown', event=>{
      if (event.key==='Escape' && !panel.hidden) {
        event.preventDefault();
        expand(false,true);
      }
    });
    function outside(event) {
      if (!panel.hidden && !root.contains(event.target)) expand(false);
    }
    document.addEventListener('pointerdown',outside,true);
    document.addEventListener('focusin',outside);
    panel.addEventListener('click',event=>{
      if (event.target.closest('.switcher-item') && event.detail) expand(false,true);
    });
    byId('active-run').addEventListener('change',()=>expand(false,true));
    document.addEventListener('visibilitychange',()=>{
      if (document.hidden) expand(false);
    });
    new MutationObserver(()=>expand(false)).observe(document.documentElement,
      {attributes:true,attributeFilter:['data-view']});
    invite.onclick=()=>{
      if (company.inRound()) company.interrupt();
      else if (company.canPlay()) company.invite();
      refreshInvite();
    };
    function refreshInvite() {
      invite.hidden=motion.matches;
      const together=company.inRound();
      const available=together || company.canPlay();
      root.dataset.playing=String(together);
      const hint=together && (company.finishing() ? '一起许愿' : '点谁就传给谁');
      text(byId('island-label'), hint || '全员待机');
      const dismiss=byId('star-dismiss');
      dismiss.hidden=!together;
      if (together) text(dismiss,hint+'  ×');
      invite.setAttribute('aria-label',together?'结束传星星':'叫上伙伴');
      invite.setAttribute('aria-disabled',String(!available));
      invite.title=together?'结束传星星 · Esc':available?'叫上伙伴 · 一起传星星':'需要至少两位空闲且在座的伙伴';
    }
    company.onRound(refreshInvite);
    byId('star-dismiss').onclick=()=>company.interrupt();
    invite.onpointerenter=invite.onfocus=refreshInvite;
    motion.addEventListener('change',refreshInvite);
    function render(run, phase, cancelling, runs, model) {
      const connected=['live','demo'].includes(byId('connection').dataset.mode);
      const state=mode(run,phase,cancelling);
      if (currentId!==run?.id && !panel.contains(document.activeElement)) panel.scrollTop=0;
      if (!run || (currentId!==run.id && (!panel.contains(document.activeElement) || phase))) expand(false);
      currentId=run?.id;
      root.hidden=!run && !connected;
      idle.hidden=Boolean(run);
      root.dataset.mode=state;
      if (!run) {
        if (!root.hidden) refreshInvite();
        return;
      }
      const path=byId('island-symbol');
      if (path.getAttribute('d')!==(symbols[state]||'')) path.setAttribute('d',symbols[state]||'');
      const pending=runs.filter(active).length;
      counter.hidden=pending<2;
      text(counter,pending+' 项');
      elapsed.hidden=!active(run) || !elapsed.textContent;
      text(byId('island-title'),run.title);
      text(byId('island-model'),model);
      bar.title=run.title+' · '+(pending>1?'任务列表':'任务详情');
    }
    return {render};
  }
  window.trioIsland={mount,mode};
})();
