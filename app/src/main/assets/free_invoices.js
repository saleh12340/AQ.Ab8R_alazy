"use strict";

/* ============================================================================
 *  الفواتير الحرة (نفس التصميم المصغر للعمليات + إدخال ثابت بأعلى الصفحة)
 *  الأعمدة: التفاصيل | الكمية | سعر الوحدة (مستنتج تلقائياً) | القيمة الإجمالية
 *  التخزين داخل STORE_META دون تغيير DB_VERSION = 2 ودون المساس بالبيانات القديمة
 * ============================================================================ */

const FREE_INVOICES_META_KEY = "freeInvoices";
const FREE_INVOICES_SERIAL_META_KEY = "lastFreeInvoiceSerialNumber";

let freeInvoices = [];
let freeInvoicesLoaded = false;
let freeInvoicesLoadPromise = null;
let lastFreeInvoiceSerialNumber = 0;
let activeFreeInvoiceId = null;

let freeInvoiceSubView = "list"; // "list" | "editor"
let freeInvoicesSortMode = "recent"; // "recent" | "total_desc" | "pinned" | "title"
let freeInvoicesSearchQuery = "";
let freeInvoiceSaveDebounceTimer = null;

let activeFreeInvoiceInlineItemId = null;
let freeInvoiceInlineListenersBound = false;
let freeInvoiceInlineSubmitLock = false;
let freeInvoiceSuccessBtnTimer = null;
let freeInvoiceFeedbackTimer = null;
let freeInvoicesListDelegationBound = false;
let freeInvoiceTableDelegationBound = false;

let freeInvoicesListSelectionMode = false;
const selectedFreeInvoiceIds = new Set();
let visibleFreeInvoiceListIds = [];

let freeInvoiceRowsSelectionMode = false;
const selectedFreeInvoiceRowIds = new Set();
let visibleFreeInvoiceRowIds = [];

/* ---------------- أدوات الأرقام والتنسيق ---------------- */

function parseFreeInvoiceNumber(val) {
  const raw = String(val === undefined || val === null ? "" : val).trim();
  if (!raw) return 0;
  const norm = raw
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٫,]/g, ".");
  const cleaned = norm.replace(/[^0-9.]/g, "");
  if (!cleaned) return 0;
  const parts = cleaned.split(".");
  const normalizedStr = parts.length > 1 ? `${parts[0] || "0"}.${parts.slice(1).join("").slice(0, 4)}` : parts[0];
  const parsed = parseFloat(normalizedStr);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return parsed;
}

function roundFreeInvoiceAmount(num) {
  return Math.round((Number(num) || 0) * 100) / 100;
}

function computeFreeInvoiceUnitPrice(totalVal, qtyVal) {
  const total = parseFreeInvoiceNumber(totalVal);
  const qty = parseFreeInvoiceNumber(qtyVal);
  if (total <= 0 || qty <= 0) return 0;
  return Math.round((total / qty) * 1000) / 1000;
}

function formatFreeInvoiceMoney(val, maxDecimals = 2) {
  const num = Number(val) || 0;
  const rounded = maxDecimals === 3
    ? Math.round(num * 1000) / 1000
    : Math.round(num * 100) / 100;
  try {
    return rounded.toLocaleString("en-US", { maximumFractionDigits: maxDecimals });
  } catch (_) {
    return String(rounded);
  }
}

function formatFreeInvoiceQty(val) {
  const num = Number(val) || 0;
  const rounded = Math.round(num * 1000) / 1000;
  try {
    return rounded.toLocaleString("en-US", { maximumFractionDigits: 3 });
  } catch (_) {
    return String(rounded);
  }
}

function formatFreeInvoiceDateShort(ts) {
  const d = new Date(Number(ts) || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}/${m}/${day}`;
}

function formatFreeInvoiceTimeShort(ts) {
  const d = new Date(Number(ts) || Date.now());
  let h = d.getHours();
  const min = String(d.getMinutes()).padStart(2, "0");
  const ampm = h >= 12 ? "م" : "ص";
  h = h % 12 || 12;
  return `${h}:${min} ${ampm}`;
}

function generateFreeInvoiceId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return "fi_" + crypto.randomUUID();
  }
  return "fi_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

function generateFreeInvoiceItemId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return "fii_" + crypto.randomUUID();
  }
  return "fii_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

function normalizeFreeInvoiceItem(item, fallbackTs = Date.now()) {
  const created = Number(item && item.createdAt) || fallbackTs;
  const updated = Number(item && item.updatedAt) || created;
  const total = roundFreeInvoiceAmount(parseFreeInvoiceNumber(item && item.total));
  const rawQty = parseFreeInvoiceNumber(item && item.qty);
  const qty = rawQty > 0 ? Math.round(rawQty * 1000) / 1000 : 1;
  const unitPrice = computeFreeInvoiceUnitPrice(total, qty);
  return {
    id: String((item && item.id) || generateFreeInvoiceItemId()),
    details: String((item && item.details) || "").trim().slice(0, 300),
    qty,
    total,
    unitPrice,
    createdAt: created,
    updatedAt: updated
  };
}

function normalizeFreeInvoice(inv, fallbackSerial = 1) {
  const created = Number(inv && inv.createdAt) || Date.now();
  const updated = Number(inv && inv.updatedAt) || created;
  const serial = Math.max(1, Number(inv && inv.serialNumber) || fallbackSerial);
  const rawTitle = String((inv && inv.title) || "").trim().slice(0, 120);
  const items = Array.isArray(inv && inv.items)
    ? inv.items.map((it) => normalizeFreeInvoiceItem(it, created))
    : [];
  return {
    id: String((inv && inv.id) || generateFreeInvoiceId()),
    serialNumber: serial,
    title: rawTitle || `فاتورة حرة #${serial}`,
    pinned: Boolean(inv && inv.pinned),
    createdAt: created,
    updatedAt: updated,
    items
  };
}

function computeFreeInvoiceTotals(inv) {
  const items = Array.isArray(inv && inv.items) ? inv.items : [];
  let totalAmount = 0;
  let totalQty = 0;
  const sortedNewestFirst = [...items].sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
  sortedNewestFirst.forEach((it) => {
    totalAmount += parseFreeInvoiceNumber(it.total);
    totalQty += parseFreeInvoiceNumber(it.qty);
  });
  return {
    itemCount: items.length,
    totalQty: Math.round(totalQty * 1000) / 1000,
    totalAmount: roundFreeInvoiceAmount(totalAmount),
    rowsNewestFirst: sortedNewestFirst
  };
}

function getActiveFreeInvoice() {
  if (!activeFreeInvoiceId) return null;
  return freeInvoices.find((f) => f.id === activeFreeInvoiceId) || null;
}

/* ---------------- التحميل والحفظ الآمن ---------------- */

function ensureFreeInvoicesLoaded() {
  if (freeInvoicesLoaded) return Promise.resolve(freeInvoices);
  if (freeInvoicesLoadPromise) return freeInvoicesLoadPromise;
  freeInvoicesLoadPromise = loadFreeInvoicesFromStorage().finally(() => {
    freeInvoicesLoadPromise = null;
  });
  return freeInvoicesLoadPromise;
}

async function loadFreeInvoicesFromStorage() {
  try {
    const [storedList, storedSerial] = await Promise.all([
      typeof idbGetMeta === "function" ? idbGetMeta(FREE_INVOICES_META_KEY) : Promise.resolve(null),
      typeof idbGetMeta === "function" ? idbGetMeta(FREE_INVOICES_SERIAL_META_KEY) : Promise.resolve(0)
    ]);

    if (Array.isArray(storedList)) {
      freeInvoices = storedList.map((f, idx) => normalizeFreeInvoice(f, idx + 1));
    } else {
      freeInvoices = [];
    }
    const maxSerial = freeInvoices.reduce((m, f) => Math.max(m, Number(f.serialNumber) || 0), 0);
    lastFreeInvoiceSerialNumber = Math.max(Number(storedSerial) || 0, maxSerial);
    freeInvoicesLoaded = true;
  } catch (err) {
    console.error("loadFreeInvoicesFromStorage error:", err);
    freeInvoices = [];
    freeInvoicesLoaded = true;
  }
  updateFreeInvoicesCountBadges();
  return freeInvoices;
}

async function saveFreeInvoicesToStorage(updateStatus = true) {
  try {
    if (typeof idbSetMeta === "function") {
      await Promise.all([
        idbSetMeta(FREE_INVOICES_META_KEY, freeInvoices),
        idbSetMeta(FREE_INVOICES_SERIAL_META_KEY, lastFreeInvoiceSerialNumber)
      ]);
    }
    if (updateStatus) {
      setFreeInvoiceSaveStatus("saved", "تم الحفظ");
    }
  } catch (err) {
    console.error("saveFreeInvoicesToStorage error:", err);
    if (updateStatus) {
      setFreeInvoiceSaveStatus("error", "تعذر الحفظ");
    }
  }
  updateFreeInvoicesCountBadges();
}

function scheduleSaveFreeInvoices() {
  setFreeInvoiceSaveStatus("saving", "جارٍ الحفظ...");
  if (freeInvoiceSaveDebounceTimer) clearTimeout(freeInvoiceSaveDebounceTimer);
  freeInvoiceSaveDebounceTimer = setTimeout(() => {
    freeInvoiceSaveDebounceTimer = null;
    saveFreeInvoicesToStorage(true);
  }, 300);
}

async function flushSaveFreeInvoices() {
  if (freeInvoiceSaveDebounceTimer) {
    clearTimeout(freeInvoiceSaveDebounceTimer);
    freeInvoiceSaveDebounceTimer = null;
  }
  await saveFreeInvoicesToStorage(true);
}

function setFreeInvoiceSaveStatus(state, label) {
  const pill = document.getElementById("freeInvoiceSaveStatusPill");
  if (!pill) return;
  pill.textContent = label;
  pill.className = "save-status-pill " + (
    state === "saving"
      ? "save-status-saving"
      : state === "error"
        ? "save-status-error"
        : "save-status-saved"
  );
}

function updateFreeInvoicesCountBadges() {
  const tabBadge = document.getElementById("supTabFreeInvoicesCount");
  if (tabBadge) {
    tabBadge.textContent = String(freeInvoices.length);
  }
  if (typeof markHomeDashboardDirty === "function") {
    markHomeDashboardDirty();
  } else if (typeof renderHomeDashboard === "function") {
    renderHomeDashboard();
  }
}

/* ---------------- عرض قسم الفواتير الحرة ---------------- */

function renderFreeInvoicesSection() {
  const listView = document.getElementById("freeInvoicesListView");
  const editorView = document.getElementById("freeInvoiceEditorView");
  const inEditor = freeInvoiceSubView === "editor" && Boolean(getActiveFreeInvoice());

  updateFreeInvoicesCountBadges();

  if (inEditor) {
    if (listView) listView.classList.add("hidden");
    if (editorView) editorView.classList.remove("hidden");
    renderFreeInvoiceEditor();
  } else {
    freeInvoiceSubView = "list";
    if (editorView) editorView.classList.add("hidden");
    if (listView) listView.classList.remove("hidden");
    renderFreeInvoicesList();
  }
}

function setFreeInvoicesSortMode(mode) {
  const valid = ["recent", "total_desc", "pinned", "title"];
  if (!valid.includes(mode)) return;
  freeInvoicesSortMode = mode;
  valid.forEach((m) => {
    const btn = document.getElementById(`freeInvSortBtn_${m}`);
    if (btn) btn.classList.toggle("is-active", freeInvoicesSortMode === m);
  });
  renderFreeInvoicesList();
}

function handleFreeInvoicesSearchInput() {
  const input = document.getElementById("freeInvoicesSearchInput");
  const clearBtn = document.getElementById("clearFreeInvoicesSearchBtn");
  freeInvoicesSearchQuery = input ? input.value.trim() : "";
  if (clearBtn) clearBtn.classList.toggle("hidden", !freeInvoicesSearchQuery);
  renderFreeInvoicesList();
}

function clearFreeInvoicesSearch() {
  const input = document.getElementById("freeInvoicesSearchInput");
  if (input) input.value = "";
  freeInvoicesSearchQuery = "";
  const clearBtn = document.getElementById("clearFreeInvoicesSearchBtn");
  if (clearBtn) clearBtn.classList.add("hidden");
  renderFreeInvoicesList();
}

function createFreeInvoiceListRowElement(inv, totals, rawQ = "") {
  const tr = document.createElement("tr");
  const isSelected = freeInvoicesListSelectionMode && selectedFreeInvoiceIds.has(inv.id);
  tr.className = "filled-row supplier-list-row" + (isSelected ? " is-row-selected" : "");
  tr.dataset.rowId = inv.id;
  tr.setAttribute("tabindex", "0");
  tr.setAttribute("role", "button");
  tr.setAttribute("aria-label", `فتح ${inv.title}`);

  const titleHtml = rawQ && typeof highlightSmartMatches === "function"
    ? highlightSmartMatches(inv.title, rawQ)
    : escapeHtml(inv.title);
  const pinIcon = inv.pinned ? `<span style="color:#d97706;font-size:11px;">★</span>` : "";

  tr.innerHTML = `
    <td class="col-fi-list-name">
      <div class="sups-row-title-line">
        <span class="sups-row-serial">#${inv.serialNumber}</span>
        ${pinIcon}
        <span class="sups-row-name">${titleHtml}</span>
      </div>
      <div class="sups-row-sub">
        <span>${formatFreeInvoiceDateShort(inv.updatedAt)}</span>
        <span>• ${formatFreeInvoiceTimeShort(inv.updatedAt)}</span>
      </div>
    </td>
    <td class="col-fi-list-items">${totals.itemCount}</td>
    <td class="col-fi-list-qty">${formatFreeInvoiceQty(totals.totalQty)}</td>
    <td class="col-fi-list-total">
      <span class="sups-bal-pill is-credit">${escapeHtml(formatFreeInvoiceMoney(totals.totalAmount))}</span>
    </td>
  `;
  return tr;
}

function initFreeInvoicesListTableDelegation(tbody) {
  if (!tbody || freeInvoicesListDelegationBound) return;
  freeInvoicesListDelegationBound = true;

  let pressTimer = null;
  let startX = 0;
  let startY = 0;
  let longPressTriggered = false;
  let pressRowId = null;

  const cancelPress = () => {
    if (pressTimer) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
    pressRowId = null;
  };

  tbody.addEventListener("pointerdown", (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    const tr = e.target && e.target.closest ? e.target.closest("tr[data-row-id]") : null;
    if (!tr || !tbody.contains(tr)) return;
    const rowId = tr.dataset.rowId;
    if (!rowId) return;
    longPressTriggered = false;
    startX = e.clientX || 0;
    startY = e.clientY || 0;
    cancelPress();
    pressRowId = rowId;
    pressTimer = setTimeout(() => {
      const targetId = pressRowId;
      pressTimer = null;
      pressRowId = null;
      if (!targetId) return;
      longPressTriggered = true;
      if (!freeInvoicesListSelectionMode) {
        freeInvoicesListSelectionMode = true;
        selectedFreeInvoiceIds.clear();
      }
      toggleFreeInvoiceListSelection(targetId);
    }, 420);
  });

  tbody.addEventListener("pointermove", (e) => {
    if (!pressTimer) return;
    if (Math.abs((e.clientX || 0) - startX) > 10 || Math.abs((e.clientY || 0) - startY) > 10) {
      cancelPress();
    }
  });

  tbody.addEventListener("pointerup", cancelPress);
  tbody.addEventListener("pointercancel", cancelPress);
  tbody.addEventListener("contextmenu", (e) => {
    if (e.target && e.target.closest && e.target.closest("tr[data-row-id]")) {
      e.preventDefault();
    }
  });

  tbody.addEventListener("click", (e) => {
    const tr = e.target && e.target.closest ? e.target.closest("tr[data-row-id]") : null;
    if (!tr || !tbody.contains(tr)) return;
    const rowId = tr.dataset.rowId;
    if (!rowId) return;
    if (longPressTriggered) {
      longPressTriggered = false;
      e.preventDefault();
      return;
    }
    if (freeInvoicesListSelectionMode) {
      e.preventDefault();
      toggleFreeInvoiceListSelection(rowId);
      return;
    }
    openFreeInvoiceById(rowId);
  });

  tbody.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const tr = e.target && e.target.closest ? e.target.closest("tr[data-row-id]") : null;
    if (!tr || !tbody.contains(tr)) return;
    const rowId = tr.dataset.rowId;
    if (!rowId) return;
    e.preventDefault();
    if (freeInvoicesListSelectionMode) {
      toggleFreeInvoiceListSelection(rowId);
    } else {
      openFreeInvoiceById(rowId);
    }
  });
}

function syncFreeInvoicesListRowStates() {
  const tbody = document.getElementById("freeInvoicesListTableBody");
  if (tbody) {
    const rows = tbody.querySelectorAll("tr[data-row-id]");
    rows.forEach((tr) => {
      const id = tr.dataset.rowId;
      tr.classList.toggle("is-row-selected", freeInvoicesListSelectionMode && selectedFreeInvoiceIds.has(id));
    });
  }
  updateFreeInvoicesListSelectionUi();
}

function renderFreeInvoicesList() {
  const tbody = document.getElementById("freeInvoicesListTableBody");
  const listSheet = document.getElementById("freeInvoicesListTableSheet");
  const listScrollPane = document.getElementById("freeInvoicesListScrollPane");
  const emptyBox = document.getElementById("freeInvoicesEmptyState");
  const emptyTitle = document.getElementById("freeInvoicesEmptyTitle");
  const emptySub = document.getElementById("freeInvoicesEmptySubtitle");
  const emptyBtn = document.getElementById("freeInvoicesEmptyActionBtn");
  const summaryLabel = document.getElementById("freeInvoicesSummaryLabel");
  const globalBar = document.getElementById("freeInvoicesGlobalSummaryBar");
  const openActiveBtn = document.getElementById("freeInvoicesOpenActiveBtn");
  const footerCountEl = document.getElementById("fiListFooterCount");
  const footerDateEl = document.getElementById("fiListFooterDate");
  const footerTotalEl = document.getElementById("fiListFooterTotal");
  if (!tbody || !emptyBox) return;

  initFreeInvoicesListTableDelegation(tbody);
  const savedScrollTop = listScrollPane ? listScrollPane.scrollTop : 0;

  if (openActiveBtn) {
    openActiveBtn.classList.toggle("hidden", !getActiveFreeInvoice());
  }

  ["recent", "total_desc", "pinned", "title"].forEach((m) => {
    const btn = document.getElementById(`freeInvSortBtn_${m}`);
    if (btn) btn.classList.toggle("is-active", freeInvoicesSortMode === m);
  });

  let grandTotal = 0;
  let grandItems = 0;
  const computedMap = new Map();
  freeInvoices.forEach((inv) => {
    const totals = computeFreeInvoiceTotals(inv);
    computedMap.set(inv.id, totals);
    grandTotal += totals.totalAmount;
    grandItems += totals.itemCount;
  });
  grandTotal = roundFreeInvoiceAmount(grandTotal);

  if (globalBar) {
    if (freeInvoices.length === 0) {
      globalBar.classList.add("hidden");
    } else {
      globalBar.classList.remove("hidden");
      globalBar.textContent = `الفواتير: ${freeInvoices.length}  •  البنود: ${grandItems}  •  الإجمالي: ${formatFreeInvoiceMoney(grandTotal)}`;
    }
  }

  if (footerCountEl) footerCountEl.textContent = String(freeInvoices.length);
  if (footerDateEl) footerDateEl.textContent = formatFreeInvoiceDateShort(Date.now());
  if (footerTotalEl) footerTotalEl.textContent = formatFreeInvoiceMoney(grandTotal);

  let list = [...freeInvoices];
  if (freeInvoicesSortMode === "pinned") {
    list = list.filter((f) => Boolean(f.pinned));
  }

  const rawQ = freeInvoicesSearchQuery.trim();
  const normQ = typeof normalizeArabic === "function" ? normalizeArabic(rawQ) : rawQ.toLowerCase();
  if (normQ) {
    list = list.filter((inv) => {
      const itemsText = (inv.items || []).map((it) => `${it.details} ${it.total} ${it.qty}`).join(" ");
      const hay = `${inv.title} #${inv.serialNumber} ${formatFreeInvoiceDateShort(inv.updatedAt)} ${itemsText}`;
      const normHay = typeof normalizeArabic === "function" ? normalizeArabic(hay) : hay.toLowerCase();
      return normHay.includes(normQ);
    });
  }

  list.sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
    if (freeInvoicesSortMode === "title") {
      return String(a.title || "").localeCompare(String(b.title || ""), "ar");
    }
    if (freeInvoicesSortMode === "total_desc") {
      const ta = computedMap.get(a.id)?.totalAmount || 0;
      const tb = computedMap.get(b.id)?.totalAmount || 0;
      if (tb !== ta) return tb - ta;
    }
    return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
  });

  visibleFreeInvoiceListIds = list.map((f) => f.id);

  if (summaryLabel) {
    summaryLabel.textContent = normQ
      ? `نتائج البحث: ${list.length} من ${freeInvoices.length}`
      : `صفوف مصغرة • ${freeInvoices.length} فاتورة`;
  }

  tbody.innerHTML = "";
  if (freeInvoices.length === 0) {
    if (listSheet) listSheet.classList.add("hidden");
    emptyBox.classList.remove("hidden");
    if (emptyTitle) emptyTitle.textContent = "لا توجد فواتير حرة بعد";
    if (emptySub) emptySub.textContent = "أنشئ فاتورة حرة وأدخل القيمة الإجمالية والكمية والتفاصيل ليتم استنتاج سعر الوحدة تلقائياً.";
    if (emptyBtn) {
      emptyBtn.textContent = "+ إنشاء أول فاتورة حرة";
      emptyBtn.onclick = () => createNewFreeInvoiceAndOpen(false);
    }
    updateFreeInvoicesListSelectionUi();
    return;
  }

  if (list.length === 0) {
    if (listSheet) listSheet.classList.add("hidden");
    emptyBox.classList.remove("hidden");
    if (emptyTitle) emptyTitle.textContent = normQ ? "لا توجد فاتورة مطابقة للبحث" : "لا توجد فواتير في هذا التبويب";
    if (emptySub) emptySub.textContent = normQ ? `لم يتم العثور على نتائج لـ «${rawQ}».` : "جرّب العودة لتبويب الأحدث أو إضافة فاتورة حرة جديدة.";
    if (emptyBtn) {
      emptyBtn.textContent = normQ ? "مسح البحث" : "عرض الكل";
      emptyBtn.onclick = () => (normQ ? clearFreeInvoicesSearch() : setFreeInvoicesSortMode("recent"));
    }
    updateFreeInvoicesListSelectionUi();
    return;
  }

  emptyBox.classList.add("hidden");
  if (listSheet) listSheet.classList.remove("hidden");

  const frag = document.createDocumentFragment();
  list.forEach((inv) => {
    const totals = computedMap.get(inv.id) || computeFreeInvoiceTotals(inv);
    frag.appendChild(createFreeInvoiceListRowElement(inv, totals, rawQ));
  });

  tbody.appendChild(frag);
  if (listScrollPane && savedScrollTop > 0) {
    listScrollPane.scrollTop = savedScrollTop;
  }
  updateFreeInvoicesListSelectionUi();
}

function updateFreeInvoicesListSelectionUi() {
  const bar = document.getElementById("freeInvoicesListSelectionBar");
  const countLabel = document.getElementById("freeInvoicesSelectedCountLabel");
  const toggleBtn = document.getElementById("freeInvoicesListSelectToggleBtn");
  if (toggleBtn) {
    toggleBtn.classList.toggle("is-active", freeInvoicesListSelectionMode);
    toggleBtn.textContent = freeInvoicesListSelectionMode ? "إلغاء التحديد" : "تحديد";
  }
  if (!bar) return;
  if (!freeInvoicesListSelectionMode) {
    bar.classList.add("hidden");
    return;
  }
  bar.classList.remove("hidden");
  if (countLabel) {
    countLabel.textContent = `تم تحديد ${selectedFreeInvoiceIds.size} فاتورة`;
  }
}

function toggleFreeInvoicesListSelectionMode() {
  if (freeInvoicesListSelectionMode) {
    clearFreeInvoicesListSelectionMode();
    return;
  }
  freeInvoicesListSelectionMode = true;
  selectedFreeInvoiceIds.clear();
  syncFreeInvoicesListRowStates();
}

function clearFreeInvoicesListSelectionMode() {
  if (!freeInvoicesListSelectionMode && selectedFreeInvoiceIds.size === 0) return;
  freeInvoicesListSelectionMode = false;
  selectedFreeInvoiceIds.clear();
  syncFreeInvoicesListRowStates();
}

function toggleFreeInvoiceListSelection(invId) {
  if (!invId) return;
  if (selectedFreeInvoiceIds.has(invId)) {
    selectedFreeInvoiceIds.delete(invId);
  } else {
    selectedFreeInvoiceIds.add(invId);
  }
  if (selectedFreeInvoiceIds.size === 0) {
    freeInvoicesListSelectionMode = false;
  }
  syncFreeInvoicesListRowStates();
}

function selectAllVisibleFreeInvoices() {
  if (!freeInvoicesListSelectionMode) freeInvoicesListSelectionMode = true;
  if (visibleFreeInvoiceListIds.length === 0) return;
  const allSelected = visibleFreeInvoiceListIds.every((id) => selectedFreeInvoiceIds.has(id));
  if (allSelected) {
    selectedFreeInvoiceIds.clear();
  } else {
    visibleFreeInvoiceListIds.forEach((id) => selectedFreeInvoiceIds.add(id));
  }
  syncFreeInvoicesListRowStates();
}

async function shareSelectedFreeInvoicesText() {
  const chosen = freeInvoices.filter((f) => selectedFreeInvoiceIds.has(f.id));
  if (chosen.length === 0) {
    showToast("حدّد فاتورة واحدة على الأقل للمشاركة");
    return;
  }
  if (chosen.length === 1) {
    await shareFreeInvoiceText(chosen[0]);
    return;
  }
  let gTotal = 0;
  const lines = ["ملخص الفواتير الحرة المحددة:", "--------------------"];
  chosen.forEach((inv) => {
    const t = computeFreeInvoiceTotals(inv);
    gTotal += t.totalAmount;
    lines.push(`#${inv.serialNumber} ${inv.title} | البنود: ${t.itemCount} | الكمية: ${formatFreeInvoiceQty(t.totalQty)} | الإجمالي: ${formatFreeInvoiceMoney(t.totalAmount)}`);
  });
  lines.push("--------------------");
  lines.push(`الإجمالي الكلي: ${formatFreeInvoiceMoney(roundFreeInvoiceAmount(gTotal))}`);
  await shareOrCopyFreeInvoiceText(`ملخص ${chosen.length} فواتير حرة`, lines.join("\n"));
}

function deleteSelectedFreeInvoicesBatch() {
  const chosen = freeInvoices.filter((f) => selectedFreeInvoiceIds.has(f.id));
  if (chosen.length === 0) {
    showToast("حدّد فاتورة واحدة على الأقل للحذف");
    return;
  }
  openConfirmModal({
    title: "حذف الفواتير الحرة المحددة",
    message: `هل تريد حذف ${chosen.length} من الفواتير الحرة المحددة؟`,
    approveText: `حذف (${chosen.length})`,
    isDanger: true,
    onConfirm: async () => {
      const snapshot = JSON.parse(JSON.stringify(chosen));
      const idsToDel = new Set(chosen.map((f) => f.id));
      freeInvoices = freeInvoices.filter((f) => !idsToDel.has(f.id));
      if (activeFreeInvoiceId && idsToDel.has(activeFreeInvoiceId)) {
        activeFreeInvoiceId = freeInvoices[0] ? freeInvoices[0].id : null;
      }
      clearFreeInvoicesListSelectionMode();
      await saveFreeInvoicesToStorage(true);
      renderInvoicesSectionView();
      showToast(`تم حذف ${snapshot.length} فاتورة`, "تراجع", async () => {
        const restored = snapshot.map((f) => normalizeFreeInvoice(f, f.serialNumber));
        freeInvoices = [...restored, ...freeInvoices];
        await saveFreeInvoicesToStorage(true);
        renderInvoicesSectionView();
      });
    }
  });
}

/* ---------------- إدارة الفاتورة الحرة الفردية والإدخال الثابت ---------------- */

function createNewFreeInvoiceAndOpen(focusTitle = false) {
  lastFreeInvoiceSerialNumber = Math.max(
    lastFreeInvoiceSerialNumber,
    freeInvoices.reduce((m, f) => Math.max(m, Number(f.serialNumber) || 0), 0)
  ) + 1;
  const now = Date.now();
  const inv = normalizeFreeInvoice({
    id: generateFreeInvoiceId(),
    serialNumber: lastFreeInvoiceSerialNumber,
    title: `فاتورة حرة ${lastFreeInvoiceSerialNumber}`,
    createdAt: now,
    updatedAt: now,
    items: []
  }, lastFreeInvoiceSerialNumber);

  freeInvoices.unshift(inv);
  activeFreeInvoiceId = inv.id;
  invoicesSectionTab = "free_invoices";
  freeInvoiceSubView = "editor";
  freeInvoicesListSelectionMode = false;
  selectedFreeInvoiceIds.clear();
  freeInvoiceRowsSelectionMode = false;
  selectedFreeInvoiceRowIds.clear();
  resetFreeInvoiceInlineForm(false);
  saveFreeInvoicesToStorage(true);
  renderInvoicesSectionView();
  showToast(`تم إنشاء ${inv.title} (#${inv.serialNumber})`);

  requestAnimationFrame(() => {
    const target = focusTitle
      ? document.getElementById("freeInvoiceTitleInput")
      : document.getElementById("fiInlineTotalInput");
    if (target) {
      target.focus();
      if (focusTitle && typeof target.select === "function") target.select();
    }
  });
}

function openFreeInvoiceById(invId) {
  const inv = freeInvoices.find((f) => f.id === invId);
  if (!inv) return;
  activeFreeInvoiceId = inv.id;
  invoicesSectionTab = "free_invoices";
  freeInvoiceSubView = "editor";
  freeInvoicesListSelectionMode = false;
  selectedFreeInvoiceIds.clear();
  freeInvoiceRowsSelectionMode = false;
  selectedFreeInvoiceRowIds.clear();
  resetFreeInvoiceInlineForm(false);
  renderInvoicesSectionView();
  requestAnimationFrame(() => {
    const scrollPane = document.getElementById("freeInvoiceScrollPane");
    if (scrollPane) scrollPane.scrollTop = 0;
  });
}

function backToFreeInvoicesList() {
  flushSaveFreeInvoices();
  freeInvoiceRowsSelectionMode = false;
  selectedFreeInvoiceRowIds.clear();
  freeInvoiceSubView = "list";
  renderInvoicesSectionView();
}

function handleFreeInvoiceTitleChange() {
  const inv = getActiveFreeInvoice();
  const input = document.getElementById("freeInvoiceTitleInput");
  if (!inv || !input) return;
  const clean = input.value.trim().slice(0, 120);
  inv.title = clean || `فاتورة حرة #${inv.serialNumber}`;
  inv.updatedAt = Date.now();
  scheduleSaveFreeInvoices();
}

function toggleActiveFreeInvoicePinned() {
  const inv = getActiveFreeInvoice();
  if (!inv) return;
  inv.pinned = !Boolean(inv.pinned);
  saveFreeInvoicesToStorage(false);
  renderFreeInvoiceEditor();
  showToast(inv.pinned ? `تم تثبيت ★ ${inv.title}` : `تم إلغاء تثبيت ${inv.title}`);
}

function requestDeleteActiveFreeInvoice() {
  const inv = getActiveFreeInvoice();
  if (!inv) return;
  const count = (inv.items || []).length;
  openConfirmModal({
    title: "حذف الفاتورة الحرة",
    message: `هل تريد حذف «${inv.title}» (#${inv.serialNumber})${count > 0 ? ` مع ${count} بند` : ""}؟`,
    approveText: "حذف الفاتورة",
    isDanger: true,
    onConfirm: async () => {
      const snapshot = JSON.parse(JSON.stringify(inv));
      freeInvoices = freeInvoices.filter((f) => f.id !== inv.id);
      activeFreeInvoiceId = freeInvoices[0] ? freeInvoices[0].id : null;
      freeInvoiceSubView = "list";
      await saveFreeInvoicesToStorage(true);
      renderInvoicesSectionView();
      showToast(`تم حذف ${snapshot.title}`, "تراجع", async () => {
        freeInvoices.unshift(normalizeFreeInvoice(snapshot, snapshot.serialNumber));
        activeFreeInvoiceId = snapshot.id;
        await saveFreeInvoicesToStorage(true);
        renderInvoicesSectionView();
      });
    }
  });
}

function updateFreeInvoiceUnitPricePreview() {
  const totalInput = document.getElementById("fiInlineTotalInput");
  const qtyInput = document.getElementById("fiInlineQtyInput");
  const previewEl = document.getElementById("fiInlineUnitPricePreview");
  if (!previewEl) return;

  const total = parseFreeInvoiceNumber(totalInput ? totalInput.value : "");
  const rawQty = qtyInput ? qtyInput.value.trim() : "";
  const qty = rawQty ? parseFreeInvoiceNumber(rawQty) : 1;

  if (total > 0 && qty > 0) {
    const unit = computeFreeInvoiceUnitPrice(total, qty);
    previewEl.textContent = `الوحدة: ${formatFreeInvoiceMoney(unit, 3)}`;
    previewEl.classList.add("has-value");
  } else {
    previewEl.textContent = "الوحدة: —";
    previewEl.classList.remove("has-value");
  }
}

function initFreeInvoiceInlineListeners() {
  if (freeInvoiceInlineListenersBound) return;
  const totalInput = document.getElementById("fiInlineTotalInput");
  const qtyInput = document.getElementById("fiInlineQtyInput");
  const detInput = document.getElementById("fiInlineDetailsInput");
  if (!totalInput && !qtyInput && !detInput) return;
  freeInvoiceInlineListenersBound = true;

  [totalInput, qtyInput].forEach((el) => {
    if (!el) return;
    el.addEventListener("input", updateFreeInvoiceUnitPricePreview);
  });

  if (totalInput) {
    totalInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (qtyInput) {
          qtyInput.focus();
          if (typeof qtyInput.select === "function") qtyInput.select();
        } else {
          saveFreeInvoiceInlineItem();
        }
      }
    });
  }
  if (qtyInput) {
    qtyInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (detInput) detInput.focus();
        else saveFreeInvoiceInlineItem();
      }
    });
  }
  if (detInput) {
    detInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        saveFreeInvoiceInlineItem();
      }
    });
  }
}

function showFreeInvoiceFeedback(message) {
  const chip = document.getElementById("fiInlineFeedbackChip");
  if (!chip) return;
  if (freeInvoiceFeedbackTimer) {
    clearTimeout(freeInvoiceFeedbackTimer);
    freeInvoiceFeedbackTimer = null;
  }
  if (!message) {
    chip.classList.add("hidden");
    chip.textContent = "";
    return;
  }
  chip.textContent = message;
  chip.classList.remove("hidden");
  freeInvoiceFeedbackTimer = setTimeout(() => {
    freeInvoiceFeedbackTimer = null;
    chip.classList.add("hidden");
  }, 3200);
}

function flashFreeInvoiceSaveButton(labelText) {
  const saveBtn = document.getElementById("fiInlineSaveBtn");
  if (!saveBtn) return;
  if (freeInvoiceSuccessBtnTimer) {
    clearTimeout(freeInvoiceSuccessBtnTimer);
    freeInvoiceSuccessBtnTimer = null;
  }
  saveBtn.textContent = labelText;
  saveBtn.classList.add("is-added-flash");
  freeInvoiceSuccessBtnTimer = setTimeout(() => {
    freeInvoiceSuccessBtnTimer = null;
    saveBtn.classList.remove("is-added-flash");
    if (!activeFreeInvoiceInlineItemId) {
      saveBtn.textContent = "+ إضافة صنف";
    }
  }, 1400);
}

function resetFreeInvoiceInlineForm(focusTotal = false) {
  activeFreeInvoiceInlineItemId = null;
  if (freeInvoiceSuccessBtnTimer) {
    clearTimeout(freeInvoiceSuccessBtnTimer);
    freeInvoiceSuccessBtnTimer = null;
  }
  const card = document.getElementById("freeInvoiceInlineEntryCard");
  const banner = document.getElementById("fiInlineEditingBanner");
  const totalInput = document.getElementById("fiInlineTotalInput");
  const qtyInput = document.getElementById("fiInlineQtyInput");
  const detInput = document.getElementById("fiInlineDetailsInput");
  const saveBtn = document.getElementById("fiInlineSaveBtn");

  if (card) card.classList.remove("is-editing");
  if (banner) banner.classList.add("hidden");
  if (totalInput) totalInput.value = "";
  if (qtyInput) qtyInput.value = "";
  if (detInput) detInput.value = "";
  if (saveBtn) {
    saveBtn.classList.remove("is-added-flash");
    saveBtn.textContent = "+ إضافة صنف";
  }
  updateFreeInvoiceUnitPricePreview();
  syncFreeInvoiceRowStates();

  if (focusTotal && totalInput) {
    requestAnimationFrame(() => totalInput.focus());
  }
}

function loadItemIntoFreeInvoiceInlineForm(itemId) {
  const inv = getActiveFreeInvoice();
  if (!inv) return;
  const existing = (inv.items || []).find((it) => it.id === itemId);
  if (!existing) {
    resetFreeInvoiceInlineForm(true);
    return;
  }

  activeFreeInvoiceInlineItemId = existing.id;
  if (freeInvoiceSuccessBtnTimer) {
    clearTimeout(freeInvoiceSuccessBtnTimer);
    freeInvoiceSuccessBtnTimer = null;
  }
  if (freeInvoiceRowsSelectionMode) {
    freeInvoiceRowsSelectionMode = false;
    selectedFreeInvoiceRowIds.clear();
  }

  const card = document.getElementById("freeInvoiceInlineEntryCard");
  const banner = document.getElementById("fiInlineEditingBanner");
  const totalInput = document.getElementById("fiInlineTotalInput");
  const qtyInput = document.getElementById("fiInlineQtyInput");
  const detInput = document.getElementById("fiInlineDetailsInput");
  const saveBtn = document.getElementById("fiInlineSaveBtn");
  const topPane = document.getElementById("freeInvoiceStickyTop");

  if (card) card.classList.add("is-editing");
  if (banner) banner.classList.remove("hidden");
  if (totalInput) totalInput.value = existing.total ? String(existing.total) : "";
  if (qtyInput) qtyInput.value = existing.qty ? String(existing.qty) : "1";
  if (detInput) detInput.value = existing.details || "";
  if (saveBtn) {
    saveBtn.classList.remove("is-added-flash");
    saveBtn.textContent = "✓ حفظ التعديل";
  }
  updateFreeInvoiceUnitPricePreview();
  syncFreeInvoiceRowStates();

  requestAnimationFrame(() => {
    if (topPane) topPane.scrollTop = topPane.scrollHeight;
    if (totalInput) {
      totalInput.focus();
      if (typeof totalInput.select === "function") totalInput.select();
    }
  });
}

function buildFreeInvoiceItemCellsHtml(item) {
  const unitPrice = computeFreeInvoiceUnitPrice(item.total, item.qty);
  const detHtml = item.details
    ? `<span class="sup-tx-details-txt">${escapeHtml(item.details)}</span>`
    : `<span class="sup-tx-details-txt is-muted">—</span>`;
  return `
    <td class="col-fi-total">${escapeHtml(formatFreeInvoiceMoney(item.total))}</td>
    <td class="col-fi-qty">${escapeHtml(formatFreeInvoiceQty(item.qty))}</td>
    <td class="col-fi-details">${detHtml}</td>
    <td class="col-fi-unit">
      <span class="fi-unit-pill">${unitPrice > 0 ? escapeHtml(formatFreeInvoiceMoney(unitPrice, 2)) : "—"}</span>
    </td>
  `;
}

function createFreeInvoiceItemRowElement(item) {
  const tr = document.createElement("tr");
  const isSelected = freeInvoiceRowsSelectionMode && selectedFreeInvoiceRowIds.has(item.id);
  const isEditing = activeFreeInvoiceInlineItemId === item.id;
  tr.className = "filled-row supplier-tx-row"
    + (isSelected ? " is-row-selected" : "")
    + (isEditing ? " is-row-editing" : "");
  tr.dataset.rowId = item.id;
  tr.setAttribute("tabindex", "0");
  tr.setAttribute("role", "button");
  tr.setAttribute("aria-label", `بند ${item.details || "بدون تفاصيل"}`);
  tr.innerHTML = buildFreeInvoiceItemCellsHtml(item);
  return tr;
}

function updateFreeInvoiceTotalsDom(inv) {
  if (!inv) return null;
  const totals = computeFreeInvoiceTotals(inv);
  const sumCountEl = document.getElementById("fiSummaryItemsCount");
  const sumQtyEl = document.getElementById("fiSummaryTotalQty");
  const sumTotalEl = document.getElementById("fiSummaryTotalAmount");
  const footerCountEl = document.getElementById("fiFooterItemsCount");
  const footerQtyEl = document.getElementById("fiFooterTotalQty");
  const footerTotalEl = document.getElementById("fiFooterTotalAmount");
  if (sumCountEl) sumCountEl.textContent = String(totals.itemCount);
  if (sumQtyEl) sumQtyEl.textContent = formatFreeInvoiceQty(totals.totalQty);
  if (sumTotalEl) sumTotalEl.textContent = formatFreeInvoiceMoney(totals.totalAmount);
  if (footerCountEl) footerCountEl.textContent = String(totals.itemCount);
  if (footerQtyEl) footerQtyEl.textContent = formatFreeInvoiceQty(totals.totalQty);
  if (footerTotalEl) footerTotalEl.textContent = formatFreeInvoiceMoney(totals.totalAmount);
  visibleFreeInvoiceRowIds = totals.rowsNewestFirst.map((it) => it.id);
  const emptyHint = document.getElementById("freeInvoiceEmptyHint");
  if (emptyHint) {
    emptyHint.classList.toggle("hidden", totals.rowsNewestFirst.length > 0);
  }
  return totals;
}

function initFreeInvoiceEditorTableDelegation(tbody) {
  if (!tbody || freeInvoiceTableDelegationBound) return;
  freeInvoiceTableDelegationBound = true;

  let pressTimer = null;
  let startX = 0;
  let startY = 0;
  let longPressTriggered = false;
  let pressRowId = null;

  const cancelPress = () => {
    if (pressTimer) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
    pressRowId = null;
  };

  tbody.addEventListener("pointerdown", (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    const tr = e.target && e.target.closest ? e.target.closest("tr[data-row-id]") : null;
    if (!tr || !tbody.contains(tr)) return;
    const rowId = tr.dataset.rowId;
    if (!rowId) return;
    longPressTriggered = false;
    startX = e.clientX || 0;
    startY = e.clientY || 0;
    cancelPress();
    pressRowId = rowId;
    pressTimer = setTimeout(() => {
      const targetId = pressRowId;
      pressTimer = null;
      pressRowId = null;
      if (!targetId) return;
      longPressTriggered = true;
      if (!freeInvoiceRowsSelectionMode) {
        freeInvoiceRowsSelectionMode = true;
        selectedFreeInvoiceRowIds.clear();
      }
      toggleFreeInvoiceRowSelection(targetId);
    }, 420);
  });

  tbody.addEventListener("pointermove", (e) => {
    if (!pressTimer) return;
    if (Math.abs((e.clientX || 0) - startX) > 10 || Math.abs((e.clientY || 0) - startY) > 10) {
      cancelPress();
    }
  });

  tbody.addEventListener("pointerup", cancelPress);
  tbody.addEventListener("pointercancel", cancelPress);
  tbody.addEventListener("contextmenu", (e) => {
    if (e.target && e.target.closest && e.target.closest("tr[data-row-id]")) {
      e.preventDefault();
    }
  });

  tbody.addEventListener("click", (e) => {
    const tr = e.target && e.target.closest ? e.target.closest("tr[data-row-id]") : null;
    if (!tr || !tbody.contains(tr)) return;
    const rowId = tr.dataset.rowId;
    if (!rowId) return;
    if (longPressTriggered) {
      longPressTriggered = false;
      e.preventDefault();
      return;
    }
    if (freeInvoiceRowsSelectionMode) {
      e.preventDefault();
      toggleFreeInvoiceRowSelection(rowId);
      return;
    }
    loadItemIntoFreeInvoiceInlineForm(rowId);
  });

  tbody.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const tr = e.target && e.target.closest ? e.target.closest("tr[data-row-id]") : null;
    if (!tr || !tbody.contains(tr)) return;
    const rowId = tr.dataset.rowId;
    if (!rowId) return;
    e.preventDefault();
    if (freeInvoiceRowsSelectionMode) {
      toggleFreeInvoiceRowSelection(rowId);
    } else {
      loadItemIntoFreeInvoiceInlineForm(rowId);
    }
  });
}

function syncFreeInvoiceRowStates() {
  const tbody = document.getElementById("freeInvoiceTableBody");
  if (tbody) {
    const rows = tbody.querySelectorAll("tr[data-row-id]");
    rows.forEach((tr) => {
      const id = tr.dataset.rowId;
      tr.classList.toggle("is-row-selected", freeInvoiceRowsSelectionMode && selectedFreeInvoiceRowIds.has(id));
      tr.classList.toggle("is-row-editing", activeFreeInvoiceInlineItemId === id);
    });
  }
  updateFreeInvoiceRowsSelectionUi();
}

async function saveFreeInvoiceInlineItem() {
  if (freeInvoiceInlineSubmitLock) return;
  const inv = getActiveFreeInvoice();
  if (!inv) return;

  const totalInput = document.getElementById("fiInlineTotalInput");
  const qtyInput = document.getElementById("fiInlineQtyInput");
  const detInput = document.getElementById("fiInlineDetailsInput");
  const saveBtn = document.getElementById("fiInlineSaveBtn");
  const scrollPane = document.getElementById("freeInvoiceScrollPane");

  const total = roundFreeInvoiceAmount(parseFreeInvoiceNumber(totalInput ? totalInput.value : ""));
  const rawQty = qtyInput ? qtyInput.value.trim() : "";
  const qtyParsed = rawQty ? parseFreeInvoiceNumber(rawQty) : 1;
  const qty = qtyParsed > 0 ? Math.round(qtyParsed * 1000) / 1000 : 1;
  const details = detInput ? detInput.value.trim() : "";

  if (rawQty && qtyParsed <= 0) {
    showToast("أدخل كمية صحيحة أكبر من صفر");
    if (qtyInput) qtyInput.focus();
    return;
  }

  if (total <= 0 && !details) {
    showToast("أدخل القيمة الإجمالية أو تفاصيل الصنف");
    if (totalInput) totalInput.focus();
    return;
  }

  freeInvoiceInlineSubmitLock = true;
  if (saveBtn) saveBtn.disabled = true;

  try {
    const now = Date.now();
    if (!Array.isArray(inv.items)) inv.items = [];
    const wasEditId = activeFreeInvoiceInlineItemId;
    let savedItem = null;
    let editedIdx = -1;

    if (wasEditId) {
      editedIdx = inv.items.findIndex((it) => it.id === wasEditId);
      if (editedIdx >= 0) {
        savedItem = normalizeFreeInvoiceItem({
          ...inv.items[editedIdx],
          details,
          qty,
          total,
          updatedAt: now
        }, inv.items[editedIdx].createdAt || now);
        inv.items[editedIdx] = savedItem;
      }
    }

    if (!savedItem) {
      savedItem = normalizeFreeInvoiceItem({
        id: generateFreeInvoiceItemId(),
        details,
        qty,
        total,
        createdAt: now,
        updatedAt: now
      }, now);
      inv.items.push(savedItem);
    }

    inv.updatedAt = now;
    const savedScrollTop = scrollPane ? scrollPane.scrollTop : 0;
    resetFreeInvoiceInlineForm(true);

    const tbody = document.getElementById("freeInvoiceTableBody");
    if (tbody) {
      initFreeInvoiceEditorTableDelegation(tbody);
      if (wasEditId && editedIdx >= 0) {
        const existingRow = tbody.querySelector(`tr[data-row-id="${CSS && CSS.escape ? CSS.escape(savedItem.id) : savedItem.id}"]`);
        if (existingRow) {
          existingRow.innerHTML = buildFreeInvoiceItemCellsHtml(savedItem);
          existingRow.setAttribute("aria-label", `بند ${savedItem.details || "بدون تفاصيل"}`);
          updateFreeInvoiceTotalsDom(inv);
          updateFreeInvoiceRowsSelectionUi();
        } else {
          renderFreeInvoiceEditor();
        }
      } else {
        const newRow = createFreeInvoiceItemRowElement(savedItem);
        tbody.insertBefore(newRow, tbody.firstChild);
        updateFreeInvoiceTotalsDom(inv);
        updateFreeInvoiceRowsSelectionUi();
      }
    } else {
      renderFreeInvoiceEditor();
    }

    if (scrollPane && savedScrollTop > 0) {
      scrollPane.scrollTop = savedScrollTop;
    }

    flashFreeInvoiceSaveButton(wasEditId && editedIdx >= 0 ? "✓ تم التحديث" : "✓ تمت الإضافة");
    const unitLabel = savedItem.unitPrice > 0 ? formatFreeInvoiceMoney(savedItem.unitPrice, 2) : "—";
    showFreeInvoiceFeedback(
      wasEditId && editedIdx >= 0
        ? `✓ تم تحديث «${savedItem.details || "صنف"}» — سعر الوحدة: ${unitLabel}`
        : `✓ تمت إضافة «${savedItem.details || "صنف"}» — سعر الوحدة: ${unitLabel}`
    );

    await saveFreeInvoicesToStorage(true);
    updateFreeInvoicesCountBadges();
    showToast(wasEditId && editedIdx >= 0 ? "تم تحديث البند واستنتاج سعر الوحدة" : "تمت إضافة البند بنجاح");
  } finally {
    freeInvoiceInlineSubmitLock = false;
    if (saveBtn) saveBtn.disabled = false;
  }
}

function deleteActiveEditingFreeInvoiceItem() {
  const inv = getActiveFreeInvoice();
  const itemId = activeFreeInvoiceInlineItemId;
  if (!inv || !itemId) return;
  const targetItem = (inv.items || []).find((it) => it.id === itemId);
  if (!targetItem) {
    resetFreeInvoiceInlineForm(false);
    return;
  }
  openConfirmModal({
    title: "حذف البند",
    message: `هل تريد حذف «${targetItem.details || "هذا البند"}»؟`,
    approveText: "حذف",
    isDanger: true,
    onConfirm: async () => {
      const snapshot = JSON.parse(JSON.stringify(targetItem));
      inv.items = (inv.items || []).filter((it) => it.id !== itemId);
      inv.updatedAt = Date.now();
      resetFreeInvoiceInlineForm(false);
      await saveFreeInvoicesToStorage(true);
      renderFreeInvoiceEditor();
      showToast("تم حذف البند", "تراجع", async () => {
        const targetInv = freeInvoices.find((f) => f.id === inv.id);
        if (!targetInv) return;
        targetInv.items.push(normalizeFreeInvoiceItem(snapshot, snapshot.createdAt));
        targetInv.updatedAt = Date.now();
        await saveFreeInvoicesToStorage(true);
        renderFreeInvoiceEditor();
      });
    }
  });
}

function renderFreeInvoiceEditor() {
  const inv = getActiveFreeInvoice();
  if (!inv) {
    freeInvoiceSubView = "list";
    renderFreeInvoicesList();
    return;
  }

  initFreeInvoiceInlineListeners();
  updateFreeInvoiceUnitPricePreview();

  const serialBadge = document.getElementById("activeFreeInvoiceSerialBadge");
  const titleInput = document.getElementById("freeInvoiceTitleInput");
  const pinBtn = document.getElementById("editorPinFreeInvoiceBtn");
  const tbody = document.getElementById("freeInvoiceTableBody");
  const scrollPane = document.getElementById("freeInvoiceScrollPane");

  const savedScrollTop = scrollPane ? scrollPane.scrollTop : 0;

  if (serialBadge) serialBadge.textContent = `#${inv.serialNumber}`;
  if (titleInput && document.activeElement !== titleInput) {
    titleInput.value = inv.title;
  }
  if (pinBtn) {
    pinBtn.classList.toggle("is-pin-active", Boolean(inv.pinned));
    pinBtn.textContent = inv.pinned ? "★" : "☆";
  }

  const totals = updateFreeInvoiceTotalsDom(inv);

  if (!tbody) return;
  initFreeInvoiceEditorTableDelegation(tbody);
  tbody.innerHTML = "";

  if (!totals || totals.rowsNewestFirst.length === 0) {
    updateFreeInvoiceRowsSelectionUi();
    return;
  }

  const frag = document.createDocumentFragment();
  totals.rowsNewestFirst.forEach((item) => {
    frag.appendChild(createFreeInvoiceItemRowElement(item));
  });

  tbody.appendChild(frag);
  if (scrollPane && savedScrollTop > 0) {
    scrollPane.scrollTop = savedScrollTop;
  }
  updateFreeInvoiceRowsSelectionUi();
}

/* ---------------- تحديد صفوف الفاتورة الحرة وحذفها ومشاركتها ---------------- */

function updateFreeInvoiceRowsSelectionUi() {
  const bar = document.getElementById("freeInvoiceRowsSelectionBar");
  const entryCard = document.getElementById("freeInvoiceInlineEntryCard");
  const countLabel = document.getElementById("fiRowsSelectedCountLabel");
  const toggleBtn = document.getElementById("fiEditorSelectToggleBtn");

  if (toggleBtn) {
    toggleBtn.classList.toggle("is-active", freeInvoiceRowsSelectionMode);
    toggleBtn.textContent = freeInvoiceRowsSelectionMode ? "إلغاء" : "تحديد";
  }

  if (!bar) return;
  if (!freeInvoiceRowsSelectionMode) {
    bar.classList.add("hidden");
    if (entryCard) entryCard.classList.remove("hidden");
    return;
  }

  bar.classList.remove("hidden");
  if (entryCard) entryCard.classList.add("hidden");
  if (countLabel) {
    countLabel.textContent = `تم تحديد ${selectedFreeInvoiceRowIds.size} بند`;
  }
}

function toggleFreeInvoiceRowsSelectionMode() {
  if (freeInvoiceRowsSelectionMode) {
    clearFreeInvoiceRowsSelectionMode();
    return;
  }
  freeInvoiceRowsSelectionMode = true;
  selectedFreeInvoiceRowIds.clear();
  syncFreeInvoiceRowStates();
}

function clearFreeInvoiceRowsSelectionMode() {
  if (!freeInvoiceRowsSelectionMode && selectedFreeInvoiceRowIds.size === 0) return;
  freeInvoiceRowsSelectionMode = false;
  selectedFreeInvoiceRowIds.clear();
  syncFreeInvoiceRowStates();
}

function toggleFreeInvoiceRowSelection(itemId) {
  if (!itemId) return;
  if (selectedFreeInvoiceRowIds.has(itemId)) {
    selectedFreeInvoiceRowIds.delete(itemId);
  } else {
    selectedFreeInvoiceRowIds.add(itemId);
  }
  if (selectedFreeInvoiceRowIds.size === 0) {
    freeInvoiceRowsSelectionMode = false;
  }
  syncFreeInvoiceRowStates();
}

function selectAllFreeInvoiceRows() {
  if (!freeInvoiceRowsSelectionMode) freeInvoiceRowsSelectionMode = true;
  if (visibleFreeInvoiceRowIds.length === 0) return;
  const allSelected = visibleFreeInvoiceRowIds.every((id) => selectedFreeInvoiceRowIds.has(id));
  if (allSelected) {
    selectedFreeInvoiceRowIds.clear();
  } else {
    visibleFreeInvoiceRowIds.forEach((id) => selectedFreeInvoiceRowIds.add(id));
  }
  syncFreeInvoiceRowStates();
}

function getSelectedFreeInvoiceItems() {
  const inv = getActiveFreeInvoice();
  if (!inv) return [];
  const totals = computeFreeInvoiceTotals(inv);
  return totals.rowsNewestFirst.filter((it) => selectedFreeInvoiceRowIds.has(it.id));
}

function deleteSelectedFreeInvoiceRows() {
  const inv = getActiveFreeInvoice();
  if (!inv) return;
  const chosen = getSelectedFreeInvoiceItems();
  if (chosen.length === 0) {
    showToast("حدّد بنداً واحداً على الأقل للحذف");
    return;
  }
  openConfirmModal({
    title: "حذف البنود المحددة",
    message: `هل تريد حذف ${chosen.length} بند من الفاتورة الحرة؟`,
    approveText: `حذف (${chosen.length})`,
    isDanger: true,
    onConfirm: async () => {
      const snapshot = JSON.parse(JSON.stringify(chosen));
      const idsToDel = new Set(chosen.map((it) => it.id));
      inv.items = (inv.items || []).filter((it) => !idsToDel.has(it.id));
      if (activeFreeInvoiceInlineItemId && idsToDel.has(activeFreeInvoiceInlineItemId)) {
        resetFreeInvoiceInlineForm(false);
      }
      inv.updatedAt = Date.now();
      clearFreeInvoiceRowsSelectionMode();
      await saveFreeInvoicesToStorage(true);
      renderFreeInvoiceEditor();
      showToast(`تم حذف ${snapshot.length} بند`, "تراجع", async () => {
        const target = freeInvoices.find((f) => f.id === inv.id);
        if (!target) return;
        snapshot.forEach((it) => target.items.push(normalizeFreeInvoiceItem(it)));
        target.updatedAt = Date.now();
        await saveFreeInvoicesToStorage(true);
        renderFreeInvoiceEditor();
      });
    }
  });
}

/* ---------------- مشاركة النص وإيصال HD (58mm / 80mm) ---------------- */

function formatFreeInvoiceTextForShare(inv, subsetItems = null) {
  const totals = computeFreeInvoiceTotals(inv);
  const rows = Array.isArray(subsetItems) && subsetItems.length > 0 ? subsetItems : totals.rowsNewestFirst;
  let sumTotal = 0;
  let sumQty = 0;
  const lines = [
    `${inv.title} (#${inv.serialNumber})`,
    "--------------------"
  ];
  if (rows.length === 0) {
    lines.push("(لا توجد بنود)");
  } else {
    rows.forEach((it) => {
      const unit = computeFreeInvoiceUnitPrice(it.total, it.qty);
      sumTotal += parseFreeInvoiceNumber(it.total);
      sumQty += parseFreeInvoiceNumber(it.qty);
      lines.push(
        `${it.details || "صنف"} | كمية: ${formatFreeInvoiceQty(it.qty)} | الوحدة: ${formatFreeInvoiceMoney(unit, 3)} | الإجمالي: ${formatFreeInvoiceMoney(it.total)}`
      );
    });
  }
  lines.push("--------------------");
  lines.push(`البنود: ${rows.length} • الكمية: ${formatFreeInvoiceQty(sumQty)} • الإجمالي: ${formatFreeInvoiceMoney(roundFreeInvoiceAmount(sumTotal))}`);
  return lines.join("\n");
}

async function shareOrCopyFreeInvoiceText(title, text) {
  if (window.AndroidBridge && typeof window.AndroidBridge.shareText === "function") {
    try {
      if (window.AndroidBridge.shareText(title, text)) {
        showToast("تم فتح نافذة المشاركة");
        return;
      }
    } catch (_) {}
  }
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ title, text });
      return;
    } catch (err) {
      if (err && err.name === "AbortError") return;
    }
  }
  const copied = typeof copyTextToClipboard === "function" ? await copyTextToClipboard(text) : false;
  showToast(copied ? "تم نسخ الفاتورة للحافظة" : "تعذر المشاركة");
}

async function shareFreeInvoiceText(inv, subsetItems = null) {
  if (!inv) return;
  const text = formatFreeInvoiceTextForShare(inv, subsetItems);
  await shareOrCopyFreeInvoiceText(inv.title, text);
}

async function shareActiveFreeInvoiceText() {
  const inv = getActiveFreeInvoice();
  if (inv) await shareFreeInvoiceText(inv, null);
}

async function shareSelectedFreeInvoiceRowsText() {
  const inv = getActiveFreeInvoice();
  if (!inv) return;
  const chosen = getSelectedFreeInvoiceItems();
  if (chosen.length === 0) {
    showToast("حدّد بنداً واحداً على الأقل للمشاركة");
    return;
  }
  await shareFreeInvoiceText(inv, chosen);
}

async function openActiveFreeInvoiceReceiptPreview() {
  const inv = getActiveFreeInvoice();
  if (!inv) return;
  await openFreeInvoiceReceiptPreview({ invoice: inv, items: null }, 58);
}

async function openSelectedFreeInvoiceMiniReceiptPreview() {
  const inv = getActiveFreeInvoice();
  if (!inv) return;
  const chosen = getSelectedFreeInvoiceItems();
  if (chosen.length === 0) {
    showToast("حدّد بنداً واحداً على الأقل لإصدار إيصال صغير");
    return;
  }
  await openFreeInvoiceReceiptPreview({ invoice: inv, items: chosen }, 58);
}

async function openFreeInvoiceReceiptPreview(options, requestedPaperMm = 58) {
  if (!options || !options.invoice) return;
  const paperMm = requestedPaperMm === 80 ? 80 : 58;
  if (typeof currentPreviewNoteObject !== "undefined") currentPreviewNoteObject = null;
  window.currentPreviewSupplierObject = null;
  window.currentPreviewSupplierMiniOptions = null;
  window.currentPreviewFreeInvoiceOptions = options;
  if (typeof currentPreviewPaperMm !== "undefined") currentPreviewPaperMm = paperMm;
  if (typeof updateImagePaperSwitchButtons === "function") updateImagePaperSwitchButtons(paperMm);

  try {
    const rendered = await generateHdFreeInvoicePng(options.invoice, options.items, paperMm);
    if (typeof currentGeneratedImageState !== "undefined") {
      currentGeneratedImageState = rendered;
    }
    const imgEl = document.getElementById("receiptImagePreviewImg");
    const dimsEl = document.getElementById("receiptImageDimsBadge");
    if (imgEl) imgEl.src = rendered.dataUrl;
    if (dimsEl) dimsEl.textContent = `فاتورة حرة ${paperMm}mm • ${rendered.width}×${rendered.height}`;
    const backdrop = document.getElementById("receiptImageModalBackdrop");
    if (backdrop) backdrop.classList.remove("hidden");
  } catch (err) {
    console.error("openFreeInvoiceReceiptPreview error:", err);
    showToast("تعذر توليد صورة الفاتورة");
  }
}

async function generateHdFreeInvoicePng(inv, subsetItems = null, requestedPaperMm = 58) {
  if (document.fonts && document.fonts.ready) {
    try { await document.fonts.ready; } catch (_) {}
  }

  const paperMm = Number(requestedPaperMm) >= 70 ? 80 : 58;
  const is80 = paperMm === 80;
  const HD_SCALE = 2;
  const LOGICAL_W = is80 ? 520 : 376;
  const SIDE_PAD = 10;
  const TOP_PAD = 10;
  const BOTTOM_PAD = 10;
  const CONTENT_W = LOGICAL_W - SIDE_PAD * 2;
  const FONT_FAMILY = "'Noto Sans Arabic', 'Tahoma', 'Arial', 'Amiri', sans-serif";
  const storeLabel = typeof getEffectiveStoreName === "function" ? getEffectiveStoreName() : "بقالة العزي";

  const totals = computeFreeInvoiceTotals(inv);
  const rows = Array.isArray(subsetItems) && subsetItems.length > 0 ? subsetItems : totals.rowsNewestFirst;

  const colTotW = Math.round(CONTENT_W * 0.23);
  const colQtyW = Math.round(CONTENT_W * 0.14);
  const colDetW = Math.round(CONTENT_W * 0.40);
  const colUnitW = Math.max(58, CONTENT_W - colTotW - colQtyW - colDetW);

  const rowFont = is80 ? 13 : 11;
  const headFont = is80 ? 12 : 10;
  const lineH = Math.round(rowFont * 1.25);

  const measureCanvas = document.createElement("canvas");
  const mCtx = measureCanvas.getContext("2d");
  mCtx.direction = "rtl";
  mCtx.font = `700 ${rowFont}px ${FONT_FAMILY}`;

  let sumQty = 0;
  let sumTotal = 0;
  const prepared = rows.map((it) => {
    const qty = parseFreeInvoiceNumber(it.qty) || 1;
    const tot = roundFreeInvoiceAmount(parseFreeInvoiceNumber(it.total));
    const unit = computeFreeInvoiceUnitPrice(tot, qty);
    sumQty += qty;
    sumTotal += tot;
    const detTxt = it.details || "—";
    const detLines = typeof wrapCanvasArabicText === "function"
      ? wrapCanvasArabicText(mCtx, detTxt, colDetW - 8)
      : [detTxt];
    const rowH = Math.max(24, detLines.length * lineH + 9);
    return { qty, tot, unit, detLines, rowH };
  });
  sumQty = Math.round(sumQty * 1000) / 1000;
  sumTotal = roundFreeInvoiceAmount(sumTotal);

  const headerH = 44;
  const headRowH = 24;
  const bodyH = prepared.reduce((s, r) => s + r.rowH, 0) || 28;
  const sumH = 38;
  const footerH = 22;
  const LOGICAL_H = TOP_PAD + headerH + headRowH + bodyH + sumH + footerH + BOTTOM_PAD + 8;

  const canvas = document.createElement("canvas");
  canvas.width = LOGICAL_W * HD_SCALE;
  canvas.height = LOGICAL_H * HD_SCALE;
  const ctx = canvas.getContext("2d");
  ctx.scale(HD_SCALE, HD_SCALE);
  ctx.direction = "rtl";

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

  let y = TOP_PAD;
  ctx.fillStyle = "#0f172a";
  ctx.textAlign = "center";
  ctx.font = `700 ${is80 ? 17 : 13.5}px ${FONT_FAMILY}`;
  ctx.fillText(`${storeLabel} • فاتورة حرة`, LOGICAL_W / 2, y + 15);
  ctx.fillStyle = "#0d7a5f";
  ctx.font = `700 ${is80 ? 15 : 12.5}px ${FONT_FAMILY}`;
  ctx.fillText(`#${inv.serialNumber} ${inv.title}`, LOGICAL_W / 2, y + 34);
  y += headerH;

  const rightEdge = SIDE_PAD + CONTENT_W;
  const cols = [
    { label: "الإجمالي", xRight: rightEdge, w: colTotW },
    { label: "الكمية", xRight: rightEdge - colTotW, w: colQtyW },
    { label: "اسم الصنف", xRight: rightEdge - colTotW - colQtyW, w: colDetW },
    { label: "السعر", xRight: rightEdge - colTotW - colQtyW - colDetW, w: colUnitW }
  ];

  ctx.fillStyle = "#f1f5f9";
  ctx.fillRect(SIDE_PAD, y, CONTENT_W, headRowH);
  ctx.strokeStyle = "#0f172a";
  ctx.lineWidth = 1.1;
  ctx.strokeRect(SIDE_PAD, y, CONTENT_W, headRowH + bodyH);
  ctx.fillStyle = "#0f172a";
  ctx.font = `700 ${headFont}px ${FONT_FAMILY}`;
  cols.forEach((c, idx) => {
    ctx.fillText(c.label, c.xRight - c.w / 2, y + headRowH / 2 + 4);
    if (idx > 0) {
      ctx.beginPath();
      ctx.moveTo(c.xRight, y);
      ctx.lineTo(c.xRight, y + headRowH + bodyH);
      ctx.stroke();
    }
  });
  y += headRowH;

  if (prepared.length === 0) {
    ctx.font = `700 ${rowFont}px ${FONT_FAMILY}`;
    ctx.fillStyle = "#64748b";
    ctx.fillText("لا توجد بنود", LOGICAL_W / 2, y + bodyH / 2 + 4);
    y += bodyH;
  } else {
    prepared.forEach((item) => {
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(SIDE_PAD, y + item.rowH);
      ctx.lineTo(SIDE_PAD + CONTENT_W, y + item.rowH);
      ctx.stroke();

      const midY = y + item.rowH / 2 + 4;
      ctx.font = `700 ${rowFont}px ${FONT_FAMILY}`;

      ctx.fillStyle = "#15803d";
      ctx.fillText(formatFreeInvoiceMoney(item.tot), cols[0].xRight - cols[0].w / 2, midY);

      ctx.fillStyle = "#0f172a";
      ctx.fillText(formatFreeInvoiceQty(item.qty), cols[1].xRight - cols[1].w / 2, midY);

      const startDetY = y + (item.rowH - item.detLines.length * lineH) / 2 + lineH - 2;
      item.detLines.forEach((ln, li) => {
        ctx.fillText(ln, cols[2].xRight - cols[2].w / 2, startDetY + li * lineH);
      });

      ctx.fillStyle = "#334155";
      ctx.fillText(item.unit > 0 ? formatFreeInvoiceMoney(item.unit, 2) : "—", cols[3].xRight - cols[3].w / 2, midY);
      y += item.rowH;
    });
  }

  y += 6;
  ctx.fillStyle = "#ecfdf5";
  ctx.strokeStyle = "#0d7a5f";
  ctx.lineWidth = 1;
  ctx.fillRect(SIDE_PAD, y, CONTENT_W, 32);
  ctx.strokeRect(SIDE_PAD, y, CONTENT_W, 32);
  ctx.fillStyle = "#0f172a";
  ctx.font = `700 ${is80 ? 12.5 : 10.5}px ${FONT_FAMILY}`;
  ctx.fillText(
    `الأصناف: ${rows.length}  •  الكمية: ${formatFreeInvoiceQty(sumQty)}  •  الإجمالي: ${formatFreeInvoiceMoney(sumTotal)}`,
    LOGICAL_W / 2,
    y + 20
  );
  y += 38;

  ctx.fillStyle = "#475569";
  ctx.font = `700 ${is80 ? 11 : 9.5}px ${FONT_FAMILY}`;
  ctx.fillText(`${formatFreeInvoiceDateShort(Date.now())} • ${storeLabel}`, LOGICAL_W / 2, y + 10);

  const cleanTitle = String(inv.title || "free_invoice").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 32);
  return {
    dataUrl: canvas.toDataURL("image/png"),
    width: canvas.width,
    height: canvas.height,
    fileName: `FreeInvoice_${cleanTitle}_${paperMm}mm.png`,
    title: inv.title
  };
}
