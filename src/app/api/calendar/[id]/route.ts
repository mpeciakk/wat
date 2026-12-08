import type { NextRequest } from "next/server";
import { getCalendar } from "@/lib/calendar";
import { type Filter, getLessons, type Lesson } from "@/lib/scrapper";

export const revalidate = 0;

const GROUP_ID = /^[A-Za-z0-9_-]+$/;
const LESSON_FIELDS = new Set(["name", "type", "teacher", "date", "data"]);

export async function GET(
	request: NextRequest,
	{ params }: { params: Promise<{ id: string }> },
) {
	const id = (await params).id;

	if (!GROUP_ID.test(id)) {
		return new Response("Invalid group id", { status: 400 });
	}

	const searchParams = request.nextUrl.searchParams;

	const filters: Filter[] = [];
	searchParams.forEach((value, key) => {
		const field = key.replace("!", "");
		if (!LESSON_FIELDS.has(field)) {
			return;
		}

		filters.push({
			key: field as keyof Lesson,
			value: value,
			inverted: key.endsWith("!"),
		});
	});

	let lessons: Lesson[] | null;
	try {
		lessons = await getLessons(id, filters);
	} catch (error) {
		console.error(`Plan for group ${id} is unavailable:`, error);
		return new Response("Plan zajęć jest chwilowo niedostępny", { status: 502 });
	}

	if (!lessons) {
		return new Response("Nieznana grupa", { status: 404 });
	}

	return new Response(getCalendar(lessons).toString(), {
		headers: {
			"Content-Type": "text/calendar; charset=utf-8",
			"Content-Disposition": 'inline; filename="calendar.ics"',
			"Cache-Control": "no-cache, no-store, must-revalidate",
			Pragma: "no-cache",
			Expires: "0",
		},
	});
}
