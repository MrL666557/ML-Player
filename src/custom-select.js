// custom-select.js — 全局自定义下拉菜单
// 原生 <select> 保留在 DOM 中负责取值与 change 事件，视觉层换成
// 触发器按钮 + 自绘浮层，解决原生弹层无法跟随主题的问题。

const CHEVRON =
  '<svg class="cs-chevron" viewBox="0 0 10 6" fill="none" aria-hidden="true"><path d="M1 1l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CHECK =
  '<svg class="cs-check" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2 6.2l2.6 2.6L10 3.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

let panelEl = null;
let openWrap = null;
let observer = null;

function ensurePanel() {
  if (panelEl && panelEl.isConnected) return panelEl;
  panelEl = document.createElement("div");
  panelEl.className = "cs-panel";
  panelEl.setAttribute("role", "listbox");
  panelEl.hidden = true;
  panelEl.addEventListener("keydown", onPanelKey);
  document.body.appendChild(panelEl);
  return panelEl;
}

function onPanelKey(e) {
  if (!panelEl) return;
  const items = [...panelEl.querySelectorAll(".cs-opt:not(:disabled)")];
  const i = items.indexOf(document.activeElement);
  if (e.key === "ArrowDown") {
    e.preventDefault();
    items[Math.min(items.length - 1, i + 1)]?.focus();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    items[Math.max(0, i - 1)]?.focus();
  } else if (e.key === "Home") {
    e.preventDefault();
    items[0]?.focus();
  } else if (e.key === "End") {
    e.preventDefault();
    items[items.length - 1]?.focus();
  } else if (e.key === "Tab") {
    closePanel();
  }
}

function closePanel() {
  if (!openWrap) return;
  const wrap = openWrap;
  openWrap = null;
  wrap.classList.remove("cs-open");
  wrap.__csSync?.();
  if (panelEl) panelEl.hidden = true;
}

function positionPanel(wrap) {
  const rect = wrap.getBoundingClientRect();
  const p = panelEl;
  p.style.minWidth = Math.max(Math.round(rect.width), 150) + "px";
  p.style.maxWidth = Math.min(window.innerWidth - 16, 320) + "px";
  p.hidden = false;
  const ph = p.offsetHeight;
  const pw = p.offsetWidth;
  const below = window.innerHeight - rect.bottom;
  const up = below < ph + 12 && rect.top > ph + 12;
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - pw - 8);
  const top = up ? rect.top - ph - 6 : rect.bottom + 6;
  p.style.left = Math.round(left) + "px";
  p.style.top = Math.round(Math.max(8, top)) + "px";
}

function renderOptions(sel) {
  const p = ensurePanel();
  p.innerHTML = "";
  Array.from(sel.options).forEach((opt) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cs-opt";
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", opt.selected ? "true" : "false");
    if (opt.selected) btn.classList.add("is-active");
    if (opt.disabled) btn.disabled = true;

    const label = document.createElement("span");
    label.className = "cs-opt-label";
    label.textContent = opt.textContent;
    btn.appendChild(label);
    if (opt.selected) btn.insertAdjacentHTML("beforeend", CHECK);

    btn.addEventListener("click", () => {
      if (sel.value !== opt.value) {
        sel.value = opt.value;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }
      closePanel();
    });
    p.appendChild(btn);
  });
}

function openPanel(wrap, sel) {
  if (openWrap === wrap) {
    closePanel();
    return;
  }
  closePanel();
  if (sel.disabled) return;

  openWrap = wrap;
  wrap.classList.add("cs-open");
  wrap.__csSync?.();
  renderOptions(sel);
  positionPanel(wrap);

  const active =
    panelEl.querySelector(".cs-opt.is-active:not(:disabled)") ||
    panelEl.querySelector(".cs-opt:not(:disabled)");
  active?.focus({ preventScroll: true });
}

function enhance(sel) {
  if (!sel || sel.dataset.csEnhanced === "1") return;
  sel.dataset.csEnhanced = "1";

  const wrap = document.createElement("span");
  wrap.className = "cs-wrap";
  sel.parentNode.insertBefore(wrap, sel);
  wrap.appendChild(sel);

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "cs-trigger";
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");

  const valueEl = document.createElement("span");
  valueEl.className = "cs-value";
  trigger.appendChild(valueEl);
  trigger.insertAdjacentHTML("beforeend", CHEVRON);
  wrap.appendChild(trigger);

  // select 的值 / 选项 / 禁用状态变化时同步触发器显示
  const sync = () => {
    const opt = sel.options[sel.selectedIndex];
    valueEl.textContent = opt ? opt.textContent : "";
    trigger.disabled = sel.disabled;
    trigger.setAttribute(
      "aria-expanded",
      wrap.classList.contains("cs-open") ? "true" : "false",
    );
  };
  wrap.__csSync = sync;
  sync();

  trigger.addEventListener("click", () => openPanel(wrap, sel));
  trigger.addEventListener("keydown", (e) => {
    if (
      e.key === "Enter" ||
      e.key === " " ||
      e.key === "ArrowDown" ||
      e.key === "ArrowUp" ||
      (e.altKey && e.key === "ArrowDown")
    ) {
      e.preventDefault();
      openPanel(wrap, sel);
    }
  });

  // 代码里直接 sel.value = x 时也要同步显示
  const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
  if (desc) {
    Object.defineProperty(sel, "value", {
      configurable: true,
      get() {
        return desc.get.call(sel);
      },
      set(v) {
        desc.set.call(sel, v);
        sync();
      },
    });
  }

  sel.tabIndex = -1;
  sel.setAttribute("aria-hidden", "true");

  // 动态增删 option 时刷新触发器文字
  new MutationObserver(sync).observe(sel, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["disabled"],
  });
}

// 初始化当前页面所有下拉，并持续接管后续动态插入的 select（如插件设置）
export function initCustomSelects() {
  document.querySelectorAll("select").forEach(enhance);
  if (observer) return;
  observer = new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.tagName === "SELECT") enhance(n);
        else n.querySelectorAll?.("select").forEach(enhance);
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

// 全局交互：点击外部、滚动或窗口变化时收起浮层
document.addEventListener(
  "pointerdown",
  (e) => {
    if (!openWrap) return;
    if (openWrap.contains(e.target) || (panelEl && panelEl.contains(e.target))) return;
    closePanel();
  },
  true,
);

window.addEventListener(
  "scroll",
  (e) => {
    // 选项列表自身滚动不收起
    if (panelEl && panelEl.contains(e.target)) return;
    if (openWrap) closePanel();
  },
  true,
);

window.addEventListener("resize", () => {
  if (openWrap) closePanel();
});

document.addEventListener(
  "keydown",
  (e) => {
    if (!openWrap) return;
    if (e.key === "Escape") {
      const wrap = openWrap;
      closePanel();
      wrap.querySelector(".cs-trigger")?.focus();
    }
  },
  true,
);
