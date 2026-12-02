// plugins.js — WASM 插件库 UI：安装、启停、重载、卸载、主题注入、声明式设置、日志
import { listen } from "@tauri-apps/api/event";

let invokeRef = null;
let tipRef = null;
let initialized = false;
let pluginsCache = [];
const pluginForms = new Map(); // id -> { formId: schema }
let settingsSession = null; // { id, schema, values, timer }
let logTarget = null; // null = 全部插件

export function hasPendingPluginChanges() {
  return false;
}

export function showPluginRestartPrompt() {
  // WASM 插件全部即时生效，不再需要重启提示
}

export function initPluginUI({ invoke, tip }) {
  if (initialized) return;
  initialized = true;
  invokeRef = invoke;
  tipRef = tip || (() => {});
  loadPluginDir();
  bindControls();
  listen("plugin:ui-changed", (event) => {
    const id = event?.payload?.id;
    if (!id) return;
    applyPluginUi(id).catch(() => {});
    if (currentSettingsId() === id) {
      refreshSettingsFromPlugin(id).catch(() => {});
    }
  });
  listen("plugin:changed", () => {
    refreshPluginList().catch(() => {});
  });
}

function $(id) {
  return document.getElementById(id);
}

function tip(msg, type) {
  try {
    tipRef(msg, type);
  } catch {
    /* 忽略提示失败 */
  }
}

function tauriInvoke(cmd, args) {
  return invokeRef(cmd, args || {});
}

function loadPluginDir() {
  tauriInvoke("plugin_dir")
    .then((dir) => {
      const el = $("plugin-dir-path");
      if (el) el.textContent = dir || "";
    })
    .catch(() => {});
}

function bindControls() {
  $("plugin-open-dir-btn")?.addEventListener("click", () => {
    tauriInvoke("plugin_open_dir").catch((e) => tip(String(e), "error"));
  });
  $("plugin-log-btn")?.addEventListener("click", () => openLog(null));
  $("plugin-import-btn")?.addEventListener("click", installLocal);
  $("plugin-download-btn")?.addEventListener("click", installFromUrl);
  $("plugin-url-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") installFromUrl();
  });

  $("plugin-log-refresh")?.addEventListener("click", () => loadLogs());
  $("plugin-log-clear")?.addEventListener("click", async () => {
    const view = $("plugin-log-view");
    try {
      await tauriInvoke("plugin_clear_logs", { id: logTarget || null });
      if (view) view.textContent = "暂无插件日志";
    } catch (e) {
      tip(`清空日志失败：${e}`, "error");
    }
  });
  $("plugin-log-close")?.addEventListener("click", () => {
    $("modal-plugin-log")?.classList.remove("open");
  });
  $("modal-plugin-log")?.addEventListener("click", (e) => {
    if (e.target === $("modal-plugin-log")) $("modal-plugin-log").classList.remove("open");
  });

  $("plugin-settings-close")?.addEventListener("click", closeSettings);
  $("modal-plugin-settings")?.addEventListener("click", (e) => {
    if (e.target === $("modal-plugin-settings")) closeSettings();
  });
}

// ================= 列表 =================

export async function refreshPluginList() {
  if (!invokeRef) return [];
  try {
    pluginsCache = await tauriInvoke("plugin_scan");
  } catch (e) {
    pluginsCache = [];
    tip(`插件列表读取失败：${e}`, "error");
  }
  renderList();
  for (const plugin of pluginsCache) {
    if (plugin.running) applyPluginUi(plugin.id).catch(() => {});
  }
  return pluginsCache;
}

export async function startPlugins() {
  loadPluginDir();
  await refreshPluginList();
}

function renderList() {
  const box = $("plugin-list");
  const empty = $("plugin-empty");
  if (!box) return;
  box.innerHTML = "";
  if (empty) empty.hidden = pluginsCache.length > 0;

  for (const plugin of pluginsCache) {
    box.appendChild(renderItem(plugin));
  }
}

function renderItem(plugin) {
  const item = document.createElement("div");
  item.className = "plugin-item";

  const main = document.createElement("div");
  main.className = "plugin-item-main";

  const title = document.createElement("div");
  title.className = "plugin-item-title";
  const name = document.createElement("strong");
  name.textContent = plugin.name || plugin.id;
  title.appendChild(name);
  if (plugin.version) {
    const version = document.createElement("span");
    version.className = "plugin-version";
    version.textContent = `v${plugin.version}`;
    title.appendChild(version);
  }
  for (const tag of permissionTags(plugin.permissions)) {
    const el = document.createElement("span");
    el.className = "plugin-perm";
    el.textContent = tag;
    title.appendChild(el);
  }
  main.appendChild(title);

  if (plugin.description) {
    const desc = document.createElement("div");
    desc.className = "plugin-item-desc";
    desc.textContent = plugin.description;
    main.appendChild(desc);
  }

  const meta = document.createElement("div");
  meta.className = "plugin-item-meta";
  const status = document.createElement("span");
  const state = pluginState(plugin);
  status.className = `plugin-status ${state.cls}`;
  status.textContent = state.text;
  if (plugin.error) status.title = plugin.error;
  meta.appendChild(status);
  const author = (plugin.authors || []).join(", ");
  const idText = document.createElement("span");
  idText.textContent = author ? `${author} · ${plugin.id}` : plugin.id;
  meta.appendChild(idText);
  main.appendChild(meta);

  if (plugin.error) {
    const error = document.createElement("div");
    error.className = "plugin-item-error";
    error.textContent = plugin.error;
    main.appendChild(error);
  }
  item.appendChild(main);

  const actions = document.createElement("div");
  actions.className = "plugin-item-actions";
  if (plugin.has_ui) {
    actions.appendChild(actionButton("设置", "settings", plugin.id));
  }
  if (plugin.version) {
    actions.appendChild(
      actionButton(plugin.enabled ? "禁用" : "启用", "toggle", plugin.id, {
        enabled: plugin.enabled,
      }),
    );
    if (plugin.enabled) actions.appendChild(actionButton("重载", "reload", plugin.id));
  }
  actions.appendChild(actionButton("日志", "log", plugin.id));
  actions.appendChild(actionButton("卸载", "remove", plugin.id, { danger: true }));
  item.appendChild(actions);
  return item;
}

function permissionTags(perms) {
  if (!perms) return [];
  const tags = [];
  if (perms.theme) tags.push("主题");
  if (perms.ui_panel) tags.push("界面");
  if (perms.music_provider) tags.push("音源");
  if (perms.lyric_modify) tags.push("歌词");
  if (perms.dsp_param) tags.push("DSP");
  if (Array.isArray(perms.network) && perms.network.length) {
    tags.push(`网络 x${perms.network.length}`);
  }
  return tags;
}

function pluginState(plugin) {
  if (plugin.error) return { text: "异常", cls: "err" };
  if (plugin.running) return { text: "运行中", cls: "on" };
  if (plugin.enabled) return { text: "已停止", cls: "off" };
  if (!plugin.version) return { text: "无效", cls: "err" };
  return { text: "已禁用", cls: "off" };
}

function actionButton(text, action, id, options = {}) {
  const btn = document.createElement("button");
  btn.className = options.danger ? "ghost-btn danger" : "ghost-btn";
  btn.textContent = text;
  btn.addEventListener("click", () => {
    btn.disabled = true;
    handleAction(action, id, options)
      .catch((e) => tip(String(e), "error"))
      .finally(() => {
        btn.disabled = false;
      });
  });
  return btn;
}

async function handleAction(action, id, options) {
  if (action === "settings") return openSettings(id);
  if (action === "log") return openLog(id);
  if (action === "toggle") {
    await tauriInvoke("plugin_set_enabled", { id, enabled: !options.enabled });
    await refreshPluginList();
    return;
  }
  if (action === "reload") {
    await tauriInvoke("plugin_reload", { id });
    tip("插件已重载");
    await refreshPluginList();
    return;
  }
  if (action === "remove") {
    if (!window.confirm("确定卸载这个插件？插件设置与日志会一并删除。")) return;
    await tauriInvoke("plugin_uninstall", { id });
    pluginForms.delete(id);
    applyTheme(id, null);
    await refreshPluginList();
  }
}

// ================= 安装 =================

async function installLocal() {
  const btn = $("plugin-import-btn");
  btn?.setAttribute("disabled", "true");
  try {
    const id = await tauriInvoke("plugin_install_local");
    if (id) {
      tip("插件安装完成");
      await refreshPluginList();
    }
  } catch (e) {
    tip(`安装失败：${e}`, "error");
  } finally {
    btn?.removeAttribute("disabled");
  }
}

async function installFromUrl() {
  const input = $("plugin-url-input");
  const url = (input?.value || "").trim();
  if (!url) return tip("请先填写插件包地址", "error");
  const btn = $("plugin-download-btn");
  btn?.setAttribute("disabled", "true");
  const label = btn?.textContent;
  if (btn) btn.textContent = "下载中…";
  try {
    const id = await tauriInvoke("plugin_install_url", { url });
    if (id) {
      if (input) input.value = "";
      tip("插件安装完成");
      await refreshPluginList();
    }
  } catch (e) {
    tip(`安装失败：${e}`, "error");
  } finally {
    btn?.removeAttribute("disabled");
    if (btn) btn.textContent = label || "下载安装";
  }
}

// ================= 主题 / UI 状态 =================

async function applyPluginUi(id) {
  const ui = await tauriInvoke("plugin_get_ui_state", { id });
  applyTheme(id, ui?.theme || null);
  pluginForms.set(id, ui?.forms || {});
  return ui;
}

function applyTheme(id, theme) {
  const styleId = `plugin-theme-${id}`;
  const existing = document.getElementById(styleId);
  if (!theme || (!theme.css && !(theme.vars && Object.keys(theme.vars).length))) {
    existing?.remove();
    return;
  }
  const style = existing || document.createElement("style");
  style.id = styleId;
  const vars = Object.entries(theme.vars || {})
    .map(([key, value]) => `${key}:${value};`)
    .join("");
  style.textContent = `${vars ? `:root{${vars}}` : ""}${theme.css || ""}`;
  if (!existing) document.head.appendChild(style);
}

// ================= 声明式设置 =================

function currentSettingsId() {
  return settingsSession?.id || null;
}

async function openSettings(id) {
  const plugin = pluginsCache.find((p) => p.id === id);
  const [values, ui] = await Promise.all([
    tauriInvoke("plugin_get_settings", { id }),
    tauriInvoke("plugin_get_ui_state", { id }),
  ]);
  const forms = ui?.forms || pluginForms.get(id) || {};
  const formIds = Object.keys(forms);
  if (!formIds.length) {
    tip("该插件没有提供设置表单", "error");
    return;
  }
  const formId = forms.main ? "main" : formIds[0];
  settingsSession = {
    id,
    formId,
    schema: forms[formId],
    values: values && typeof values === "object" ? values : {},
    timer: null,
  };
  $("plugin-settings-title").textContent =
    plugin?.name || ui?.name || settingsSession.schema?.title || "插件设置";
  renderSettings();
  $("modal-plugin-settings")?.classList.add("open");
}

async function refreshSettingsFromPlugin(id) {
  if (!settingsSession || settingsSession.id !== id) return;
  const [values, ui] = await Promise.all([
    tauriInvoke("plugin_get_settings", { id }),
    tauriInvoke("plugin_get_ui_state", { id }),
  ]);
  const forms = ui?.forms || {};
  const schema = forms[settingsSession.formId] || forms.main;
  if (!schema) return;
  settingsSession.schema = schema;
  settingsSession.values = values && typeof values === "object" ? values : {};
  renderSettings();
}

function renderSettings() {
  const body = $("plugin-settings-body");
  const session = settingsSession;
  if (!body || !session) return;
  body.innerHTML = "";
  const schema = session.schema || {};
  if (schema.title) {
    const heading = document.createElement("p");
    heading.className = "plugin-settings-footer-tip";
    heading.textContent = schema.title;
    body.appendChild(heading);
  }
  for (const field of schema.fields || []) {
    body.appendChild(renderField(field, session.values));
  }
  if (!(schema.fields || []).length) {
    const hint = document.createElement("p");
    hint.className = "plugin-hint";
    hint.textContent = "该插件暂未定义设置项";
    body.appendChild(hint);
  }
}

function renderField(field, values) {
  const wrap = document.createElement("div");
  wrap.className = "plugin-field";

  const label = document.createElement("label");
  label.className = "plugin-field-label";
  label.textContent = field.label || field.key;
  wrap.appendChild(label);

  const current = values?.[field.key] ?? field.default;
  const type = field.type || "text";
  let input;

  if (type === "switch") {
    input = document.createElement("input");
    input.type = "checkbox";
    input.checked = Boolean(current);
    input.addEventListener("change", () => commitField(field.key, input.checked));
  } else if (type === "select") {
    input = document.createElement("select");
    for (const option of field.options || []) {
      const value = typeof option === "object" ? option.value : option;
      const text = typeof option === "object" ? option.label ?? option.value : option;
      const el = document.createElement("option");
      el.value = String(value);
      el.textContent = String(text);
      if (String(value) === String(current)) el.selected = true;
      input.appendChild(el);
    }
    input.addEventListener("change", () => commitField(field.key, input.value));
  } else if (type === "textarea") {
    input = document.createElement("textarea");
    input.rows = field.rows || 3;
    input.value = current ?? "";
    input.addEventListener("input", () => commitField(field.key, input.value));
  } else {
    input = document.createElement("input");
    input.type = type === "password" ? "password" : type;
    if (type === "range" || type === "number") {
      if (field.min !== undefined) input.min = field.min;
      if (field.max !== undefined) input.max = field.max;
      if (field.step !== undefined) input.step = field.step;
    }
    input.value = current ?? "";
    input.addEventListener("input", () => {
      commitField(field.key, type === "number" || type === "range" ? Number(input.value) : input.value);
    });
    if (type === "range") {
      const value = document.createElement("span");
      value.className = "plugin-field-value";
      value.textContent = input.value;
      input.addEventListener("input", () => {
        value.textContent = input.value;
      });
      label.appendChild(value);
    }
  }

  wrap.appendChild(input);
  if (field.description) {
    const desc = document.createElement("span");
    desc.className = "plugin-field-desc";
    desc.textContent = field.description;
    wrap.appendChild(desc);
  }
  return wrap;
}

function commitField(key, value) {
  const session = settingsSession;
  if (!session) return;
  session.values = { ...session.values, [key]: value };
  if (session.timer) clearTimeout(session.timer);
  session.timer = setTimeout(() => {
    const { id, values } = session;
    tauriInvoke("plugin_set_settings", { id, values }).catch((e) =>
      tip(`保存设置失败：${e}`, "error"),
    );
  }, 300);
}

function closeSettings() {
  if (settingsSession?.timer) clearTimeout(settingsSession.timer);
  settingsSession = null;
  $("modal-plugin-settings")?.classList.remove("open");
}

// ================= 日志 =================

function openLog(id) {
  logTarget = id;
  const title = $("plugin-log-title");
  if (title) {
    if (id) {
      const plugin = pluginsCache.find((p) => p.id === id);
      title.textContent = `插件日志 · ${plugin?.name || id}`;
    } else {
      title.textContent = "插件日志";
    }
  }
  $("modal-plugin-log")?.classList.add("open");
  loadLogs();
}

async function loadLogs() {
  const view = $("plugin-log-view");
  if (view) view.textContent = "加载中…";
  try {
    const text = await tauriInvoke("plugin_get_logs", {
      id: logTarget || null,
      limit: 400,
    });
    if (view) view.textContent = text || "暂无插件日志";
  } catch (e) {
    if (view) view.textContent = `读取日志失败：${e}`;
  }
}

// ================= 事件上报 =================

export function broadcastPluginEvent(topic, data) {
  if (!invokeRef) return;
  tauriInvoke("plugin_emit_event", { topic, data: data || {} }).catch(() => {});
}
