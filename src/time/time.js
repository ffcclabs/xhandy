(async function () {
  const { store, timeUsage, t, icon, setLang, resolveLang } = globalThis.XH;
  const date = document.getElementById("date");
  const total = document.getElementById("total");
  const categories = document.getElementById("categories");
  const state = document.getElementById("state");
  const pause = document.getElementById("pause");
  const error = document.getElementById("error");
  const history = document.getElementById("history");
  const historyToggle = document.getElementById("history-toggle");
  const icons = { reply: "replyEdit", home: "home", post: "note", notifications: "bell", other: "grid", legacy: "note" };
  const rows = new Map();

  for (const [kind, name] of Object.entries(icons)) {
    const row = document.createElement("div");
    row.className = "row";
    row.dataset.kind = kind;
    const term = document.createElement("dt");
    const symbol = document.createElement("span");
    symbol.className = "icon";
    symbol.append(icon(name, 23));
    const label = document.createElement("span");
    term.append(symbol, label);
    const value = document.createElement("dd");
    row.append(term, value);
    categories.append(row);
    rows.set(kind, { row, label, value });
  }

  let current = await store.get();
  let today = store.dayKey();
  date.max = date.value = today;

  function summary(day) {
    return timeUsage.summary(current.timeUsage, day, current.days[day]?.seconds);
  }

  function renderHistory() {
    if (history.hidden) return;
    const keys = new Set([...Object.keys(current.timeUsage.days || {}), ...Object.keys(current.days)]);
    const days = Array.from(keys).sort().reverse().filter(day => day <= today && summary(day).total > 0);
    const items = days.map(day => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.day = day;
      button.setAttribute("aria-current", day === date.value ? "date" : "false");
      const duration = document.createElement("time");
      duration.textContent = timeUsage.format(summary(day).total);
      button.append(day, duration);
      item.append(button);
      return item;
    });
    if (!items.length) {
      const empty = document.createElement("li");
      empty.textContent = t("time_empty");
      items.push(empty);
    }
    const activeDay = history.contains(document.activeElement) && document.activeElement.dataset.day;
    history.replaceChildren(...items);
    if (activeDay) [...history.querySelectorAll("button")].find(button => button.dataset.day === activeDay)?.focus();
  }

  function render() {
    const nextDay = store.dayKey();
    if (date.value === today) date.value = nextDay;
    today = date.max = nextDay;
    const usage = summary(date.value || today);
    total.textContent = timeUsage.format(usage.total);
    for (const [kind, { row, label, value }] of rows) {
      label.textContent = t("time_" + kind);
      value.textContent = timeUsage.format(usage[kind]);
      row.hidden = kind === "legacy" && !usage.legacy;
    }
    const paused = !!current.timeUsage.paused;
    const status = t(paused ? "time_paused" : "time_enabled");
    state.dataset.paused = String(paused);
    if (state.textContent !== status) state.textContent = status;
    pause.textContent = t(paused ? "time_resume" : "time_pause");
    renderHistory();
  }

  function localize() {
    document.documentElement.lang = setLang(resolveLang(current.settings.lang, navigator.language));
    document.title = t("time_title");
    document.querySelectorAll("[data-i18n]").forEach(el => { el.textContent = t(el.dataset.i18n); });
  }

  date.addEventListener("change", render);
  historyToggle.addEventListener("click", () => {
    history.hidden = !history.hidden;
    historyToggle.setAttribute("aria-expanded", String(!history.hidden));
    renderHistory();
  });
  history.addEventListener("click", event => {
    const day = event.target.closest("button")?.dataset.day;
    if (!day) return;
    date.value = day;
    render();
  });
  pause.addEventListener("click", async () => {
    pause.disabled = true;
    error.hidden = true;
    try {
      const result = await chrome.runtime.sendMessage({ type: "xh-time-pause", paused: !current.timeUsage.paused });
      if (!result?.ok) throw new Error();
      current = await store.get();
      render();
    } catch (_) {
      error.textContent = t("time_error");
      error.hidden = false;
    } finally {
      pause.disabled = false;
    }
  });
  store.onChange((s, changed) => {
    current = s;
    if (changed.includes("settings")) localize();
    if (changed.some(part => ["timeUsage", "days", "settings"].includes(part))) render();
  });
  setInterval(() => { if (today !== store.dayKey()) render(); }, 1000);
  localize();
  render();
  pause.disabled = false;
})();
