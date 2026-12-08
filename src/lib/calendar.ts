import type { Lesson } from "../plan.ts";

const PRODID = "-//peciak.xyz//wat.peciak.xyz//EN";
const MAX_LINE_BYTES = 74;
const warsawClock = new Intl.DateTimeFormat("en-US", {
	timeZone: "Europe/Warsaw",
	hourCycle: "h23",
	year: "numeric",
	month: "numeric",
	day: "numeric",
	hour: "numeric",
	minute: "numeric",
	second: "numeric",
});

function warsawOffsetMs(utcMs: number) {
	const parts = Object.fromEntries(warsawClock.formatToParts(utcMs).map((part) => [part.type, Number(part.value)]));
	return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - utcMs;
}

const HOUR_MS = 60 * 60 * 1000;
const dayOffsets = new Map<string, number | null>();

function steadyDayOffset(date: string[]) {
	const key = date.join("-");
	if (!dayOffsets.has(key)) {
		const midnight = Date.UTC(Number(date[0]), Number(date[1]) - 1, Number(date[2]));
		const before = warsawOffsetMs(midnight - 3 * HOUR_MS);
		const after = warsawOffsetMs(midnight + 24 * HOUR_MS);
		dayOffsets.set(key, before === after ? before : null);
	}
	return dayOffsets.get(key)!;
}

function warsawToUtc(date: string[], [hour, minute]: [number, number]) {
	const asUtc = Date.UTC(Number(date[0]), Number(date[1]) - 1, Number(date[2]), hour, minute);
	const steady = steadyDayOffset(date);
	if (steady !== null) {
		return formatUtc(new Date(asUtc - steady));
	}
	const guess = asUtc - warsawOffsetMs(asUtc);
	return formatUtc(new Date(asUtc - warsawOffsetMs(guess)));
}

function formatUtc(date: Date) {
	return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function escapeText(text: string) {
	return text.replace(/[\\;,]/g, (match) => "\\" + match).replace(/\r\n|\r|\n/g, "\\n");
}

function utf8Length(char: string) {
	const codePoint = char.codePointAt(0)!;
	return codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
}

const encoder = new TextEncoder();

function foldLine(line: string) {
	if (encoder.encode(line).length <= MAX_LINE_BYTES) {
		return line;
	}

	let folded = "";
	let bytes = 0;
	for (const char of line) {
		const size = utf8Length(char);
		bytes += size;
		if (bytes > MAX_LINE_BYTES) {
			folded += "\r\n ";
			bytes = size;
		}
		folded += char;
	}
	return folded;
}

export function getCalendar(lessons: Lesson[]) {
	const stamp = formatUtc(new Date());
	const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", `PRODID:${PRODID}`];

	for (const lesson of lessons) {
		const [start, end] = [warsawToUtc(lesson.date, lesson.block.from), warsawToUtc(lesson.date, lesson.block.to)].sort();
		lines.push(
			"BEGIN:VEVENT",
			`UID:${crypto.randomUUID()}`,
			"SEQUENCE:0",
			`DTSTAMP:${stamp}`,
			`DTSTART:${start}`,
			`DTEND:${end}`,
			`SUMMARY:${escapeText(lesson.name)}`,
			`DESCRIPTION:${escapeText(`${lesson.type}\n${lesson.teacher}\n\n${lesson.data}`)}`,
			"END:VEVENT",
		);
	}

	lines.push("END:VCALENDAR");
	return lines.map(foldLine).join("\r\n");
}
