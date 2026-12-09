const DEFAULT_SETTINGS = {
  enabled: true,
  rememberFolds: true,
  autoFoldOld: false,
  showFloatingBar: true,
  previewLength: 88,
  disabledHosts: []
};

let activeTabId = null;
let activeHost = "";
let currentSettings = { ...DEFAULT_SETTINGS };

const elSiteStatus = document.getElementById("site-status");
const elStatsPill = document.getElementById("stats-pill");
const elHostLabel = document.getElementById("current-host-label");
const elBtnCollapse = document.getElementById("btn-collapse-all");
const elBtnExpand = document.getElementById("btn-expand-all");
const elBtnResetChat = document.getElementById("btn-reset-chat");
const elToggleSite = document.getElementById("toggle-site");
const elToggleRemember = document.getElementById("toggle-remember");
const elToggleAutofold = document.getElementById("toggle-autofold");
const elToggleFloatbar = document.getElementById("toggle-floatbar");
const elRangePreview = document.getElementById("range-preview");
const elPreviewValue = document.getElementById("preview-len-value");

function sendToActiveTab(message) {
  return new Promise((resolve) => {
    if (!activeTabId) return resolve(null);
    chrome.tabs.sendMessage(activeTabId, message, (response) => {
      if (chrome.runtime.lastError) {
        resolve(null);
      } else {
        resolve(response || null);
      }
    });
  });
}

function renderStats(stats) {
  if (!stats) {
    elSiteStatus.textContent = "Refresh AI tab or open supported chat";
    elStatsPill.textContent = "Inactive";
    elBtnCollapse.disabled = true;
    elBtnExpand.disabled = true;
    elBtnResetChat.disabled = true;
    return;
  }

  elSiteStatus.textContent = stats.total > 0
    ? `Active on ${stats.adapter}`
    : `Loaded on ${stats.adapter}; no replies detected`;
  elStatsPill.textContent = `${stats.collapsed} / ${stats.total} shrunk`;
  elBtnCollapse.disabled = stats.total === 0;
  elBtnExpand.disabled = stats.total === 0;
  elBtnResetChat.disabled = !stats.savedCount && stats.collapsed === 0;
}

function saveAndNotify() {
  chrome.storage.sync.set(currentSettings, async () => {
    const stats = await sendToActiveTab({ type: "SETTINGS_UPDATED" });
    if (stats) renderStats(stats);
  });
}

async function initPopup() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];

  if (tab) {
    activeTabId = tab.id;
    try {
      const url = new URL(tab.url || "");
      activeHost = (url.hostname || "local-sandbox").toLowerCase();
    } catch (_) {
      activeHost = "local-sandbox";
    }
    elHostLabel.textContent = activeHost;
  }

  chrome.storage.sync.get(DEFAULT_SETTINGS, async (stored) => {
    currentSettings = { ...DEFAULT_SETTINGS, ...stored };

    const isDisabledHere =
      Array.isArray(currentSettings.disabledHosts) &&
      currentSettings.disabledHosts.includes(activeHost);

    elToggleSite.checked = currentSettings.enabled && !isDisabledHere;
    elToggleRemember.checked = currentSettings.rememberFolds !== false;
    elToggleAutofold.checked = Boolean(currentSettings.autoFoldOld);
    elToggleFloatbar.checked = Boolean(currentSettings.showFloatingBar);
    elRangePreview.value = currentSettings.previewLength;
    elPreviewValue.textContent = `${currentSettings.previewLength} chars`;

    const stats = await sendToActiveTab({ type: "GET_STATS" });
    renderStats(stats);
  });
}

elBtnCollapse.addEventListener("click", async () => {
  const stats = await sendToActiveTab({ type: "COLLAPSE_ALL" });
  if (stats) renderStats(stats);
});

elBtnExpand.addEventListener("click", async () => {
  const stats = await sendToActiveTab({ type: "EXPAND_ALL" });
  if (stats) renderStats(stats);
});

elBtnResetChat.addEventListener("click", async () => {
  const stats = await sendToActiveTab({ type: "RESET_CHAT_FOLDS" });
  if (stats) renderStats(stats);
});

elToggleSite.addEventListener("change", () => {
  const set = new Set(currentSettings.disabledHosts || []);
  if (elToggleSite.checked) {
    currentSettings.enabled = true;
    set.delete(activeHost);
  } else if (activeHost) {
    set.add(activeHost);
  }
  currentSettings.disabledHosts = Array.from(set);
  saveAndNotify();
});

elToggleRemember.addEventListener("change", () => {
  currentSettings.rememberFolds = elToggleRemember.checked;
  saveAndNotify();
});

elToggleAutofold.addEventListener("change", () => {
  currentSettings.autoFoldOld = elToggleAutofold.checked;
  saveAndNotify();
});

elToggleFloatbar.addEventListener("change", () => {
  currentSettings.showFloatingBar = elToggleFloatbar.checked;
  saveAndNotify();
});

elRangePreview.addEventListener("input", () => {
  elPreviewValue.textContent = `${elRangePreview.value} chars`;
});

elRangePreview.addEventListener("change", () => {
  currentSettings.previewLength = Number(elRangePreview.value);
  saveAndNotify();
});

initPopup();
