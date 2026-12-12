import { STORAGE_KEYS } from "../shared/constants.js";
import { clearActiveApiKey, getApiKey, getLocal, saveApiKey } from "../shared/storage.js";
import { formatCurrency, formatDuration, formatRelativeTime } from "../shared/formatters.js";

const extRuntime = globalThis.browser?.runtime ?? globalThis.chrome?.runtime;
const extTabs = globalThis.browser?.tabs ?? globalThis.chrome?.tabs;
const extPermissions = globalThis.browser?.permissions ?? globalThis.chrome?.permissions;

const MEOWSTREETS_ORIGIN = "https://meowstreets.com";
const MEOWSTREETS_ORIGINS = [`${MEOWSTREETS_ORIGIN}/*`];
const MEWS_URL = `${MEOWSTREETS_ORIGIN}/mews`;
const COMPANION_URL = `${MEOWSTREETS_ORIGIN}/companion`;
const CAT_TREE_URL = `${MEOWSTREETS_ORIGIN}/cat-tree`;
const CRIMES_URL = `${MEOWSTREETS_ORIGIN}/crimes`;
const FELINE_BANK_URL = `${MEOWSTREETS_ORIGIN}/feline-bank`;
const PURRSE_URL = `${MEOWSTREETS_ORIGIN}/purrse`;
const DEFAULT_COOLDOWN_MAX_SECONDS = 24 * 3600; // 86400s (24-hour cycle)
const DEFAULT_COOLDOWN_MAX_USES = 12;
const FEED_DEADLINE_WARN_MS = 6 * 3600e3;
const FEED_WINDOW_MS = 36 * 3600e3;
const HIDDEN_COOLDOWN_PREFIXES = ["tuna", "catnip", "sunfruit"];
const ACCOUNT_API_URL = `${MEOWSTREETS_ORIGIN}/account#api`;

const ACTIVITY_LABELS = {
  heist: "Heist back in",
  shift: "Shift ends in",
  crew: "Crew job ends in"
};

const BAR_TICK_CONFIG = {
  energy: { tickSeconds: 120, tickAmount: 1 },
  nerve: { tickSeconds: 120, tickAmount: 1 },
  health: { tickSeconds: 300, tickAmount: 2 },
  happiness: { tickSeconds: 60, tickAmount: 1 }
};

const COOLDOWN_LABELS = {
  energy: "Energy",
  nerve: "Nerve",
  health: "Health",
  happiness: "Happy"
};

const els = {
  brandHomeBtn: document.getElementById("brand-home-btn"),
  openSettingsBtn: document.getElementById("open-settings-btn"),
  trackerView: document.getElementById("tracker-view"),
  settingsView: document.getElementById("settings-view"),
  backToTrackerBtn: document.getElementById("back-to-tracker-btn"),
  popupApiKeyInput: document.getElementById("popup-api-key-input"),
  popupSaveKeyBtn: document.getElementById("popup-save-key-btn"),
  popupClearKeyBtn: document.getElementById("popup-clear-key-btn"),
  popupSettingsMsg: document.getElementById("popup-settings-msg"),
  statusBanner: document.getElementById("status-banner"),
  statusBannerText: document.getElementById("status-banner-text"),
  missingKeySettingsBtn: document.getElementById("missing-key-settings-btn"),
  permissionActionBtn: document.getElementById("permission-action-btn"),
  mewsLinkBtn: document.getElementById("mews-link-btn"),
  mewsCount: document.getElementById("mews-count"),
  catName: document.getElementById("cat-name"),
  catStatus: document.getElementById("cat-status"),
  catStatusText: document.getElementById("cat-status-text"),
  walletCash: document.getElementById("wallet-cash"),
  profileCard: document.getElementById("profile-card"),
  walletCard: document.getElementById("wallet-card"),
  walletBank: document.getElementById("wallet-bank"),
  activityList: document.getElementById("activity-list"),
  energyLinkBtn: document.getElementById("energy-link-btn"),
  nerveLinkBtn: document.getElementById("nerve-link-btn"),
  bars: {
    energy: {
      values: document.getElementById("energy-values"),
      fill: document.getElementById("energy-fill"),
      innerRight: document.getElementById("energy-inner-right")
    },
    nerve: {
      values: document.getElementById("nerve-values"),
      fill: document.getElementById("nerve-fill"),
      innerRight: document.getElementById("nerve-inner-right")
    },
    health: {
      values: document.getElementById("health-values"),
      fill: document.getElementById("health-fill"),
      innerRight: document.getElementById("health-inner-right")
    },
    happiness: {
      values: document.getElementById("happiness-values"),
      fill: document.getElementById("happiness-fill"),
      innerRight: document.getElementById("happiness-inner-right")
    }
  },
  timersHeading: document.getElementById("timers-heading"),
  timersCount: document.getElementById("timers-count"),
  timersList: document.getElementById("timers-list"),
  timersEmpty: document.getElementById("timers-empty"),
  companionHeading: document.getElementById("companion-heading"),
  companionBadge: document.getElementById("companion-badge"),
  companionErrand: document.getElementById("companion-errand"),
  companionTrio: document.getElementById("companion-trio"),
  companionTimers: {
    meal: { cell: document.getElementById("companion-meal-cell"), value: document.getElementById("companion-meal") },
    play: { cell: document.getElementById("companion-play-cell"), value: document.getElementById("companion-play") },
    groom: { cell: document.getElementById("companion-groom-cell"), value: document.getElementById("companion-groom") }
  },
  companionFeed: document.getElementById("companion-feed"),
  companionFeedTime: document.getElementById("companion-feed-time"),
  companionFeedFill: document.getElementById("companion-feed-fill"),
  companionEmpty: document.getElementById("companion-empty"),
  lastUpdated: document.getElementById("last-updated"),
  refreshBtn: document.getElementById("refresh-btn"),
  refreshIcon: document.getElementById("refresh-icon"),
  refreshLabel: document.getElementById("refresh-label")
};

let currentState = null;
let serverSkewMs = 0;
let lastPollAt = null;
let tickIntervalId = null;
let hasSitePermission = true;
let syncErrorMessage = "";
let isMissingApiKey = false;
let settingsOpen = false;

function syncServerSkew(state) {
  const serverMs = Number(state?.serverTime ?? state?.fetchedAt ?? 0);
  serverSkewMs = serverMs > 0 ? serverMs - Date.now() : 0;
}

function getSyncedNowMs() {
  return Date.now() + serverSkewMs;
}

function openExternalUrl(url) {
  if (extTabs?.create) {
    extTabs.create({ url });
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
  window.close();
}

async function setSettingsView(open) {
  settingsOpen = Boolean(open);
  els.trackerView.classList.toggle("hidden", settingsOpen);
  els.settingsView.classList.toggle("hidden", !settingsOpen);
  els.openSettingsBtn.classList.toggle("active", settingsOpen);
  els.popupSettingsMsg.textContent = "";

  if (settingsOpen) {
    els.popupApiKeyInput.value = await getApiKey();
    els.popupApiKeyInput.focus();
  }
}

function getProfileUrl() {
  const catId = currentState?.profile?.id;
  if (catId !== null && catId !== undefined && String(catId).trim() !== "") {
    return `${MEOWSTREETS_ORIGIN}/cat/${encodeURIComponent(String(catId).trim())}`;
  }
  return MEOWSTREETS_ORIGIN;
}

function syncBannerUI() {
  if (isMissingApiKey) {
    els.statusBannerText.textContent = "";
    els.statusBannerText.classList.add("hidden");
    els.missingKeySettingsBtn.classList.remove("hidden");
    els.permissionActionBtn.classList.add("hidden");
    els.statusBanner.classList.remove("hidden");
    return;
  }

  els.missingKeySettingsBtn.classList.add("hidden");
  els.statusBannerText.classList.remove("hidden");

  if (!hasSitePermission) {
    els.statusBannerText.textContent = "Site access for meowstreets.com is off.";
    els.permissionActionBtn.classList.remove("hidden");
    els.statusBanner.classList.remove("hidden");
    return;
  }

  els.permissionActionBtn.classList.add("hidden");

  if (!syncErrorMessage) {
    els.statusBannerText.textContent = "";
    els.statusBanner.classList.add("hidden");
    return;
  }

  els.statusBannerText.textContent = syncErrorMessage;
  els.statusBanner.classList.remove("hidden");
}

function setStatusBanner(message, { missingKey = false } = {}) {
  isMissingApiKey = Boolean(missingKey);
  syncErrorMessage = isMissingApiKey ? "" : message || "";
  syncBannerUI();
}

async function checkSitePermission() {
  if (!extPermissions?.contains) {
    hasSitePermission = true;
    syncBannerUI();
    return true;
  }
  hasSitePermission = await extPermissions.contains({ origins: MEOWSTREETS_ORIGINS });
  syncBannerUI();
  return hasSitePermission;
}

function renderStatusBadge(status) {
  const code = status?.code || "healthy";
  const label = status?.label || "on the prowl";
  els.catStatus.className = `status-pill status-${code}`;
  els.catStatusText.textContent = label;
}

function renderBar(key, barData, syncedNowMs) {
  const target = els.bars[key];
  if (!target || !barData) return;

  const fallback = BAR_TICK_CONFIG[key] || { tickSeconds: 60, tickAmount: 1 };
  const baseCurrent = Number(barData.current ?? 0);
  const max = Math.max(1, Number(barData.max ?? 100));
  const tickSec = Math.max(1, Number(barData.tickSeconds ?? fallback.tickSeconds) || fallback.tickSeconds);
  const tickAmount = Math.max(1, Number(barData.tickAmount ?? fallback.tickAmount) || fallback.tickAmount);

  const serverMs = Number(currentState?.serverTime ?? currentState?.fetchedAt ?? syncedNowMs) || syncedNowMs;
  const rawFullSec = Math.max(0, Number(barData.fullSeconds ?? 0));
  const fullAtSyncedMs =
    rawFullSec > 0
      ? serverMs + rawFullSec * 1000
      : baseCurrent < max
        ? serverMs + Math.max(1, Math.ceil((max - baseCurrent) / tickAmount)) * tickSec * 1000
        : serverMs;

  const remainingFull = Math.max(0, Math.ceil((fullAtSyncedMs - syncedNowMs) / 1000));

  if (baseCurrent >= max || remainingFull <= 0) {
    const cappedCurrent = Math.min(max, baseCurrent);
    const pct = Math.max(0, Math.min(100, (cappedCurrent / max) * 100));
    target.values.textContent = `${cappedCurrent} / ${max}`;
    target.fill.style.width = `${pct}%`;
    target.innerRight.textContent = "";
    target.fill.parentElement.classList.remove("is-regen");
    return;
  }

  const elapsedSinceServerSec = Math.max(0, Math.floor((syncedNowMs - serverMs) / 1000));
  const gainedPoints = Math.floor(elapsedSinceServerSec / tickSec) * tickAmount;
  const projectedCurrent = Math.min(max, baseCurrent + gainedPoints);
  const pct = Math.max(0, Math.min(100, (projectedCurrent / max) * 100));

  target.values.textContent = `${projectedCurrent} / ${max}`;
  target.fill.style.width = `${pct}%`;
  target.innerRight.textContent = `Full in ${formatDuration(remainingFull)}`;
  target.fill.parentElement.classList.add("is-regen");
}

function isHiddenCooldownItem(rawIdOrLabel) {
  const value = String(rawIdOrLabel || "").toLowerCase().trim();
  return HIDDEN_COOLDOWN_PREFIXES.some(
    (prefix) => value === prefix || value.startsWith(prefix)
  );
}

function getItemRemainingSeconds(item, nowMs, elapsedSec) {
  const untilMs = Number(item?.untilMs ?? 0);
  if (untilMs > 0) {
    return Math.max(0, Math.ceil((untilMs - nowMs) / 1000));
  }
  return Math.max(0, Number(item?.remainingSeconds ?? 0) - elapsedSec);
}

function getCooldownRows(nowMs, elapsedSec) {
  const rows = [];
  const rawList = currentState?.rawTimers?.personal || [];

  for (const item of rawList) {
    const rawId = String(item?.id ?? item?.boosterKey ?? item?.label ?? "").trim();
    if (!rawId || isHiddenCooldownItem(rawId) || isHiddenCooldownItem(item?.label)) {
      continue;
    }

    const rem = Math.max(0, getItemRemainingSeconds(item, nowMs, elapsedSec));
    const normalizedKey = String(item?.boosterKey ?? item?.id ?? rawId)
      .toLowerCase()
      .trim()
      .replace(/^booster_/, "");
    const maxSeconds = Math.max(1, Number(item?.maxSeconds ?? DEFAULT_COOLDOWN_MAX_SECONDS));
    const usedCount =
      item?.usedCount !== null && item?.usedCount !== undefined && Number.isFinite(Number(item.usedCount))
        ? Number(item.usedCount)
        : null;
    const maxUses = Math.max(1, Number(item?.maxUses ?? DEFAULT_COOLDOWN_MAX_USES));

    const cleanLabel =
      COOLDOWN_LABELS[normalizedKey] ||
      String(item?.label ?? rawId)
        .replace(/\s+Booster$/i, "")
        .trim();

    rows.push({
      id: normalizedKey || rawId.toLowerCase(),
      label: cleanLabel || rawId,
      remainingSeconds: rem,
      maxSeconds,
      usedCount,
      maxUses,
      urgent: rem > 0 && rem <= 300,
      clickable: true
    });
  }

  return rows;
}

function renderTimers(nowMs, elapsedSec) {
  els.timersHeading.textContent = "Cooldowns";
  const rows = getCooldownRows(nowMs, elapsedSec);
  const activeCount = rows.filter((item) => item.remainingSeconds > 0).length;

  els.timersCount.textContent = `${activeCount} active`;
  els.timersList.innerHTML = "";

  if (!rows.length) {
    els.timersEmpty.textContent = "No cooldowns";
    els.timersEmpty.classList.remove("hidden");
    return;
  }

  els.timersEmpty.classList.add("hidden");

  for (const timer of rows) {
    const isRunning = timer.remainingSeconds > 0;
    const maxSec = Math.max(1, Number(timer.maxSeconds || DEFAULT_COOLDOWN_MAX_SECONDS));
    const progressPct = isRunning
      ? Math.max(0, Math.min(100, (timer.remainingSeconds / maxSec) * 100))
      : 0;

    const li = document.createElement("li");
    li.className = "timer-item";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `timer-row timer-btn slot-${timer.id}${isRunning ? " is-active" : ""}${timer.urgent ? " urgent" : ""}`;
    btn.title = "Open Purrse on MeowStreets";
    btn.addEventListener("click", () => {
      openExternalUrl(PURRSE_URL);
    });

    const fillEl = document.createElement("span");
    fillEl.className = `timer-progress-fill slot-${timer.id}`;
    fillEl.style.width = `${progressPct}%`;
    fillEl.setAttribute("aria-hidden", "true");

    const labelEl = document.createElement("span");
    labelEl.className = "timer-label";
    labelEl.textContent =
      timer.usedCount !== null
        ? `${timer.label} (${timer.usedCount}/${timer.maxUses})`
        : timer.label;

    const remEl = document.createElement("span");
    remEl.className = `timer-remaining slot-${timer.id}${isRunning ? "" : " inactive"}`;
    remEl.textContent = isRunning ? formatDuration(timer.remainingSeconds) : "0m";

    btn.appendChild(fillEl);
    btn.appendChild(labelEl);
    btn.appendChild(remEl);
    li.appendChild(btn);
    els.timersList.appendChild(li);
  }
}

function getCompanionErrandSummary(state, nowMs) {
  const c = state?.companion;
  if (!c) return null;

  const companionName = c.name || "Companion";
  const rawErrandUntil = Number(c.errandUntil ?? c.errand_until ?? 0) || 0;
  const errandUntil = rawErrandUntil > 0 && rawErrandUntil < 1e12 ? rawErrandUntil * 1000 : rawErrandUntil;
  const isOutFlag = Boolean(c.out ?? c.onErrand ?? c.on_errand ?? false);
  const activeErrand = isOutFlag || errandUntil > nowMs;
  const remainingMs = errandUntil > nowMs ? errandUntil - nowMs : 0;

  const errandsPerDay = Math.max(
    1,
    Number(c.errandsPerDay ?? c.errands_per_day ?? state?.rules?.companion?.errandsPerDay ?? 3) || 3
  );
  const errandsToday = Math.max(
    0,
    Number(c.errandsToday ?? c.errands_today ?? 0) || 0
  );
  const remainingErrands = Math.max(0, errandsPerDay - errandsToday);
  const finishedDaily = remainingErrands <= 0;

  return {
    companionName,
    activeErrand,
    errandUntil,
    remainingMs,
    errandsToday,
    errandsPerDay,
    remainingErrands,
    finishedDaily
  };
}

function getCompanionGridTimers(state, nowMs) {
  const c = state?.companion;
  if (!c) return [];

  const errandUntil = Number(c.errandUntil) || 0;
  const activeErrand = Boolean(c.out) && errandUntil > nowMs;
  const after = (at) => (activeErrand ? Math.max(Number(at) || 0, errandUntil) : Number(at) || 0);

  const list = [];

  const pushTimer = (id, label, at, mode = "ready", warnMs = 0) => {
    const ts = Number(at) || 0;
    if (!ts) return;
    if (mode === "until" && ts <= nowMs) return;

    const isReady = mode === "ready" && ts <= nowMs;
    const isWarn = mode === "until" && warnMs > 0 && ts - nowMs < warnMs;

    list.push({
      id,
      label,
      at: ts,
      mode,
      isReady,
      isWarn,
      remainingMs: Math.max(0, ts - nowMs)
    });
  };

  pushTimer("groom", "Groom", after(c.groomAt), "ready");
  pushTimer("meal", "Meal", after(c.mealAt), "ready");
  pushTimer("play", "Play", after(c.playAt), "ready");
  pushTimer("feedby", "Feed by", c.deadlineAt, "until", FEED_DEADLINE_WARN_MS);

  return list.sort((a, b) =>
    a.isReady === b.isReady ? a.at - b.at : a.isReady ? -1 : 1
  );
}

function renderCompanionCard(nowMs) {
  const c = currentState?.companion;
  els.companionHeading.textContent = c?.name || "Companion";
  els.companionEmpty.classList.toggle("hidden", Boolean(c));
  els.companionTrio.classList.toggle("hidden", !c);

  const errand = getCompanionErrandSummary(currentState, nowMs);
  const timers = getCompanionGridTimers(currentState, nowMs);
  const byId = Object.fromEntries(timers.map((t) => [t.id, t]));
  const hasExpiredTimer = timers.some((t) => t.isReady);
  const isOnErrand = Boolean(errand?.activeErrand);

  els.companionBadge.textContent = !c
    ? "none"
    : isOnErrand
      ? "on an errand"
      : hasExpiredTimer
        ? "needs attention"
        : "waiting";
  els.companionBadge.classList.toggle("is-out", Boolean(c) && isOnErrand);
  els.companionBadge.classList.toggle("has-ready", Boolean(c) && !isOnErrand && hasExpiredTimer);

  const showErrand = Boolean(c) && isOnErrand && errand.remainingMs > 0;
  els.companionErrand.textContent = showErrand
    ? `Back in ${formatDuration(Math.ceil(errand.remainingMs / 1000))}`
    : "";
  els.companionErrand.classList.toggle("hidden", !showErrand);

  for (const [id, { cell, value }] of Object.entries(els.companionTimers)) {
    const t = byId[id];
    value.textContent = !t ? "–" : t.isReady ? "Ready" : formatDuration(Math.ceil(t.remainingMs / 1000));
    cell.classList.toggle("is-ready", Boolean(t?.isReady));
  }

  const deadline = Number(c?.deadlineAt) || 0;
  els.companionFeed.classList.toggle("hidden", !(c && deadline > 0));
  if (c && deadline > 0) {
    const remainingMs = deadline - nowMs;
    const overdue = remainingMs <= 0;
    els.companionFeedTime.textContent = overdue ? "Overdue" : formatDuration(Math.ceil(remainingMs / 1000));
    els.companionFeedFill.style.width = `${Math.max(0, Math.min(100, (remainingMs / FEED_WINDOW_MS) * 100))}%`;
    els.companionFeed.classList.toggle("is-warn", !overdue && remainingMs < FEED_DEADLINE_WARN_MS);
    els.companionFeed.classList.toggle("is-overdue", overdue);
  }
}

function renderActivity(syncedNowMs) {
  const items = (Array.isArray(currentState?.activity) ? currentState.activity : [])
    .filter((a) => ACTIVITY_LABELS[a?.kind] && Number(a.endsAt) > syncedNowMs);

  els.activityList.replaceChildren(
    ...items.map((a) => {
      const line = document.createElement("span");
      line.className = "activity-item";
      line.textContent = `${ACTIVITY_LABELS[a.kind]} ${formatDuration(Math.ceil((a.endsAt - syncedNowMs) / 1000))}`;
      return line;
    })
  );
}

function renderAll() {
  const realNow = Date.now();
  const syncedNow = getSyncedNowMs();
  const elapsedSec = currentState?.fetchedAt
    ? Math.max(0, Math.floor((realNow - Number(currentState.fetchedAt)) / 1000))
    : 0;

  const unread = Math.max(0, Number(currentState?.mewsUnread ?? 0));
  els.mewsCount.textContent = `${unread} unread`;

  const profile = currentState?.profile || {};
  els.catName.textContent = profile.name || "Stray Cat";
  renderStatusBadge(currentState?.status);

  const wallet = currentState?.wallet || {};
  els.walletCash.textContent = formatCurrency(wallet.cash ?? 0);
  els.walletBank.textContent = `Bank ${formatCurrency(wallet.bank ?? 0)}`;

  renderActivity(syncedNow);

  const bars = currentState?.bars || {};
  renderBar("energy", bars.energy, syncedNow);
  renderBar("nerve", bars.nerve, syncedNow);
  renderBar("health", bars.health, syncedNow);
  renderBar("happiness", bars.happiness, syncedNow);

  renderTimers(syncedNow, elapsedSec);
  renderCompanionCard(syncedNow);

  els.lastUpdated.textContent = lastPollAt
    ? `Updated ${formatRelativeTime(lastPollAt, realNow)}`
    : "Never updated";
}

async function triggerRefresh(manual = true) {
  els.refreshBtn.disabled = true;
  els.refreshIcon.classList.add("spinning");
  els.refreshLabel.textContent = "Syncing";

  try {
    await checkSitePermission();

    const response = await extRuntime.sendMessage({
      type: "MEWTOOTH_REFRESH",
      manual
    });

    const stored = await getLocal([STORAGE_KEYS.stateCache, STORAGE_KEYS.lastPollAt]);
    currentState = response?.state || stored[STORAGE_KEYS.stateCache] || currentState;
    syncServerSkew(currentState);
    lastPollAt = stored[STORAGE_KEYS.lastPollAt] || lastPollAt;

    if (response && !response.ok) {
      setStatusBanner(response.message, { missingKey: response.reason === "missing_key" });
    } else {
      setStatusBanner("");
    }

    renderAll();
  } catch (err) {
    setStatusBanner(`Sync failed: ${err.message}`);
  } finally {
    els.refreshBtn.disabled = false;
    els.refreshIcon.classList.remove("spinning");
    els.refreshLabel.textContent = "Refresh";
  }
}

async function init() {
  const [stored, apiKey] = await Promise.all([
    getLocal([STORAGE_KEYS.stateCache, STORAGE_KEYS.lastPollAt]),
    getApiKey()
  ]);

  currentState = stored[STORAGE_KEYS.stateCache] || null;
  syncServerSkew(currentState);
  lastPollAt = stored[STORAGE_KEYS.lastPollAt] || null;

  await checkSitePermission();

  if (!apiKey) {
    setStatusBanner("", { missingKey: true });
  }

  renderAll();

  if (!currentState && hasSitePermission) {
    await triggerRefresh(false);
  }

  tickIntervalId = setInterval(() => {
    if (currentState && !settingsOpen) {
      renderAll();
    }
  }, 1000);
}

els.missingKeySettingsBtn.addEventListener("click", () => {
  openExternalUrl(ACCOUNT_API_URL);
});

els.permissionActionBtn.addEventListener("click", async () => {
  if (!extPermissions?.request) return;
  els.permissionActionBtn.disabled = true;
  try {
    const granted = await extPermissions.request({ origins: MEOWSTREETS_ORIGINS });
    await checkSitePermission();
    if (granted) {
      await triggerRefresh(true);
    }
  } finally {
    els.permissionActionBtn.disabled = false;
  }
});

els.brandHomeBtn.addEventListener("click", () => {
  openExternalUrl(MEOWSTREETS_ORIGIN);
});

els.mewsLinkBtn.addEventListener("click", () => {
  openExternalUrl(MEWS_URL);
});

els.companionHeading?.addEventListener("click", () => {
  openExternalUrl(COMPANION_URL);
});

els.companionHeading?.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    openExternalUrl(COMPANION_URL);
  }
});

els.profileCard.addEventListener("click", () => {
  openExternalUrl(getProfileUrl());
});

els.walletCard.addEventListener("click", () => {
  openExternalUrl(FELINE_BANK_URL);
});

els.energyLinkBtn.addEventListener("click", () => {
  openExternalUrl(CAT_TREE_URL);
});

els.nerveLinkBtn.addEventListener("click", () => {
  openExternalUrl(CRIMES_URL);
});

els.refreshBtn.addEventListener("click", () => {
  triggerRefresh(true);
});

els.openSettingsBtn.addEventListener("click", async () => {
  await setSettingsView(!settingsOpen);
});

els.backToTrackerBtn.addEventListener("click", async () => {
  await setSettingsView(false);
  renderAll();
});

els.popupSaveKeyBtn.addEventListener("click", async () => {
  const val = els.popupApiKeyInput.value.trim();
  if (!val) {
    els.popupSettingsMsg.textContent = "Enter a Self Level API key first.";
    return;
  }
  await saveApiKey(val);
  setStatusBanner("");
  els.popupSettingsMsg.textContent = "Saved API key locally.";
});

els.popupClearKeyBtn.addEventListener("click", async () => {
  await clearActiveApiKey();
  els.popupApiKeyInput.value = "";
  setStatusBanner("", { missingKey: true });
  els.popupSettingsMsg.textContent = "Cleared API key.";
});

window.addEventListener("pagehide", () => {
  if (tickIntervalId) {
    clearInterval(tickIntervalId);
  }
});

init();