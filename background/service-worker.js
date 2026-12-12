import {
  API_BASE_URL,
  LEGACY_STORAGE_KEYS,
  MANUAL_REFRESH_COOLDOWN_MS,
  MAX_REQUESTS_PER_MINUTE,
  POLL_INTERVAL_MINUTES,
  STORAGE_KEYS
} from "../shared/constants.js";
import { getApiKey, getLocal, removeLocal, setLocal } from "../shared/storage.js";

const extAction = globalThis.browser?.action ?? globalThis.chrome?.action;
const extAlarms = globalThis.browser?.alarms ?? globalThis.chrome?.alarms;
const extRuntime = globalThis.browser?.runtime ?? globalThis.chrome?.runtime;
const extPermissions = globalThis.browser?.permissions ?? globalThis.chrome?.permissions;

const ALARM_NAME = "mewtooth_poll_alarm";
const MEOWSTREETS_ORIGIN = "https://meowstreets.com";
const MEOWSTREETS_ORIGINS = [`${MEOWSTREETS_ORIGIN}/*`];
const MAX_COOLDOWN_SECONDS = 24 * 3600; // 86400s (24-hour cycle)
const MAX_COOLDOWN_USES = 12;

const DEFAULT_BAR_TICKS = {
  energy: { tickSeconds: 120, tickAmount: 1 },
  nerve: { tickSeconds: 120, tickAmount: 1 },
  health: { tickSeconds: 300, tickAmount: 2 },
  happiness: { tickSeconds: 60, tickAmount: 1 }
};

function toFiniteNum(val, fallback = null) {
  if (val === null || val === undefined || val === "") return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function formatCooldownLabel(raw) {
  return String(raw || "")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function normalizePersonalTimers(src, serverMs, prevPersonal = []) {
  const prevById = new Map(
    (Array.isArray(prevPersonal) ? prevPersonal : [])
      .map((item) => [String(item?.id ?? item?.item ?? item?.label ?? "").toLowerCase().trim(), item])
      .filter(([k]) => Boolean(k))
  );

  const rawItems =
    src?.cooldowns?.items ??
    (Array.isArray(src?.cooldowns) ? src.cooldowns : null) ??
    src?.timers?.personal ??
    [];

  const normalizedItems = Array.isArray(rawItems)
    ? rawItems.map((item) => {
        if (typeof item === "string") {
          const slug = item.trim();
          const prev = prevById.get(slug.toLowerCase());
          return {
            id: slug,
            label: formatCooldownLabel(slug),
            untilMs: toFiniteNum(prev?.untilMs, null),
            remainingSeconds: 0,
            maxSeconds: MAX_COOLDOWN_SECONDS,
            usedCount: toFiniteNum(prev?.usedCount, null),
            maxUses: toFiniteNum(prev?.maxUses, MAX_COOLDOWN_USES)
          };
        }

        const rawSlug = String(
          item?.item ?? item?.id ?? item?.type ?? item?.name ?? item?.label ?? ""
        ).trim();
        const prev = prevById.get(rawSlug.toLowerCase());

        let expiresAtMs = toFiniteNum(
          item?.until ?? item?.until_ms ?? item?.expires_at ?? item?.expiresAt ?? item?.cooldown_until,
          0
        );
        if (expiresAtMs > 0 && expiresAtMs < 1e12) {
          expiresAtMs *= 1000;
        }

        const remFromTs =
          expiresAtMs > 0 ? Math.max(0, Math.ceil((expiresAtMs - serverMs) / 1000)) : 0;

        const hasExplicitRemaining =
          item?.remainingSeconds !== undefined ||
          item?.remaining_seconds !== undefined ||
          item?.remaining !== undefined;

        const remainingSeconds = hasExplicitRemaining
          ? Math.max(0, Number(item?.remainingSeconds ?? item?.remaining_seconds ?? item?.remaining ?? 0))
          : remFromTs;

        const label =
          item?.label ??
          item?.name ??
          (rawSlug ? formatCooldownLabel(rawSlug) : "");

        const usedCount = toFiniteNum(
          item?.usedCount ?? item?.used_count ?? item?.used ?? item?.uses ?? item?.count ?? item?.stacks,
          toFiniteNum(prev?.usedCount, null)
        );

        const maxUses = Math.max(
          1,
          toFiniteNum(
            item?.maxUses ?? item?.max_uses ?? item?.limit ?? item?.max ?? item?.cap,
            toFiniteNum(prev?.maxUses, MAX_COOLDOWN_USES)
          )
        );

        const maxSeconds = Math.max(
          1,
          toFiniteNum(
            item?.maxSeconds ?? item?.max_seconds ?? item?.duration_seconds ?? item?.duration,
            MAX_COOLDOWN_SECONDS
          )
        );

        const resolvedUntilMs =
          expiresAtMs > 0
            ? expiresAtMs
            : remainingSeconds > 0
              ? serverMs + remainingSeconds * 1000
              : null;

        return {
          ...item,
          id: rawSlug,
          label,
          untilMs: resolvedUntilMs,
          remainingSeconds,
          maxSeconds,
          usedCount,
          maxUses
        };
      })
    : Object.entries(rawItems || {}).map(([id, val]) => {
        const slug = String(id).trim();
        const prev = prevById.get(slug.toLowerCase());
        if (typeof val === "object" && val !== null) {
          let expiresAtMs = toFiniteNum(
            val.until ?? val.until_ms ?? val.expires_at ?? val.expiresAt ?? val.cooldown_until,
            0
          );
          if (expiresAtMs > 0 && expiresAtMs < 1e12) expiresAtMs *= 1000;
          const remainingSeconds =
            val.remainingSeconds !== undefined || val.remaining !== undefined
              ? Math.max(0, Number(val.remainingSeconds ?? val.remaining ?? 0))
              : expiresAtMs > 0
                ? Math.max(0, Math.ceil((expiresAtMs - serverMs) / 1000))
                : 0;

          const resolvedUntilMs =
            expiresAtMs > 0
              ? expiresAtMs
              : remainingSeconds > 0
                ? serverMs + remainingSeconds * 1000
                : null;

          return {
            ...val,
            id: slug,
            label: val.label || formatCooldownLabel(slug),
            untilMs: resolvedUntilMs,
            remainingSeconds,
            maxSeconds: Math.max(1, toFiniteNum(val.maxSeconds ?? val.max_seconds, MAX_COOLDOWN_SECONDS)),
            usedCount: toFiniteNum(val.usedCount ?? val.used ?? val.count, toFiniteNum(prev?.usedCount, null)),
            maxUses: Math.max(1, toFiniteNum(val.maxUses ?? val.max_uses ?? val.max, toFiniteNum(prev?.maxUses, MAX_COOLDOWN_USES)))
          };
        }

        const rem = Math.max(0, Number(val ?? 0));
        return {
          id: slug,
          label: formatCooldownLabel(slug),
          untilMs: rem > 0 ? serverMs + rem * 1000 : null,
          remainingSeconds: rem,
          maxSeconds: MAX_COOLDOWN_SECONDS,
          usedCount: toFiniteNum(prev?.usedCount, null),
          maxUses: toFiniteNum(prev?.maxUses, MAX_COOLDOWN_USES)
        };
      });

  const boostersObj =
    src?.cooldowns?.boosters && typeof src.cooldowns.boosters === "object"
      ? src.cooldowns.boosters
      : null;

  const boosterTimers = boostersObj
    ? Object.entries(boostersObj).map(([key, untilRaw]) => {
        const slug = String(key).trim();
        const isHappinessBooster = slug.toLowerCase() === "happiness";
        const id = isHappinessBooster ? "happiness" : `booster_${slug}`;
        const prev = prevById.get(id) ?? prevById.get(slug.toLowerCase());
        let untilMs = toFiniteNum(untilRaw, 0);
        if (untilMs > 0 && untilMs < 1e12) untilMs *= 1000;
        const remainingSeconds =
          untilMs > 0 ? Math.max(0, Math.ceil((untilMs - serverMs) / 1000)) : 0;

        return {
          id,
          boosterKey: slug,
          label: isHappinessBooster ? "Happy" : `${formatCooldownLabel(slug)} Booster`,
          untilMs: untilMs > 0 ? untilMs : null,
          remainingSeconds,
          maxSeconds: MAX_COOLDOWN_SECONDS,
          usedCount: toFiniteNum(prev?.usedCount, null),
          maxUses: toFiniteNum(prev?.maxUses, MAX_COOLDOWN_USES)
        };
      })
    : [];

  return [...normalizedItems, ...boosterTimers];
}

function toMs(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e12 ? Math.floor(n * 1000) : Math.floor(n);
}

// Companion data comes from the site's /api/state response (all times in ms).
function normalizeCompanion(raw, prev = null, errandsPerDayRule = null) {
  if (!raw || typeof raw !== "object") return null;
  return {
    name: String(raw.name || raw.strayName || prev?.name || "Companion").slice(0, 40),
    out: Boolean(raw.out),
    errandUntil: toMs(raw.errandUntil),
    errandsToday: Math.max(0, Number(raw.errandsToday) || 0),
    errandsPerDay: Math.max(1, Number(errandsPerDayRule ?? prev?.errandsPerDay ?? 3) || 3),
    groomAt: toMs(raw.groomAt),
    mealAt: toMs(raw.mealAt),
    playAt: toMs(raw.playAt),
    deadlineAt: toMs(raw.deadlineAt)
  };
}

// Active timed activities from /api/state: the player's running heist, job
// shift and crew job. Only end times are kept.
function extractActivity(state) {
  const out = [];
  const push = (kind, endsAt) => {
    const ms = toMs(endsAt);
    if (ms > 0) out.push({ kind, endsAt: ms });
  };

  const heist = Array.isArray(state?.heists)
    ? state.heists.find((h) => h && h.id === state.activeHeistId)
    : null;
  if (heist && heist.status === "running" && !heist.closed_at) push("heist", heist.ends_at);

  if (state?.shift && !state.shift.claimed) push("shift", state.shift.ends_at);

  const crewJob = Array.isArray(state?.crewJobs)
    ? state.crewJobs.find((j) => j && j.id === state.activeJobId)
    : null;
  if (crewJob && !crewJob.closed_at) push("crew", crewJob.ends_at);

  return out;
}

function normalizeUserPayload(payload, fetchedAt, previousState) {
  const src = payload?.data ?? payload?.user ?? payload ?? {};
  const prev = previousState || {};
  const serverMs =
    Number(payload?.at ?? src.at ?? src.serverTime ?? src.server_time ?? fetchedAt) || fetchedAt;

  const rawBars = src.bars || {};
  const pickBar = (key, fallbackBar, fallbackTickSec = 0, fallbackTickAmount = 1) => {
    const b = rawBars[key] || src[key] || fallbackBar || {};
    const max = Math.max(1, Number(b.max ?? fallbackBar?.max ?? 100));
    const current = Number(b.now ?? b.current ?? b.value ?? 0);

    const fullAtMs = Number(b.full_at ?? b.fullAt ?? 0);
    let fullSeconds = 0;
    if (fullAtMs > 0) {
      fullSeconds = Math.max(0, Math.ceil((fullAtMs - serverMs) / 1000));
    } else if (b.fullSeconds !== undefined || b.full_seconds !== undefined) {
      fullSeconds = Math.max(0, Number(b.fullSeconds ?? b.full_seconds ?? 0));
    }

    const tickSeconds = Math.max(
      0,
      Number(
        b.tickSeconds ??
          b.tick_seconds ??
          b.tickInterval ??
          fallbackBar?.tickSeconds ??
          fallbackTickSec
      )
    );

    const tickAmount = Math.max(
      1,
      Number(
        b.tickAmount ??
          b.tick_amount ??
          fallbackBar?.tickAmount ??
          fallbackTickAmount
      )
    );

    return {
      current,
      max,
      tickSeconds,
      tickAmount,
      fullSeconds
    };
  };

  const personalTimers = normalizePersonalTimers(src, serverMs, prev.rawTimers?.personal ?? []);

  const companion = Object.prototype.hasOwnProperty.call(src, "companion")
    ? normalizeCompanion(src.companion, prev.companion, src.rules?.companion?.errandsPerDay)
    : (prev.companion ?? null);

  let statusObj = prev.status || { code: "healthy", label: "on the prowl" };
  if (src.status && typeof src.status === "object") {
    const busyText = typeof src.status.busy === "string" ? src.status.busy.trim() : "";
    if (src.status.jail_until) {
      statusObj = { code: "jail", label: "in jail" };
    } else if (src.status.vet_until) {
      statusObj = { code: "hospital", label: "at the vet" };
    } else if (busyText) {
      const code = /heist/i.test(busyText) ? "heist" : "busy";
      const label = /heist/i.test(busyText) ? "on a job" : busyText;
      statusObj = { code, label };
    } else if (src.status.lying_low) {
      statusObj = { code: "stealth", label: "lying low" };
    } else {
      statusObj = { code: "healthy", label: "on the prowl" };
    }
  } else if (typeof src.status === "string") {
    statusObj = { code: "healthy", label: src.status };
  }

  const crewLine =
    src.crew && typeof src.crew === "object"
      ? `${src.crew.name}${src.crew.rank ? ` · ${src.crew.rank}` : ""}`
      : src.profile?.crewLine ?? src.crewLine ?? prev.profile?.crewLine ?? null;

  return {
    fetchedAt,
    serverTime: serverMs,
    mewsUnread: Math.max(
      0,
      Number(src.mews_unread ?? src.mewsUnread ?? src.unreadMews ?? src.messages?.unread ?? 0)
    ),
    profile: {
      ...(prev.profile || {}),
      ...(src.profile && typeof src.profile === "object" ? src.profile : {}),
      id: src.id ?? src.profile?.id ?? prev.profile?.id ?? null,
      name: src.name ?? src.profile?.name ?? prev.profile?.name ?? "Stray Cat",
      level: Number(src.level ?? src.profile?.level ?? prev.profile?.level ?? 1),
      xp: src.xp ?? src.profile?.xp ?? prev.profile?.xp ?? null,
      subtitle:
        src.home ??
        src.subtitle ??
        src.profile?.subtitle ??
        prev.profile?.subtitle ??
        "Cardboard box",
      crewLine
    },
    status: statusObj,
    wallet: {
      cash: Number(src.cash ?? src.wallet?.cash ?? prev.wallet?.cash ?? 0),
      bank: Number(src.bank ?? src.wallet?.bank ?? prev.wallet?.bank ?? 0)
    },
    bars: {
      energy: pickBar(
        "energy",
        prev.bars?.energy,
        DEFAULT_BAR_TICKS.energy.tickSeconds,
        DEFAULT_BAR_TICKS.energy.tickAmount
      ),
      nerve: pickBar(
        "nerve",
        prev.bars?.nerve,
        DEFAULT_BAR_TICKS.nerve.tickSeconds,
        DEFAULT_BAR_TICKS.nerve.tickAmount
      ),
      health: pickBar(
        "health",
        prev.bars?.health,
        DEFAULT_BAR_TICKS.health.tickSeconds,
        DEFAULT_BAR_TICKS.health.tickAmount
      ),
      happiness: pickBar(
        "happiness",
        prev.bars?.happiness,
        DEFAULT_BAR_TICKS.happiness.tickSeconds,
        DEFAULT_BAR_TICKS.happiness.tickAmount
      )
    },
    rawTimers: {
      personal: personalTimers
    },
    companion
  };
}

async function updateBadge(state = null) {
  if (!extAction?.setBadgeText) return;

  const stored = await getLocal([STORAGE_KEYS.stateCache]);
  const targetState = state ?? stored[STORAGE_KEYS.stateCache] ?? null;

  const unreadMews = Math.max(0, Number(targetState?.mewsUnread ?? 0));
  const totalBadge = unreadMews;

  const text = totalBadge > 0 ? String(Math.min(999, totalBadge)) : "";
  await extAction.setBadgeText({ text });

  if (text && extAction.setBadgeBackgroundColor) {
    await extAction.setBadgeBackgroundColor({ color: "#e59a4c" });
  }
}

async function ensureAlarm() {
  if (!extAlarms?.create) return;
  const existing = await extAlarms.get?.(ALARM_NAME);
  if (!existing) {
    extAlarms.create(ALARM_NAME, {
      periodInMinutes: POLL_INTERVAL_MINUTES
    });
  }
}

async function hasSiteAccess() {
  if (!extPermissions?.contains) return true;
  return extPermissions.contains({ origins: MEOWSTREETS_ORIGINS });
}

async function consumeRateLimitSlot(nowMs) {
  const stored = await getLocal([STORAGE_KEYS.rateLimitTimestamps]);
  const windowStart = nowMs - 60_000;
  const recent = (stored[STORAGE_KEYS.rateLimitTimestamps] || []).filter(
    (ts) => Number(ts) > windowStart
  );

  if (recent.length >= MAX_REQUESTS_PER_MINUTE) {
    const oldest = Number(recent[0]);
    const retryAfterSec = Math.max(1, Math.ceil((oldest + 60_000 - nowMs) / 1000));
    return { allowed: false, retryAfterSec };
  }

  recent.push(nowMs);
  await setLocal({ [STORAGE_KEYS.rateLimitTimestamps]: recent });
  return { allowed: true, retryAfterSec: 0 };
}

// Best-effort: uses the logged-in site session (no API key). Any failure just
// leaves the previously cached companion data in place.
async function fetchSiteState(nowMs) {
  const rate = await consumeRateLimitSlot(nowMs);
  if (!rate.allowed) return null;
  try {
    const res = await fetch(`${MEOWSTREETS_ORIGIN}/api/state`, {
      method: "GET",
      credentials: "include",
      headers: { Accept: "application/json" },
      cache: "no-store",
      redirect: "error"
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json && typeof json === "object" ? json : null;
  } catch {
    return null;
  }
}

async function performSync({ manual = false } = {}) {
  const nowMs = Date.now();
  const stored = await getLocal([
    STORAGE_KEYS.stateCache,
    STORAGE_KEYS.lastManualRefreshAt
  ]);
  const prevState = stored[STORAGE_KEYS.stateCache] || null;

  if (manual) {
    const lastManual = Number(stored[STORAGE_KEYS.lastManualRefreshAt] || 0);
    const elapsed = nowMs - lastManual;
    if (lastManual > 0 && elapsed < MANUAL_REFRESH_COOLDOWN_MS) {
      const waitSec = Math.ceil((MANUAL_REFRESH_COOLDOWN_MS - elapsed) / 1000);
      await updateBadge(prevState);
      return {
        ok: false,
        reason: "cooldown",
        message: `Please wait ${waitSec}s before refreshing again.`,
        state: prevState
      };
    }
    await setLocal({ [STORAGE_KEYS.lastManualRefreshAt]: nowMs });
  }

  const permitted = await hasSiteAccess();
  if (!permitted) {
    await updateBadge(prevState);
    return {
      ok: false,
      reason: "missing_permission",
      message: "Site access for meowstreets.com is not granted.",
      state: prevState
    };
  }

  const apiKey = await getApiKey();
  if (!apiKey) {
    await updateBadge(prevState);
    return {
      ok: false,
      reason: "missing_key",
      message: "No API key configured.",
      state: prevState
    };
  }

  const rate = await consumeRateLimitSlot(nowMs);
  if (!rate.allowed) {
    await updateBadge(prevState);
    return {
      ok: false,
      reason: "rate_limited",
      message: `Rate limit reached. Retry in ${rate.retryAfterSec}s.`,
      state: prevState
    };
  }

  try {
    const response = await fetch(`${API_BASE_URL}/me`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "X-Api-Key": apiKey,
        Accept: "application/json"
      },
      cache: "no-store",
      redirect: "error"
    });

    if (!response.ok) {
      const message =
        response.status === 401 || response.status === 403
          ? "API key rejected by MeowStreets."
          : `MeowStreets sync failed (${response.status}).`;
      await updateBadge(prevState);
      return {
        ok: false,
        reason: "http_error",
        message,
        state: prevState
      };
    }

    const payload = await response.json();
    const normalized = normalizeUserPayload(payload, nowMs, prevState);

    normalized.activity = prevState?.activity ?? [];

    const stateJson = await fetchSiteState(nowMs);
    if (stateJson) normalized.activity = extractActivity(stateJson);
    if (stateJson && Object.prototype.hasOwnProperty.call(stateJson, "companion")) {
      normalized.companion = normalizeCompanion(
        stateJson.companion,
        prevState?.companion,
        stateJson.rules?.companion?.errandsPerDay
      );
    }

    await setLocal({
      [STORAGE_KEYS.stateCache]: normalized,
      [STORAGE_KEYS.lastPollAt]: nowMs
    });

    await updateBadge(normalized);

    return {
      ok: true,
      state: normalized
    };
  } catch (err) {
    await updateBadge(prevState);
    return {
      ok: false,
      reason: "network_error",
      message: `Network error: ${err.message}`,
      state: prevState
    };
  }
}

extRuntime?.onInstalled?.addListener(async () => {
  await removeLocal(LEGACY_STORAGE_KEYS);
  await ensureAlarm();
  await updateBadge();
});

extRuntime?.onStartup?.addListener(async () => {
  await ensureAlarm();
  await updateBadge();
});

extAlarms?.onAlarm?.addListener(async (alarm) => {
  if (alarm?.name === ALARM_NAME) {
    await performSync({ manual: false });
  }
});

function isTrustedSender(sender) {
  return Boolean(sender) && sender.id === extRuntime?.id;
}

extRuntime?.onMessage?.addListener((message, sender, sendResponse) => {
  if (message?.type === "MEWTOOTH_REFRESH" && isTrustedSender(sender)) {
    performSync({ manual: Boolean(message.manual) })
      .then(sendResponse)
      .catch((err) =>
        sendResponse({ ok: false, reason: "unexpected_error", message: err.message })
      );
    return true;
  }


  return false;
});

ensureAlarm();
updateBadge();
