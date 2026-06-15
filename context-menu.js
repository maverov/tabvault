(() => {
  const CONTEXT_MENU_ID = "save-page-to-tabvault";
  const TABVAULT_DB_NAME = "readingListDB";
  const TABVAULT_DB_VERSION = 1;
  const TABVAULT_STORE_NAME = "links";

  chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: CONTEXT_MENU_ID,
        title: "Save page to TabVault",
        contexts: ["page", "selection", "link", "image", "video", "audio"]
      });
    });
  });

  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId !== CONTEXT_MENU_ID) return;

    const url = tab?.url || info.pageUrl;
    if (!url || !isTabVaultSaveableUrl(url)) return;

    try {
      const db = await openTabVaultDatabase();
      const existing = await getTabVaultItemByUrl(db, url);
      const item = normalizeTabVaultItem({
        id: existing?.id || crypto.randomUUID(),
        url,
        title: tab?.title || getTabVaultHostname(url),
        host: getTabVaultHostname(url),
        favicon: getSafeTabVaultFavicon(tab, url),
        savedAt: Date.now()
      });

      await putTabVaultItem(db, item);
      const count = await countTabVaultItems(db);
      db.close();
      setTabVaultBadge(count);
    } catch {
      // Keep the browser context menu silent if saving fails.
    }
  });

  function openTabVaultDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(TABVAULT_DB_NAME, TABVAULT_DB_VERSION);

      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(TABVAULT_STORE_NAME)) {
          const store = database.createObjectStore(TABVAULT_STORE_NAME, { keyPath: "id" });
          store.createIndex("savedAt", "savedAt", { unique: false });
          store.createIndex("url", "url", { unique: true });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function getTabVaultItemByUrl(db, url) {
    return new Promise((resolve, reject) => {
      const request = db.transaction(TABVAULT_STORE_NAME, "readonly")
        .objectStore(TABVAULT_STORE_NAME)
        .index("url")
        .get(url);

      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  }

  function putTabVaultItem(db, item) {
    return new Promise((resolve, reject) => {
      const request = db.transaction(TABVAULT_STORE_NAME, "readwrite")
        .objectStore(TABVAULT_STORE_NAME)
        .put(item);

      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }

  function countTabVaultItems(db) {
    return new Promise((resolve, reject) => {
      const request = db.transaction(TABVAULT_STORE_NAME, "readonly")
        .objectStore(TABVAULT_STORE_NAME)
        .count();

      request.onsuccess = () => resolve(request.result || 0);
      request.onerror = () => reject(request.error);
    });
  }

  function normalizeTabVaultItem(item) {
    const url = item?.url || "";
    const title = item?.title || getTabVaultHostname(url) || url;
    const host = item?.host || getTabVaultHostname(url);

    return {
      id: item?.id || crypto.randomUUID(),
      url,
      title,
      host,
      favicon: item?.favicon || getTabVaultFallbackFavicon(url),
      savedAt: Number(item?.savedAt) || Date.now()
    };
  }

  function setTabVaultBadge(count) {
    const text = count <= 0 ? "" : count > 999 ? "999+" : String(count);
    chrome.action.setBadgeText({ text });
    chrome.action.setBadgeBackgroundColor({ color: "#ffe600" });
    if (chrome.action.setBadgeTextColor) {
      chrome.action.setBadgeTextColor({ color: "#05090c" });
    }
  }

  function isTabVaultSaveableUrl(url) {
    return /^https?:\/\//i.test(url);
  }

  function getTabVaultHostname(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return "unknown";
    }
  }

  function getSafeTabVaultFavicon(tab, url) {
    const favicon = tab?.favIconUrl || "";
    if (/^https?:\/\//i.test(favicon) && favicon.length < 600) return favicon;
    return getTabVaultFallbackFavicon(url);
  }

  function getTabVaultFallbackFavicon(url) {
    const host = getTabVaultHostname(url);
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`;
  }
})();
