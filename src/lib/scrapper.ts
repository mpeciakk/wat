import fs from "node:fs";
import path from "node:path";

export type LessonBlock = {
  from: [number, number];
  to: [number, number];
};

export type Lesson = {
  name: string;
  type: string;
  teacher: string;
  date: string[];
  block: LessonBlock;
  data: string;
};

export type Filter = {
  key: keyof Lesson;
  value: string;
  inverted: boolean;
};

type PlanEvent = {
  date: string;
  start: string;
  end: string;
  subject: string;
  type: string;
  teacher?: string;
  room?: string;
};

type Plan = {
  events: PlanEvent[];
};

type RememberedPlan = {
  plan: Plan | null;
  etag: string | null;
  checkedAt: number;
};

const CACHE_DIR = "./cache";
const CACHE_TTL_MS = 15 * 60 * 1000;
const PLAN_URL = "https://watplan.me/api/plan";
const USER_AGENT = "wat-ics-exporter bot";

const remembered = new Map<string, RememberedPlan>();
const refreshing = new Map<string, Promise<Plan | null>>();

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

function isEvent(event: PlanEvent) {
  return typeof event === "object" && event !== null
    && DATE.test(event.date) && TIME.test(event.start) && TIME.test(event.end)
    && typeof event.subject === "string" && typeof event.type === "string";
}

function isPlan(data: unknown): data is Plan {
  return typeof data === "object" && data !== null
    && Array.isArray((data as Plan).events) && (data as Plan).events.every(isEvent);
}

function readCache(file: string) {
  if (!fs.existsSync(file)) {
    return null;
  }

  try {
    const data: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (isPlan(data)) {
      return data;
    }
    console.error(`Ignoring cached plan with unexpected format: ${file}`);
  } catch (error) {
    console.error(`Ignoring unreadable cached plan ${file}:`, error);
  }

  return null;
}

function updateCache(file: string, body: string) {
  const tmpFile = `${file}.${crypto.randomUUID()}.tmp`;

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmpFile, body);
    fs.renameSync(tmpFile, file);
  } catch (error) {
    console.error(`Could not cache ${file}:`, error);
  }
}

function forgetCache(file: string) {
  try {
    fs.rmSync(file, { force: true });
  } catch (error) {
    console.error(`Could not remove cached plan ${file}:`, error);
  }
}

async function refreshPlan(id: string, file: string) {
  const known = remembered.get(file);
  const cached = known ? known.plan : readCache(file);
  const remember = (plan: Plan, etag: string | null) => {
    remembered.set(file, { plan, etag, checkedAt: Date.now() });
    return plan;
  };

  try {
    const headers: Record<string, string> = { "User-Agent": USER_AGENT };
    if (known?.etag) {
      headers["If-None-Match"] = known.etag;
    }

    const response = await fetch(`${PLAN_URL}/${encodeURIComponent(id)}`, { headers });

    if (response.status === 404) {
      forgetCache(file);
      remembered.set(file, { plan: null, etag: null, checkedAt: Date.now() });
      return null;
    }

    if (response.status === 304 && cached) {
      return remember(cached, known?.etag ?? null);
    }

    if (response.status !== 200) {
      throw new Error(`watplan.me responded with ${response.status} for group ${id}`);
    }

    const body = await response.text();
    const plan: unknown = JSON.parse(body);

    if (!isPlan(plan)) {
      throw new Error(`watplan.me sent a plan in an unexpected format for group ${id}`);
    }

    updateCache(file, body);
    return remember(plan, response.headers.get("ETag"));
  } catch (error) {
    if (!cached) {
      throw error;
    }

    console.error(`Serving cached plan for group ${id}:`, error);
    return remember(cached, known?.etag ?? null);
  }
}

function toTime(time: string) {
  return time.split(":").map(Number) as [number, number];
}

function toLesson(event: PlanEvent): Lesson {
  return {
    name: event.subject,
    type: event.type.charAt(0).toUpperCase() + event.type.slice(1),
    teacher: event.teacher ? ` ${event.teacher}` : "",
    date: event.date.split("-"),
    block: { from: toTime(event.start), to: toTime(event.end) },
    data: event.room ?? "",
  };
}

function filterLessons(lessons: Lesson[], filters: Filter[]) {
  return lessons.filter((lesson) => {
    for (const filter of filters) {
      const lessonValue = lesson[filter.key].toString().toLowerCase();
      const filterValue = filter.value.toLowerCase();

      if (filter.inverted) {
        if (lessonValue === filterValue) {
          return false;
        }
      } else {
        if (lessonValue !== filterValue) {
          return false;
        }
      }
    }

    return true;
  });
}

export async function getLessons(id: string, filters: Filter[]) {
  const file = path.resolve(CACHE_DIR, `plan-${id}.json`);
  const known = remembered.get(file);
  let plan: Plan | null;

  if (known && Date.now() - known.checkedAt < CACHE_TTL_MS) {
    plan = known.plan;
  } else {
    let pending = refreshing.get(file);
    if (!pending) {
      pending = refreshPlan(id, file).finally(() => refreshing.delete(file));
      refreshing.set(file, pending);
    }
    plan = await pending;
  }

  if (!plan) {
    return null;
  }

  return filterLessons(plan.events.map(toLesson), filters);
}
