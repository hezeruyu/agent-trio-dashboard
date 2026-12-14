(() => {
  'use strict';
  const hosts = ['codex', 'zcode', 'gemini'];
  const eligible = r => r?.id && r.status === 'running' && !r.cancelling && !(r.position > 0)
    && hosts.includes(r.from) && hosts.includes(r.to) && r.from !== r.to;

  function chain(parent, child) {
    if (child.parentId !== parent.id || parent.parentId === child.id ||
        parent.to !== child.from || child.to === parent.from) return null;
    return {kind:'chain', members:[parent.from, parent.to, child.to], ids:[parent.id, child.id]};
  }

  // A shared client is evidence of concurrency, never of a common project.
  // Explicit lineage takes priority. Keep seats stable on focus changes.
  function plan(runs, selectedId) {
    const focus = runs.find(r => r.id === selectedId);
    if (!eligible(focus)) return null;
    const byId = new Map(runs.filter(eligible).map(r => [r.id, r]));
    const reserved = new Set();
    // Switching to either branch must not pull a parent out of another live chain.
    for (const child of byId.values()) {
      const parent = byId.get(child.parentId);
      const linked = parent && chain(parent, child);
      if (!linked) continue;
      if (linked.ids.includes(selectedId)) return linked;
      for (const id of linked.ids) reserved.add(id);
    }
    for (const other of byId.values()) {
      if (reserved.has(other.id) || other.from !== focus.from || other.to === focus.to ||
          (other.parentId ?? null) !== (focus.parentId ?? null)) continue;
      const [left, right] = [focus, other].sort((a,b) => hosts.indexOf(a.to) - hosts.indexOf(b.to));
      return {kind:'parallel', members:[left.to, focus.from, right.to], ids:[left.id, right.id]};
    }
    return null;
  }

  // Two letters only when polling observed two real starts together.
  // A cold wake authorizes one dispatch, not an animation of the backlog.
  function coStart(before, runs, id, visible, now) {
    if (!before || !visible) return null;
    const seats = plan(runs, id);
    if (seats?.kind !== 'parallel') return null;
    const other = seats.ids.find(key => key !== id);
    const previous = before.find(r => r.id === other);
    const current = runs.find(r => r.id === other);
    return window.trioHandoff.decide({previous, current, visible, now}) === 'dispatch' ? current : null;
  }

  // A receipt still has a run. Only an empty stage brings everyone back.
  function members(run, seats) {
    return run ? seats?.members ?? [run.from, run.to] : [...hosts];
  }

  window.trioEnsemble = {plan, coStart, members};
})();
