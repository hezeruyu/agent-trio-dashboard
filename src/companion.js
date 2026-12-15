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

  function mount(bridge, resetSeats) {
    if (!bridge) return null;
    const root = document.documentElement;
    const byId = id => document.getElementById(id);
    const rail = byId('pet-rail'), strip = byId('pet-strip');
    const room = byId('workroom');
    const post = msg => bridge.postMessage(msg);
    let state = {view:'mini',auto:true,busy:false};
    let lastTask, fold;
    const change = event => {
      const prev = state;
      state = next(prev,event);
      root.dataset.busy = String(state.busy);
      if (state.view === root.dataset.view) return;
      if (prev.view !== state.view) resetSeats();
      root.dataset.view = state.view;
      post(state.view);
      if (prev.view === 'full') window.scrollTo(0,0);
    };
    rail.hidden = false;
    rail.insertBefore(byId('history-toggle'), byId('pet-pin'));
    function dragWindow(event) {
      if (!event.target.closest('button') && event.button === 0) {
        event.preventDefault();
        post('drag');
      }
    }
    rail.onmousedown = dragWindow;
    room.onmousedown = event => {
      if (state.view === 'mini') dragWindow(event);
    };
    rail.oncontextmenu = event => { event.preventDefault(); post('menu'); };
    byId('pet-menu-open').onclick = () => post('menu');
    byId('pet-pin').onclick = () => post('pin');
    byId('pet-hide').onclick = () => post('hide');
    byId('pet-mini').onclick = () => change('mini');
    byId('pet-full').onclick = () => change('full');
    strip.onclick = () => change('full');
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
        strip.hidden = !run;
        strip.querySelector('.pet-route').textContent = route || '';
        strip.querySelector('.pet-title').textContent = run?.title || '';
      },
      arrived() { post('arrived'); },
    };
  }
  window.trioCompanion = {next,mount};
})();
