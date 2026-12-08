import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import worker from "./index.ts";

const realFetch = globalThis.fetch;
let requests;
let stored;
let origin;
let counter = 0;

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

globalThis.caches = {
  default: {
    async match(key) {
      const entry = stored.get(String(key));
      return entry && new Response(entry.body, { headers: entry.headers });
    },
    async put(key, response) {
      stored.set(String(key), { body: await response.text(), headers: Object.fromEntries(response.headers) });
    },
    async delete(key) {
      return stored.delete(String(key));
    },
  },
};

function serve(handler) {
  globalThis.fetch = async (url, init) => {
    const headers = new Headers(init?.headers);
    requests.push({ url: String(url), userAgent: headers.get("User-Agent"), ifNoneMatch: headers.get("If-None-Match") });
    return handler(String(url), headers);
  };
}

function plan(events, etag = 'W/"v1"') {
  return () => new Response(JSON.stringify({ events }), { status: 200, headers: { ETag: etag } });
}

function storePlan(id, body) {
  stored.set(`${origin}/__plan/${id}`, { body: typeof body === "string" ? body : JSON.stringify(body), headers: {} });
}

function get(path) {
  return worker.fetch(new Request(origin + path));
}

beforeEach(() => {
  requests = [];
  stored = new Map();
  origin = `https://t${++counter}.test`;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("calendar keeps the old ICS shape: times in UTC, summary, type, teacher and room", async () => {
  serve(plan([event]));

  const response = await get("/api/calendar/G1");
  const ics = await response.text();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "text/calendar; charset=utf-8");
  assert.equal(response.headers.get("Cache-Control"), "no-cache, no-store, must-revalidate");
  assert.match(ics, /PRODID:-\/\/peciak\.xyz\/\/wat\.peciak\.xyz\/\/EN/);
  assert.doesNotMatch(ics, /REFRESH-INTERVAL/);
  assert.match(ics, /DTSTART:20261210T070000Z/);
  assert.match(ics, /DTEND:20261210T083500Z/);
  assert.match(ics, /SUMMARY:Grafika komputerowa/);
  assert.match(ics, /DESCRIPTION:Wykład\\n Kowalski Jan\\n\\n317 S/);
  assert.equal(requests[0].url, "https://watplan.me/api/plan/G1");
});

test("type filters accept the old capitalised values", async () => {
  serve(plan([event, { ...event, type: "laboratorium", start: "09:50", end: "11:25" }]));

  const lectures = await (await get("/api/calendar/G1?type=Wyk%C5%82ad")).text();
  const others = await (await get("/api/calendar/G1?type!=Wyk%C5%82ad")).text();

  assert.equal(lectures.match(/BEGIN:VEVENT/g).length, 1);
  assert.equal(others.match(/BEGIN:VEVENT/g).length, 1);
  assert.match(others, /DESCRIPTION:Laboratorium/);
});

test("unknown query keys are ignored and invalid ids rejected", async () => {
  serve(plan([event]));

  assert.equal((await get("/api/calendar/G1?utm_source=x")).status, 200);
  assert.equal((await get("/api/calendar/G1/")).status, 200);
  assert.equal((await get("/api/calendar/G%2F1")).status, 400);
  assert.equal((await get("/nope")).status, 404);
});

test("group id is case-insensitive, as watplan.me only has upper-case ids", async () => {
  serve(plan([event]));

  assert.equal((await get("/api/calendar/wcy24ij2s1")).status, 200);
  assert.equal((await get("/api/calendar/WCY24IJ2S1")).status, 200);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://watplan.me/api/plan/WCY24IJ2S1");
});

test("requests identify as a bot so they do not spend watplan.me's WAT fetch budget", async () => {
  serve(plan([event]));

  await get("/api/calendar/G1");

  assert.match(requests[0].userAgent, /bot/i);
});

test("unknown group answers 404 and is remembered", async () => {
  serve(() => new Response("{}", { status: 404 }));

  assert.equal((await get("/api/calendar/NOPE")).status, 404);
  assert.equal((await get("/api/calendar/NOPE")).status, 404);
  assert.equal(requests.length, 1);
});

test("a repeated request reuses the rendered calendar until the plan changes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  serve(plan([event], 'W/"v1"'));
  const first = await (await get("/api/calendar/G1")).text();
  const again = await (await get("/api/calendar/G1")).text();

  t.mock.timers.tick(16 * 60 * 1000);
  serve(plan([{ ...event, room: "100 S" }], 'W/"v2"'));
  const changed = await (await get("/api/calendar/G1")).text();

  assert.equal(again, first);
  assert.match(changed, /100 S/);
});

test("second request within the TTL and concurrent requests share one download", async () => {
  serve(plan([event]));

  await Promise.all([get("/api/calendar/G1"), get("/api/calendar/G1")]);
  await get("/api/calendar/G1");

  assert.equal(requests.length, 1);
});

test("after the TTL the plan is revalidated with its ETag and kept on 304", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  serve(plan([event], 'W/"abc"'));
  await get("/api/calendar/G1");

  t.mock.timers.tick(16 * 60 * 1000);
  serve(() => new Response(null, { status: 304 }));
  const response = await get("/api/calendar/G1");

  assert.equal(requests[1].ifNoneMatch, 'W/"abc"');
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Grafika komputerowa/);
});

test("watplan.me outage serves the stored plan, and 502 when there is none", async () => {
  storePlan("G1", { events: [event] });
  serve(() => new Response("Bad gateway", { status: 502 }));

  assert.equal((await get("/api/calendar/G1")).status, 200);
  assert.equal((await get("/api/calendar/G2")).status, 502);
});

test("202 fetching, a wrong shape or one malformed event keeps the stored plan", async () => {
  for (const [id, respond] of [
    ["A", () => new Response('{"status":"fetching"}', { status: 202 })],
    ["B", () => new Response('{"error":"maintenance"}', { status: 200 })],
    ["C", plan([event, { ...event, start: undefined }])],
  ]) {
    storePlan(id, { events: [event] });
    serve(respond);
    const response = await get(`/api/calendar/${id}`);
    assert.equal(response.status, 200, id);
    assert.deepEqual(JSON.parse(stored.get(`${origin}/__plan/${id}`).body), { events: [event] });
  }
});

test("a group that watplan.me no longer has does not come back during a later outage", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  serve(plan([event]));
  await get("/api/calendar/G1");

  t.mock.timers.tick(16 * 60 * 1000);
  serve(() => new Response("{}", { status: 404 }));
  assert.equal((await get("/api/calendar/G1")).status, 404);

  t.mock.timers.tick(16 * 60 * 1000);
  serve(() => new Response("Bad gateway", { status: 502 }));
  assert.equal((await get("/api/calendar/G1")).status, 502);
});

test("corrupt stored plan is replaced instead of blocking the group", async () => {
  storePlan("G1", '{"events":[');
  serve(plan([event]));

  assert.equal((await get("/api/calendar/G1")).status, 200);
  assert.equal(JSON.parse(stored.get(`${origin}/__plan/G1`).body).events.length, 1);
});

test("a failing cache lookup does not stop a healthy plan from being fetched", async () => {
  const match = globalThis.caches.default.match;
  globalThis.caches.default.match = async () => { throw new Error("cache unavailable"); };
  serve(plan([event]));

  try {
    assert.equal((await get("/api/calendar/G1")).status, 200);
  } finally {
    globalThis.caches.default.match = match;
  }
});

test("a 304 renews the stored plan so the outage fallback does not expire", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  serve(plan([event], 'W/"abc"'));
  await get("/api/calendar/G1");
  stored.clear();

  t.mock.timers.tick(16 * 60 * 1000);
  serve(() => new Response(null, { status: 304 }));
  await get("/api/calendar/G1");

  const renewed = stored.get(`${origin}/__plan/G1`);
  assert.deepEqual(JSON.parse(renewed.body), { events: [event] });
  assert.equal(renewed.headers.etag, 'W/"abc"');
});

test("fresh plan is served even when it cannot be stored", async () => {
  const put = globalThis.caches.default.put;
  globalThis.caches.default.put = async () => { throw new Error("cache unavailable"); };
  serve(plan([event]));

  try {
    assert.equal((await get("/api/calendar/G1")).status, 200);
  } finally {
    globalThis.caches.default.put = put;
  }
});
