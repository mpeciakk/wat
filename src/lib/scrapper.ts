import fs from "node:fs";
import * as cheerio from "cheerio";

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

const blocks: { [key: string]: LessonBlock } = {
  "1": { from: [8, 0], to: [9, 35] },
  "2": { from: [9, 50], to: [11, 25] },
  "3": { from: [11, 40], to: [13, 15] },
  "4": { from: [13, 30], to: [15, 5] },
  "5": { from: [16, 0], to: [17, 35] },
  "6": { from: [17, 50], to: [19, 25] },
  "7": { from: [19, 40], to: [21, 15] },
};

export type Filter = {
  key: keyof Lesson;
  value: string;
  inverted: boolean;
};

const CACHE_DIR = "./cache";
const CACHE_TTL_MS = 15 * 60 * 1000;
const PLAN_URL = "https://planzajec.wcy.wat.edu.pl/pl/rozklad";

function parseLessons(html: string) {
  const $ = cheerio.load(html);
  const lessons: Lesson[] = [];

  $("div.lesson").each((_, element) => {
    const date = $(element).find("span.date").text().trim().split("_");
    const blockId = $(element)
      .find("span.block_id")
      .text()
      .trim()
      .replace("block", "");
    const block = blocks[blockId];
    const name = $(element).find("span.name").text();
    const infoText = $(element).find("span.info").text().trim();
    const info = infoText.split("-");

    if (!block || info.length < 2) {
      console.warn(`Skipping unparsable lesson: ${date.join("-")} block ${blockId} "${infoText}"`);
      return;
    }

    const lessonName = info[0].trim();
    const lessonType = info[1].trim().replace("(", "").replace(")", "");
    const teacher = info.length > 2 ? info[2] : "";

    lessons.push({
      name: lessonName,
      type: lessonType,
      teacher,
      date,
      block,
      data: name,
    });
  });

  return lessons;
}

async function fetchLessons(id: string) {
  const response = await fetch(`${PLAN_URL}?grupa_id=${encodeURIComponent(id)}`);

  if (!response.ok) {
    throw new Error(`planzajec responded with ${response.status} for group ${id}`);
  }

  const lessons = parseLessons(await response.text());

  if (!lessons.length) {
    throw new Error(`planzajec returned no lessons for group ${id}`);
  }

  return lessons;
}

function readCache(id: string) {
  const file = `${CACHE_DIR}/${id}.json`;

  if (!fs.existsSync(file)) {
    return null;
  }

  try {
    return {
      lessons: JSON.parse(fs.readFileSync(file, "utf8")) as Lesson[],
      ageMs: Date.now() - fs.statSync(file).mtimeMs,
    };
  } catch (error) {
    console.error(`Ignoring unreadable cached plan for group ${id}:`, error);
    return null;
  }
}

function updateCache(id: string, lessons: Lesson[]) {
  const file = `${CACHE_DIR}/${id}.json`;
  const tmpFile = `${file}.${crypto.randomUUID()}.tmp`;

  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(tmpFile, JSON.stringify(lessons, null, 2));
    fs.renameSync(tmpFile, file);
  } catch (error) {
    console.error(`Could not cache the plan for group ${id}:`, error);
  }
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
  const cached = readCache(id);

  if (cached && cached.ageMs < CACHE_TTL_MS) {
    return filterLessons(cached.lessons, filters);
  }

  let lessons: Lesson[];
  try {
    lessons = await fetchLessons(id);
  } catch (error) {
    if (!cached) {
      throw error;
    }

    console.error(`Serving cached plan for group ${id}:`, error);
    return filterLessons(cached.lessons, filters);
  }

  updateCache(id, lessons);
  return filterLessons(lessons, filters);
}
