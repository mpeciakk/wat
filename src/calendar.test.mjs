import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { getCalendar } from "./lib/calendar.ts";

const lessons = [
  { name: "Metody prognozowania", type: "Wykład", teacher: " Antkiewicz Ryszard", date: ["2026", "10", "02"], block: { from: [9, 50], to: [11, 25] }, data: "308 S" },
  { name: "Bardzo długa nazwa przedmiotu z polskimi znakami: zażółć gęślą jaźń; oraz przecinki, średniki i \\ ukośniki", type: "Ćwiczenia", teacher: "", date: ["2026", "10", "25"], block: { from: [8, 0], to: [9, 35] }, data: "236 S, 237 S" },
  { name: "Grafika komputerowa", type: "Laboratorium", teacher: " Nowak-Kowalska Anna", date: ["2027", "03", "29"], block: { from: [16, 0], to: [17, 35] }, data: "" },
];

test("calendar is byte-identical to what ical-generator produced, apart from UID and DTSTAMP", () => {
  const expected = fs.readFileSync(new URL("./fixtures/calendar.ics", import.meta.url), "utf8");
  let uid = 0;

  const actual = getCalendar(lessons)
    .replace(/^UID:.*$/gm, () => `UID:uid-${uid++}`)
    .replace(/^DTSTAMP:.*$/gm, "DTSTAMP:20261208T200000Z");

  assert.equal(actual, expected);
});

test("a lesson whose end is before its start is written start-first, as ical-generator did", () => {
  const [lesson] = getCalendar([{ ...lessons[0], block: { from: [11, 25], to: [9, 50] } }]).match(/DTSTART:\S+|DTEND:\S+/g);

  assert.equal(lesson, "DTSTART:20261002T075000Z");
});

test("times on DST change days convert exactly, including the hours around the switch", () => {
  const at = (date, from) => getCalendar([{ ...lessons[0], date, block: { from, to: from } }]).match(/DTSTART:(\S+)/)[1];

  assert.equal(at(["2026", "10", "25"], [1, 30]), "20261024T233000Z");
  assert.equal(at(["2026", "10", "25"], [3, 30]), "20261025T023000Z");
  assert.equal(at(["2027", "03", "28"], [1, 30]), "20270328T003000Z");
  assert.equal(at(["2027", "03", "28"], [3, 30]), "20270328T013000Z");
  assert.equal(at(["2026", "12", "08"], [8, 0]), "20261208T070000Z");
  assert.equal(at(["2026", "07", "08"], [8, 0]), "20260708T060000Z");
});

test("every event gets its own UID", () => {
  const uids = getCalendar(lessons).match(/^UID:.*$/gm);

  assert.equal(new Set(uids).size, lessons.length);
});
