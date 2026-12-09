/**
 * AI Chat Shrinker v2.4 - Core Content Script
 * - 100% Trusted Types CSP compliant (ZERO innerHTML calls — uses safe DOM APIs only)
 * - Resilient ChatGPT DOM detection & React re-render recovery
 * - Idea A: Chat-scoped persistent fold memory in chrome.storage.local with LRU pruning,
 *   hybrid message keys (native ID + content fingerprint), and SPA route-switch tracking.
 */
(function () {
  if (window.__AI_CHAT_SHRINKER_INITIALIZED__) return;
  window.__AI_CHAT_SHRINKER_INITIALIZED__ = true;

  const SETTINGS_KEY = "ai_chat_shrinker_settings";
  const FOLD_STORE_KEY = "acs_fold_state_v1";
  const MAX_SAVED_CHATS = 200;

  const DEFAULT_SETTINGS = {
    enabled: true,
    rememberFolds: true,
    autoFoldOld: false,
    showFloatingBar: true,
    previewLength: 88,
    disabledHosts: []
  };

  let settings = { ...DEFAULT_SETTINGS };
  let activeAdapter = null;
  let hoveredContainer = null;
  let messageCounter = 0;
  let scanTimeout = null;
  let persistTimeout = null;
  let foldChangesPending = false;
  let foldWritePromise = Promise.resolve();
  let floatingBarEl = null;
  let floatingBarDismissed = false;

  // Idea A: Persistent Fold State Map (in-memory mirror of chrome.storage.local)
  let foldStateMap = {};
  let currentHref = window.location.href;
  let currentChatKey = null;
  // Holds folds made on a brand-new chat before the URL receives its /c/<id>
  let pendingNewChatFolds = new Set();

  const currentHost = (window.location.hostname || "local-sandbox").toLowerCase();

  // ---------------------------------------------------------
  // Storage Helpers (Safe wrappers with chrome.runtime.lastError guards)
  // ---------------------------------------------------------
  function hasChromeSync() {
    return typeof chrome !== "undefined" && chrome.storage && chrome.storage.sync;
  }

  function hasChromeLocal() {
    return typeof chrome !== "undefined" && chrome.storage && chrome.storage.local;
  }

  function loadSettings() {
    return new Promise((resolve) => {
      if (hasChromeSync()) {
        try {
          chrome.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
            if (!chrome.runtime.lastError && stored) {
              settings = { ...DEFAULT_SETTINGS, ...stored };
            }
            resolve(settings);
          });
        } catch (_) {
          resolve(settings);
        }
      } else {
        try {
          const raw = localStorage.getItem(SETTINGS_KEY);
          if (raw) settings = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
        } catch (_) {}
        resolve(settings);
      }
    });
  }

  function readLocalStorageFoldFallback() {
    try {
      const raw = localStorage.getItem(FOLD_STORE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function loadFoldStateMap() {
    return new Promise((resolve) => {
      if (hasChromeLocal()) {
        try {
          chrome.storage.local.get({ [FOLD_STORE_KEY]: {} }, (stored) => {
            const hasError = Boolean(chrome.runtime && chrome.runtime.lastError);
            const storedMap = !hasError && stored ? stored[FOLD_STORE_KEY] : null;
            if (storedMap && typeof storedMap === "object" && !Array.isArray(storedMap)) {
              foldStateMap = storedMap;
              // One-time recovery path for builds where extension storage was unavailable.
              if (Object.keys(foldStateMap).length === 0) {
                const fallback = readLocalStorageFoldFallback();
                if (Object.keys(fallback).length > 0) foldStateMap = fallback;
              }
            } else {
              foldStateMap = readLocalStorageFoldFallback();
            }
            resolve(foldStateMap);
          });
        } catch (_) {
          foldStateMap = readLocalStorageFoldFallback();
          resolve(foldStateMap);
        }
      } else {
        foldStateMap = readLocalStorageFoldFallback();
        resolve(foldStateMap);
      }
    });
  }

  function pruneFoldStateMap() {
    const keys = Object.keys(foldStateMap);
    for (const k of keys) {
      const entry = foldStateMap[k];
      if (!entry || !Array.isArray(entry.collapsed) || entry.collapsed.length === 0) {
        delete foldStateMap[k];
      }
    }

    const remaining = Object.keys(foldStateMap);
    if (remaining.length <= MAX_SAVED_CHATS) return;

    remaining.sort((a, b) => (foldStateMap[b].updatedAt || 0) - (foldStateMap[a].updatedAt || 0));
    const toRemove = remaining.slice(MAX_SAVED_CHATS);
    toRemove.forEach((k) => delete foldStateMap[k]);
  }

  function writeFoldStateFallback() {
    try {
      localStorage.setItem(FOLD_STORE_KEY, JSON.stringify(foldStateMap));
    } catch (_) {}
  }

  // Flush immediately instead of relying only on a debounce timer. This is also
  // called on pagehide/beforeunload so a fast refresh cannot discard the last fold.
  function flushFoldStateMap() {
    if (persistTimeout) {
      clearTimeout(persistTimeout);
      persistTimeout = null;
    }
    if (!foldChangesPending) return foldWritePromise;

    pruneFoldStateMap();
    const snapshot = JSON.parse(JSON.stringify(foldStateMap));
    foldChangesPending = false;

    const writeSnapshot = () => new Promise((resolve) => {
      if (hasChromeLocal()) {
        try {
          chrome.storage.local.set({ [FOLD_STORE_KEY]: snapshot }, () => {
            if (chrome.runtime && chrome.runtime.lastError) {
              writeFoldStateFallback();
            }
            resolve();
          });
          return;
        } catch (_) {
          // Fall through to the page-local backup if the extension API is unavailable.
        }
      }
      writeFoldStateFallback();
      resolve();
    });

    // Serialize writes so a rapid route change cannot read the storage area
    // before the previous conversation's most recent fold has finished saving.
    foldWritePromise = foldWritePromise.catch(() => {}).then(writeSnapshot);
    return foldWritePromise;
  }

  function persistFoldStateMap() {
    foldChangesPending = true;
    if (persistTimeout) clearTimeout(persistTimeout);
    // Short debounce batches Collapse All into one storage write without leaving
    // a long window in which a quick reload could lose the latest state.
    persistTimeout = setTimeout(flushFoldStateMap, 40);
  }

  function registerFoldStorageSync() {
    if (
      typeof chrome === "undefined" ||
      !chrome.storage ||
      !chrome.storage.onChanged ||
      typeof chrome.storage.onChanged.addListener !== "function"
    ) return;

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local" || !changes[FOLD_STORE_KEY]) return;
      const incoming = changes[FOLD_STORE_KEY].newValue;
      if (!foldChangesPending && incoming && typeof incoming === "object" && !Array.isArray(incoming)) {
        foldStateMap = incoming;
        restoreSavedFoldsForCurrentChat();
      }
    });
  }

  function isSiteEnabled() {
    if (!settings.enabled) return false;
    if (Array.isArray(settings.disabledHosts) && settings.disabledHosts.includes(currentHost)) {
      return false;
    }
    return true;
  }

  // ---------------------------------------------------------
  // Idea A: Chat Key, Hybrid Message Fingerprinting & Fold Memory
  // ---------------------------------------------------------
  function resolveCurrentChatKey() {
    if (!activeAdapter || typeof activeAdapter.getChatKey !== "function") return null;
    return activeAdapter.getChatKey(window.location);
  }

  function hashStringFNV1a(str) {
    let hash = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function getCollapsedSetForCurrentChat() {
    if (!settings.rememberFolds) return new Set();
    if (!currentChatKey) return new Set(pendingNewChatFolds);
    const entry = foldStateMap[currentChatKey];
    if (entry && Array.isArray(entry.collapsed)) {
      return new Set(entry.collapsed);
    }
    return new Set();
  }

  function recordFoldInStorage(msgKey, isCollapsed) {
    if (!settings.rememberFolds || !msgKey) return;

    if (!currentChatKey) {
      if (isCollapsed) {
        pendingNewChatFolds.add(msgKey);
      } else {
        pendingNewChatFolds.delete(msgKey);
      }
      return;
    }

    const set = getCollapsedSetForCurrentChat();
    if (isCollapsed) {
      set.add(msgKey);
    } else {
      set.delete(msgKey);
    }

    if (set.size === 0) {
      delete foldStateMap[currentChatKey];
    } else {
      foldStateMap[currentChatKey] = {
        updatedAt: Date.now(),
        collapsed: Array.from(set)
      };
    }
    persistFoldStateMap();
  }

  function resetCurrentChatFolds() {
    pendingNewChatFolds.clear();
    if (currentChatKey && foldStateMap[currentChatKey]) {
      delete foldStateMap[currentChatKey];
      persistFoldStateMap();
    }
    expandAll(false);
    updateFloatingBarStats();
  }

  async function handleRouteChangeIfNeeded() {
    const newHref = window.location.href;
    const newChatKey = resolveCurrentChatKey();

    if (newHref === currentHref && newChatKey === currentChatKey) {
      return false;
    }

    const prevChatKey = currentChatKey;
    // Commit folds belonging to the previous conversation before loading the
    // next chat's state. This also protects rapid in-app conversation switches.
    await flushFoldStateMap();
    currentHref = newHref;
    currentChatKey = newChatKey;

    // Reload latest map in case another tab updated storage
    await loadFoldStateMap();

    // If user started a new chat (prevChatKey === null), collapsed messages, and then
    // the platform assigned a real /c/<id> URL, migrate those pending folds cleanly.
    if (!prevChatKey && currentChatKey && pendingNewChatFolds.size > 0) {
      const existing = getCollapsedSetForCurrentChat();
      pendingNewChatFolds.forEach((k) => existing.add(k));
      foldStateMap[currentChatKey] = {
        updatedAt: Date.now(),
        collapsed: Array.from(existing)
      };
      pendingNewChatFolds.clear();
      persistFoldStateMap();
    } else if (prevChatKey !== currentChatKey) {
      pendingNewChatFolds.clear();
    }

    // Re-evaluate all currently visible messages against the new chat's saved folds
    const savedSet = getCollapsedSetForCurrentChat();
    getManagedContainers().forEach((c) => {
      const key = c.getAttribute("data-acs-key");
      const shouldBeCollapsed = Boolean(settings.rememberFolds && key && savedSet.has(key));
      setMessageCollapsed(c, shouldBeCollapsed, { persist: false });
    });

    scheduleScan();
    return true;
  }

  // ---------------------------------------------------------
  // Theme Detection (Dark vs Light)
  // ---------------------------------------------------------
  function detectAndApplyTheme() {
    const html = document.documentElement;
    const body = document.body;
    if (!body) return;

    let isLight = false;
    const htmlClasses = (html.className || "").toLowerCase();
    const themeAttr = (html.getAttribute("data-theme") || "").toLowerCase();

    if (htmlClasses.includes("dark") || themeAttr === "dark") {
      isLight = false;
    } else if (htmlClasses.includes("light") || themeAttr === "light") {
      isLight = true;
    } else {
      const bg = window.getComputedStyle(body).backgroundColor;
      const match = bg && bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      if (match) {
        const r = parseInt(match[1], 10);
        const g = parseInt(match[2], 10);
        const b = parseInt(match[3], 10);
        const a = match[4] !== undefined ? parseFloat(match[4]) : 1;
        if (a > 0.1) {
          const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
          isLight = luminance > 140;
        } else {
          isLight = window.matchMedia && !window.matchMedia("(prefers-color-scheme: dark)").matches;
        }
      }
    }

    html.classList.toggle("acs-theme-light", isLight);
    html.classList.toggle("acs-theme-dark", !isLight);
  }

  // ---------------------------------------------------------
  // Clean Text Extraction & Line Estimation (strips sr-only / buttons)
  // ---------------------------------------------------------
  function extractMessageText(container) {
    const clone = container.cloneNode(true);
    clone
      .querySelectorAll(
        ".acs-bar, [data-acs-ui='true'], .sr-only, .cdk-visually-hidden, [data-message-attribution], [data-conversation-role], [data-message-actions], [data-message-content-controls], [popover], script, style, button, svg"
      )
      .forEach((el) => el.remove());

    let text = (clone.textContent || "").trim();
    // Strip common invisible headings some platforms inject if not marked sr-only
    text = text.replace(/^(ChatGPT said:|Gemini said:?|Claude said:)\s*/i, "");
    return text.trim();
  }

  // Detect substantive media in an assistant reply. ChatGPT image-generation
  // responses can consist entirely of an image, so textContent alone is not a
  // reliable test for whether a message contains foldable content.
  function getFoldableMediaInfo(container) {
    if (!container || typeof container.querySelectorAll !== "function") {
      return { hasMedia: false, imageCount: 0, otherMediaCount: 0, kind: "" };
    }

    const isExtensionUi = (node) => Boolean(
      node.closest(".acs-bar, [data-acs-ui='true']")
    );
    const isLikelyAvatar = (node) => Boolean(
      node.closest('[data-testid*="avatar" i], [class*="avatar" i], [aria-label*="avatar" i]')
    );
    const hasSubstantialBox = (node) => {
      const rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
      const attrWidth = Number(node.getAttribute && node.getAttribute("width")) || 0;
      const attrHeight = Number(node.getAttribute && node.getAttribute("height")) || 0;
      const width = Math.max(
        rect ? rect.width : 0,
        attrWidth,
        Number(node.naturalWidth) || 0,
        Number(node.videoWidth) || 0,
        Number(node.width) || 0
      );
      const height = Math.max(
        rect ? rect.height : 0,
        attrHeight,
        Number(node.naturalHeight) || 0,
        Number(node.videoHeight) || 0,
        Number(node.height) || 0
      );
      return width >= 96 && height >= 72;
    };

    const semanticImageAlt = (node) => {
      const alt = (node.getAttribute("alt") || node.getAttribute("aria-label") || "").trim();
      return /\b(image|photo|picture|generated|illustration|diagram|screenshot|chart)\b/i.test(alt);
    };

    const images = Array.from(container.querySelectorAll("img")).filter((img) => {
      if (isExtensionUi(img) || isLikelyAvatar(img)) return false;
      // The semantic fallback catches lazy images before their intrinsic size is known.
      return hasSubstantialBox(img) || semanticImageAlt(img);
    });

    const videos = Array.from(container.querySelectorAll("video")).filter((video) =>
      !isExtensionUi(video) && hasSubstantialBox(video)
    );
    const canvases = Array.from(container.querySelectorAll("canvas" )).filter((canvas) =>
      !isExtensionUi(canvas) && hasSubstantialBox(canvas)
    );

    // Some renderers use CSS background images or role=img wrappers instead of
    // exposing a conventional <img> element.
    const backgroundImages = Array.from(container.querySelectorAll('[style*="background-image"]')).filter((node) => {
      if (isExtensionUi(node) || isLikelyAvatar(node) || !hasSubstantialBox(node)) return false;
      try {
        return window.getComputedStyle(node).backgroundImage.includes("url(");
      } catch (_) {
        return false;
      }
    });

    const roleImages = images.length || backgroundImages.length
      ? []
      : Array.from(container.querySelectorAll('[role="img"]')).filter((node) =>
        !isExtensionUi(node) && !isLikelyAvatar(node) && hasSubstantialBox(node)
      );

    const imageCount = images.length || backgroundImages.length || roleImages.length;
    const otherMediaCount = videos.length + canvases.length;
    const hasMedia = imageCount > 0 || otherMediaCount > 0;
    return {
      hasMedia,
      imageCount,
      otherMediaCount,
      kind: imageCount > 0 ? "image" : (otherMediaCount > 0 ? "media" : "")
    };
  }

  function getMediaIdentity(container) {
    const info = getFoldableMediaInfo(container);
    if (!info.hasMedia) return "";
    const altText = Array.from(container.querySelectorAll("img"))
      .filter((img) => !img.closest(".acs-bar, [data-acs-ui='true']"))
      .map((img) => (img.getAttribute("alt") || "").replace(/\s+/g, " ").trim().slice(0, 72))
      .filter(Boolean)
      .join("|");
    return `${info.kind}:${info.imageCount}:${info.otherMediaCount}:${altText}`;
  }

  function computeMessageKey(container, rawText) {
    if (activeAdapter && typeof activeAdapter.getNativeId === "function") {
      const nativeId = activeAdapter.getNativeId(container);
      if (nativeId) {
        return `id:${nativeId}`;
      }
    }

    const normalizedText = rawText.replace(/\s+/g, " ").trim().slice(0, 140);
    const mediaIdentity = getMediaIdentity(container);
    const normalized = [normalizedText, mediaIdentity].filter(Boolean).join(" | ");
    if (!normalized) return null;

    const all = getManagedContainers();
    const idx = all.indexOf(container);
    const pos = idx >= 0 ? idx : all.length;
    return `fp:${pos}:${hashStringFNV1a(normalized)}`;
  }

  function buildPreview(rawText, container) {
    const clean = rawText.replace(/\s+/g, " ").trim();
    if (!clean) {
      const media = getFoldableMediaInfo(container);
      if (media.imageCount === 1) return "Image response";
      if (media.imageCount > 1) return `${media.imageCount} images`;
      if (media.hasMedia) return "Media response";
      return "AI Response";
    }
    const maxLen = Number(settings.previewLength) || 88;
    if (clean.length <= maxLen) return clean;
    return clean.slice(0, maxLen).trimEnd() + "…";
  }

  function estimateLineCount(container, rawText) {
    const explicitLines = rawText
      .split(/\n/)
      .reduce((acc, line) => acc + Math.max(1, Math.ceil(line.trim().length / 82)), 0);

    let visualLines = 0;
    if (!container.classList.contains("acs-collapsed")) {
      const rect = container.getBoundingClientRect();
      if (rect.height > 40) {
        visualLines = Math.max(1, Math.round((rect.height - 32) / 23));
      }
    }

    return Math.max(1, explicitLines, visualLines);
  }

  function refreshBarMetadata(container) {
    const bar = container.querySelector(":scope > .acs-bar");
    if (!bar) return;

    const rawText = extractMessageText(container);
    const mediaInfo = getFoldableMediaInfo(container);
    const previewText = buildPreview(rawText, container);
    const lines = estimateLineCount(container, rawText);

    // Keep message key updated once initial streamed text settles (if no native ID)
    const existingKey = container.getAttribute("data-acs-key") || "";
    if (!existingKey || (!existingKey.startsWith("id:") && rawText.length >= 24 && !container.getAttribute("data-acs-key-locked"))) {
      const computed = computeMessageKey(container, rawText);
      if (computed) {
        container.setAttribute("data-acs-key", computed);
        if (computed.startsWith("id:") || rawText.length >= 120) {
          container.setAttribute("data-acs-key-locked", "true");
        }
      }
    }

    const previewEl = bar.querySelector(".acs-preview");
    const badgeEl = bar.querySelector(".acs-line-badge");
    if (previewEl) {
      // Avoid replacing identical text nodes: the page observer watches the
      // conversation subtree, and unnecessary writes otherwise cause repeat scans.
      if (previewEl.textContent !== previewText) {
        previewEl.textContent = previewText;
      }
      if (previewEl.title !== previewText) {
        previewEl.title = previewText;
      }
    }
    if (badgeEl) {
      const mediaOnly = !rawText.trim() && mediaInfo.hasMedia;
      const badgeText = mediaOnly
        ? (mediaInfo.imageCount > 0
          ? `${mediaInfo.imageCount} ${mediaInfo.imageCount === 1 ? "image" : "images"}`
          : "Media")
        : `${lines} ${lines === 1 ? "line" : "lines"}`;
      if (badgeEl.textContent !== badgeText) {
        badgeEl.textContent = badgeText;
      }
    }
  }

  // ---------------------------------------------------------
  // Trusted-Types-Safe DOM Builders (ZERO innerHTML!)
  // ---------------------------------------------------------
  function createEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function buildFoldBarElement() {
    const bar = createEl("div", "acs-bar");
    bar.setAttribute("data-acs-ui", "true");

    const toggleBtn = createEl("button", "acs-toggle-btn");
    toggleBtn.type = "button";
    toggleBtn.setAttribute("aria-expanded", "true");
    toggleBtn.title = "Shrink to single line (Alt+S)";

    const chevron = createEl("span", "acs-chevron", "⌄");
    chevron.setAttribute("aria-hidden", "true");

    const label = createEl("span", "acs-btn-label", "Shrink");
    toggleBtn.appendChild(chevron);
    toggleBtn.appendChild(label);

    const preview = createEl("span", "acs-preview", "");
    const badge = createEl("span", "acs-line-badge", "");

    bar.appendChild(toggleBtn);
    bar.appendChild(preview);
    bar.appendChild(badge);

    return { bar, toggleBtn };
  }

  // ---------------------------------------------------------
  // Collapse / Expand Logic
  // ---------------------------------------------------------
  function setMessageCollapsed(container, shouldCollapse, options = { persist: true }) {
    const bar = container.querySelector(":scope > .acs-bar");
    if (!bar) return;

    if (shouldCollapse) {
      refreshBarMetadata(container);
    }

    container.classList.toggle("acs-collapsed", shouldCollapse);
    bar.classList.toggle("acs-bar-collapsed", shouldCollapse);

    const btn = bar.querySelector(".acs-toggle-btn");
    if (btn) {
      btn.setAttribute("aria-expanded", String(!shouldCollapse));
      btn.title = shouldCollapse ? "Expand AI response (Alt+S)" : "Shrink to single line (Alt+S)";
    }

    refreshBarMetadata(container);

    if (options && options.persist !== false) {
      const msgKey = container.getAttribute("data-acs-key");
      recordFoldInStorage(msgKey, shouldCollapse);
    }

    updateFloatingBarStats();
  }

  function toggleMessage(container) {
    const isCollapsed = container.classList.contains("acs-collapsed");
    setMessageCollapsed(container, !isCollapsed, { persist: true });
  }

  function getManagedContainers() {
    return Array.from(document.querySelectorAll(".acs-container[data-acs-ready='true']")).filter(
      (el) => document.body.contains(el)
    );
  }

  function collapseAll(persist = true) {
    getManagedContainers().forEach((c) => setMessageCollapsed(c, true, { persist }));
  }

  function expandAll(persist = true) {
    getManagedContainers().forEach((c) => setMessageCollapsed(c, false, { persist }));
  }

  function getStats() {
    const containers = getManagedContainers();
    const collapsed = containers.filter((c) => c.classList.contains("acs-collapsed")).length;
    const savedCount = getCollapsedSetForCurrentChat().size;
    return {
      total: containers.length,
      collapsed,
      savedCount,
      chatKey: currentChatKey,
      adapter: activeAdapter ? activeAdapter.name : "Unsupported page",
      host: currentHost
    };
  }

  // ---------------------------------------------------------
  // DOM Injection for Each AI Message (React-Reconcile Resilient)
  // ---------------------------------------------------------
  function attachShrinker(container) {
    if (!container) return;

    // If already attached AND .acs-bar is still present (wasn't wiped by React), skip
    if (
      container.getAttribute("data-acs-ready") === "true" &&
      container.querySelector(":scope > .acs-bar")
    ) {
      return;
    }

    // Avoid nesting inside another already-managed AI message
    if (container.parentElement && container.parentElement.closest("[data-acs-ready='true']")) {
      return;
    }

    const rawText = extractMessageText(container);
    const mediaInfo = getFoldableMediaInfo(container);
    if (rawText.length < 2 && !mediaInfo.hasMedia) return;

    const wasAlreadyManaged = container.getAttribute("data-acs-ready") === "true";

    if (!wasAlreadyManaged) {
      messageCounter += 1;
      container.setAttribute("data-acs-ready", "true");
      container.setAttribute("data-acs-id", `acs-${messageCounter}`);
      container.classList.add("acs-container");

      container.addEventListener("mouseenter", () => {
        hoveredContainer = container;
      });
    }

    const { bar, toggleBtn } = buildFoldBarElement();

    toggleBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleMessage(container);
    });

    bar.addEventListener("click", (e) => {
      if (container.classList.contains("acs-collapsed")) {
        e.preventDefault();
        e.stopPropagation();
        setMessageCollapsed(container, false, { persist: true });
      }
    });

    container.prepend(bar);
    refreshBarMetadata(container);

    // Idea A: Restore saved collapsed state on mount (works for chat switches + lazy scroll!)
    const msgKey = container.getAttribute("data-acs-key");
    const savedSet = getCollapsedSetForCurrentChat();

    if (settings.rememberFolds && msgKey && savedSet.has(msgKey)) {
      setMessageCollapsed(container, true, { persist: false });
    } else if (container.classList.contains("acs-collapsed")) {
      // Bar was re-injected after React re-render while message was already collapsed
      bar.classList.add("acs-bar-collapsed");
      toggleBtn.setAttribute("aria-expanded", "false");
    } else if (settings.autoFoldOld && !wasAlreadyManaged) {
      const all = getManagedContainers();
      if (all.length > 1) {
        all.slice(0, -1).forEach((older) => setMessageCollapsed(older, true, { persist: true }));
      }
    }

    // Re-check metadata & saved key once streaming settles
    setTimeout(() => {
      if (!document.body.contains(container)) return;
      refreshBarMetadata(container);
      const settledKey = container.getAttribute("data-acs-key");
      const currentSaved = getCollapsedSetForCurrentChat();
      if (
        settings.rememberFolds &&
        settledKey &&
        currentSaved.has(settledKey) &&
        !container.classList.contains("acs-collapsed")
      ) {
        setMessageCollapsed(container, true, { persist: false });
      }
    }, 1000);
  }

  function findPlatformMessages() {
    if (!activeAdapter) return [];
    if (typeof activeAdapter.findMessages === "function") {
      return activeAdapter.findMessages(document);
    }
    return Array.from(document.querySelectorAll(activeAdapter.messageSelector));
  }

  function restoreSavedFoldsForCurrentChat() {
    if (!settings.rememberFolds) return;
    const savedSet = getCollapsedSetForCurrentChat();
    getManagedContainers().forEach((container) => {
      const key = container.getAttribute("data-acs-key");
      if (!key) return;
      const shouldCollapse = savedSet.has(key);
      const isCollapsed = container.classList.contains("acs-collapsed");
      if (shouldCollapse !== isCollapsed) {
        setMessageCollapsed(container, shouldCollapse, { persist: false });
      }
    });
  }

  function scanMessages() {
    if (!activeAdapter || !isSiteEnabled()) return;

    detectAndApplyTheme();

    const nodes = findPlatformMessages();
    nodes.forEach((node) => attachShrinker(node));

    // Keep line badges fresh for expanded messages (handles live streaming).
    // Then re-apply the saved set: some hosts populate stable message IDs only
    // after the initial DOM insertion / hydration pass.
    getManagedContainers().forEach((c) => {
      if (!c.classList.contains("acs-collapsed")) {
        refreshBarMetadata(c);
      }
    });
    restoreSavedFoldsForCurrentChat();

    updateFloatingBarStats();
  }

  function scheduleScan() {
    if (scanTimeout) clearTimeout(scanTimeout);
    scanTimeout = setTimeout(() => {
      handleRouteChangeIfNeeded().then(() => scanMessages());
    }, 220);
  }

  // ---------------------------------------------------------
  // Floating Quick-Action Bar (Trusted-Types-Safe DOM)
  // ---------------------------------------------------------
  function ensureFloatingBar() {
    if (floatingBarEl && document.body.contains(floatingBarEl)) return;

    floatingBarEl = createEl("div", "acs-floating-bar acs-hidden");
    floatingBarEl.setAttribute("data-acs-ui", "true");

    const countSpan = createEl("span", "acs-float-count", "0 / 0 shrunk");
    countSpan.id = "acs-float-count";

    const collapseBtn = createEl("button", "acs-float-btn", "▼ Fold All");
    collapseBtn.type = "button";
    collapseBtn.title = "Collapse all AI responses (Alt+C)";
    collapseBtn.addEventListener("click", () => collapseAll(true));

    const expandBtn = createEl("button", "acs-float-btn", "▲ Expand All");
    expandBtn.type = "button";
    expandBtn.title = "Expand all AI responses (Alt+E)";
    expandBtn.addEventListener("click", () => expandAll(true));

    const closeBtn = createEl("button", "acs-float-close", "×");
    closeBtn.type = "button";
    closeBtn.title = "Hide toolbar for this session";
    closeBtn.addEventListener("click", () => {
      floatingBarDismissed = true;
      floatingBarEl.classList.add("acs-hidden");
    });

    floatingBarEl.appendChild(countSpan);
    floatingBarEl.appendChild(collapseBtn);
    floatingBarEl.appendChild(expandBtn);
    floatingBarEl.appendChild(closeBtn);

    document.body.appendChild(floatingBarEl);
  }

  function updateFloatingBarStats() {
    ensureFloatingBar();
    const { total, collapsed } = getStats();
    const shouldShow =
      isSiteEnabled() && settings.showFloatingBar && !floatingBarDismissed && total > 0;

    floatingBarEl.classList.toggle("acs-hidden", !shouldShow);

    const countEl = floatingBarEl.querySelector("#acs-float-count");
    if (countEl) {
      const countText = `${collapsed} / ${total} shrunk`;
      if (countEl.textContent !== countText) {
        countEl.textContent = countText;
      }
    }
  }

  // ---------------------------------------------------------
  // Cleanup / Disable Live
  // ---------------------------------------------------------
  function teardownUI() {
    getManagedContainers().forEach((c) => {
      c.classList.remove("acs-collapsed", "acs-container");
      c.removeAttribute("data-acs-ready");
      c.removeAttribute("data-acs-id");
      c.removeAttribute("data-acs-key");
      c.removeAttribute("data-acs-key-locked");
      const bar = c.querySelector(":scope > .acs-bar");
      if (bar) bar.remove();
    });
    if (floatingBarEl) floatingBarEl.classList.add("acs-hidden");
  }

  // ---------------------------------------------------------
  // Keyboard Shortcuts (Alt+S, Alt+C, Alt+E)
  // ---------------------------------------------------------
  function isTypingInInput(target) {
    if (!target) return false;
    const tag = target.tagName ? target.tagName.toLowerCase() : "";
    return tag === "input" || tag === "textarea" || target.isContentEditable;
  }

  document.addEventListener("keydown", (e) => {
    if (!isSiteEnabled() || !e.altKey || e.ctrlKey || e.metaKey) return;
    if (isTypingInInput(e.target)) return;

    const key = e.key.toLowerCase();
    if (key === "s") {
      e.preventDefault();
      const target =
        (hoveredContainer && document.body.contains(hoveredContainer) && hoveredContainer) ||
        getManagedContainers().slice(-1)[0];
      if (target) toggleMessage(target);
    } else if (key === "c") {
      e.preventDefault();
      collapseAll(true);
    } else if (key === "e") {
      e.preventDefault();
      expandAll(true);
    }
  });

  // Persist the most recent user action before refresh, tab close, or navigation.
  window.addEventListener("pagehide", flushFoldStateMap, { capture: true });
  window.addEventListener("beforeunload", flushFoldStateMap, { capture: true });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushFoldStateMap();
  });

  // ---------------------------------------------------------
  // Popup Message Bridge
  // ---------------------------------------------------------
  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || !message.type) return;

      if (message.type === "GET_STATS") {
        scanMessages();
        sendResponse(getStats());
      } else if (message.type === "COLLAPSE_ALL") {
        collapseAll(true);
        sendResponse(getStats());
      } else if (message.type === "EXPAND_ALL") {
        expandAll(true);
        sendResponse(getStats());
      } else if (message.type === "RESET_CHAT_FOLDS") {
        resetCurrentChatFolds();
        sendResponse(getStats());
      } else if (message.type === "SETTINGS_UPDATED") {
        loadSettings().then(() => {
          floatingBarDismissed = false;
          if (!isSiteEnabled()) {
            teardownUI();
          } else {
            scanMessages();
            getManagedContainers().forEach((c) => refreshBarMetadata(c));
            updateFloatingBarStats();
          }
          sendResponse(getStats());
        });
        return true;
      }
    });
  }

  // Helper API for local sandbox & debugging
  window.AIChatShrinkerAPI = {
    collapseAll,
    expandAll,
    resetCurrentChatFolds,
    scanMessages,
    handleRouteChangeIfNeeded,
    getStats,
    detectAndApplyTheme,
    flushFoldStateMap,
    getFoldableMediaInfo,
    getFoldStateMap: () => foldStateMap
  };

  // ---------------------------------------------------------
  // Boot
  // ---------------------------------------------------------
  async function init() {
    activeAdapter = window.AIShrinkerAdapters
      ? window.AIShrinkerAdapters.getActiveAdapter()
      : null;
    if (!activeAdapter) return;

    await Promise.all([loadSettings(), loadFoldStateMap()]);
    registerFoldStorageSync();
    currentChatKey = resolveCurrentChatKey();
    currentHref = window.location.href;
    detectAndApplyTheme();

    if (isSiteEnabled()) {
      scanMessages();
    }

    const observer = new MutationObserver(() => {
      scheduleScan();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });

    // Re-check theme on dark/light switch inside host app
    const themeObserver = new MutationObserver(() => detectAndApplyTheme());
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme"]
    });

    // SPA navigation watchers (popstate + hashchange + lightweight URL poll for React Router pushState)
    window.addEventListener("popstate", () => handleRouteChangeIfNeeded());
    window.addEventListener("hashchange", () => handleRouteChangeIfNeeded());
    setInterval(() => {
      if (window.location.href !== currentHref) {
        handleRouteChangeIfNeeded();
      } else if (isSiteEnabled()) {
        // Safety heartbeat: catches late-hydrated turns or React bar removals
        const found = findPlatformMessages();
        const needsAttach = found.some(
          (n) =>
            n.getAttribute("data-acs-ready") !== "true" ||
            !n.querySelector(":scope > .acs-bar")
        );
        if (needsAttach) scanMessages();
      }
    }, 650);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
