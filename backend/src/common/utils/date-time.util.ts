import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone.js';
import utc from 'dayjs/plugin/utc.js';
import {
  DEFAULT_TIMEZONE,
  MIN_SHIFT_REST_HOURS,
} from '../constants/system.constant.js';

dayjs.extend(utc);
dayjs.extend(timezone);

/**
 * Returns the authoritative server UTC timestamp (Zero-Trust client rule).
 */
export function nowUtc(): Date {
  return new Date();
}

export function formatIsoUtc(date: Date): string {
  return date.toISOString();
}

export function toBranchTime(
  date: Date | string,
  tz: string = DEFAULT_TIMEZONE,
): dayjs.Dayjs {
  return dayjs.utc(date).tz(tz || DEFAULT_TIMEZONE);
}

/**
 * Resolves a shift template's local work date and HH:mm boundaries in the
 * branch timezone into concrete UTC Date instances, including overnight shifts.
 */
export function resolveShiftWindowUtc(params: {
  workDateYmd: string;
  startTimeHm: string;
  endTimeHm: string;
  isOvernight: boolean;
  timezone?: string;
}): { startUtc: Date; endUtc: Date } {
  const tz = params.timezone || DEFAULT_TIMEZONE;
  const startLocal = dayjs.tz(
    `${params.workDateYmd} ${params.startTimeHm}`,
    'YYYY-MM-DD HH:mm',
    tz,
  );

  let endLocal = dayjs.tz(
    `${params.workDateYmd} ${params.endTimeHm}`,
    'YYYY-MM-DD HH:mm',
    tz,
  );

  if (params.isOvernight || !endLocal.isAfter(startLocal)) {
    endLocal = endLocal.add(1, 'day');
  }

  return {
    startUtc: startLocal.utc().toDate(),
    endUtc: endLocal.utc().toDate(),
  };
}

export function calculateDurationMinutes(start: Date, end: Date): number {
  return Math.max(0, Math.round((end.getTime() - start.getTime()) / 60000));
}

export function doTimeWindowsOverlap(
  aStart: Date,
  aEnd: Date,
  bStart: Date,
  bEnd: Date,
): boolean {
  return aStart.getTime() < bEnd.getTime() && bStart.getTime() < aEnd.getTime();
}

/**
 * Verifies the minimum rest gap (default 8 hours) between two non-overlapping shifts.
 */
export function hasMinimumRestPeriod(
  firstStart: Date,
  firstEnd: Date,
  secondStart: Date,
  secondEnd: Date,
  minRestHours: number = MIN_SHIFT_REST_HOURS,
): boolean {
  if (doTimeWindowsOverlap(firstStart, firstEnd, secondStart, secondEnd)) {
    return false;
  }

  const minRestMs = minRestHours * 60 * 60 * 1000;
  if (firstEnd.getTime() <= secondStart.getTime()) {
    return secondStart.getTime() - firstEnd.getTime() >= minRestMs;
  }
  return firstStart.getTime() - secondEnd.getTime() >= minRestMs;
}

export function calculateLateMinutes(
  actualCheckIn: Date,
  shiftStart: Date,
  allowLateMinutes: number = 0,
): number {
  const diffMinutes = Math.floor(
    (actualCheckIn.getTime() - shiftStart.getTime()) / 60000,
  );
  return diffMinutes > allowLateMinutes ? diffMinutes : 0;
}

export function calculateEarlyLeaveMinutes(
  actualCheckOut: Date,
  shiftEnd: Date,
  allowEarlyLeaveMinutes: number = 0,
): number {
  const diffMinutes = Math.floor(
    (shiftEnd.getTime() - actualCheckOut.getTime()) / 60000,
  );
  return diffMinutes > allowEarlyLeaveMinutes ? diffMinutes : 0;
}
