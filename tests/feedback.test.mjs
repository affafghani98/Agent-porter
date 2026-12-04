import { test } from "node:test";
import assert from "node:assert/strict";
import { FeedbackSender } from "../site/ui/feedback-form.js";

const fakeFetch = (reply, calls = []) => async (url, init) => {
  calls.push({ url, body: JSON.parse(init.body) });
  if (reply instanceof Error) throw reply;
  return { ok: reply.ok ?? true, json: async () => reply.json };
};

test("feedback is posted with kind, trimmed message and optional email", async () => {
  const calls = [];
  const result = await FeedbackSender.send({ kind: "Idea", message: "  add LangGraph  ", email: " me@x.io " }, fakeFetch({ json: { success: true } }, calls));
  assert.deepEqual(result, { ok: true });
  assert.equal(calls[0].url, FeedbackSender.ENDPOINT);
  assert.equal(calls[0].body.message, "add LangGraph");
  assert.equal(calls[0].body.email, "me@x.io");
  assert.equal(calls[0].body.subject, "Agent Porter feedback: Idea");
});

test("no email field when the visitor leaves it empty", async () => {
  const calls = [];
  await FeedbackSender.send({ kind: "Bug", message: "x" }, fakeFetch({ json: { success: true } }, calls));
  assert.equal("email" in calls[0].body, false);
});

test("empty messages and bots are never sent", async () => {
  const calls = [];
  assert.equal((await FeedbackSender.send({ kind: "Bug", message: "   " }, fakeFetch({}, calls))).ok, false);
  assert.equal((await FeedbackSender.send({ kind: "Bug", message: "spam", botcheck: true }, fakeFetch({}, calls))).ok, true);
  assert.equal(calls.length, 0);
});

test("long messages are cut to the limit", async () => {
  const calls = [];
  await FeedbackSender.send({ kind: "Other", message: "a".repeat(5000) }, fakeFetch({ json: { success: true } }, calls));
  assert.equal(calls[0].body.message.length, FeedbackSender.MAX_LENGTH);
});

test("service errors and lost connections give a readable reason", async () => {
  const refused = await FeedbackSender.send({ kind: "Bug", message: "x" }, fakeFetch({ ok: false, json: { success: false } }));
  assert.match(refused.reason, /try again/);
  const offline = await FeedbackSender.send({ kind: "Bug", message: "x" }, fakeFetch(new Error("offline")));
  assert.match(offline.reason, /connection/);
});
