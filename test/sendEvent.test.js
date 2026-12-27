import assert from "node:assert/strict";
import test from "node:test";
import { sendEvent } from "../client/sendEvent.js";

function retry(message) {
  const attempts = [];
  const failure = new DOMException("Channel closed", "InvalidStateError");
  const channel = {
    send(data) {
      attempts.push(JSON.parse(data));
      if (attempts.length === 1) throw failure;
    },
  };

  assert.throws(() => sendEvent(channel, message), failure);
  const logged = sendEvent(channel, message);
  assert.equal(attempts.length, 2);
  assert.ok(attempts.every((event) => !("timestamp" in event)));
  return { attempts, logged };
}

test("retrying a session update generates a fresh ID", () => {
  const message = { type: "session.update", session: { tools: [] } };
  const { attempts, logged } = retry(message);

  assert.deepEqual(message, { type: "session.update", session: { tools: [] } });
  assert.ok(attempts[0].event_id);
  assert.notEqual(attempts[0].event_id, attempts[1].event_id);
  assert.equal(logged.event_id, attempts[1].event_id);
  assert.ok(logged.timestamp);
});

test("a retry keeps the caller's ID and display timestamp", () => {
  const message = {
    type: "session.update",
    event_id: "provided",
    timestamp: "12:00",
  };
  const { attempts, logged } = retry(message);

  assert.equal(attempts[0].event_id, "provided");
  assert.equal(attempts[1].event_id, "provided");
  assert.deepEqual(logged, message);
  assert.equal(logged.timestamp, "12:00");
});
