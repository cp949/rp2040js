// RTC가 세는 달력. 데이터시트 §4.8.2는 YEAR가 4로 나누어떨어지면 윤년으로 본다.
// 100·400년 예외는 없고, CTRL.FORCE_NOTLEAPYEAR가 켜져 있으면 윤년을 끈다.
// JS Date는 100·400년 예외를 적용하므로 쓰지 않는다.

export interface DateFields {
  year: number;
  month: number;
  day: number;
  hour: number;
  min: number;
  sec: number;
}

const SECONDS_PER_DAY = 86_400;
const DAYS_PER_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeapYear(year: number, forceNotLeap: boolean) {
  return !forceNotLeap && year % 4 === 0;
}

/** month는 1..12다. 범위 밖이면 31일로 본다. 데이터시트는 범위 밖 값의 동작을 정하지 않는다(§4.8.1). */
function daysInMonth(year: number, month: number, forceNotLeap: boolean) {
  if (month === 2 && isLeapYear(year, forceNotLeap)) {
    return 29;
  }
  return DAYS_PER_MONTH[month - 1] ?? 31;
}

/** 0년 1월 1일부터 year년 1월 1일까지의 일 수. 음수 year도 받는다. */
function daysBeforeYear(year: number, forceNotLeap: boolean) {
  // 0..year-1 구간의 4의 배수 개수가 윤년 수다.
  return 365 * year + (forceNotLeap ? 0 : Math.ceil(year / 4));
}

/**
 * 날짜·시각을 0년 1월 1일 00:00:00부터 센 초로 바꾼다.
 * 범위 밖 값(월 0·13, 일 0 등)은 이어지는 단위로 넘겨 계산한다. 하드웨어 동작은 정해져 있지 않다(가정).
 */
export function toSeconds(fields: DateFields, forceNotLeap: boolean) {
  const monthIndex = fields.month - 1;
  const year = fields.year + Math.floor(monthIndex / 12);
  const month = monthIndex - Math.floor(monthIndex / 12) * 12 + 1;
  let days = daysBeforeYear(year, forceNotLeap) + fields.day - 1;
  for (let m = 1; m < month; m++) {
    days += daysInMonth(year, m, forceNotLeap);
  }
  return days * SECONDS_PER_DAY + fields.hour * 3600 + fields.min * 60 + fields.sec;
}

/** `toSeconds`의 역함수. 항상 범위 안의 값을 돌려준다. */
export function fromSeconds(seconds: number, forceNotLeap: boolean): DateFields {
  const days = Math.floor(seconds / SECONDS_PER_DAY);
  const secOfDay = seconds - days * SECONDS_PER_DAY;
  let year = Math.floor(days / 366);
  while (daysBeforeYear(year + 1, forceNotLeap) <= days) {
    year++;
  }
  let dayOfYear = days - daysBeforeYear(year, forceNotLeap);
  let month = 1;
  while (dayOfYear >= daysInMonth(year, month, forceNotLeap)) {
    dayOfYear -= daysInMonth(year, month, forceNotLeap);
    month++;
  }
  return {
    year,
    month,
    day: dayOfYear + 1,
    hour: Math.floor(secOfDay / 3600),
    min: Math.floor((secOfDay % 3600) / 60),
    sec: secOfDay % 60,
  };
}

/** seconds가 속한 날의 번호. 요일 계산에 쓴다. */
export function dayNumber(seconds: number) {
  return Math.floor(seconds / SECONDS_PER_DAY);
}
