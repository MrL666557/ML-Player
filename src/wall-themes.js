// 音乐墙样式插件：只加载 manifest.json + theme.css，不执行任何脚本。
// 已有墙样式与外部主题都走同一张注册表；外部主题从 style-plugins/themes 扫描。

const SCHEMA_VERSION = 1;
const API_VERSION = 1;
const MAX_CSS_BYTES = 256 * 1024;
const MAX_RULES = 1200;

const BUILTIN_CSS_MODULES = import.meta.glob("./themes/builtin/*/theme.css");
const BUILTIN_MANIFEST_MODULES = import.meta.glob("./themes/builtin/*/manifest.json", {
    eager: true,
    query: "?raw",
    import: "default",
});

const BUILTIN_META = {
    poster: { name: "海报墙", layout: "poster" },
    film: { name: "胶片墙", layout: "film" },
};

function readBuiltinManifest(path) {
    const raw = BUILTIN_MANIFEST_MODULES[path];
    if (typeof raw === "string") {
        try {
            return JSON.parse(raw);
        } catch {
            return {};
        }
    }
    if (raw && typeof raw === "object") {
        return raw.default && typeof raw.default === "object" ? raw.default : raw;
    }
    return {};
}

function buildBuiltinThemes() {
    const themes = [
        {
            id: "mosaic",
            name: "马赛克封面墙",
            layout: "mosaic",
            builtin: true,
            external: false,
            loadCss: null,
        },
    ];
    for (const path of Object.keys(BUILTIN_CSS_MODULES)) {
        const match = /^\.\/themes\/builtin\/([^/]+)\/theme\.css$/.exec(path);
        if (!match) continue;
        const id = match[1];
        if (id === "mosaic" || !isSafeId(id)) continue;
        const fallback = BUILTIN_META[id] || {};
        const manifest = readBuiltinManifest(path.replace(/theme\.css$/, "manifest.json"));
        const layout = ["mosaic", "poster", "film", "constellation", "shelf"].includes(manifest.layout)
            ? manifest.layout
            : fallback.layout || "mosaic";
        themes.push({
            id,
            name: typeof manifest.name === "string" && manifest.name.trim()
                ? manifest.name.trim()
                : fallback.name || id,
            version: typeof manifest.version === "string" ? manifest.version : "",
            description: typeof manifest.description === "string" ? manifest.description : "",
            layout,
            builtin: true,
            external: false,
            loadCss: BUILTIN_CSS_MODULES[path],
        });
    }
    const order = { poster: 0, film: 1 };
    themes.sort((a, b) => {
        if (a.id === "mosaic") return -1;
        if (b.id === "mosaic") return 1;
        return (order[a.id] ?? 99) - (order[b.id] ?? 99);
    });
    return themes;
}

const BUILTIN_THEMES = buildBuiltinThemes();

let invokeRef = null;
let selectEl = null;
let settings = {};
let scanRoot = "";
let diagnostics = [];
let registry = new Map();
let installedThemes = [];
let loadedBuiltin = new Set();
let externalStyleEl = null;
let activeExternalId = "";
let initPromise = null;
let applySeq = 0;
let lastExternalIds = new Set();
let initialScanDone = false;

function invoke(cmd, args = {}) {
    if (!invokeRef) return Promise.reject(new Error("Tauri invoke 未初始化"));
    return invokeRef(cmd, args);
}

function resetRegistry() {
    registry = new Map();
    for (const theme of BUILTIN_THEMES) registry.set(theme.id, theme);
}

resetRegistry();

export function getWallThemeMeta(id) {
    return registry.get(id) || registry.get("mosaic");
}

export function getWallThemeLayout(id) {
    return getWallThemeMeta(id)?.layout || "mosaic";
}

export function isBuiltinWallTheme(id) {
    return BUILTIN_THEMES.some((theme) => theme.id === id);
}

export function getWallThemeIds() {
    return Array.from(registry.keys());
}

export function normalizeWallThemeId(id) {
    return registry.has(id) ? id : "mosaic";
}

export async function initWallThemes(options = {}) {
    if (initPromise) return initPromise;
    invokeRef = options.invoke || null;
    selectEl = options.select || null;
    settings = {
        listEl: options.listEl || null,
        dirEl: options.dirEl || null,
        openBtn: options.openBtn || null,
        refreshBtn: options.refreshBtn || null,
        showError: options.showError || null,
        notify: options.notify || null,
        onActiveThemeRemoved: options.onActiveThemeRemoved || null,
    };

    initPromise = (async () => {
        renderSelect();
        bindSettings();
        if (selectEl && !selectEl.dataset.wallThemeSettingsBound) {
            selectEl.dataset.wallThemeSettingsBound = "1";
            selectEl.addEventListener("change", () => renderSettings());
        }
        await refreshWallThemes({ announceErrors: true });
    })();
    return initPromise;
}

export async function refreshWallThemes({ announceErrors = true } = {}) {
    const previousValue = selectEl?.value || "";
    diagnostics = [];
    installedThemes = [];
    resetRegistry();

    let root = "";
    if (invokeRef) {
        try {
            const result = await invoke("style_wall_themes_scan");
            root = result?.root || "";
            const themes = Array.isArray(result?.themes) ? result.themes : [];
            const seen = new Set(BUILTIN_THEMES.map((theme) => theme.id));
            for (const raw of themes) {
                const parsed = parseTheme(raw, seen);
                if (parsed.error) {
                    diagnostics.push({ id: raw?.id || "未知", name: raw?.name || raw?.id || "未知", error: parsed.error });
                } else {
                    seen.add(parsed.theme.id);
                    installedThemes.push(parsed.theme);
                    registry.set(parsed.theme.id, parsed.theme);
                }
            }
        } catch (err) {
            root = "";
            diagnostics.push({ id: "扫描器", name: "样式插件扫描", error: String(err) });
        }
    } else {
        diagnostics.push({ id: "扫描器", name: "样式插件扫描", error: "Tauri invoke 未初始化" });
    }

    scanRoot = root;
    renderSelect();
    renderSettings();

    const activeMeta = activeExternalId ? registry.get(activeExternalId) : null;
    if (activeMeta?.external) {
        const changed = !externalStyleEl || externalStyleEl.textContent !== activeMeta.css;
        ensureExternalStyle(activeMeta.css, activeMeta.id);
        if (changed && typeof settings.notify === "function") {
            settings.notify(`已重新加载样式：${activeMeta.name}`, "ok");
        }
    }

    const newThemes = installedThemes.filter((theme) => !lastExternalIds.has(theme.id));
    lastExternalIds = new Set(installedThemes.map((theme) => theme.id));
    if (initialScanDone && newThemes.length && typeof settings.notify === "function") {
        settings.notify(
            newThemes.length === 1
                ? `已加载样式插件：${newThemes[0].name}`
                : `已加载 ${newThemes.length} 个样式插件`,
            "ok",
        );
    }
    initialScanDone = true;

    if (diagnostics.length && announceErrors && typeof settings.showError === "function") {
        const lines = diagnostics.slice(0, 8).map((d) => `· ${d.name}（${d.id}）：${d.error}`);
        const more = diagnostics.length > 8 ? `\n……另有 ${diagnostics.length - 8} 个错误` : "";
        settings.showError(
            "音乐墙样式插件加载失败",
            `${lines.join("\n")}${more}\n\n这些插件没有被加载，当前样式不受影响。`,
        );
    }

    if (previousValue && !registry.has(previousValue) && typeof settings.onActiveThemeRemoved === "function") {
        settings.onActiveThemeRemoved(previousValue);
    }

    return { root, themes: installedThemes, diagnostics };
}

function parseTheme(raw, seen) {
    if (!raw || typeof raw !== "object") return { error: "返回数据不是对象" };
    if (raw.error) return { error: String(raw.error) };

    const id = String(raw.id || "").trim();
    if (!isSafeId(id)) return { error: "插件 id 不合法" };
    if (seen.has(id)) return { error: "id 与已有主题或已加载插件重复" };
    if (!["mosaic", "poster", "film", "constellation", "shelf"].includes(raw.layout)) {
        return { error: "layout 只能是 mosaic / poster / film / constellation / shelf" };
    }
    if (!raw.css || typeof raw.css !== "string") return { error: "theme.css 为空" };
    if (raw.css.length > MAX_CSS_BYTES) return { error: "theme.css 超过 256 KB" };

    try {
        validateThemeCss(raw.css, id);
    } catch (err) {
        return { error: String(err.message || err) };
    }

    return {
        theme: {
            id,
            name: String(raw.name || id),
            version: String(raw.version || ""),
            description: String(raw.description || ""),
            layout: raw.layout,
            builtin: false,
            external: true,
            css: raw.css,
            path: String(raw.path || ""),
            loadCss: null,
        },
    };
}

function isSafeId(id) {
    return /^[A-Za-z0-9_-]{1,64}$/.test(id) && !id.startsWith(".");
}

function validateThemeCss(css, id) {
    if (/[\u0000]/.test(css)) throw new Error("theme.css 含非法空字符");
    if (/\\/.test(css)) throw new Error("theme.css 不允许使用反斜杠转义");
    if (/@import\b|@charset\b|@namespace\b|@font-face\b|@page\b/i.test(css)) {
        throw new Error("theme.css 不允许 @import / @font-face / @page 等全局规则");
    }
    if (/javascript\s*:|expression\s*\(|-moz-binding|(?:^|[\s;{])behavior\s*:/i.test(css)) {
        throw new Error("theme.css 含可执行表达式");
    }
    if (/<\s*\/?\s*(script|iframe|object|embed|link|style)/i.test(css)) {
        throw new Error("theme.css 含 HTML 标签");
    }
    if (/image-set\s*\(|-webkit-image-set\s*\(/i.test(css)) {
        throw new Error("theme.css 不允许 image-set");
    }

    const urlRe = /url\s*\(([^)]*)\)/gi;
    let m;
    while ((m = urlRe.exec(css))) {
        const value = m[1].trim().replace(/^['"]|['"]$/g, "");
        if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(value)) {
            throw new Error("theme.css 只允许 data:image 内联图片，不允许外链 url()");
        }
    }

    let rules = 0;
    const scope = `body[data-ui="${id}"]`;
    parseCssBlock(css, 0, css.length, scope, () => {
        rules += 1;
        if (rules > MAX_RULES) throw new Error(`theme.css 规则超过 ${MAX_RULES} 条`);
    });
}

function parseCssBlock(text, start, end, scope, onRule) {
    let i = start;
    let preludeStart = start;

    while (i < end) {
        const ch = text[i];
        if (ch === "/" && text[i + 1] === "*") {
            i = skipComment(text, i + 2, end);
            continue;
        }
        if (ch === '"' || ch === "'") {
            i = skipString(text, i, end);
            continue;
        }
        if (ch === ";") {
            const prelude = stripComments(text.slice(preludeStart, i)).trim();
            if (prelude.startsWith("@")) {
                throw new Error(`theme.css 不允许无块 at-rule：${prelude.slice(0, 40)}`);
            }
            i += 1;
            preludeStart = i;
            continue;
        }
        if (ch === "{") {
            const prelude = stripComments(text.slice(preludeStart, i)).trim();
            const close = findMatchingBrace(text, i, end);
            if (!prelude) throw new Error("theme.css 存在空选择器");
            if (prelude.startsWith("@")) {
                const name = (prelude.match(/^@([\w-]+)/) || [])[1] || "";
                const lower = name.toLowerCase();
                if (lower.endsWith("keyframes")) {
                    i = close + 1;
                    preludeStart = i;
                    continue;
                }
                if (["media", "supports", "container", "layer"].includes(lower)) {
                    parseCssBlock(text, i + 1, close, scope, onRule);
                    i = close + 1;
                    preludeStart = i;
                    continue;
                }
                throw new Error(`theme.css 不允许 @${name} 规则`);
            }
            validateSelectors(prelude, scope);
            onRule();
            i = close + 1;
            preludeStart = i;
            continue;
        }
        i += 1;
    }

    const tail = stripComments(text.slice(preludeStart, end)).trim();
    if (tail) throw new Error(`theme.css 存在未闭合的规则：${tail.slice(0, 40)}`);
}

function validateSelectors(prelude, scope) {
    const selectors = splitTopLevel(prelude, ",");
    if (!selectors.length) throw new Error("theme.css 存在空选择器");
    for (const selector of selectors) {
        const value = stripComments(selector).trim();
        if (!value) throw new Error("theme.css 存在空选择器");
        if (value.length > 240) throw new Error("选择器过长");
        if (!value.startsWith(scope)) {
            throw new Error(`选择器必须以 ${scope} 开头：${value.slice(0, 80)}`);
        }
        if (/:root|html\b/i.test(value)) {
            throw new Error(`选择器不允许指向 :root/html：${value.slice(0, 80)}`);
        }
    }
}

function splitTopLevel(text, sep) {
    const parts = [];
    let start = 0;
    let depth = 0;
    let quote = "";
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (quote) {
            if (ch === "\\") i += 1;
            else if (ch === quote) quote = "";
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (ch === "(" || ch === "[") depth += 1;
        else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
        else if (ch === sep && depth === 0) {
            parts.push(text.slice(start, i));
            start = i + 1;
        }
    }
    parts.push(text.slice(start));
    return parts;
}

function findMatchingBrace(text, open, end) {
    let depth = 0;
    let quote = "";
    for (let i = open; i < end; i += 1) {
        const ch = text[i];
        if (quote) {
            if (ch === "\\") i += 1;
            else if (ch === quote) quote = "";
            continue;
        }
        if (ch === "/" && text[i + 1] === "*") {
            i = skipComment(text, i + 2, end) - 1;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (ch === "{") depth += 1;
        else if (ch === "}") {
            depth -= 1;
            if (depth === 0) return i;
        }
    }
    throw new Error("theme.css 花括号未闭合");
}

function skipComment(text, i, end) {
    const close = text.indexOf("*/", i);
    return close === -1 || close > end ? end : close + 2;
}

function skipString(text, i, end) {
    const quote = text[i];
    for (let j = i + 1; j < end; j += 1) {
        if (text[j] === "\\") j += 1;
        else if (text[j] === quote) return j + 1;
    }
    return end;
}

function stripComments(text) {
    return text.replace(/\/\*[\s\S]*?\*\//g, "");
}

function ensureExternalStyle(css, id) {
    if (!externalStyleEl || !externalStyleEl.isConnected) {
        externalStyleEl = document.createElement("style");
        externalStyleEl.id = "ml-wall-theme-plugin";
        document.head.appendChild(externalStyleEl);
    }
    activeExternalId = id;
    externalStyleEl.dataset.theme = id;
    if (externalStyleEl.textContent !== css) externalStyleEl.textContent = css;
}

function clearExternalStyle() {
    activeExternalId = "";
    if (externalStyleEl) {
        externalStyleEl.remove();
        externalStyleEl = null;
    }
}

async function ensureThemeCss(meta) {
    if (!meta || meta.id === "mosaic") {
        clearExternalStyle();
        return;
    }
    if (meta.builtin) {
        if (loadedBuiltin.has(meta.id)) return;
        if (typeof meta.loadCss !== "function") return;
        try {
            await meta.loadCss();
            loadedBuiltin.add(meta.id);
        } catch (err) {
            throw new Error(`主题 ${meta.name} 加载失败：${err}`);
        }
        return;
    }
    ensureExternalStyle(meta.css, meta.id);
}

function applyDom(meta, wallOn) {
    const body = document.body;
    const ui = wallOn ? (meta.builtin && meta.layout === "mosaic" ? "base" : meta.id) : "base";
    body.dataset.ui = ui;
    body.dataset.wallStyle = wallOn ? meta.id : "base";
    body.classList.toggle("film-theme", wallOn && meta.layout === "film");
    body.classList.toggle("poster-theme", wallOn && meta.layout === "poster");
    body.classList.toggle("constellation-theme", wallOn && meta.layout === "constellation");
    body.classList.toggle("shelf-theme", wallOn && meta.layout === "shelf");
    body.classList.toggle("style-plugin-theme", wallOn && !meta.builtin);

    if (!wallOn || (!meta.external && meta.id !== "mosaic")) clearExternalStyle();
}

export async function applyWallTheme(id, wallOn) {
    const meta = registry.get(id) || registry.get("mosaic");
    const seq = ++applySeq;
    if (!wallOn) {
        if (seq === applySeq) applyDom(meta, false);
        return meta;
    }
    try {
        await ensureThemeCss(meta);
    } catch (err) {
        throw err;
    }
    if (seq !== applySeq) return meta;
    applyDom(meta, true);
    return meta;
}

function renderSelect() {
    if (!selectEl) return;
    const keep = selectEl.value || "mosaic";
    selectEl.innerHTML = "";
    const builtinGroup = document.createElement("optgroup");
    builtinGroup.label = "墙样式";
    for (const theme of BUILTIN_THEMES) {
        const option = document.createElement("option");
        option.value = theme.id;
        option.textContent = theme.name;
        builtinGroup.appendChild(option);
    }
    selectEl.appendChild(builtinGroup);

    if (installedThemes.length) {
        const pluginGroup = document.createElement("optgroup");
        pluginGroup.label = "安装的样式插件";
        for (const theme of installedThemes.slice().sort((a, b) => a.name.localeCompare(b.name))) {
            const option = document.createElement("option");
            option.value = theme.id;
            option.textContent = `${theme.name} · 插件`;
            pluginGroup.appendChild(option);
        }
        selectEl.appendChild(pluginGroup);
    }

    selectEl.value = registry.has(keep) ? keep : "mosaic";
}

function renderSettings() {
    if (settings.dirEl) {
        settings.dirEl.textContent = scanRoot || "未扫描到目录";
    }
    const list = settings.listEl;
    if (!list) return;
    list.innerHTML = "";

    const items = [
        ...BUILTIN_THEMES.map((theme) => ({ ...theme, builtin: true })),
        ...installedThemes.map((theme) => ({ ...theme, builtin: false })),
    ];

    for (const theme of items) {
        list.appendChild(renderThemeItem(theme));
    }

    for (const diag of diagnostics) {
        const item = document.createElement("div");
        item.className = "plugin-item";
        const main = document.createElement("div");
        main.className = "plugin-item-main";
        const title = document.createElement("div");
        title.className = "plugin-item-title";
        const name = document.createElement("strong");
        name.textContent = diag.name || diag.id;
        title.appendChild(name);
        const status = document.createElement("span");
        status.className = "plugin-status err";
        status.textContent = "加载失败";
        title.appendChild(status);
        main.appendChild(title);
        const error = document.createElement("div");
        error.className = "plugin-item-error";
        error.textContent = diag.error;
        main.appendChild(error);
        item.appendChild(main);
        list.appendChild(item);
    }
}

function renderThemeItem(theme) {
    const item = document.createElement("div");
    item.className = "plugin-item";

    const main = document.createElement("div");
    main.className = "plugin-item-main";

    const title = document.createElement("div");
    title.className = "plugin-item-title";
    const name = document.createElement("strong");
    name.textContent = theme.name || theme.id;
    title.appendChild(name);
    if (theme.version) {
        const version = document.createElement("span");
        version.className = "plugin-version";
        version.textContent = `v${theme.version}`;
        title.appendChild(version);
    }
    const kind = document.createElement("span");
    kind.className = "plugin-perm";
    kind.textContent = theme.builtin ? "墙样式" : "样式插件";
    title.appendChild(kind);
    const layout = document.createElement("span");
    layout.className = "plugin-perm";
    const layoutLabel = {
        mosaic: "马赛克",
        poster: "海报",
        film: "胶片",
        constellation: "星图",
        shelf: "唱片架",
    }[theme.layout] || theme.layout;
    layout.textContent = `布局 ${layoutLabel}`;
    title.appendChild(layout);
    main.appendChild(title);

    if (theme.description) {
        const desc = document.createElement("div");
        desc.className = "plugin-item-desc";
        desc.textContent = theme.description;
        main.appendChild(desc);
    }

    const meta = document.createElement("div");
    meta.className = "plugin-item-meta";
    const status = document.createElement("span");
    status.className = "plugin-status on";
    status.textContent = "已识别";
    meta.appendChild(status);
    const idText = document.createElement("span");
    idText.textContent = theme.id;
    meta.appendChild(idText);
    main.appendChild(meta);
    item.appendChild(main);

    if (selectEl) {
        const actions = document.createElement("div");
        actions.className = "plugin-item-actions";
        const useBtn = document.createElement("button");
        useBtn.type = "button";
        useBtn.className = "ghost-btn";
        useBtn.textContent = selectEl.value === theme.id ? "当前" : "应用";
        useBtn.disabled = selectEl.value === theme.id;
        useBtn.addEventListener("click", () => {
            if (!selectEl || selectEl.value === theme.id) return;
            selectEl.value = theme.id;
            selectEl.dispatchEvent(new Event("change", { bubbles: true }));
        });
        actions.appendChild(useBtn);
        item.appendChild(actions);
    }

    return item;
}

function bindSettings() {
    if (settings.openBtn && !settings.openBtn.dataset.bound) {
        settings.openBtn.dataset.bound = "1";
        settings.openBtn.addEventListener("click", () => {
            invoke("style_wall_themes_open_dir").catch((err) => {
                if (typeof settings.showError === "function") {
                    settings.showError("打开样式插件目录失败", String(err));
                }
            });
        });
    }
    if (settings.refreshBtn && !settings.refreshBtn.dataset.bound) {
        settings.refreshBtn.dataset.bound = "1";
        settings.refreshBtn.addEventListener("click", async () => {
            settings.refreshBtn.disabled = true;
            try {
                await refreshWallThemes({ announceErrors: true });
            } finally {
                settings.refreshBtn.disabled = false;
            }
        });
    }
}
