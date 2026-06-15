const DB_NAME = "readingListDB";
const DB_VERSION = 1;
const STORE_NAME = "links";

chrome.runtime.onInstalled.addListener(updateBadgeFromDatabase);
chrome.runtime.onStartup.addListener(updateBadgeFromDatabase);
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "TABVAULT_COUNT_UPDATED") {
    setBadge(Number(message.count) || 0);
  }
});

async function updateBadgeFromDatabase() {
  try {
    const db = await openDatabase();
    const count = await countItems(db);
    setBadge(count);
    db.close();
  } catch {
    setBadge(0);
  }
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

function countItems(db) {
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).count();
    request.onsuccess = () => resolve(request.result || 0);
    request.onerror = () => reject(request.error);
  });
}

function setBadge(count) {
  const text = count <= 0 ? "" : count > 999 ? "999+" : String(count);
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color: "#71f5b8" });
  if (chrome.action.setBadgeTextColor) {
    chrome.action.setBadgeTextColor({ color: "#05090c" });
  }
}
