import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { getLessons } from "./scrapper.ts";

const realFetch = globalThis.fetch;
const realCwd = process.cwd();
let requests;

const event = {
  date: "2026-12-10",
  start: "08:00",
  end: "09:35",
  subject: "Grafika komputerowa",
  type: "wykład",
  teacher: "Kowalski Jan",
  room: "317 S",
  color: "#CD5C5C",
};

function serve(handler) {
  globalThis.fetch = async (url, init) => {
    const headers = new Headers(init?.headers);
    requests.push({ url: String(url), userAgent: headers.get("User-Agent"), ifNoneMatch: headers.get("If-None-Match") });
    return handler(String(url), headers);
  };
}

function plan(events, etag = 'W/"v1"') {
  return () => new Response(JSON.stringify({ events, fetched_at: "2026-12-07 18:11:24" }), { status: 200, headers: { ETag: etag } });
}

function writeCache(id, body) {
  fs.mkdirSync("cache", { recursive: true });
  fs.writeFileSync(path.join("cache", `plan-${id}.json`), typeof body === "string" ? body : JSON.stringify(body));
}

beforeEach(() => {
  process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), "wat-test-")));
  requests = [];
});

afterEach(() => {
  globalThis.fetch = realFetch;
  process.chdir(realCwd);
});

test("group's lessons come from watplan.me with their own start and end times", async () => {
  serve(plan([event]));

  const lessons = await getLessons("G1", []);

  assert.equal(requests[0].url, "https://watplan.me/api/plan/G1");
  assert.deepEqual(lessons, [{
    name: "Grafika komputerowa",
    type: "Wykład",
    teacher: " Kowalski Jan",
    date: ["2026", "12", "10"],
    block: { from: [8, 0], to: [9, 35] },
    data: "317 S",
  }]);
});

test("requests identify as a bot so they do not spend watplan.me's WAT fetch budget", async () => {
  serve(plan([event]));

  await getLessons("G1", []);

  assert.match(requests[0].userAgent, /bot/i);
});

test("unknown group is reported as missing, not as an empty calendar", async () => {
  serve(() => new Response('{"error":"nie znaleziono planu"}', { status: 404 }));

  assert.equal(await getLessons("NOPE", []), null);
});

test("an unknown group is remembered, so repeated requests do not reach watplan.me", async () => {
  serve(() => new Response("{}", { status: 404 }));

  await getLessons("NOPE", []);
  assert.equal(await getLessons("NOPE", []), null);

  assert.equal(requests.length, 1);
});

test("second request within the TTL does not ask watplan.me again", async () => {
  serve(plan([event]));

  await getLessons("G1", []);
  const lessons = await getLessons("G1", []);

  assert.equal(lessons.length, 1);
  assert.equal(requests.length, 1);
});

test("concurrent requests share one download", async () => {
  serve(plan([event]));

  await Promise.all([getLessons("G1", []), getLessons("G1", [])]);

  assert.equal(requests.length, 1);
});

test("after the TTL the plan is revalidated with its ETag and kept on 304", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  serve(plan([event], 'W/"abc"'));
  await getLessons("G1", []);

  t.mock.timers.tick(16 * 60 * 1000);
  serve(() => new Response(null, { status: 304 }));
  const lessons = await getLessons("G1", []);

  assert.equal(requests[1].ifNoneMatch, 'W/"abc"');
  assert.equal(lessons.length, 1);
});

test("watplan.me outage serves the last cached plan", async () => {
  writeCache("G1", { events: [event] });
  serve(() => new Response("Bad gateway", { status: 502 }));

  const lessons = await getLessons("G1", []);

  assert.equal(lessons.length, 1);
});

test("watplan.me outage with nothing cached reports the upstream status", async () => {
  serve(() => new Response("Bad gateway", { status: 502 }));

  await assert.rejects(getLessons("G1", []), /502/);
});

test("a plan still being fetched (202) or of the wrong shape keeps the cached plan", async () => {
  writeCache("G1", { events: [event] });
  serve(() => new Response('{"status":"fetching"}', { status: 202 }));
  assert.equal((await getLessons("G1", [])).length, 1);

  fs.mkdirSync("other");
  process.chdir("other");
  writeCache("G1", { events: [event] });
  serve(() => new Response('{"error":"maintenance"}', { status: 200 }));
  assert.equal((await getLessons("G1", [])).length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync("cache/plan-G1.json", "utf8")), { events: [event] });
});

test("one malformed event keeps the last valid plan instead of breaking the calendar", async () => {
  writeCache("G1", { events: [event] });
  serve(plan([event, { ...event, start: undefined }]));

  const lessons = await getLessons("G1", []);

  assert.equal(lessons.length, 1);
  assert.equal(JSON.parse(fs.readFileSync("cache/plan-G1.json", "utf8")).events.length, 1);
});

test("a group that watplan.me no longer has does not come back during a later outage", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  serve(plan([event]));
  await getLessons("G1", []);

  t.mock.timers.tick(16 * 60 * 1000);
  serve(() => new Response("{}", { status: 404 }));
  assert.equal(await getLessons("G1", []), null);

  t.mock.timers.tick(16 * 60 * 1000);
  serve(() => new Response("Bad gateway", { status: 502 }));
  await assert.rejects(getLessons("G1", []), /502/);
});

test("corrupt cache file is replaced instead of blocking the group", async () => {
  writeCache("G1", '{"events":[');
  serve(plan([event]));

  const lessons = await getLessons("G1", []);

  assert.equal(lessons.length, 1);
  assert.equal(JSON.parse(fs.readFileSync("cache/plan-G1.json", "utf8")).events.length, 1);
});

test("fresh plan is served even when it cannot be written to the cache", async () => {
  writeCache("G1", { events: [] });
  fs.chmodSync("cache/plan-G1.json", 0o444);
  fs.chmodSync("cache", 0o555);
  serve(plan([event]));

  try {
    const lessons = await getLessons("G1", []);
    assert.equal(lessons.length, 1);
  } finally {
    fs.chmodSync("cache", 0o755);
  }
});
