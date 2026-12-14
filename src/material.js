(() => {
  'use strict';
  const optics = window.nordifyGlass;
  const toggle = document.getElementById('optics');
  if (!optics?.supportsRefraction || !window.ResizeObserver || !CSS.supports('backdrop-filter','url(#lens)')) return;

  const root = document.documentElement;
  const rail = document.getElementById('pet-rail');
  if (root.dataset.view) rail.insertBefore(toggle, document.getElementById('history-toggle'));
  const reduced = matchMedia('(forced-colors: active), (prefers-reduced-transparency: reduce), (prefers-reduced-motion: reduce)');
  const mounted = new Map();
  let enabled = true;
  try { enabled = localStorage.getItem('trio.optics') !== 'off'; } catch {}
  let failed = false;
  function release(host) {
    const {glass, layer} = mounted.get(host);
    glass.destroy();
    layer.remove();
    host.classList.remove('refracting');
    mounted.delete(host);
  }
  function refresh() {
    toggle.hidden = failed || reduced.matches;
    const on = !toggle.hidden && enabled && root.dataset.view !== 'mini';
    toggle.setAttribute('aria-pressed', String(on));
    toggle.title = on ? '玻璃折射已开启 · 切换为轻量效果' : '开启玻璃折射';
    const targets = new Set(on ? [
      root.dataset.view ? rail : document.querySelector('.app-bar'),
      ...document.querySelectorAll('.actor .nameplate, .task-footer:not([hidden])'),
    ] : []);
    for (const host of mounted.keys()) if (!targets.has(host)) release(host);
    for (const host of targets) {
      if (mounted.has(host)) continue;
      const layer = document.createElement('div');
      layer.className = 'lens-layer';
      layer.setAttribute('aria-hidden','true');
      host.prepend(layer);
      try {
        const radius = Math.min(parseFloat(getComputedStyle(host).borderRadius), host.clientHeight / 2);
        const glass = optics.createLiquidGlass(layer,{radius, rim:1.15, blur:2.8, reflect:false, promote:false});
        mounted.set(host, {glass, layer});
        host.classList.add('refracting');
      } catch {
        layer.remove();
        failed = true;
        return refresh();
      }
    }
  }
  toggle.onclick = () => {
    enabled = !enabled;
    try { localStorage.setItem('trio.optics', enabled ? 'on' : 'off'); } catch {}
    refresh();
  };
  const observer = new MutationObserver(refresh);
  observer.observe(document.getElementById('cast'), {childList:true});
  observer.observe(document.getElementById('task-footer'), {attributes:true, attributeFilter:['hidden']});
  observer.observe(root, {attributes:true, attributeFilter:['data-view']});
  reduced.addEventListener('change', refresh);
  refresh();
})();
