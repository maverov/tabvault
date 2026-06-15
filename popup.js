const OLD_STORAGE_KEY = "readingListItems";
const DB_NAME = "readingListDB";
const DB_VERSION = 1;
const STORE_NAME = "links";
const ROW_HEIGHT = 58;
const OVERSCAN = 8;

const listEl = document.querySelector("#list");
const appEl = document.querySelector(".app");
const addBtn = document.querySelector("#addBtn");
const searchInput = document.querySelector("#searchInput");
const countBadge = document.querySelector("#countBadge");
const statusEl = document.querySelector("#status");
const importInput = document.querySelector("#importInput");
const itemTemplate = document.querySelector("#itemTemplate");

let db;
let items = [];
let visibleItems = [];
let searchTerm = "";
let totalCount = 0;
let virtualPad;
let scrollScheduled = false;

init();

async function init() {
  db = await openDatabase();
  await migrateOldStorageIfNeeded();

  virtualPad = document.createElement("div");
  virtualPad.className = "virtual-pad";
  listEl.textContent = "";
  listEl.append(virtualPad);

  items = await getAllItemsNewestFirst();
  totalCount = items.length;
  updateCount();
  setVisibleItems(items);

  addBtn.addEventListener("click", saveCurrentTab);

  searchInput.addEventListener("input", debounce((event) => {
    searchTerm = event.target.value.trim().toLowerCase();
    applySearch();
  }, 90));

  listEl.addEventListener("scroll", scheduleRender);
  appEl.addEventListener("click", handleListClick);
  importInput.addEventListener("change", importItems);
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        const store = database.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("savedAt", "savedAt", { unique: false });
        store.createIndex("url", "url", { unique: true });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transaction(mode = "readonly") {
  return db.transaction(STORE_NAME, mode).objectStore(STORE_NAME);
}

function getAllItemsNewestFirst() {
  return new Promise((resolve, reject) => {
    const store = transaction("readonly");
    const index = store.index("savedAt");
    const request = index.openCursor(null, "prev");
    const result = [];

    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return resolve(result);

      result.push(normalizeItem(cursor.value));
      cursor.continue();
    };

    request.onerror = () => reject(request.error);
  });
}

function getItemByUrl(url) {
  return new Promise((resolve, reject) => {
    const request = transaction("readonly").index("url").get(url);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

function putItem(item) {
  return new Promise((resolve, reject) => {
    const request = transaction("readwrite").put(normalizeItem(item));
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

function deleteItem(id) {
  return new Promise((resolve, reject) => {
    const request = transaction("readwrite").delete(id);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

function clearItems() {
  return new Promise((resolve, reject) => {
    const request = transaction("readwrite").clear();
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

async function migrateOldStorageIfNeeded() {
  if (!chrome?.storage?.local) return;

  const oldItems = await new Promise((resolve) => {
    chrome.storage.local.get({ [OLD_STORAGE_KEY]: [] }, (result) => {
      resolve(Array.isArray(result[OLD_STORAGE_KEY]) ? result[OLD_STORAGE_KEY] : []);
    });
  });

  if (!oldItems.length) return;

  await Promise.all(oldItems.map((item) => putItem({
    id: item.id || crypto.randomUUID(),
    url: item.url,
    title: item.title,
    host: item.host,
    favicon: item.favicon,
    savedAt: item.savedAt || Date.now()
  }).catch(() => null)));

  chrome.storage.local.remove(OLD_STORAGE_KEY);
}

async function saveCurrentTab() {
  setStatus("");

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url || !isSaveableUrl(tab.url)) {
    setStatus("This page can’t be saved.");
    return;
  }

  const existing = await getItemByUrl(tab.url);
  const nextItem = normalizeItem({
    id: existing?.id || crypto.randomUUID(),
    url: tab.url,
    title: tab.title || getHostname(tab.url),
    host: getHostname(tab.url),
    favicon: getSafeFavicon(tab),
    savedAt: Date.now()
  });

  await putItem(nextItem);

  if (existing) {
    items = items.filter((item) => item.id !== existing.id);
    setStatus("Already saved — moved to top.");
  } else {
    totalCount += 1;
    setStatus("Saved.");
  }

  items.unshift(nextItem);
  updateCount();
  applySearch(false);
}

async function removeItem(id) {
  await deleteItem(id);
  items = items.filter((item) => item.id !== id);
  totalCount = Math.max(0, totalCount - 1);
  updateCount();
  applySearch(false);
}

async function clearAllItems() {
  if (!items.length) {
    setStatus("Nothing to clear.");
    return;
  }

  if (!confirm("Clear all saved tabs? This can’t be undone.")) return;

  await clearItems();
  items = [];
  totalCount = 0;
  updateCount();
  setVisibleItems([]);
  setStatus("Cleared all tabs.");
}

function applySearch(resetScroll = true) {
  if (!searchTerm) {
    setVisibleItems(items, resetScroll);
    return;
  }

  setVisibleItems(
    items.filter((item) => item.searchText.includes(searchTerm)),
    resetScroll
  );
}

function setVisibleItems(nextItems, resetScroll = true) {
  visibleItems = nextItems;

  if (!visibleItems.length) {
    virtualPad.style.height = "100%";
    if (resetScroll) listEl.scrollTop = 0;
    renderEmptyState();
    return;
  }

  const totalHeight = visibleItems.length * ROW_HEIGHT;
  virtualPad.style.height = `${Math.max(totalHeight, listEl.clientHeight)}px`;

  if (resetScroll) listEl.scrollTop = 0;
  renderVisibleRange();
}

function renderEmptyState() {
  virtualPad.textContent = "";

  const empty = document.createElement("div");
  empty.className = "empty";
  empty.innerHTML = totalCount
    ? "<strong>No results</strong>Try a different search."
    : "<strong>No saved tabs yet</strong>Open a page and press + to save it.";
  virtualPad.append(empty);
}

function scheduleRender() {
  if (scrollScheduled) return;
  scrollScheduled = true;
  requestAnimationFrame(() => {
    scrollScheduled = false;
    renderVisibleRange();
  });
}

function renderVisibleRange() {
  if (!visibleItems.length) return;

  const viewportTop = listEl.scrollTop;
  const viewportBottom = viewportTop + listEl.clientHeight;

  const start = Math.max(0, Math.floor(viewportTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(
    visibleItems.length,
    Math.ceil(viewportBottom / ROW_HEIGHT) + OVERSCAN
  );

  const fragment = document.createDocumentFragment();

  for (let index = start; index < end; index += 1) {
    fragment.append(createCard(visibleItems[index], index));
  }

  virtualPad.textContent = "";
  virtualPad.append(fragment);
}

function createCard(item, index) {
  const node = itemTemplate.content.firstElementChild.cloneNode(true);
  const openArea = node.querySelector(".open-area");
  const favicon = node.querySelector(".favicon");
  const title = node.querySelector(".title");
  const host = node.querySelector(".host");
  const deleteBtn = node.querySelector(".delete-btn");

  node.dataset.id = item.id;
  node.dataset.url = item.url;
  node.style.transform = `translateY(${index * ROW_HEIGHT}px)`;

  openArea.dataset.url = item.url;
  deleteBtn.dataset.id = item.id;
  favicon.loading = "lazy";
  favicon.src = item.favicon || getFallbackFavicon(item.url);
  favicon.onerror = () => { favicon.src = getFallbackFavicon(item.url); };
  title.textContent = item.title || item.url;
  host.textContent = item.host || getHostname(item.url);

  return node;
}


function handleListClick(event) {
  const importButton = event.target.closest("#importBtn");
  if (importButton) {
    importInput.click();
    return;
  }

  const exportButton = event.target.closest("#exportBtn");
  if (exportButton) {
    exportItems();
    return;
  }

  const clearAllButton = event.target.closest("#clearAllBtn");
  if (clearAllButton) {
    clearAllItems();
    return;
  }

  const bmacButton = event.target.closest("#bmacBtn");
  if (bmacButton) {
    chrome.tabs.create({ url: "https://buymeacoffee.com/hrisko", active: true });
    return;
  }

  const deleteButton = event.target.closest(".delete-btn");
  if (deleteButton) {
    removeItem(deleteButton.dataset.id);
    return;
  }

  const opener = event.target.closest(".open-area");
  if (opener?.dataset.url) {
    event.preventDefault();
    openSavedTab(opener.dataset.url);
  }
}

function openSavedTab(url) {
  chrome.tabs.create({ url, active: false });
}

function normalizeItem(item) {
  const url = item?.url || "";
  const title = item?.title || getHostname(url) || url;
  const host = item?.host || getHostname(url);

  return {
    id: item?.id || crypto.randomUUID(),
    url,
    title,
    host,
    favicon: item?.favicon || getFallbackFavicon(url),
    savedAt: Number(item?.savedAt) || Date.now(),
    searchText: `${title} ${host} ${url}`.toLowerCase()
  };
}

function updateCount() {
  countBadge.textContent = `${totalCount} SAVED`;
  updateExtensionBadge(totalCount);
}

function updateExtensionBadge(count) {
  if (!chrome?.action) return;

  const text = count <= 0 ? "" : count > 999 ? "999+" : String(count);
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color: "#ffe600" });
  if (chrome.action.setBadgeTextColor) {
    chrome.action.setBadgeTextColor({ color: "#05090c" });
  }

  if (chrome?.runtime?.sendMessage) {
    try {
      chrome.runtime.sendMessage({ type: "TABVAULT_COUNT_UPDATED", count }, () => void chrome.runtime.lastError);
    } catch {
      // Badge updates still work from the popup even if the service worker is unavailable.
    }
  }
}

async function importItems({ target }) {
  const file = target.files?.[0];
  target.value = "";
  if (!file) return;

  try {
    const importPayload = JSON.parse(await file.text());
    if (!Array.isArray(importPayload)) throw new Error("Invalid import");

    let importedCount = 0;
    for (const rawItem of importPayload) {
      if (!isSaveableUrl(rawItem?.url)) continue;
      const existing = await getItemByUrl(rawItem.url);
      await putItem({
        id: existing?.id || crypto.randomUUID(),
        url: rawItem.url,
        title: rawItem.title,
        host: rawItem.host,
        favicon: rawItem.favicon,
        savedAt: rawItem.savedAt || Date.now()
      });
      importedCount += 1;
    }

    items = await getAllItemsNewestFirst();
    totalCount = items.length;
    updateCount();
    applySearch();
    setStatus(importedCount ? `Imported ${importedCount} ${importedCount === 1 ? "tab" : "tabs"}.` : "No valid tabs found.");
  } catch {
    setStatus("Import failed — invalid JSON file.");
  }
}

function exportItems() {
  if (!items.length) {
    setStatus("Nothing to export yet.");
    return;
  }

  const exportPayload = items.map(({ searchText, ...item }) => item);
  const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  const stamp = new Date().toISOString().slice(0, 10);

  anchor.href = url;
  anchor.download = `tabvault-${stamp}.json`;
  anchor.click();

  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setStatus(`Exported ${items.length} ${items.length === 1 ? "tab" : "tabs"}.`);
}

function debounce(fn, delay) {
  let timeoutId;
  return (...args) => {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn(...args), delay);
  };
}

function setStatus(message) {
  statusEl.textContent = message;
  if (message) setTimeout(() => (statusEl.textContent = ""), 1800);
}

function isSaveableUrl(url) {
  return /^https?:\/\//i.test(url);
}

function getHostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "unknown";
  }
}

function getSafeFavicon(tab) {
  const favicon = tab?.favIconUrl || "";
  if (/^https?:\/\//i.test(favicon) && favicon.length < 600) return favicon;
  return getFallbackFavicon(tab.url);
}

function getFallbackFavicon(url) {
  const host = getHostname(url);
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`;
}

function timeAgo(timestamp) {
  const seconds = Math.max(1, Math.floor((Date.now() - timestamp) / 1000));
  const units = [
    ["year", 31536000],
    ["month", 2592000],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60]
  ];

  for (const [label, value] of units) {
    const amount = Math.floor(seconds / value);
    if (amount >= 1) return `${amount} ${label}${amount === 1 ? "" : "s"} ago`;
  }

  return "just now";
}
