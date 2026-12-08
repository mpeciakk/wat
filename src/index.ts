import { getCalendar } from "./lib/calendar.ts";
import { type Filter, getLessons, type Lesson } from "./plan.ts";

const CALENDAR_PATH = /^\/api\/calendar\/([^/]+)\/?$/;
const GROUP_ID = /^[A-Za-z0-9_-]+$/;
const LESSON_FIELDS = new Set(["name", "type", "teacher", "date", "data"]);
const renderedCalendars = new WeakMap<Lesson[], string>();

function renderCalendar(lessons: Lesson[]) {
  let calendar = renderedCalendars.get(lessons);
  if (!calendar) {
    calendar = getCalendar(lessons);
    renderedCalendars.set(lessons, calendar);
  }
  return calendar;
}

function readFilters(searchParams: URLSearchParams) {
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
  return filters;
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const match = url.pathname.match(CALENDAR_PATH);

    if (!match || (request.method !== "GET" && request.method !== "HEAD")) {
      return new Response("Not found", { status: 404 });
    }

    const id = match[1].toUpperCase();
    if (!GROUP_ID.test(id)) {
      return new Response("Invalid group id", { status: 400 });
    }

    let lessons: Lesson[] | null;
    try {
      lessons = await getLessons(id, readFilters(url.searchParams), url.origin);
    } catch (error) {
      console.error(`Plan for group ${id} is unavailable:`, error);
      return new Response("Plan zajęć jest chwilowo niedostępny", { status: 502 });
    }

    if (!lessons) {
      return new Response("Nieznana grupa", { status: 404 });
    }

    return new Response(renderCalendar(lessons), {
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": 'inline; filename="calendar.ics"',
        "Cache-Control": "no-cache, no-store, must-revalidate",
        Pragma: "no-cache",
        Expires: "0",
      },
    });
  },
};
