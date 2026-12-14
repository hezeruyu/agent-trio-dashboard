(() => {
  'use strict';
  function next(state, event) {
    const {view,auto} = state;
    switch (event) {
      case 'new': return {...state, busy:true, view:auto && view !== 'full' ? 'stage' : view};
      case 'idle': return {...state, busy:false, view:auto && view === 'stage' ? 'mini' : view};
      case 'mini': case 'full': return {...state, view:event};
      case 'toggle': return {...state, auto:!auto};
      default: return state;
    }
  }

  function mount(bridge) {
    if (!bridge) return null;
    const root = document.documentElement;
    const byId = id => document.getElementById(id);
    const rail = byId('pet-rail'), strip = byId('pet-strip');
    const post = msg => bridge.postMessage(msg);
    let state = {view:'mini',auto:true,busy:false};
    let lastTask, fold;
    const change = event => {
      const prev = state;
      state = next(prev,event);
      root.dataset.busy = String(state.busy);
      if (state.view === root.dataset.view) return;
      root.dataset.view = state.view;
      post(state.view);
      if (prev.view === 'full') window.scrollTo(0,0);
    };
    rail.hidden = strip.hidden = false;
    rail.insertBefore(byId('history-toggle'), byId('pet-pin'));
    rail.onmousedown = event => {
      if (!event.target.closest('button') && event.button === 0) {
        event.preventDefault();
        post('drag');
      }
    };
    rail.oncontextmenu = event => { event.preventDefault(); post('menu'); };
    byId('pet-menu-open').onclick = () => post('menu');
    byId('pet-pin').onclick = () => post('pin');
    byId('pet-hide').onclick = () => post('hide');
    byId('pet-mini').onclick = () => change('mini');
    byId('pet-full').onclick = () => change('full');
    strip.onclick = () => change('full');
    document.querySelector('.workspace-footer a').onclick = event => { event.preventDefault(); post('license'); };
    bridge.addEventListener('message', ({data}) => {
      if (['clear','glass','acrylic'].includes(data)) {
        root.toggleAttribute('data-clear',data === 'clear');
        root.toggleAttribute('data-acrylic',data === 'acrylic');
      }
      if (data === 'pinned' || data === 'unpinned') byId('pet-pin').setAttribute('aria-pressed',String(data === 'pinned'));
      if (data === 'mini' || data === 'full') change(data);
      if ((data === 'pause' && state.auto) || (data === 'resume' && !state.auto)) change('toggle');
    });
    change('mini');
    post('ready');
    function idle() {
      fold = null;
      if (document.querySelector('dialog[open]')) return;
      change('idle');
    }
    return {
      update(run, status, route, dispatch) {
        if (run) {
          clearTimeout(fold);
          fold = null;
          if (!state.busy || (dispatch && lastTask !== run.id)) change('new');
          lastTask = run.id;
        } else {
          lastTask = null;
          if (state.busy && !fold) fold = setTimeout(idle, 900);
        }
        byId('pet-state').textContent = status;
        strip.querySelector('.pet-route').textContent = route || '互动';
        strip.querySelector('.pet-title').textContent = run ? run.title : '点击摸头  ·  右键互动';
      },
      arrived() { post('arrived'); },
    };
  }
  window.trioCompanion = {next,mount};
})();
