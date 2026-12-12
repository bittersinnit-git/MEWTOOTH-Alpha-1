export const API_BASE_URL = "https://meowstreets.com/api/v1";
export const POLL_INTERVAL_MINUTES = 1;
export const MAX_REQUESTS_PER_MINUTE = 45;
export const MANUAL_REFRESH_COOLDOWN_MS = 10_000;

export const STORAGE_KEYS = {
  apiKey: "mewtooth_api_key",
  stateCache: "mewtooth_state_cache",
  lastPollAt: "mewtooth_last_poll_at",
  rateLimitTimestamps: "mewtooth_rate_limit_timestamps",
  lastManualRefreshAt: "mewtooth_last_manual_refresh_at"
};

// Storage keys from earlier versions that are cleaned up on install/update.
export const LEGACY_STORAGE_KEYS = ["mewtooth_notification_settings"];
