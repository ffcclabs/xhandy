/* global importScripts, XH */
importScripts("lib/time-usage.js");

const timing = XH.timeUsage;
let queue = Promise.resolve();

function serialize(task) {
  const result = queue.then(task);
  queue = result.catch(error => console.warn("Xhandy time:", error.message));
  return result;
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!["xh-time-record", "xh-time-pause", "xh-time-open"].includes(message?.type)) return;
  const onX = !!sender.tab && sender.frameId === 0 && /^https:\/\/(?:x|twitter)\.com\//.test(sender.url || "");
  const dashboard = sender.url === chrome.runtime.getURL("src/time/time.html");
  if (message.type === "xh-time-pause" ? !dashboard : !onX) return;
  serialize(async () => {
    if (message.type === "xh-time-open") {
      await chrome.tabs.create({ url: chrome.runtime.getURL("src/time/time.html") });
      return;
    }
    const usage = (await chrome.storage.local.get(timing.KEY))[timing.KEY] || {};
    if (message.type === "xh-time-pause") {
      if (typeof message.paused !== "boolean") return;
      usage.paused = message.paused;
      usage.changedAt = Date.now();
    } else if (!timing.record(usage, message)) return;
    await chrome.storage.local.set({ [timing.KEY]: usage });
  }).then(() => respond({ ok: true }), () => respond({ error: "failed" }));
  return true;
});
