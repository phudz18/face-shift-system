export const DEFAULT_TIMEZONE = 'Asia/Ho_Chi_Minh';

export const DEFAULT_PAGE = 1;
export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;

export const VECTOR_DIMENSIONS = 512;
export const DEFAULT_FACE_MATCH_THRESHOLD = 0.85;
export const DEFAULT_MAX_FACE_RETRIES = 3;
export const DEFAULT_AUTO_CLOCKOUT_HOURS = 12;
export const MIN_FACE_SELF_CONSISTENCY_SCORE = 0.65;
export const MIN_FACE_TOP2_MARGIN = 0.03;

export const MIN_SHIFT_REST_HOURS = 8;

export const MAX_PIN_ATTEMPTS = 5;
export const PIN_ATTEMPT_WINDOW_SECONDS = 60;
export const PIN_LOCKOUT_SECONDS = 300;

export const GEOFENCE_MAX_RADIUS_METERS = 150;
export const ATTENDANCE_COOLDOWN_SECONDS = 60;
export const EARLY_CHECKIN_MAX_MINUTES = 60;
export const FALLBACK_CODE_TTL_MINUTES = 5;
export const MAX_OFFLINE_BATCH_SIZE = 100;
export const MAX_OFFLINE_SYNC_AGE_DAYS = 7;
export const MAX_OFFLINE_FUTURE_SKEW_MINUTES = 5;

export const LOGIN_MAX_ATTEMPTS = 5;
export const LOGIN_LOCK_SECONDS = 900;

export const BCRYPT_SALT_ROUNDS = 10;

export const CORRELATION_ID_HEADER = 'x-correlation-id';
export const BRANCH_ID_HEADER = 'x-branch-id';
export const KIOSK_ID_HEADER = 'x-kiosk-id';
export const KIOSK_KEY_HEADER = 'x-kiosk-key';

export const KIOSK_PAIRING_TTL_MINUTES = 10;
export const KIOSK_PAIR_MAX_ATTEMPTS = 5;
export const KIOSK_PAIR_LOCK_SECONDS = 300;

export const IS_PUBLIC_KEY = 'isPublic';
export const ROLES_KEY = 'roles';
export const SKIP_TRANSFORM_KEY = 'skipTransform';
