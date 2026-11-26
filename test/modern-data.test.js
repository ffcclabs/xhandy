const test = require("node:test");
const assert = require("node:assert/strict");
const { collectPosts, collectCreated, collectInbound, preloadedPayloads } = require("../src/page-hook.js");
const timeline = require("./fixtures/modern-post-data.json");
const me = { handle: "me_test", id: "99" };

test("reads modern timeline counts, timestamps and reply references without losing partial duplicates", () => {
  const partial = { __typename: "Tweet", rest_id: "1001", legacy: { conversation_id_str: "1002" } };
  const result = collectPosts([partial, timeline], me);
  assert.deepEqual(result.find(post => post.id === "1001"), {
    id: "1001", views: 320, replies: 3, likes: 9, at: 1795505000123,
    author: "me_test", to: "modernfriend", inReplyTo: "1002", text: "Good point",
  });
  assert.equal(result.find(post => post.id === "1002").authorFollowers, 500);
  assert.equal(result.find(post => post.id === "1003").likes, 0);
});

test("recognizes a live reply confirmation using the new counts and details layout", () => {
  const confirmation = { data: { create_tweet: { tweet_results: { result: timeline.data.items[0] } } } };
  assert.deepEqual(collectCreated("https://api.x.com/graphql/example/CreateTweet", confirmation), {
    ok: true, id: "1001", at: 1795505000123, kind: "reply", text: "Good point", to: "modernfriend", inReplyTo: "1002",
  });
});

test("reads modern reply, quote and mention references, but skips auto-prefilled mentions", () => {
  const own = timeline.data.items[0];
  const incoming = timeline.data.items[2];
  const quote = { ...incoming, rest_id: "1004", reply_to_user_results: null, quoted_tweet_results: { result: own } };
  const mention = {
    ...incoming, rest_id: "1005", reply_to_user_results: null,
    mention_entities: [{ id_str: "99", screen_name: "me_test", indices: [11, 19] }],
  };
  const prefill = { ...mention, rest_id: "1006", mention_entities: [{ id_str: "99", indices: [0, 8] }] };
  const interactions = collectInbound([incoming, quote, mention, prefill], me);
  assert.deepEqual(Object.fromEntries(interactions.map(x => [x.key, x.kind])), {
    "P:1003": "reply", "P:1004": "quote", "P:1005": "mention",
  });
  assert.equal(interactions.find(x => x.key === "P:1003").at, 1795505100123);
});

test("reads inbound likes from modern notification references and deduplicates them", () => {
  const wrap = result => ({ id_results: { result } });
  const own = timeline.data.items[0];
  const liker = timeline.data.items[2].core.user_results.result;
  const notification = {
    __typename: "TimelineNotification", icon: "heart_icon", timestamp_ms: "1795505200123",
    template: {
      __typename: "TimelineNotificationAggregateUserActions",
      from_users: [wrap(liker), wrap(liker)],
      target_objects: [wrap(own), wrap(timeline.data.items[1])],
    },
  };
  assert.deepEqual(collectInbound([notification, notification], me).filter(x => x.kind === "like"), [{
    kind: "like", from: { handle: "modernfriend", id: "81", name: null },
    key: "L:81:1001", at: 1795505200123,
  }]);
});

test("extracts X's embedded relay JSON without evaluating inline code", () => {
  const encoded = JSON.stringify(JSON.stringify(timeline));
  const source = `($R=>$R[48].next({kind:1,requestId:3,result:{kind:"json",value:${encoded}}}))([]);document.currentScript.remove()`;
  assert.deepEqual(preloadedPayloads(source), [timeline]);
  assert.deepEqual(preloadedPayloads(`const unrelated={value:${encoded}}`), []);
  assert.deepEqual(preloadedPayloads('const record={requestId:7,value:"{\\"__typename\\":}"}'), []);
});
