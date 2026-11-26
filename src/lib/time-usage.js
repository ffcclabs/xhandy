(function () {
  const KEY = "xh:timeUsage";
  const categories = ["reply", "home", "post", "notifications", "other"];
  const heartbeat = 5000;
  const maxGap = heartbeat + 4000;

  function category(path, search, editingReply) {
    if (editingReply || (path === "/compose/post" && new URLSearchParams(search).has("in_reply_to"))) return "reply";
    if (path === "/home" || path === "/") return "home";
    if (/^\/(?:[^/]+|i\/web)\/status\/\d+(?:\/|$)/.test(path)) return "post";
    if (/^\/notifications(?:\/|$)/.test(path)) return "notifications";
    return "other";
  }

  function dayKey(date) {
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map(n => String(n).padStart(2, "0")).join("-");
  }

  function insert(segments, start, end, kind) {
    const next = [];
    for (const segment of segments) {
      const [from, to] = segment;
      if (start < end && from > start) next.push([start, Math.min(from, end), kind]);
      next.push(segment);
      start = Math.max(start, to);
    }
    if (start < end) next.push([start, end, kind]);
    const merged = [];
    for (const segment of next) {
      const last = merged.at(-1);
      if (last && last[1] === segment[0] && last[2] === segment[2]) last[1] = segment[1];
      else merged.push([...segment]);
    }
    return merged;
  }

  function record(usage, { start, end, kind }, now = Date.now()) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < 0 || end <= start || end - start > maxGap || end > now || !categories.includes(kind)) return false;
    const boundary = usage.changedAt || 0;
    if (usage.paused) end = Math.min(end, boundary);
    else start = Math.max(start, boundary);
    if (start >= end) return false;

    const days = (usage.days ||= {});
    while (start < end) {
      const date = new Date(start);
      const midnight = +new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
      const stop = Math.min(end, midnight);
      const key = dayKey(date);
      days[key] = insert(days[key] || [], start, stop, kind);
      start = stop;
    }
    return true;
  }

  function summary(usage, day, legacy = 0) {
    legacy = Number.isFinite(legacy) ? Math.max(0, Math.floor(legacy)) : 0;
    const raw = Object.fromEntries(categories.map(key => [key, 0]));
    for (const [start, end, kind] of usage?.days?.[day] || []) raw[kind] += end - start;
    const seconds = Object.fromEntries(categories.map(key => [key, Math.floor(raw[key] / 1000)]));
    const categorized = Math.floor(Object.values(raw).reduce((a, b) => a + b, 0) / 1000);
    const carry = categorized - Object.values(seconds).reduce((a, b) => a + b, 0);
    for (const key of [...categories].sort((a, b) => raw[b] % 1000 - raw[a] % 1000).slice(0, carry)) seconds[key]++;
    return { ...seconds, legacy, total: categorized + legacy };
  }

  function clean(value) {
    const out = { paused: value?.paused === true, changedAt: Date.now(), days: {} };
    for (const [day, intervals] of Object.entries(value?.days || {})) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Array.isArray(intervals)) continue;
      let segments = [];
      for (const interval of intervals) {
        if (!Array.isArray(interval)) continue;
        const [start, end, kind] = interval;
        // The day was assigned in the local timezone where the interval was recorded.
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start ||
            end - start > 26 * 60 * 60 * 1000 || !categories.includes(kind)) continue;
        segments = insert(segments, start, end, kind);
      }
      if (segments.length) out.days[day] = segments;
    }
    return out;
  }

  function format(seconds) {
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
      .map(n => String(n).padStart(2, "0")).join(":");
  }

  const api = { KEY, categories, heartbeat, maxGap, category, record, clean, summary, format };
  (globalThis.XH ||= {}).timeUsage = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
