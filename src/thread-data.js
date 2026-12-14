// A task may spawn children, be retried, or be handed over. Only explicit
// task IDs connect records. A session or matching title is never sufficient.
(() => {
  'use strict';
  const maximum = 100;
  const references = (run) =>
    [
      ['parent', run.parentId],
      ['retry', run.retryOf],
      ['handoff', run.handoffOf],
      ['workflow', run.flow?.id],
    ].filter(([, id]) => id && id !== run.id);

  // Explicit projection for the HTTP response. Never forward raw replies,
  // file paths, operational errors, prompts or session metadata here.
  function describe(run) {
    const { id, from, to, title, status, at, startedAt, finishedAt, updatedAt, durationMs, timeoutSeconds, idleTimeoutSeconds } =
      run;
    return {
      id,
      from,
      to,
      title,
      status,
      at,
      startedAt,
      finishedAt,
      updatedAt,
      durationMs,
      timeoutSeconds,
      idleTimeoutSeconds,
      step: run.flow?.step ?? null,
      timeline: (run.timeline ?? []).slice(-12).map(({ phase, at }) => ({ phase, at })),
    };
  }
  function collect(records, focus) {
    const byId = new Map();
    const children = new Map();
    for (const run of records) {
      if (!run?.id || byId.has(run.id)) continue;
      byId.set(run.id, run);
      for (const [, parent] of references(run)) {
        let list = children.get(parent);
        if (!list) children.set(parent, (list = []));
        list.push(run.id);
      }
    }
    if (!byId.has(focus)) return null;

    // Traverse in both directions, nearest records first. Broken or cyclic
    // imports cannot create an unbounded walk. Absent records are not inferred.
    const visited = new Set([focus]);
    const queue = [focus];
    let missing = false;
    function visit(id) {
      if (!byId.has(id)) {
        missing = true;
        return;
      }
      if (visited.has(id)) return;
      visited.add(id);
      queue.push(id);
    }
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i];
      for (const [, parent] of references(byId.get(id))) visit(parent);
      for (const child of children.get(id) ?? []) visit(child);
    }
    const selected = queue.slice(0, maximum).map((id) => byId.get(id));
    selected.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
    const number = new Map(selected.map((run, i) => [run.id, i + 1]));
    const runs = selected.map((run) => {
      const links = references(run);
      const link = links.find(([, id]) => number.has(id)) ?? links[0];
      return { ...describe(run), relation: link?.[0] ?? null, source: number.get(link?.[1]) ?? null };
    });
    return { runs, total: queue.length, missing, truncated: queue.length > maximum };
  }
  const api = { collect };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.trioThread = api;
})();
