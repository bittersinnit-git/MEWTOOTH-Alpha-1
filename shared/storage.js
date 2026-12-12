import { STORAGE_KEYS } from "./constants.js";

const extStorage = globalThis.browser?.storage?.local ?? globalThis.chrome?.storage?.local;

export async function getLocal(keys) {
  if (!extStorage) return {};
  return await extStorage.get(keys);
}

export async function setLocal(items) {
  if (!extStorage) return;
  await extStorage.set(items);
}

export async function removeLocal(keys) {
  if (!extStorage) return;
  await extStorage.remove(keys);
}

export async function getApiKey() {
  const data = await getLocal([STORAGE_KEYS.apiKey]);
  return typeof data[STORAGE_KEYS.apiKey] === "string" ? data[STORAGE_KEYS.apiKey].trim() : "";
}

export async function saveApiKey(key) {
  const trimmed = typeof key === "string" ? key.trim() : "";
  await setLocal({ [STORAGE_KEYS.apiKey]: trimmed });
}

export async function clearActiveApiKey() {
  await removeLocal([STORAGE_KEYS.apiKey]);
}
