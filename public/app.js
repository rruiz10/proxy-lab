import EpoxyTransport from "/epoxy/index.mjs";

const { Controller } = window.$scramjetController;

const SEARCH_URL = "https://duckduckgo.com/?q=%s";
const WISP_URL = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/wisp/`;
const STORAGE_KEY = "proxylab:tabs";
const QUICK_LINKS = [
  { name: "Wikipedia", url: "https://en.wikipedia.org" },
  { name: "DuckDuckGo", url: "https://duckduckgo.com" },
  { name: "GitHub", url: "https://github.com" },
  { name: "Hacker News", url: "https://news.ycombinator.com" },
  { name: "MDN", url: "https://developer.mozilla.org" },
];

const $ = (id) => document.getElementById(id);
const ui = {
  tabs: $("tabs"),
  viewport: $("viewport"),
  start: $("start"),
  startForm: $("start-form"),
  startInput: $("start-input"),
  startStatus: $("start-status"),
  omniForm: $("omnibox-form"),
  omnibox: $("omnibox"),
  dot: $("status-dot"),
  progress: $("progress"),
  quickLinks: $("quick-links"),
  tabTemplate: $("tab-template"),
};

let controller = null;
let controllerReady = null;
const tabs = [];
let activeTab = null;

// ---------- proxy boot ----------

async function bootProxy() {
  if (!("serviceWorker" in navigator)) {
    throw new Error("Service workers are unavailable (use https or localhost, and not a private window).");
  }
  await navigator.serviceWorker.register("/sw.js");
  const { active } = await navigator.serviceWorker.ready;

  const transport = new EpoxyTransport({ wisp: WISP_URL });
  await transport.init();

  controller = new Controller({ serviceworker: active, transport });
  await controller.wait();
}

function setStatus(state, message) {
  ui.dot.className = "status-dot " + (state === "ok" ? "ok" : state === "bad" ? "bad" : "");
  ui.dot.title = message;
  ui.startStatus.textContent = message;
  ui.startStatus.className = "start-status" + (state === "bad" ? " bad" : "");
}

// ---------- URL helpers ----------

function toUrl(input) {
  const text = input.trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) return text;
  if (!/\s/.test(text) && /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(text)) return "https://" + text;
  return SEARCH_URL.replace("%s", encodeURIComponent(text));
}

// The proxied URL lives in the iframe's path: <frame prefix><encodeURIComponent(real url)>
function realUrl(tab) {
  try {
    const loc = tab.iframe.contentWindow.location;
    if (!loc.pathname.startsWith(tab.frame.prefix)) return tab.url;
    const decoded = decodeURIComponent(loc.pathname.slice(tab.frame.prefix.length));
    return decoded + (decoded.includes("#") ? "" : loc.hash);
  } catch {
    return tab.url;
  }
}

function proxiedUrl(tab, url) {
  return tab.frame.prefix + encodeURIComponent(url);
}

// ---------- tabs ----------

function createTab(url, { activate = true } = {}) {
  const el = ui.tabTemplate.content.firstElementChild.cloneNode(true);
  const tab = {
    el,
    titleEl: el.querySelector(".tab-title"),
    iconEl: el.querySelector(".tab-icon"),
    iframe: null,
    frame: null,
    url: "",
    title: "New Tab",
    loading: false,
  };
  el.addEventListener("click", () => selectTab(tab));
  el.addEventListener("auxclick", (e) => e.button === 1 && closeTab(tab));
  el.querySelector(".tab-close").addEventListener("click", (e) => {
    e.stopPropagation();
    closeTab(tab);
  });
  ui.tabs.appendChild(el);
  tabs.push(tab);
  if (activate) selectTab(tab);
  if (url) navigate(tab, url);
  saveTabs();
  return tab;
}

function selectTab(tab) {
  activeTab = tab;
  for (const t of tabs) {
    t.el.classList.toggle("active", t === tab);
    t.el.setAttribute("aria-selected", t === tab);
    t.iframe?.classList.toggle("active", t === tab && !!t.url);
  }
  ui.start.hidden = !!tab.url;
  ui.omnibox.value = tab.url;
  setProgress(tab.loading);
  if (!tab.url) ui.startInput.focus();
  saveTabs();
}

function closeTab(tab) {
  const i = tabs.indexOf(tab);
  if (i === -1) return;
  tabs.splice(i, 1);
  tab.el.remove();
  tab.iframe?.remove();
  if (!tabs.length) createTab();
  else if (tab === activeTab) selectTab(tabs[Math.min(i, tabs.length - 1)]);
  saveTabs();
}

async function navigate(tab, input) {
  const url = toUrl(input);
  if (!url) return;
  tab.url = url;
  tab.title = url;
  renderTab(tab);
  if (tab === activeTab) {
    ui.omnibox.value = url;
    ui.start.hidden = true;
  }
  startLoading(tab);

  await controllerReady;
  if (!tab.frame) {
    tab.iframe = document.createElement("iframe");
    tab.iframe.setAttribute("allow", "fullscreen; clipboard-read; clipboard-write; autoplay");
    tab.iframe.addEventListener("load", () => onFrameLoad(tab));
    ui.viewport.appendChild(tab.iframe);
    tab.frame = controller.createFrame(tab.iframe);
  }
  tab.iframe.classList.toggle("active", tab === activeTab);
  tab.frame.go(url);
}

function goHome(tab) {
  tab.url = "";
  tab.title = "New Tab";
  tab.loading = false;
  tab.iframe?.remove();
  tab.iframe = tab.frame = null;
  renderTab(tab);
  if (tab === activeTab) selectTab(tab);
  saveTabs();
}

function onFrameLoad(tab) {
  stopLoading(tab);
  syncTab(tab);
  try {
    // Start the progress bar when the page inside starts unloading (link clicks, form posts).
    tab.iframe.contentWindow.addEventListener("pagehide", () => startLoading(tab));
  } catch {}
}

// Picks up title/URL/favicon changes, including in-page (history.pushState) navigation.
function syncTab(tab) {
  if (!tab.iframe) return;
  let doc;
  try {
    doc = tab.iframe.contentDocument;
  } catch {
    return;
  }
  const url = realUrl(tab);
  const title = doc?.title?.trim() || url;
  const iconLink = doc?.querySelector('link[rel~="icon"]');
  // Scramjet keeps the original attribute; data: icons must be used as-is, not via the proxy.
  const originalIcon = iconLink?.getAttribute("scramjet-attr-href") || "";
  let icon = originalIcon.startsWith("data:") ? originalIcon : iconLink?.href || "";
  if (!icon && url) {
    try {
      icon = proxiedUrl(tab, new URL("/favicon.ico", url).href);
    } catch {}
  }
  const changed = url !== tab.url || title !== tab.title || icon !== tab.icon;
  if (!changed) return;
  const urlChanged = url !== tab.url;
  Object.assign(tab, { url, title, icon });
  renderTab(tab);
  if (tab === activeTab && document.activeElement !== ui.omnibox) ui.omnibox.value = url;
  if (urlChanged) saveTabs();
}

function renderTab(tab) {
  tab.titleEl.textContent = tab.title || "New Tab";
  tab.el.title = tab.title || "New Tab";
  if (tab.icon && tab.iconEl.getAttribute("src") !== tab.icon) {
    tab.iconEl.onerror = () => tab.iconEl.removeAttribute("src");
    tab.iconEl.src = tab.icon;
  } else if (!tab.icon) {
    tab.iconEl.removeAttribute("src");
  }
}

// ---------- loading bar ----------

function startLoading(tab) {
  tab.loading = true;
  if (tab === activeTab) setProgress(true);
}

function stopLoading(tab) {
  tab.loading = false;
  if (tab === activeTab) setProgress(false);
}

function setProgress(loading) {
  const p = ui.progress;
  if (loading) {
    p.className = "progress";
    void p.offsetWidth; // restart the transition
    p.className = "progress loading";
  } else if (p.classList.contains("loading")) {
    p.className = "progress done";
  }
}

// ---------- persistence ----------

function saveTabs() {
  const state = { urls: tabs.map((t) => t.url), active: tabs.indexOf(activeTab) };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {}
}

function restoreTabs() {
  let state;
  try {
    state = JSON.parse(localStorage.getItem(STORAGE_KEY));
  } catch {}
  const urls = Array.isArray(state?.urls) ? state.urls.filter((u) => typeof u === "string") : [];
  if (!urls.length) return createTab();
  urls.forEach((u) => createTab(u || undefined, { activate: false }));
  selectTab(tabs[Math.max(0, Math.min(state.active ?? 0, tabs.length - 1))]);
}

// ---------- wiring ----------

function wireUi() {
  ui.omniForm.addEventListener("submit", (e) => {
    e.preventDefault();
    navigate(activeTab, ui.omnibox.value);
    ui.omnibox.blur();
  });
  ui.omnibox.addEventListener("focus", () => ui.omnibox.select());
  ui.startForm.addEventListener("submit", (e) => {
    e.preventDefault();
    navigate(activeTab, ui.startInput.value);
    ui.startInput.value = "";
  });

  $("new-tab").addEventListener("click", () => createTab());
  $("back").addEventListener("click", () => activeTab.iframe?.contentWindow.history.back());
  $("forward").addEventListener("click", () => activeTab.iframe?.contentWindow.history.forward());
  $("reload").addEventListener("click", () => {
    if (!activeTab.iframe) return;
    startLoading(activeTab);
    activeTab.iframe.contentWindow.location.reload();
  });
  $("home").addEventListener("click", () => goHome(activeTab));

  document.addEventListener("keydown", (e) => {
    if (!e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === "t") createTab();
    else if (key === "w") closeTab(activeTab);
    else if (key === "l") ui.omnibox.focus();
    else return;
    e.preventDefault();
  });

  for (const link of QUICK_LINKS) {
    const btn = document.createElement("button");
    btn.className = "quick-link";
    btn.innerHTML = `<span class="ql-icon"></span><span class="ql-name"></span>`;
    btn.querySelector(".ql-icon").textContent = link.name[0];
    btn.querySelector(".ql-name").textContent = link.name;
    btn.addEventListener("click", () => navigate(activeTab, link.url));
    ui.quickLinks.appendChild(btn);
  }

  setInterval(() => tabs.forEach(syncTab), 500);
}

wireUi();
controllerReady = bootProxy().then(
  () => setStatus("ok", "Connected to proxy"),
  (err) => {
    console.error(err);
    setStatus("bad", "Proxy failed to start: " + (err?.message || err));
    throw err;
  }
);
restoreTabs();
