(function (root) {
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var TERMINAL = { completed: 1, failed: 1, cancelled: 1, interrupted: 1 };

  function choose(opts) {
    if (!opts || typeof opts !== "object" || opts.visible !== true) return null;
    var wakeId = opts.wakeId;
    var now = opts.now;
    if (typeof wakeId !== "string" || !UUID_RE.test(wakeId) || !Array.isArray(opts.runs)) return null;
    if (typeof now !== "number" || !Number.isFinite(now)) return null;
    var run = null;
    for (var i = 0; i < opts.runs.length; i++) {
      var item = opts.runs[i];
      if (item && typeof item === "object" && item.id === wakeId) { run = item; break; }
    }
    if (!run || typeof run.at !== "string") return null;
    var diff = now - Date.parse(run.at);
    if (!Number.isFinite(diff) || diff < -1000 || diff >= 20000) return null;
    var st = run.status;
    if ((st === "running" || st === "queued") && !run.cancelling && !(typeof run.position === "number" && run.position > 0)) {
      return { id: wakeId, action: "dispatch" };
    }
    if (Object.prototype.hasOwnProperty.call(TERMINAL, st)) {
      return { id: wakeId, action: "receipt" };
    }
    return null;
  }

  // Reading a hidden snapshot is not a delivery. Keep a wake until the
  // foreground page can present it, and ignore late notifications for cues
  // already started by normal polling.
  function tracker() {
    let pending;
    const played = new Set();
    return {
      started(id) { played.add(id); },
      next(snapshot, visible, now) {
        if (snapshot.wakeId) pending = snapshot.wakeId;
        if (!visible) return null;
        const active = new Set(snapshot.runs.filter(r => r.status === 'running' || r.status === 'queued').map(r => r.id));
        for (const id of played) if (!active.has(id)) played.delete(id);
        const action = choose({wakeId:pending,runs:snapshot.runs,visible,now});
        pending = null;
        return action && !played.has(action.id) ? action : null;
      },
    };
  }

  var target = root || (typeof globalThis !== "undefined" ? globalThis : {});
  target.trioWindowFocus = { choose, tracker };
})(typeof window !== "undefined" ? window : this);
