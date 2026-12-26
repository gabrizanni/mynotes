/**
 * `library.readNames` for the mock: enough of course_names.py for the fixtures (a name or a code at the start, the
 * number after it or after "Lesson"). The rule is the engine's; `tests/test_course_names.py` has its cases.
 */
interface NamedCourse {
  readonly code: string;
  readonly name: string;
}

const stem = (name: string): string => name.normalize("NFC").replace(/\.[^.\s]+$/, "").trim();
const letters = (text: string): string => text.normalize("NFD").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();

const LESSON = /(?:^|[^\p{L}])(?:lezione|lesson|lecture|lez|l)[\s_.-]*(?:(?:numero|number|n)[.°º]?[\s_]*)?0*([1-9]\d{0,2})(?!\d)/iu;
/** `3-4`, `04.03.2026`, "4 marzo": two lessons or a day, not one lesson. */
const NOT_A_LESSON = /^\s*(?:[-–_/.]\s*\d|(?:gen|feb|mar|apr|mag|giu|lug|ago|set|ott|nov|dic|jan|may|jun|jul|aug|sep|oct|dec)\p{L}*)/iu;

/** What comes after the name or the code of the course at the start of a file name; null when neither is there. */
function afterCourse(name: string, course: NamedCourse): string | null {
  const aliases = [course.code, course.name].map(letters).filter((alias) => alias !== "").sort((a, b) => b.length - a.length);
  for (const alias of aliases) {
    let end = 0;
    let read = "";
    while (end < name.length && read.length < alias.length) read += letters(name[end++] ?? "");
    const rest = name.slice(end);
    if (read === alias && !(/^\p{L}/u.test(rest) || (/\d$/.test(alias) && /^\d/.test(rest)))) return rest;
  }
  return null;
}

/** The course a file name begins with, by its code or its name; the longest one wins. */
export function courseInName(fileName: string, courses: readonly NamedCourse[]): string | null {
  const name = stem(fileName);
  const found = courses.flatMap((course) => {
    const rest = afterCourse(name, course);
    return rest === null ? [] : [{ code: course.code, left: rest.length }];
  });
  return found.sort((a, b) => a.left - b.left)[0]?.code ?? null;
}

/**
 * The lesson number a file name says: "Lezione 4 scorte.txt", "STAT_L04.m4a", "Statistics 4.txt",
 * "04.txt". Null when it could be anything else, a day above all: the student fills it in then.
 */
export function lessonNumberInName(fileName: string, course?: NamedCourse): number | null {
  const name = stem(fileName);
  const rest = course ? afterCourse(name, course) : null;
  const alone = /^[\s_.-]*0*([1-9]\d{0,2})\s*$/.exec(rest ?? name);
  if (alone?.[1]) return Number(alone[1]);
  const said = LESSON.exec(name);
  if (!said?.[1] || NOT_A_LESSON.test(name.slice(said.index + said[0].length))) return null;
  return Number(said[1]);
}
