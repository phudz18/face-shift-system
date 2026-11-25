export const QUEUE_NAMES = {
  ATTENDANCE_SUMMARY: 'attendance-summary',
  AUTO_SCHEDULE: 'auto-schedule',
  PAYROLL: 'payroll',
  NOTIFICATION: 'notification',
} as const;

export const JOB_NAMES = {
  RECALCULATE_DAILY_SUMMARY: 'recalculate-daily-summary',
  GENERATE_AUTO_SCHEDULE: 'generate-auto-schedule',
  CALCULATE_MONTHLY_PAYROLL: 'calculate-monthly-payroll',
  DISPATCH_NOTIFICATION: 'dispatch-notification',
} as const;
