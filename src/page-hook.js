// Runs in the page's own JS world (MAIN) so it can see the responses X's web app already
// receives, including data X embeds in the first page. It never sends requests of its own
// or modifies responses. It passes the fields Xhandy uses to the content script.
(function () {
  // Walk any JSON value and collect User objects that carry relationship info.
  function collectRelations(root) {
    const out = new Map();
    const stack = [root];
    while (stack.length) {
      const v = stack.pop();
      if (!v || typeof v !== "object") continue;
      if (Array.isArray(v)) {
        for (const x of v) stack.push(x);
        continue;
      }
      if (v.__typename === "User" && v.relationship_perspectives && v.core && v.core.screen_name) {
        const r = v.relationship_perspectives;
        const entry = {
          handle: v.core.screen_name,
          name: v.core.name || null,
          id: v.rest_id || null,
        };
        // Only pass a flag X actually sent: an omitted one is unknown, not false.
        if (typeof r.following === "boolean") entry.following = r.following;
        if (typeof r.followed_by === "boolean") entry.followedBy = r.followed_by;
        let rawFo = v.relationship_counts?.followers;
        if (rawFo == null && v.legacy) rawFo = v.legacy.followers_count;
        if (rawFo != null) {
          const fc = Number(rawFo);
          if (Number.isFinite(fc) && fc >= 0) entry.followers = fc;
        }
        let rawFg = v.relationship_counts?.following;
        if (rawFg == null && v.legacy) rawFg = v.legacy.friends_count;
        if (rawFg != null) {
          const fg = Number(rawFg);
          if (Number.isFinite(fg) && fg >= 0) entry.followingCount = fg;
        }
        const key = v.core.screen_name.toLowerCase();
        const existing = out.get(key);
        if (existing) {
          for (const k of ["following", "followedBy", "followers", "followingCount"]) {
            if (entry[k] == null && existing[k] != null) entry[k] = existing[k];
          }
        }
        out.set(key, entry);
      }
      for (const k in v) stack.push(v[k]);
    }
    return [...out.values()];
  }

  function decodeEntities(s) {
    return s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  }

  function postTime(tweet) {
    const milliseconds = tweet.details?.created_at_ms;
    return Number.isFinite(milliseconds) && milliseconds > 0
      ? milliseconds
      : Date.parse(tweet.legacy?.created_at);
  }

  function postReply(tweet) {
    const parent = tweet.reply_to_results;
    const target = tweet.reply_to_user_results;
    const user = target?.result;
    return {
      id: parent?.rest_id ?? tweet.legacy?.in_reply_to_status_id_str,
      handle: user?.core?.screen_name ?? user?.legacy?.screen_name ?? tweet.legacy?.in_reply_to_screen_name,
      userId: user?.rest_id ?? target?.rest_id ?? tweet.legacy?.in_reply_to_user_id_str,
    };
  }

  function postText(tweet) {
    const noteText = tweet.note_tweet?.note_tweet_results?.result?.text ?? tweet.note_tweet?.text;
    if (typeof noteText === "string") return decodeEntities(noteText);
    const text = tweet.details?.full_text ?? tweet.legacy?.full_text;
    if (typeof text !== "string") return undefined;
    const range = tweet.details?.display_text_range ?? tweet.legacy?.display_text_range;
    const display = Array.isArray(range) && range.length === 2 && range.every(Number.isInteger)
      ? Array.from(text).slice(range[0], range[1]).join("")
      : text;
    return decodeEntities(display);
  }

  function count(value) {
    if ((typeof value !== "number" && typeof value !== "string") || value === "") return undefined;
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  }

  // Walk any JSON value and collect post stats: [{ id, views?, replies?, likes?, at?, to?, author?, authorFollowers?, inReplyTo?, text? }].
  function collectPosts(root, me) {
    const out = new Map();
    const stack = [root];
    while (stack.length) {
      const v = stack.pop();
      if (!v || typeof v !== "object") continue;
      if (Array.isArray(v)) {
        for (const x of v) stack.push(x);
        continue;
      }
      if (v.__typename === "Tweet" && v.rest_id) {
        const post = { id: String(v.rest_id) };
        const fields = {
          views: count(v.views?.count),
          replies: count(v.counts?.reply_count ?? v.legacy?.reply_count),
          likes: count(v.counts?.favorite_count ?? v.legacy?.favorite_count),
          at: postTime(v),
        };
        for (const [key, value] of Object.entries(fields)) if (Number.isFinite(value)) post[key] = value;
        const user = v.core && v.core.user_results && v.core.user_results.result;
        const author = user && ((user.core && user.core.screen_name) || (user.legacy && user.legacy.screen_name));
        if (typeof author === "string" && author) {
          post.author = author;
        }
        const followers = count(user?.relationship_counts?.followers ?? user?.legacy?.followers_count);
        if (followers !== undefined) post.authorFollowers = followers;
        const reply = postReply(v);
        if (typeof reply.id === "string" && reply.id) post.inReplyTo = reply.id;
        if (typeof reply.handle === "string" && reply.handle) post.to = reply.handle;
        if (me && (me.handle || me.id)) {
          const myHandle = me.handle && typeof me.handle === "string" ? me.handle.toLowerCase() : null;
          const myId = me.id != null ? String(me.id) : null;
          const authorHandle = post.author || (user && user.screen_name) || v.legacy?.screen_name || null;
          const authorId = (user && (user.rest_id || user.id_str || user.id)) || v.legacy?.user_id_str || null;
          const isMe = (myId && authorId != null && String(authorId) === myId) ||
                       (myHandle && authorHandle != null && String(authorHandle).toLowerCase() === myHandle);
          if (isMe) {
            const value = postText(v);
            if (value !== undefined) post.text = Array.from(value).slice(0, 80).join("");
          }
        }
        out.set(post.id, { ...out.get(post.id), ...post });
      }
      for (const k in v) stack.push(v[k]);
    }
    return [...out.values()];
  }
  const collectViews = collectPosts;

  // The user's own follow or unfollow, from X's reply to it: POST .../friendships/create.json
  // (or destroy.json) answers with the account. Seeing the request rather than a button means
  // every way of following counts (Follow buttons, the post's ⋯ menu, ...), and failed ones don't.
  const FRIENDSHIP = /\/friendships\/(create|destroy)\.json(\?|$)/;
  function collectFriendship(url, json) {
    const m = FRIENDSHIP.exec(url);
    if (!m || !json || typeof json.screen_name !== "string") return [];
    return [{ handle: json.screen_name, name: json.name || null, id: json.id_str || null, on: m[1] === "create" }];
  }

  // The user's own post or reply, from X's GraphQL mutation: POST .../(CreateTweet|CreateNoteTweet)
  const POST_URL = /\/graphql\/[^/]+\/(CreateTweet|CreateNoteTweet)(\?|$)/;

  function collectCreated(url, json, ok = true, receiveTime = Date.now()) {
    if (typeof url !== "string" || !POST_URL.test(url)) return null;
    if (!ok) return { ok: false };
    if (!json || typeof json !== "object") return { ok: false };

    let res = json.data?.create_tweet?.tweet_results?.result || json.data?.notetweet_create?.tweet_results?.result;
    if (res && res.tweet) res = res.tweet;

    if (!res) {
      return json.errors ? { ok: false } : { shape: "unknown" };
    }

    const text = postText(res);
    if (text === undefined) return { shape: "unknown" };
    const reply = postReply(res);
    const inReplyTo = typeof reply.id === "string" ? reply.id : null;
    const isReply = Boolean(inReplyTo);
    const kind = isReply ? "reply" : "post";
    const to = isReply && typeof reply.handle === "string" ? reply.handle : null;
    const id = res.rest_id != null ? String(res.rest_id) : (res.legacy?.id_str || null);
    let at = postTime(res);
    if (!Number.isFinite(at)) at = typeof receiveTime === "number" && Number.isFinite(receiveTime) ? receiveTime : Date.now();
    return { ok: true, id, at, kind, text, to, inReplyTo };
  }

  // X sends notification times as epoch milliseconds in a string, or as an ISO date.
  function parseTime(x) {
    if (x == null || x === "") return 0;
    const n = /^\d+$/.test(String(x)) ? Number(x) : Date.parse(x);
    return Number.isFinite(n) ? n : 0;
  }

  // Walk any JSON value and collect inbound interactions (likes, replies, quotes, mentions):
  // [{ kind, from: { handle, id, name }, key, at }]
  function collectInbound(json, me) {
    if (!json || typeof json !== "object") return [];
    if (!me || (!me.handle && !me.id)) return [];

    const myHandle = me.handle && typeof me.handle === "string" ? me.handle.toLowerCase() : null;
    const myId = me.id != null ? String(me.id) : null;

    function isTargetMe(targetHandle, targetId) {
      if (myId && targetId != null && String(targetId) === myId) return true;
      if (myHandle && targetHandle != null && String(targetHandle).toLowerCase() === myHandle) return true;
      return false;
    }

    function getUser(u) {
      if (!u || typeof u !== "object") return null;
      return u.id_results?.result || u.user_results?.result || u.result || u;
    }

    function getUserHandle(user) {
      if (!user || typeof user !== "object") return null;
      return (user.core && user.core.screen_name) || (user.legacy && user.legacy.screen_name) || user.screen_name || null;
    }

    function getUserId(user) {
      if (!user || typeof user !== "object") return null;
      const id = user.rest_id || user.id_str || user.id;
      return id != null ? String(id) : null;
    }

    function getUserName(user) {
      if (!user || typeof user !== "object") return null;
      return (user.core && user.core.name) || (user.legacy && user.legacy.name) || user.name || null;
    }

    function isUserMe(user) {
      if (!user) return false;
      return isTargetMe(getUserHandle(user), getUserId(user));
    }

    const out = new Map();
    const stack = [json];
    while (stack.length) {
      const v = stack.pop();
      if (!v || typeof v !== "object") continue;
      if (Array.isArray(v)) {
        for (const x of v) stack.push(x);
        continue;
      }

      // 1. Likes from notifications
      if ((v.icon ?? v.notification_icon) === "heart_icon") {
        const template = v.template;
        if (template && template.__typename === "TimelineNotificationAggregateUserActions") {
          const element = v.clientEventInfo && v.clientEventInfo.element;
          if (!element || element.includes("liked")) {
            const at = parseTime(v.timestamp_ms) || Date.now();
            const fromUsers = Array.isArray(template.from_users) ? template.from_users : [];
            const targetObjects = Array.isArray(template.target_objects) ? template.target_objects : [];

            for (const rawUser of fromUsers) {
              const user = getUser(rawUser);
              if (!user || isUserMe(user)) continue;
              const likerId = getUserId(user);
              const likerHandle = getUserHandle(user);
              const likerName = getUserName(user);
              if (!likerId || !likerHandle) continue;

              for (const rawTarget of targetObjects) {
                const result = rawTarget.id_results?.result ?? rawTarget.tweet_results?.result ?? rawTarget.result ?? rawTarget;
                const tweet = result.tweet ?? result;
                if (!tweet || typeof tweet !== "object") continue;
                const postId = tweet.rest_id || tweet.legacy?.id_str || tweet.id_str;
                if (!postId) continue;

                const tweetAuthor = tweet.core?.user_results?.result || tweet.author;
                if (tweetAuthor && !isUserMe(tweetAuthor)) continue;

                const key = `L:${likerId}:${postId}`;
                if (!out.has(key)) {
                  out.set(key, {
                    kind: "like",
                    from: {
                      handle: likerHandle,
                      id: likerId,
                      name: likerName,
                    },
                    key,
                    at,
                  });
                }
              }
            }
          }
        }
      }

      // 2. Posts: replies, quotes, mentions (priority reply > quote > mention)
      if (v.__typename === "Tweet" && (v.rest_id || v.id_str)) {
        const postId = String(v.rest_id || v.id_str);
        const author = v.core?.user_results?.result || v.author;
        const authorHandle = getUserHandle(author) || v.legacy?.screen_name;
        const authorId = getUserId(author) || v.legacy?.user_id_str;
        const authorName = getUserName(author);

        if (authorHandle && !isUserMe(author) && !isTargetMe(authorHandle, authorId)) {
          const legacy = v.legacy || {};
          const key = `P:${postId}`;

          // Reply
          const reply = postReply(v);
          const isReply = isTargetMe(reply.handle, reply.userId);

          // Quote
          let isQuote = false;
          const quotedResult = v.quoted_tweet_results?.result ?? v.quoted_status_result?.result;
          if (!isReply && quotedResult) {
            const quoted = quotedResult.tweet || quotedResult;
            const quotedAuthor = quoted.core?.user_results?.result || quoted.author;
            const quotedHandle = getUserHandle(quotedAuthor) || quoted.legacy?.screen_name;
            const quotedId = getUserId(quotedAuthor) || quoted.legacy?.user_id_str;
            if (isTargetMe(quotedHandle, quotedId)) {
              isQuote = true;
            }
          }

          // Mention
          let isMention = false;
          const mentions = v.mention_entities ?? legacy.entities?.user_mentions;
          if (!isReply && !isQuote && Array.isArray(mentions)) {
            const range = v.details?.display_text_range ?? legacy.display_text_range;
            const textStart = Array.isArray(range) && typeof range[0] === "number" ? range[0] : 0;

            for (const m of mentions) {
              if (!m || typeof m !== "object") continue;
              if (isTargetMe(m.screen_name, m.id_str || m.id)) {
                if (Array.isArray(m.indices) && typeof m.indices[0] === "number" && m.indices[0] < textStart) {
                  continue; // auto-mention of a reply
                }
                isMention = true;
                break;
              }
            }
          }

          let kind = null;
          if (isReply) kind = "reply";
          else if (isQuote) kind = "quote";
          else if (isMention) kind = "mention";

          if (kind && !out.has(key)) {
            const at = postTime(v) || Date.now();
            out.set(key, {
              kind,
              from: {
                handle: authorHandle,
                id: authorId ? String(authorId) : null,
                name: authorName,
              },
              key,
              at,
            });
          }
        }
      }

      for (const k in v) stack.push(v[k]);
    }
    return [...out.values()];
  }

  // X's streamed page embeds the same GraphQL payload as a JSON string in a relay record.
  // Extract the JSON value without executing the surrounding script.
  function preloadedPayloads(source) {
    if (!/\brequestId:\s*\d+/.test(source) || !/\\"(?:__typename|search_by_raw_query)\\"/.test(source)) return [];
    const payloads = [];
    for (const match of source.matchAll(/\bvalue:\s*("(?:[^"\\]|\\[\s\S])*")/g)) {
      const literal = match[1];
      if (!literal.startsWith('"{') || !/\\"(?:__typename|search_by_raw_query)\\"/.test(literal)) continue;
      try {
        const payload = JSON.parse(JSON.parse(literal));
        if (payload?.data && typeof payload.data === "object") payloads.push(payload);
      } catch (_) {
        // An unrelated script value, or an incomplete stream record.
      }
    }
    return payloads;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { collectRelations, collectViews, collectPosts, collectFriendship, collectCreated, collectInbound, preloadedPayloads };
    return;
  }

  const API = /\/i\/api\/|\/graphql\//;
  const EVENT = "xh-relations";

  // The content script loads after the first timeline request, so keep payloads until it
  // says it is ready ("xh-ready"), then replay them.
  let ready = false;
  const buffer = [];

  function send(detail) {
    window.dispatchEvent(new CustomEvent(EVENT, { detail }));
  }

  let currentMe = { handle: null, id: null };

  function updateMeFromViewer(json) {
    const container = json?.data?.viewer_v2 ?? json?.data?.viewer;
    const viewer = container?.user_results?.result;
    if (viewer?.rest_id) currentMe.id = String(viewer.rest_id);
    const handle = viewer?.core?.screen_name ?? viewer?.legacy?.screen_name;
    if (typeof handle === "string") currentMe.handle = handle;
    return viewer;
  }

  function getMe() {
    try {
      const initial = window.__INITIAL_DATA__;
      if (!currentMe.id && /^\d{1,20}$/.test(initial?.viewerId)) currentMe.id = String(initial.viewerId);
      if (!currentMe.handle && /^[A-Za-z0-9_]{1,15}$/.test(initial?.viewerScreenName)) {
        currentMe.handle = initial.viewerScreenName;
      }
      if (!currentMe.handle && typeof document !== "undefined") {
        const a = document.querySelector(
          'a[data-testid="AppTabBar_Profile_Link"], nav a[aria-label="Profile"], nav a[aria-label="个人资料"], nav a[aria-label="個人資料"]'
        );
        const m = a && (a.getAttribute("href") || "").match(/^\/([A-Za-z0-9_]{1,15})$/);
        if (m) currentMe.handle = m[1];
      }
    } catch (_) {}
    return (currentMe.handle || currentMe.id) ? currentMe : null;
  }

  window.addEventListener("xh-ready", (e) => {
    ready = true;
    if (e && e.detail && typeof e.detail === "object") {
      if (e.detail.handle) currentMe.handle = e.detail.handle;
      if (e.detail.id) currentMe.id = e.detail.id;
    }
    buffer.splice(0).forEach(send);
  });

  function dispatch(payload) {
    const detail = JSON.stringify(payload);
    if (ready) send(detail);
    else if (buffer.length < 50) buffer.push(detail);
  }

  function emitSeen() {
    try {
      dispatch({ u: [], v: [], f: [], c: [{ seen: true }], n: [], at: Date.now() });
    } catch (_) {}
  }

  function emit(json, url, ok = true) {
    try {
      const viewer = updateMeFromViewer(json);
      const me = getMe();
      const u = ok ? collectRelations(json) : [];
      const viewerFollowers = count(viewer?.relationship_counts?.followers ?? viewer?.legacy?.followers_count);
      if (ok && me?.handle && viewerFollowers !== undefined &&
          !u.some(entry => entry.handle.toLowerCase() === me.handle.toLowerCase() && entry.followers !== undefined)) {
        u.unshift({ handle: me.handle, id: me.id, followers: viewerFollowers });
      }
      const v = ok ? collectPosts(json, me) : [];
      const f = ok ? collectFriendship(url, json) : [];
      const created = collectCreated(url, json, ok);
      const c = created ? [created] : [];
      const n = (ok && me) ? collectInbound(json, me) : [];
      // Strings cross the MAIN/isolated world boundary reliably; objects may not.
      if (u.length || v.length || f.length || c.length || n.length) dispatch({ u, v, f, c, n, at: Date.now() });
    } catch (_) {
      // Never let Xhandy break X.
    }
  }

  const scannedScripts = new WeakSet();
  function readPreloaded(script) {
    if (script?.nodeName !== "SCRIPT" || script.hasAttribute("src") || scannedScripts.has(script)) return;
    const source = script.textContent;
    if (!source) return;
    scannedScripts.add(script);
    for (const payload of preloadedPayloads(source)) emit(payload, "");
  }

  // Some streamed records remove their script element immediately after running.
  const preloadObserver = new MutationObserver((records) => {
    for (const record of records) {
      readPreloaded(record.target);
      for (const node of record.addedNodes) readPreloaded(node);
    }
  });
  preloadObserver.observe(document, { childList: true, subtree: true });
  Array.from(document.scripts).forEach(readPreloaded);
  window.addEventListener("load", () => preloadObserver.disconnect(), { once: true });

  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    const p = origFetch.apply(this, arguments);
    try {
      const url = typeof input === "string" ? input : input?.url ?? input?.href;
      if (url && (API.test(url) || FRIENDSHIP.test(url))) {
        const isPost = POST_URL.test(url);
        if (isPost) emitSeen();
        // Every step is caught: a failure here must never surface as an error, on X or in chrome://extensions.
        p.then((res) => {
          const ct = res.headers.get("content-type") || "";
          if (res.ok && ct.includes("json")) {
            return res
              .clone()
              .json()
              .then((json) => emit(json, url, true))
              .catch(() => {
                if (isPost) emit(null, url, false);
              });
          }
          if (isPost) {
            if (ct.includes("json")) {
              return res
                .clone()
                .json()
                .then((json) => emit(json, url, false))
                .catch(() => emit(null, url, false));
            }
            emit(null, url, false);
          }
        }).catch(() => {
          if (isPost) emit(null, url, false);
        });
      }
    } catch (_) {}
    return p;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      const href = url && String(url);
      if (href && (API.test(href) || FRIENDSHIP.test(href))) {
        const isPost = POST_URL.test(href);
        if (isPost) emitSeen();
        this.addEventListener("load", function () {
          try {
            const ok = this.status >= 200 && this.status < 300;
            if (!ok && !isPost) return;
            let json = null;
            try {
              if (this.responseType === "json") json = this.response;
              else if (this.responseType === "" || this.responseType === "text") json = JSON.parse(this.responseText);
            } catch (_) {}
            emit(json, href, ok);
          } catch (_) {}
        });
        if (isPost) {
          this.addEventListener("error", function () {
            try { emit(null, href, false); } catch (_) {}
          });
          this.addEventListener("abort", function () {
            try { emit(null, href, false); } catch (_) {}
          });
        }
      }
    } catch (_) {}
    return origOpen.apply(this, arguments);
  };
})();
