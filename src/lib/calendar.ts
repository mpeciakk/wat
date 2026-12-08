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

const utcStamps = new Map<string, string>();

function warsawToUtc(date: string[], [hour, minute]: [number, number]) {
	const key = `${date.join("-")}T${hour}:${minute}`;
	let stamp = utcStamps.get(key);
	if (!stamp) {
		const asUtc = Date.UTC(Number(date[0]), Number(date[1]) - 1, Number(date[2]), hour, minute);
		const guess = asUtc - warsawOffsetMs(asUtc);
		stamp = formatUtc(new Date(asUtc - warsawOffsetMs(guess)));
		utcStamps.set(key, stamp);
	}
	return stamp;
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

function foldLine(line: string) {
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
		lines.push(
			"BEGIN:VEVENT",
			`UID:${crypto.randomUUID()}`,
			"SEQUENCE:0",
			`DTSTAMP:${stamp}`,
			`DTSTART:${warsawToUtc(lesson.date, lesson.block.from)}`,
			`DTEND:${warsawToUtc(lesson.date, lesson.block.to)}`,
			`SUMMARY:${escapeText(lesson.name)}`,
			`DESCRIPTION:${escapeText(`${lesson.type}\n${lesson.teacher}\n\n${lesson.data}`)}`,
			"END:VEVENT",
		);
	}

	lines.push("END:VCALENDAR");
	return lines.map(foldLine).join("\r\n");
}
