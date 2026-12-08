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

type StoredPlan = {
  plan: Plan;
  etag: string | null;
};

type RememberedPlan = {
  stored: StoredPlan | null;
  checkedAt: number;
};

const CACHE_TTL_MS = 15 * 60 * 1000;
const STORED_PLAN_SECONDS = 30 * 24 * 60 * 60;
const PLAN_URL = "https://watplan.me/api/plan";
const USER_AGENT = "wat-ics-exporter bot";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

const remembered = new Map<string, RememberedPlan>();
const filteredLessons = new WeakMap<StoredPlan, Map<string, Lesson[]>>();
const MAX_FILTER_SETS_PER_PLAN = 20;
const refreshing = new Map<string, Promise<StoredPlan | null>>();

function isEvent(event: PlanEvent) {
  return typeof event === "object" && event !== null
    && DATE.test(event.date) && TIME.test(event.start) && TIME.test(event.end)
    && typeof event.subject === "string" && typeof event.type === "string";
}

function isPlan(data: unknown): data is Plan {
  return typeof data === "object" && data !== null
    && Array.isArray((data as Plan).events) && (data as Plan).events.every(isEvent);
}

async function readStored(key: string): Promise<StoredPlan | null> {
  try {
    const response = await caches.default.match(key);

    if (!response) {
      return null;
    }

    const data: unknown = await response.json();
    if (isPlan(data)) {
      return { plan: data, etag: response.headers.get("ETag") };
    }
    console.error(`Ignoring stored plan with unexpected format: ${key}`);
  } catch (error) {
    console.error(`Ignoring unreadable stored plan ${key}:`, error);
  }

  return null;
}

async function store(key: string, body: string, etag: string | null) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Cache-Control": `max-age=${STORED_PLAN_SECONDS}`,
  };
  if (etag) {
    headers.ETag = etag;
  }

  try {
    await caches.default.put(key, new Response(body, { headers }));
  } catch (error) {
    console.error(`Could not store plan ${key}:`, error);
  }
}

async function forget(key: string) {
  try {
    await caches.default.delete(key);
  } catch (error) {
    console.error(`Could not remove stored plan ${key}:`, error);
  }
}

async function refreshPlan(id: string, key: string) {
  const known = remembered.get(key);
  const previous = known ? known.stored : await readStored(key);
  const remember = (stored: StoredPlan | null) => {
    remembered.set(key, { stored, checkedAt: Date.now() });
    return stored;
  };

  try {
    const headers: Record<string, string> = { "User-Agent": USER_AGENT };
    if (previous?.etag) {
      headers["If-None-Match"] = previous.etag;
    }

    const response = await fetch(`${PLAN_URL}/${encodeURIComponent(id)}`, { headers });

    if (response.status === 404) {
      await forget(key);
      return remember(null);
    }

    if (response.status === 304 && previous) {
      await store(key, JSON.stringify(previous.plan), previous.etag);
      return remember(previous);
    }

    if (response.status !== 200) {
      throw new Error(`watplan.me responded with ${response.status} for group ${id}`);
    }

    const body = await response.text();
    const plan: unknown = JSON.parse(body);

    if (!isPlan(plan)) {
      throw new Error(`watplan.me sent a plan in an unexpected format for group ${id}`);
    }

    const etag = response.headers.get("ETag");
    await store(key, body, etag);
    return remember({ plan, etag });
  } catch (error) {
    if (!previous) {
      throw error;
    }

    console.error(`Serving stored plan for group ${id}:`, error);
    return remember(previous);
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

export async function getLessons(id: string, filters: Filter[], origin: string) {
  const key = `${origin}/__plan/${id}`;
  const known = remembered.get(key);
  let stored: StoredPlan | null;

  if (known && Date.now() - known.checkedAt < CACHE_TTL_MS) {
    stored = known.stored;
  } else {
    let pending = refreshing.get(key);
    if (!pending) {
      pending = refreshPlan(id, key).finally(() => refreshing.delete(key));
      refreshing.set(key, pending);
    }
    stored = await pending;
  }

  if (!stored) {
    return null;
  }

  let byFilters = filteredLessons.get(stored);
  if (!byFilters) {
    byFilters = new Map();
    filteredLessons.set(stored, byFilters);
  }

  const filtersKey = JSON.stringify(filters);
  let lessons = byFilters.get(filtersKey);
  if (!lessons) {
    if (byFilters.size >= MAX_FILTER_SETS_PER_PLAN) {
      byFilters.clear();
    }
    lessons = filterLessons(stored.plan.events.map(toLesson), filters);
    byFilters.set(filtersKey, lessons);
  }

  return lessons;
}
