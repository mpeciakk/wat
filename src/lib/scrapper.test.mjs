import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { getLessons } from "./scrapper.ts";

const realFetch = globalThis.fetch;
const realCwd = process.cwd();
let requestedUrls;

function lessonHtml({ date = "2026_12_08", block = "block1", info = "AM1 - (w) - Kowalski" } = {}) {
  return `<div class="lesson"><span class="date">${date}</span><span class="block_id">${block}</span><span class="name">AM1 w 100 S</span><span class="info">${info}</span></div>`;
}

function respondWith(body, status = 200) {
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url));
    return new Response(body, { status });
  };
}

function writeCache(id, lessons, ageMs = 0) {
  fs.mkdirSync("cache", { recursive: true });
  const file = path.join("cache", `${id}.json`);
  fs.writeFileSync(file, JSON.stringify(lessons));
  const time = new Date(Date.now() - ageMs);
  fs.utimesSync(file, time, time);
}

const cachedLesson = {
  name: "Cached",
  type: "w",
  teacher: "",
  date: ["2026", "12", "01"],
  block: { from: [8, 0], to: [9, 35] },
  data: "",
};

beforeEach(() => {
  process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), "wat-test-")));
  requestedUrls = [];
});

afterEach(() => {
  globalThis.fetch = realFetch;
  process.chdir(realCwd);
});

test("one lesson without a type in its info does not wipe the rest of the plan", async () => {
  respondWith(lessonHtml() + lessonHtml({ info: "Konsultacje" }));

  const lessons = await getLessons("G1", []);

  assert.deepEqual(lessons.map((lesson) => lesson.name), ["AM1"]);
});

test("lesson in an unknown block is skipped instead of breaking the calendar", async () => {
  respondWith(lessonHtml() + lessonHtml({ block: "block9" }));

  const lessons = await getLessons("G1", []);

  assert.equal(lessons.length, 1);
  assert.ok(lessons.every((lesson) => lesson.block));
});

test("plan is requested for the current semester, not a pinned date", async () => {
  respondWith(lessonHtml());

  await getLessons("G1", []);

  assert.equal(new URL(requestedUrls[0]).searchParams.has("date"), false);
});

test("blocked request (403) serves the last cached plan", async () => {
  writeCache("G1", [cachedLesson], 60 * 60 * 1000);
  respondWith("Request unsuccessful. Incapsula incident ID: 1", 403);

  const lessons = await getLessons("G1", []);

  assert.deepEqual(lessons, [cachedLesson]);
});

test("blocked request without a cached plan reports the upstream status", async () => {
  respondWith("Request unsuccessful. Incapsula incident ID: 1", 403);

  await assert.rejects(getLessons("G1", []), /403/);
});

test("page without lessons and no cached plan is a failure, not an empty calendar", async () => {
  respondWith("<html><body>Logowanie</body></html>");

  await assert.rejects(getLessons("G1", []), /no lessons/);
});

test("corrupt cache file is replaced from planzajec instead of blocking the group", async () => {
  writeCache("G1", [cachedLesson], 60 * 1000);
  fs.writeFileSync("cache/G1.json", '[{"name":');
  respondWith(lessonHtml());

  const lessons = await getLessons("G1", []);

  assert.deepEqual(lessons.map((lesson) => lesson.name), ["AM1"]);
  assert.equal(JSON.parse(fs.readFileSync("cache/G1.json", "utf8"))[0].name, "AM1");
});

test("fresh plan is served even when it cannot be written to the cache", async () => {
  writeCache("G1", [cachedLesson], 60 * 60 * 1000);
  fs.chmodSync("cache/G1.json", 0o444);
  fs.chmodSync("cache", 0o555);
  respondWith(lessonHtml());

  try {
    const lessons = await getLessons("G1", []);
    assert.deepEqual(lessons.map((lesson) => lesson.name), ["AM1"]);
  } finally {
    fs.chmodSync("cache", 0o755);
  }
});

test("cache younger than the TTL is served without asking planzajec", async () => {
  writeCache("G1", [cachedLesson], 60 * 1000);
  respondWith(lessonHtml());

  const lessons = await getLessons("G1", []);

  assert.deepEqual(lessons, [cachedLesson]);
  assert.equal(requestedUrls.length, 0);
});

test("expired cache is refreshed from planzajec", async () => {
  writeCache("G1", [cachedLesson], 60 * 60 * 1000);
  respondWith(lessonHtml());

  const lessons = await getLessons("G1", []);

  assert.deepEqual(lessons.map((lesson) => lesson.name), ["AM1"]);
  assert.equal(JSON.parse(fs.readFileSync("cache/G1.json", "utf8"))[0].name, "AM1");
});
