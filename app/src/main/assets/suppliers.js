"use strict";

/* ============================================================================
 *  حسابات الموردين (دفتر عمليات المورد - جدول واحد / شق واحد / أحدث عملية أولاً)
 *  مرتبط بصور الفواتير HD (تخزين داخلي + معرض مصغر + عرض كامل الشاشة + نسخ احتياطي)
 * ============================================================================ */

const SUPPLIERS_META_KEY = "supplierAccounts";
const SUPPLIERS_SERIAL_META_KEY = "lastSupplierSerialNumber";
const SUPPLIERS_INIT_META_KEY = "supplierAccountsInitialized";
const SUPPLIERS_TAB_STORAGE_KEY = "smart_notes_suppliers_section_tab_v1";

let supplierAccounts = [];
let suppliersLoaded = false;
let suppliersLoadPromise = null;
let lastSupplierSerialNumber = 0;
let activeSupplierId = null;

let invoicesSectionTab = "accounts"; // "accounts" | "gallery"
let supplierSubView = "list"; // "list" | "ledger"
let suppliersSortMode = "recent"; // "recent" | "balance_desc" | "pinned" | "with_photos" | "name"
let suppliersSearchQuery = "";
let supplierTxFilterMode = "all"; // "all" | "credit" | "debit" | "with_photos"
let supplierSaveDebounceTimer = null;

let activeSupplierTxModalId = null;
let activeSupplierInlineDraft = {
  txId: null,
  type: "credit",
  dateTs: Date.now(),
  photoIds: []
};
let pendingSupplierPhotoContext = null; // { mode: "inline" } | { mode: "tx", supplierId, txId }
let activeSupplierLinkModalContext = null;

let suppliersListSelectionMode = false;
const selectedSupplierIds = new Set();
let visibleSuppliersRowIds = [];

let supplierTxSelectionMode = false;
const selectedSupplierTxIds = new Set();
let visibleLedgerRowIds = [];
let supplierInlineListenersBound = false;
let supplierInlineSubmitLock = false;
let supplierSuccessBtnTimer = null;
let supplierFeedbackTimer = null;
let suppliersListDelegationBound = false;
let supplierLedgerDelegationBound = false;

/* ---------------- أدوات التنسيق والأرقام والتاريخ ---------------- */

function normalizeSupplierAmount(val) {
  const raw = String(val === undefined || val === null ? "" : val).trim();
  if (!raw) return 0;
  const norm = raw
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٫,]/g, ".");
  const cleaned = norm.replace(/[^0-9.]/g, "");
  if (!cleaned) return 0;
  const parts = cleaned.split(".");
  const normalizedStr = parts.length > 1 ? `${parts[0] || "0"}.${parts.slice(1).join("").slice(0, 2)}` : parts[0];
  const parsed = parseFloat(normalizedStr);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.round(parsed * 100) / 100;
}

function formatSupplierMoney(val) {
  const num = Number(val) || 0;
  const rounded = Math.round(num * 100) / 100;
  try {
    return rounded.toLocaleString("en-US", { maximumFractionDigits: 2 });
  } catch (_) {
    return String(rounded);
  }
}

function formatSupplierDateShort(ts) {
  const d = new Date(Number(ts) || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}/${m}/${day}`;
}

function formatSupplierDateInputValue(ts) {
  const d = new Date(Number(ts) || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseSupplierDateInputValue(dateStr, fallbackTs = Date.now()) {
  const clean = String(dateStr || "").trim();
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return Number(fallbackTs) || Date.now();
  const fallbackDate = new Date(Number(fallbackTs) || Date.now());
  const dt = new Date(
    parseInt(m[1], 10),
    parseInt(m[2], 10) - 1,
    parseInt(m[3], 10),
    fallbackDate.getHours(),
    fallbackDate.getMinutes(),
    fallbackDate.getSeconds()
  );
  const ts = dt.getTime();
  return Number.isFinite(ts) ? ts : (Number(fallbackTs) || Date.now());
}

function formatSupplierTimeShort(ts) {
  const d = new Date(Number(ts) || Date.now());
  let h = d.getHours();
  const min = String(d.getMinutes()).padStart(2, "0");
  const ampm = h >= 12 ? "م" : "ص";
  h = h % 12 || 12;
  return `${h}:${min} ${ampm}`;
}

function generateSupplierId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return "sup_" + crypto.randomUUID();
  }
  return "sup_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

function generateSupplierTxId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return "tx_" + crypto.randomUUID();
  }
  return "tx_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

function sanitizeSupplierPhotoIds(ids) {
  if (!Array.isArray(ids)) return [];
  const out = [];
  const seen = new Set();
  for (const id of ids) {
    const clean = String(id || "").trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function normalizeSupplierTransaction(tx, fallbackTs = Date.now()) {
  const created = Number(tx && tx.createdAt) || Number(tx && tx.dateTs) || fallbackTs;
  const dateTs = Number(tx && tx.dateTs) || created;
  const updated = Number(tx && tx.updatedAt) || created;
  const rawType = String((tx && tx.type) || "").trim().toLowerCase();
  const type = rawType === "debit" || rawType === "عليه" ? "debit" : "credit";
  return {
    id: String((tx && tx.id) || generateSupplierTxId()),
    dateTs,
    amount: normalizeSupplierAmount(tx && tx.amount),
    details: String((tx && tx.details) || "").trim().slice(0, 400),
    type,
    photoIds: sanitizeSupplierPhotoIds(tx && tx.photoIds),
    createdAt: created,
    updatedAt: updated
  };
}

function normalizeSupplierAccount(sup, fallbackSerial = 1) {
  const created = Number(sup && sup.createdAt) || Date.now();
  const updated = Number(sup && sup.updatedAt) || created;
  const serial = Math.max(1, Number(sup && sup.serialNumber) || fallbackSerial);
  const rawName = String((sup && sup.name) || "").trim().slice(0, 120);
  const txs = Array.isArray(sup && sup.transactions)
    ? sup.transactions.map((t) => normalizeSupplierTransaction(t, created))
    : [];
  return {
    id: String((sup && sup.id) || generateSupplierId()),
    serialNumber: serial,
    name: rawName || `مورد #${serial}`,
    phone: String((sup && sup.phone) || "").trim().slice(0, 40),
    notes: String((sup && sup.notes) || "").trim().slice(0, 500),
    pinned: Boolean(sup && sup.pinned),
    createdAt: created,
    updatedAt: updated,
    transactions: txs
  };
}

/* ---------------- حساب الرصيد التراكمي والترتيب الأحدث أولاً ---------------- */

function computeSupplierLedgerData(supplier) {
  const list = Array.isArray(supplier && supplier.transactions) ? supplier.transactions : [];
  const asc = [...list].sort((a, b) => {
    const diffDate = (Number(a.dateTs) || 0) - (Number(b.dateTs) || 0);
    if (diffDate !== 0) return diffDate;
    return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
  });

  let running = 0;
  let totalCredit = 0;
  let totalDebit = 0;

  const withBalAsc = asc.map((tx) => {
    const amt = normalizeSupplierAmount(tx.amount);
    if (tx.type === "debit") {
      totalDebit += amt;
      running -= amt;
    } else {
      totalCredit += amt;
      running += amt;
    }
    const roundedRunning = Math.round(running * 100) / 100;
    return {
      ...tx,
      amount: amt,
      runningBalance: roundedRunning
    };
  });

  const currentBalance = Math.round(running * 100) / 100;
  return {
    totalCredit: Math.round(totalCredit * 100) / 100,
    totalDebit: Math.round(totalDebit * 100) / 100,
    currentBalance,
    direction: currentBalance > 0 ? "credit" : (currentBalance < 0 ? "debit" : "settled"),
    rowsNewestFirst: [...withBalAsc].reverse()
  };
}

function formatBalanceWithLabel(balanceVal) {
  const num = Math.round((Number(balanceVal) || 0) * 100) / 100;
  if (Math.abs(num) < 0.005) return "0 (خالص)";
  const absStr = formatSupplierMoney(Math.abs(num));
  return num > 0 ? `${absStr} له` : `${absStr} عليه`;
}

function getSupplierLastActivityTs(sup) {
  if (!sup) return 0;
  let latest = Number(sup.updatedAt) || Number(sup.createdAt) || 0;
  if (Array.isArray(sup.transactions)) {
    for (const tx of sup.transactions) {
      latest = Math.max(latest, Number(tx.dateTs) || 0, Number(tx.createdAt) || 0);
    }
  }
  return latest;
}

function getSupplierAllPhotoIds(sup) {
  if (!sup || !Array.isArray(sup.transactions)) return [];
  const out = [];
  const seen = new Set();
  const sortedTxs = [...sup.transactions].sort((a, b) => (Number(b.dateTs) || 0) - (Number(a.dateTs) || 0));
  for (const tx of sortedTxs) {
    for (const pid of (tx.photoIds || [])) {
      if (pid && !seen.has(pid)) {
        seen.add(pid);
        out.push(pid);
      }
    }
  }
  return out;
}

function getActiveSupplier() {
  if (!activeSupplierId) return null;
  return supplierAccounts.find((s) => s.id === activeSupplierId) || null;
}

/* ---------------- التحميل والحفظ والترحيل اللطيف من الفواتير القديمة ---------------- */

function ensureSuppliersLoaded() {
  if (suppliersLoaded) return Promise.resolve(supplierAccounts);
  if (suppliersLoadPromise) return suppliersLoadPromise;
  suppliersLoadPromise = loadSupplierAccountsFromStorage().finally(() => {
    suppliersLoadPromise = null;
  });
  return suppliersLoadPromise;
}

async function loadSupplierAccountsFromStorage() {
  try {
    const savedTab = localStorage.getItem(SUPPLIERS_TAB_STORAGE_KEY);
    if (savedTab === "gallery" || savedTab === "accounts" || savedTab === "free_invoices") {
      invoicesSectionTab = savedTab;
    }
  } catch (_) {}

  try {
    const [storedAccounts, storedSerial, initializedFlag] = await Promise.all([
      typeof idbGetMeta === "function" ? idbGetMeta(SUPPLIERS_META_KEY) : Promise.resolve(null),
      typeof idbGetMeta === "function" ? idbGetMeta(SUPPLIERS_SERIAL_META_KEY) : Promise.resolve(0),
      typeof idbGetMeta === "function" ? idbGetMeta(SUPPLIERS_INIT_META_KEY) : Promise.resolve(false)
    ]);

    if (Array.isArray(storedAccounts)) {
      supplierAccounts = storedAccounts.map((s, idx) => normalizeSupplierAccount(s, idx + 1));
    } else {
      supplierAccounts = [];
    }
    const maxExistingSerial = supplierAccounts.reduce((m, s) => Math.max(m, Number(s.serialNumber) || 0), 0);
    lastSupplierSerialNumber = Math.max(Number(storedSerial) || 0, maxExistingSerial);

    // ترحيل اختياري لطيف للفواتير التي كان مسجلاً بها اسم مورد مسبقاً دون حذف أي صورة
    if (!initializedFlag && supplierAccounts.length === 0) {
      if (typeof ensureInvoicesLoaded === "function") {
        await ensureInvoicesLoaded().catch(() => {});
      }
      const invoicesPool = typeof allInvoices !== "undefined" && Array.isArray(allInvoices) ? allInvoices : [];
      const groupedBySupplier = new Map();
      for (const inv of invoicesPool) {
        const supName = String((inv && inv.supplier) || "").trim();
        if (!supName) continue;
        const normKey = typeof normalizeArabic === "function" ? normalizeArabic(supName) : supName.toLowerCase();
        if (!groupedBySupplier.has(normKey)) {
          groupedBySupplier.set(normKey, { name: supName, items: [] });
        }
        groupedBySupplier.get(normKey).items.push(inv);
      }
      if (groupedBySupplier.size > 0) {
        let serial = lastSupplierSerialNumber;
        for (const entry of groupedBySupplier.values()) {
          serial += 1;
          const txs = entry.items.map((inv) => {
            const amt = normalizeSupplierAmount(inv.amount);
            const statusHint = inv.paymentStatus === "paid" ? " (مسددة)" : (inv.paymentStatus === "credit" ? " (آجل)" : "");
            return normalizeSupplierTransaction({
              id: `tx_mig_${inv.id}`,
              dateTs: Number(inv.createdAt) || Date.now(),
              amount: amt,
              details: `${inv.title || `فاتورة #${inv.serialNumber}`}${statusHint}`,
              type: "credit",
              photoIds: [inv.id],
              createdAt: Number(inv.createdAt) || Date.now(),
              updatedAt: Number(inv.updatedAt) || Date.now()
            });
          });
          const latestTs = txs.reduce((m, t) => Math.max(m, t.dateTs), 0) || Date.now();
          supplierAccounts.push(normalizeSupplierAccount({
            id: generateSupplierId(),
            serialNumber: serial,
            name: entry.name,
            createdAt: latestTs,
            updatedAt: latestTs,
            transactions: txs
          }, serial));
        }
        lastSupplierSerialNumber = serial;
      }
      await saveSupplierAccountsToStorage(false);
    }

    suppliersLoaded = true;
  } catch (err) {
    console.error("loadSupplierAccountsFromStorage error:", err);
    supplierAccounts = [];
    suppliersLoaded = true;
  }

  updateSuppliersCountBadges();
  return supplierAccounts;
}

async function saveSupplierAccountsToStorage(updateStatus = true) {
  try {
    if (typeof idbSetMeta === "function") {
      await Promise.all([
        idbSetMeta(SUPPLIERS_META_KEY, supplierAccounts),
        idbSetMeta(SUPPLIERS_SERIAL_META_KEY, lastSupplierSerialNumber),
        idbSetMeta(SUPPLIERS_INIT_META_KEY, true)
      ]);
    }
    if (updateStatus) {
      setSupplierSaveStatus("saved", "تم الحفظ تلقائياً");
    }
  } catch (err) {
    console.error("saveSupplierAccountsToStorage error:", err);
    if (updateStatus) {
      setSupplierSaveStatus("error", "تعذر الحفظ");
    }
  }
  updateSuppliersCountBadges();
  if (typeof syncWarmBootCounts === "function") syncWarmBootCounts();
}

function scheduleSaveSupplierAccounts() {
  setSupplierSaveStatus("saving", "جارٍ الحفظ...");
  if (supplierSaveDebounceTimer) clearTimeout(supplierSaveDebounceTimer);
  supplierSaveDebounceTimer = setTimeout(() => {
    supplierSaveDebounceTimer = null;
    saveSupplierAccountsToStorage(true);
  }, 300);
}

async function flushSaveSupplierAccounts() {
  if (supplierSaveDebounceTimer) {
    clearTimeout(supplierSaveDebounceTimer);
    supplierSaveDebounceTimer = null;
  }
  await saveSupplierAccountsToStorage(true);
}

function setSupplierSaveStatus(state, label) {
  const pill = document.getElementById("supplierSaveStatusPill");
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

function updateSuppliersCountBadges() {
  const navBadge = document.getElementById("invoicesCountNavBadge");
  if (navBadge) {
    navBadge.textContent = String(supplierAccounts.length);
  }
  const supTabBadge = document.getElementById("supTabAccountsCount");
  if (supTabBadge) supTabBadge.textContent = String(supplierAccounts.length);
  const fiTabBadge = document.getElementById("supTabFreeInvoicesCount");
  if (fiTabBadge && typeof freeInvoices !== "undefined") {
    fiTabBadge.textContent = String(freeInvoices.length);
  }
  const galTabBadge = document.getElementById("supTabGalleryCount");
  if (galTabBadge && typeof allInvoices !== "undefined") {
    galTabBadge.textContent = String(allInvoices.length);
  }
  if (typeof markHomeDashboardDirty === "function") {
    markHomeDashboardDirty();
  } else if (typeof renderHomeDashboard === "function") {
    renderHomeDashboard();
  }
}

function removeDeletedInvoiceFromSuppliers(invoiceId) {
  if (!invoiceId || !Array.isArray(supplierAccounts) || supplierAccounts.length === 0) return;
  let changed = false;
  for (const sup of supplierAccounts) {
    for (const tx of (sup.transactions || [])) {
      if (Array.isArray(tx.photoIds) && tx.photoIds.includes(invoiceId)) {
        tx.photoIds = tx.photoIds.filter((id) => id !== invoiceId);
        changed = true;
      }
    }
  }
  if (changed) {
    saveSupplierAccountsToStorage(false);
    if (typeof currentView !== "undefined" && currentView === "invoices") {
      renderInvoicesSectionView();
    }
    if (activeSupplierTxModalId) {
      openSupplierTxGalleryModal(activeSupplierTxModalId);
    }
  }
}

/* ---------------- التبديل بين حسابات الموردين والفاتورة الحرة ومعرض الفواتير ---------------- */

function setInvoicesSectionTab(tab) {
  if (tab === "gallery") invoicesSectionTab = "gallery";
  else if (tab === "free_invoices") invoicesSectionTab = "free_invoices";
  else invoicesSectionTab = "accounts";
  try {
    localStorage.setItem(SUPPLIERS_TAB_STORAGE_KEY, invoicesSectionTab);
  } catch (_) {}
  renderInvoicesSectionView();
}

function renderInvoicesSectionView() {
  const tabsBar = document.getElementById("suppliersSectionTabs");
  const tabAccountsBtn = document.getElementById("supSectionTab_accounts");
  const tabFreeBtn = document.getElementById("supSectionTab_free_invoices");
  const tabGalleryBtn = document.getElementById("supSectionTab_gallery");
  const accountsWrap = document.getElementById("suppliersAccountsSection");
  const freeWrap = document.getElementById("freeInvoicesSection");
  const galleryWrap = document.getElementById("invoicesGallerySection");

  const inLedger = invoicesSectionTab === "accounts" && supplierSubView === "ledger" && Boolean(getActiveSupplier());
  const inFreeEditor = invoicesSectionTab === "free_invoices" &&
    typeof freeInvoiceSubView !== "undefined" && freeInvoiceSubView === "editor" &&
    typeof getActiveFreeInvoice === "function" && Boolean(getActiveFreeInvoice());

  if (tabsBar) tabsBar.classList.toggle("hidden", inLedger || inFreeEditor);
  if (tabAccountsBtn) tabAccountsBtn.classList.toggle("is-active", invoicesSectionTab === "accounts");
  if (tabFreeBtn) tabFreeBtn.classList.toggle("is-active", invoicesSectionTab === "free_invoices");
  if (tabGalleryBtn) tabGalleryBtn.classList.toggle("is-active", invoicesSectionTab === "gallery");

  if (accountsWrap) accountsWrap.classList.toggle("hidden", invoicesSectionTab !== "accounts");
  if (freeWrap) freeWrap.classList.toggle("hidden", invoicesSectionTab !== "free_invoices");
  if (galleryWrap) galleryWrap.classList.toggle("hidden", invoicesSectionTab !== "gallery");

  updateSuppliersCountBadges();

  if (invoicesSectionTab === "gallery") {
    if (typeof renderInvoicesGallery === "function") renderInvoicesGallery();
    return;
  }

  if (invoicesSectionTab === "free_invoices") {
    if (typeof ensureFreeInvoicesLoaded === "function" && typeof freeInvoicesLoaded !== "undefined" && !freeInvoicesLoaded) {
      ensureFreeInvoicesLoaded().then(() => {
        if (invoicesSectionTab === "free_invoices" && typeof renderFreeInvoicesSection === "function") {
          renderFreeInvoicesSection();
        }
      }).catch(() => {});
    }
    if (typeof renderFreeInvoicesSection === "function") renderFreeInvoicesSection();
    return;
  }

  const listView = document.getElementById("suppliersListView");
  const ledgerView = document.getElementById("supplierLedgerView");
  if (inLedger) {
    if (listView) listView.classList.add("hidden");
    if (ledgerView) ledgerView.classList.remove("hidden");
    renderSupplierLedger();
  } else {
    supplierSubView = "list";
    if (ledgerView) ledgerView.classList.add("hidden");
    if (listView) listView.classList.remove("hidden");
    renderSuppliersList();
  }
}

/* ---------------- شاشة قائمة حسابات الموردين (بنفس تصميم قائمة الملاحظات) ---------------- */

function setSuppliersSortMode(mode) {
  const valid = ["recent", "balance_desc", "pinned", "with_photos", "name"];
  if (!valid.includes(mode)) return;
  suppliersSortMode = mode;
  valid.forEach((m) => {
    const btn = document.getElementById(`suppliersSortBtn_${m}`);
    if (btn) btn.classList.toggle("is-active", suppliersSortMode === m);
  });
  renderSuppliersList();
}

function handleSuppliersSearchInput() {
  const input = document.getElementById("suppliersSearchInput");
  const clearBtn = document.getElementById("clearSuppliersSearchBtn");
  suppliersSearchQuery = input ? input.value.trim() : "";
  if (clearBtn) clearBtn.classList.toggle("hidden", !suppliersSearchQuery);
  renderSuppliersList();
}

function clearSuppliersSearch() {
  const input = document.getElementById("suppliersSearchInput");
  if (input) input.value = "";
  suppliersSearchQuery = "";
  const clearBtn = document.getElementById("clearSuppliersSearchBtn");
  if (clearBtn) clearBtn.classList.add("hidden");
  renderSuppliersList();
}

function createSupplierListRowElement(sup, ledger, rawQ = "") {
  const lastTs = getSupplierLastActivityTs(sup);
  const photoCount = getSupplierAllPhotoIds(sup).length;
  const txCount = sup.transactions ? sup.transactions.length : 0;

  const tr = document.createElement("tr");
  const isSelected = suppliersListSelectionMode && selectedSupplierIds.has(sup.id);
  tr.className = "filled-row supplier-list-row" + (isSelected ? " is-row-selected" : "");
  tr.dataset.rowId = sup.id;
  tr.setAttribute("tabindex", "0");
  tr.setAttribute("role", "button");
  tr.setAttribute("aria-label", `فتح حساب ${sup.name}`);

  const balClass = ledger.direction === "credit"
    ? "is-credit"
    : (ledger.direction === "debit" ? "is-debit" : "is-settled");
  const nameHtml = rawQ && typeof highlightSmartMatches === "function"
    ? highlightSmartMatches(sup.name, rawQ)
    : escapeHtml(sup.name);
  const pinIcon = sup.pinned ? `<span style="color:#d97706;font-size:11px;">★</span>` : "";

  tr.innerHTML = `
    <td class="col-sups-name">
      <div class="sups-row-title-line">
        <span class="sups-row-serial">#${sup.serialNumber}</span>
        ${pinIcon}
        <span class="sups-row-name">${nameHtml}</span>
      </div>
      <div class="sups-row-sub">
        <span>${txCount} عملية</span>
        ${photoCount > 0 ? `<span>• 📷 ${photoCount}</span>` : ""}
        <span>• ${escapeHtml(formatSupplierDateShort(lastTs))}</span>
      </div>
    </td>
    <td class="col-sups-credit">${escapeHtml(formatSupplierMoney(ledger.totalCredit))}</td>
    <td class="col-sups-debit">${escapeHtml(formatSupplierMoney(ledger.totalDebit))}</td>
    <td class="col-sups-bal">
      <span class="sups-bal-pill ${balClass}">${escapeHtml(formatBalanceWithLabel(ledger.currentBalance))}</span>
    </td>
  `;
  return tr;
}

function initSuppliersListTableDelegation(tbody) {
  if (!tbody || suppliersListDelegationBound) return;
  suppliersListDelegationBound = true;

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
      if (!suppliersListSelectionMode) {
        suppliersListSelectionMode = true;
        selectedSupplierIds.clear();
      }
      toggleSupplierRowSelection(targetId);
    }, 420);
  });

  tbody.addEventListener("pointermove", (e) => {
    if (!pressTimer) return;
    const dx = Math.abs((e.clientX || 0) - startX);
    const dy = Math.abs((e.clientY || 0) - startY);
    if (dx > 10 || dy > 10) cancelPress();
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
    if (suppliersListSelectionMode) {
      e.preventDefault();
      toggleSupplierRowSelection(rowId);
      return;
    }
    openSupplierById(rowId);
  });

  tbody.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const tr = e.target && e.target.closest ? e.target.closest("tr[data-row-id]") : null;
    if (!tr || !tbody.contains(tr)) return;
    const rowId = tr.dataset.rowId;
    if (!rowId) return;
    e.preventDefault();
    if (suppliersListSelectionMode) {
      toggleSupplierRowSelection(rowId);
    } else {
      openSupplierById(rowId);
    }
  });
}

function syncSuppliersListRowStates() {
  const tbody = document.getElementById("suppliersListTableBody");
  if (tbody) {
    const rows = tbody.querySelectorAll("tr[data-row-id]");
    rows.forEach((tr) => {
      const id = tr.dataset.rowId;
      tr.classList.toggle("is-row-selected", suppliersListSelectionMode && selectedSupplierIds.has(id));
    });
  }
  updateSuppliersListSelectionUi();
}

function renderSuppliersList() {
  const tbody = document.getElementById("suppliersListTableBody");
  const listSheet = document.getElementById("suppliersListTableSheet");
  const listScrollPane = document.getElementById("suppliersListScrollPane");
  const emptyBox = document.getElementById("suppliersEmptyState");
  const emptyTitle = document.getElementById("suppliersEmptyTitle");
  const emptySub = document.getElementById("suppliersEmptySubtitle");
  const emptyBtn = document.getElementById("suppliersEmptyActionBtn");
  const summaryLabel = document.getElementById("suppliersSummaryLabel");
  const globalBar = document.getElementById("suppliersGlobalSummaryBar");
  const openActiveBtn = document.getElementById("suppliersOpenActiveBtn");
  const footerCountEl = document.getElementById("supsFooterCount");
  const footerDateEl = document.getElementById("supsFooterDate");
  const footerNetEl = document.getElementById("supsFooterNetBalance");
  if (!tbody || !emptyBox) return;

  initSuppliersListTableDelegation(tbody);
  const savedScrollTop = listScrollPane ? listScrollPane.scrollTop : 0;

  if (openActiveBtn) {
    openActiveBtn.classList.toggle("hidden", !getActiveSupplier());
  }

  ["recent", "balance_desc", "pinned", "with_photos", "name"].forEach((m) => {
    const btn = document.getElementById(`suppliersSortBtn_${m}`);
    if (btn) btn.classList.toggle("is-active", suppliersSortMode === m);
  });

  // إجماليات كل الموردين
  let grandCredit = 0;
  let grandDebit = 0;
  const computedMap = new Map();
  supplierAccounts.forEach((sup) => {
    const ledger = computeSupplierLedgerData(sup);
    computedMap.set(sup.id, ledger);
    grandCredit += ledger.totalCredit;
    grandDebit += ledger.totalDebit;
  });
  const grandNet = Math.round((grandCredit - grandDebit) * 100) / 100;

  if (globalBar) {
    if (supplierAccounts.length === 0) {
      globalBar.classList.add("hidden");
    } else {
      globalBar.classList.remove("hidden");
      globalBar.textContent = `الموردين: ${supplierAccounts.length}  •  له: ${formatSupplierMoney(grandCredit)}  •  عليه: ${formatSupplierMoney(grandDebit)}  •  الصافي: ${formatBalanceWithLabel(grandNet)}`;
    }
  }

  if (footerCountEl) footerCountEl.textContent = String(supplierAccounts.length);
  if (footerDateEl) footerDateEl.textContent = formatSupplierDateShort(Date.now());
  if (footerNetEl) footerNetEl.textContent = formatBalanceWithLabel(grandNet);

  let list = [...supplierAccounts];
  if (suppliersSortMode === "pinned") {
    list = list.filter((s) => Boolean(s.pinned));
  } else if (suppliersSortMode === "with_photos") {
    list = list.filter((s) => getSupplierAllPhotoIds(s).length > 0);
  }

  const rawQ = suppliersSearchQuery.trim();
  const normQ = typeof normalizeArabic === "function" ? normalizeArabic(rawQ) : rawQ.toLowerCase();
  if (normQ) {
    list = list.filter((sup) => {
      const txText = (sup.transactions || []).map((t) => `${t.details} ${t.amount} ${formatSupplierDateShort(t.dateTs)}`).join(" ");
      const hay = `${sup.name} #${sup.serialNumber} ${sup.phone || ""} ${sup.notes || ""} ${txText}`;
      const normHay = typeof normalizeArabic === "function" ? normalizeArabic(hay) : hay.toLowerCase();
      return normHay.includes(normQ);
    });
  }

  list.sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
    if (suppliersSortMode === "name") {
      return String(a.name || "").localeCompare(String(b.name || ""), "ar");
    }
    if (suppliersSortMode === "balance_desc") {
      const ba = computedMap.get(a.id)?.currentBalance || 0;
      const bb = computedMap.get(b.id)?.currentBalance || 0;
      if (bb !== ba) return bb - ba;
    }
    return getSupplierLastActivityTs(b) - getSupplierLastActivityTs(a);
  });

  visibleSuppliersRowIds = list.map((s) => s.id);

  if (summaryLabel) {
    summaryLabel.textContent = normQ
      ? `نتائج البحث: ${list.length} من ${supplierAccounts.length}`
      : `صفوف مصغرة • ${supplierAccounts.length} مورد`;
  }

  tbody.innerHTML = "";
  if (supplierAccounts.length === 0) {
    if (listSheet) listSheet.classList.add("hidden");
    emptyBox.classList.remove("hidden");
    if (emptyTitle) emptyTitle.textContent = "لا توجد حسابات موردين مسجلة بعد";
    if (emptySub) emptySub.textContent = "أضف أول مورد لمتابعة العمليات (له / عليه) والرصيد وإرفاق صور الفواتير.";
    if (emptyBtn) {
      emptyBtn.textContent = "+ إضافة أول مورد";
      emptyBtn.onclick = () => createNewSupplierAndOpen(true);
    }
    updateSuppliersListSelectionUi();
    return;
  }

  if (list.length === 0) {
    if (listSheet) listSheet.classList.add("hidden");
    emptyBox.classList.remove("hidden");
    if (emptyTitle) emptyTitle.textContent = normQ ? "لا يوجد مورد مطابق للبحث" : "لا توجد حسابات في هذا التبويب";
    if (emptySub) emptySub.textContent = normQ ? `لم يتم العثور على نتائج لـ «${rawQ}».` : "جرّب العودة لتبويب الكل أو إضافة مورد جديد.";
    if (emptyBtn) {
      emptyBtn.textContent = normQ ? "مسح البحث" : "عرض كل الموردين";
      emptyBtn.onclick = () => (normQ ? clearSuppliersSearch() : setSuppliersSortMode("recent"));
    }
    updateSuppliersListSelectionUi();
    return;
  }

  emptyBox.classList.add("hidden");
  if (listSheet) listSheet.classList.remove("hidden");

  const frag = document.createDocumentFragment();
  list.forEach((sup) => {
    const ledger = computedMap.get(sup.id) || computeSupplierLedgerData(sup);
    frag.appendChild(createSupplierListRowElement(sup, ledger, rawQ));
  });

  tbody.appendChild(frag);
  if (listScrollPane && savedScrollTop > 0) {
    listScrollPane.scrollTop = savedScrollTop;
  }
  updateSuppliersListSelectionUi();
}

function updateSuppliersListSelectionUi() {
  const bar = document.getElementById("suppliersListSelectionBar");
  const countLabel = document.getElementById("suppliersSelectedCountLabel");
  const toggleBtn = document.getElementById("suppliersListSelectToggleBtn");
  if (toggleBtn) {
    toggleBtn.classList.toggle("is-active", suppliersListSelectionMode);
    toggleBtn.textContent = suppliersListSelectionMode ? "إلغاء التحديد" : "تحديد";
  }
  if (!bar) return;
  if (!suppliersListSelectionMode) {
    bar.classList.add("hidden");
    return;
  }
  bar.classList.remove("hidden");
  if (countLabel) {
    countLabel.textContent = `تم تحديد ${selectedSupplierIds.size} مورد`;
  }
}

function toggleSuppliersListSelectionMode() {
  if (suppliersListSelectionMode) {
    clearSuppliersListSelectionMode();
    return;
  }
  suppliersListSelectionMode = true;
  selectedSupplierIds.clear();
  syncSuppliersListRowStates();
}

function clearSuppliersListSelectionMode() {
  if (!suppliersListSelectionMode && selectedSupplierIds.size === 0) return;
  suppliersListSelectionMode = false;
  selectedSupplierIds.clear();
  syncSuppliersListRowStates();
}

function toggleSupplierRowSelection(supId) {
  if (!supId) return;
  if (selectedSupplierIds.has(supId)) {
    selectedSupplierIds.delete(supId);
  } else {
    selectedSupplierIds.add(supId);
  }
  if (selectedSupplierIds.size === 0) {
    suppliersListSelectionMode = false;
  }
  syncSuppliersListRowStates();
}

function selectAllVisibleSuppliers() {
  if (!suppliersListSelectionMode) suppliersListSelectionMode = true;
  if (visibleSuppliersRowIds.length === 0) return;
  const allSelected = visibleSuppliersRowIds.every((id) => selectedSupplierIds.has(id));
  if (allSelected) {
    selectedSupplierIds.clear();
  } else {
    visibleSuppliersRowIds.forEach((id) => selectedSupplierIds.add(id));
  }
  syncSuppliersListRowStates();
}

function getSelectedSuppliersArray() {
  return supplierAccounts.filter((s) => selectedSupplierIds.has(s.id));
}

async function openSelectedSuppliersMiniReceiptPreview() {
  const chosen = getSelectedSuppliersArray();
  if (chosen.length === 0) {
    showToast("حدّد مورداً واحداً على الأقل لإصدار إيصال صغير");
    return;
  }
  if (chosen.length === 1) {
    const sup = chosen[0];
    const ledger = computeSupplierLedgerData(sup);
    await openSupplierMiniReceiptPreview({
      mode: "transactions",
      supplier: sup,
      transactions: ledger.rowsNewestFirst.slice(0, 18),
      isSelectionSubset: false
    }, 58);
    return;
  }
  await openSupplierMiniReceiptPreview({
    mode: "suppliers",
    suppliers: chosen
  }, 58);
}

async function shareSelectedSuppliersText() {
  const chosen = getSelectedSuppliersArray();
  if (chosen.length === 0) {
    showToast("حدّد مورداً واحداً على الأقل للمشاركة");
    return;
  }
  if (chosen.length === 1) {
    await shareSupplierStatementById(chosen[0].id);
    return;
  }
  let gCredit = 0;
  let gDebit = 0;
  const lines = ["ملخص حسابات الموردين المحددين:", "--------------------"];
  chosen.forEach((sup) => {
    const ledger = computeSupplierLedgerData(sup);
    gCredit += ledger.totalCredit;
    gDebit += ledger.totalDebit;
    lines.push(`#${sup.serialNumber} ${sup.name} | له: ${formatSupplierMoney(ledger.totalCredit)} | عليه: ${formatSupplierMoney(ledger.totalDebit)} | الرصيد: ${formatBalanceWithLabel(ledger.currentBalance)}`);
  });
  const gNet = Math.round((gCredit - gDebit) * 100) / 100;
  lines.push("--------------------");
  lines.push(`الإجمالي — له: ${formatSupplierMoney(gCredit)} • عليه: ${formatSupplierMoney(gDebit)} • الصافي: ${formatBalanceWithLabel(gNet)}`);
  const text = lines.join("\n");
  const title = `ملخص ${chosen.length} موردين`;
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
  showToast(copied ? "تم نسخ الملخص للحافظة" : "تعذر المشاركة");
}

function deleteSelectedSuppliersBatch() {
  const chosen = getSelectedSuppliersArray();
  if (chosen.length === 0) {
    showToast("حدّد مورداً واحداً على الأقل للحذف");
    return;
  }
  openConfirmModal({
    title: "حذف الحسابات المحددة",
    message: `هل تريد حذف ${chosen.length} من حسابات الموردين؟ ستبقى صور الفواتير محفوظة في المعرض ولن تُحذف.`,
    approveText: `حذف (${chosen.length})`,
    isDanger: true,
    onConfirm: async () => {
      const snapshot = JSON.parse(JSON.stringify(chosen));
      const idsToDel = new Set(chosen.map((s) => s.id));
      supplierAccounts = supplierAccounts.filter((s) => !idsToDel.has(s.id));
      if (activeSupplierId && idsToDel.has(activeSupplierId)) {
        activeSupplierId = supplierAccounts[0] ? supplierAccounts[0].id : null;
      }
      clearSuppliersListSelectionMode();
      await saveSupplierAccountsToStorage(true);
      renderInvoicesSectionView();
      showToast(`تم حذف ${snapshot.length} حساب`, "تراجع", async () => {
        const restored = snapshot.map((s) => normalizeSupplierAccount(s, s.serialNumber));
        supplierAccounts = [...restored, ...supplierAccounts];
        await saveSupplierAccountsToStorage(true);
        renderInvoicesSectionView();
      });
    }
  });
}

/* ---------------- إدارة حساب المورد الفردي وكشف الحساب ذي الجدول الواحد ---------------- */

function createNewSupplierAndOpen(openAddTxPrompt = false) {
  lastSupplierSerialNumber = Math.max(
    lastSupplierSerialNumber,
    supplierAccounts.reduce((m, s) => Math.max(m, Number(s.serialNumber) || 0), 0)
  ) + 1;
  const now = Date.now();
  const newSup = normalizeSupplierAccount({
    id: generateSupplierId(),
    serialNumber: lastSupplierSerialNumber,
    name: `مورد ${lastSupplierSerialNumber}`,
    createdAt: now,
    updatedAt: now,
    transactions: []
  }, lastSupplierSerialNumber);
  supplierAccounts.unshift(newSup);
  activeSupplierId = newSup.id;
  invoicesSectionTab = "accounts";
  supplierSubView = "ledger";
  supplierTxFilterMode = "all";
  suppliersListSelectionMode = false;
  selectedSupplierIds.clear();
  supplierTxSelectionMode = false;
  selectedSupplierTxIds.clear();
  resetSupplierInlineForm(false);
  saveSupplierAccountsToStorage(true);
  renderInvoicesSectionView();
  showToast(`تم إنشاء حساب ${newSup.name} (#${newSup.serialNumber})`);
  if (openAddTxPrompt) {
    const nameInput = document.getElementById("supplierNameInput");
    if (nameInput) {
      nameInput.focus();
      nameInput.select();
    }
  }
}

function openSupplierById(supplierId) {
  const sup = supplierAccounts.find((s) => s.id === supplierId);
  if (!sup) return;
  activeSupplierId = sup.id;
  invoicesSectionTab = "accounts";
  supplierSubView = "ledger";
  supplierTxFilterMode = "all";
  suppliersListSelectionMode = false;
  selectedSupplierIds.clear();
  supplierTxSelectionMode = false;
  selectedSupplierTxIds.clear();
  resetSupplierInlineForm(false);
  renderInvoicesSectionView();
  requestAnimationFrame(() => {
    const scrollPane = document.getElementById("supplierLedgerScrollPane");
    if (scrollPane) scrollPane.scrollTop = 0;
  });
}

function backToSuppliersList() {
  flushSaveSupplierAccounts();
  supplierTxSelectionMode = false;
  selectedSupplierTxIds.clear();
  supplierSubView = "list";
  renderInvoicesSectionView();
}

function handleSupplierNameInputChange() {
  const sup = getActiveSupplier();
  const input = document.getElementById("supplierNameInput");
  if (!sup || !input) return;
  const clean = input.value.trim().slice(0, 120);
  sup.name = clean || `مورد #${sup.serialNumber}`;
  sup.updatedAt = Date.now();
  scheduleSaveSupplierAccounts();
}

function manualSaveActiveSupplier() {
  const sup = getActiveSupplier();
  if (!sup) return;
  const input = document.getElementById("supplierNameInput");
  if (input) {
    const clean = input.value.trim().slice(0, 120);
    sup.name = clean || `مورد #${sup.serialNumber}`;
    input.value = sup.name;
  }
  sup.updatedAt = Date.now();
  flushSaveSupplierAccounts();
  renderSupplierLedger();
  showToast("تم حفظ حساب المورد");
}

function toggleSupplierPinnedById(supId) {
  const sup = supplierAccounts.find((s) => s.id === supId);
  if (!sup) return;
  sup.pinned = !Boolean(sup.pinned);
  saveSupplierAccountsToStorage(false);
  renderInvoicesSectionView();
  showToast(sup.pinned ? `تم تثبيت ★ ${sup.name}` : `تم إلغاء تثبيت ${sup.name}`);
}

function toggleActiveSupplierPinned() {
  const sup = getActiveSupplier();
  if (!sup) return;
  toggleSupplierPinnedById(sup.id);
}

function setSupplierTxFilterMode(mode) {
  const valid = ["all", "credit", "debit", "with_photos"];
  if (!valid.includes(mode)) return;
  supplierTxFilterMode = mode;
  renderSupplierLedger();
}

function requestDeleteActiveSupplier() {
  const sup = getActiveSupplier();
  if (sup) requestDeleteSupplierById(sup.id);
}

function requestDeleteSupplierById(supId) {
  const sup = supplierAccounts.find((s) => s.id === supId);
  if (!sup) return;
  const txCount = (sup.transactions || []).length;
  openConfirmModal({
    title: "حذف حساب المورد",
    message: `هل تريد حذف حساب «${sup.name}» (#${sup.serialNumber})${txCount > 0 ? ` مع ${txCount} عملية مسجلة` : ""}؟ ستبقى صور الفواتير محفوظة في المعرض ولن تُحذف.`,
    approveText: "حذف الحساب",
    isDanger: true,
    onConfirm: async () => {
      const snapshot = JSON.parse(JSON.stringify(sup));
      const idx = supplierAccounts.findIndex((s) => s.id === sup.id);
      if (idx >= 0) supplierAccounts.splice(idx, 1);
      if (activeSupplierId === sup.id) {
        activeSupplierId = supplierAccounts[0] ? supplierAccounts[0].id : null;
        supplierSubView = "list";
      }
      await saveSupplierAccountsToStorage(true);
      renderInvoicesSectionView();
      showToast(`تم حذف حساب ${snapshot.name}`, "تراجع", async () => {
        supplierAccounts.unshift(normalizeSupplierAccount(snapshot, snapshot.serialNumber));
        activeSupplierId = snapshot.id;
        await saveSupplierAccountsToStorage(true);
        renderInvoicesSectionView();
      });
    }
  });
}

function createSupplierLedgerRowElement(tx, invById, thumbFn) {
  const tr = document.createElement("tr");
  const isSelected = supplierTxSelectionMode && selectedSupplierTxIds.has(tx.id);
  const isEditing = activeSupplierInlineDraft.txId === tx.id;
  tr.className = "filled-row supplier-tx-row"
    + (isSelected ? " is-row-selected" : "")
    + (isEditing ? " is-row-editing" : "");
  tr.dataset.rowId = tx.id;
  tr.setAttribute("tabindex", "0");
  tr.setAttribute("role", "button");
  tr.setAttribute("aria-label", `تفاصيل عملية ${formatSupplierMoney(tx.amount)}`);

  const resolvedPhotos = (tx.photoIds || []).map((pid) => invById.get(pid)).filter(Boolean);
  const tinyThumbsHtml = resolvedPhotos.length > 0
    ? `<span class="sup-tx-micro-thumbs">${resolvedPhotos.slice(0, 3).map((inv) =>
        `<img src="${thumbFn(inv)}" alt="${escapeHtml(inv.title || "صورة فاتورة")}" class="sup-tx-micro-img" onerror="handleInvoiceImgError(this, '${inv.id}')" />`
      ).join("")}${resolvedPhotos.length > 3 ? `<span class="sup-tx-micro-more">+${resolvedPhotos.length - 3}</span>` : ""}</span>`
    : "";

  const safeDetails = tx.details
    ? `<span class="sup-tx-details-txt">${escapeHtml(tx.details)}</span>`
    : (resolvedPhotos.length > 0 ? `<span class="sup-tx-details-txt is-muted">فاتورة مرفقة</span>` : `<span class="sup-tx-details-txt is-muted">—</span>`);

  const typeLabel = tx.type === "debit" ? "عليه" : "له";
  const typeClass = tx.type === "debit" ? "is-debit" : "is-credit";
  const balClass = tx.runningBalance > 0 ? "is-credit" : (tx.runningBalance < 0 ? "is-debit" : "is-settled");

  tr.innerHTML = `
    <td class="col-sup-date">
      <div class="sup-cell-date">${escapeHtml(formatSupplierDateShort(tx.dateTs))}</div>
      <div class="sup-cell-time">${escapeHtml(formatSupplierTimeShort(tx.dateTs))}</div>
    </td>
    <td class="col-sup-amt">${escapeHtml(formatSupplierMoney(tx.amount))}</td>
    <td class="col-sup-details">
      <div class="sup-tx-details-cell">${safeDetails}${tinyThumbsHtml}</div>
    </td>
    <td class="col-sup-type">
      <span class="sup-type-pill ${typeClass}">${typeLabel}</span>
    </td>
    <td class="col-sup-bal">
      <span class="sup-bal-cell ${balClass}">${escapeHtml(formatBalanceWithLabel(tx.runningBalance))}</span>
    </td>
  `;
  return tr;
}

function initSupplierLedgerTableDelegation(tbody) {
  if (!tbody || supplierLedgerDelegationBound) return;
  supplierLedgerDelegationBound = true;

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
      if (!supplierTxSelectionMode) {
        supplierTxSelectionMode = true;
        selectedSupplierTxIds.clear();
      }
      toggleSupplierTxRowSelection(targetId);
    }, 420);
  });

  tbody.addEventListener("pointermove", (e) => {
    if (!pressTimer) return;
    const dx = Math.abs((e.clientX || 0) - startX);
    const dy = Math.abs((e.clientY || 0) - startY);
    if (dx > 10 || dy > 10) cancelPress();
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
    if (supplierTxSelectionMode) {
      e.preventDefault();
      toggleSupplierTxRowSelection(rowId);
      return;
    }
    openSupplierTxGalleryModal(rowId);
  });

  tbody.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const tr = e.target && e.target.closest ? e.target.closest("tr[data-row-id]") : null;
    if (!tr || !tbody.contains(tr)) return;
    const rowId = tr.dataset.rowId;
    if (!rowId) return;
    e.preventDefault();
    if (supplierTxSelectionMode) {
      toggleSupplierTxRowSelection(rowId);
    } else {
      openSupplierTxGalleryModal(rowId);
    }
  });
}

function syncSupplierLedgerRowStates() {
  const tbody = document.getElementById("supplierLedgerTableBody");
  if (tbody) {
    const rows = tbody.querySelectorAll("tr[data-row-id]");
    rows.forEach((tr) => {
      const id = tr.dataset.rowId;
      tr.classList.toggle("is-row-selected", supplierTxSelectionMode && selectedSupplierTxIds.has(id));
      tr.classList.toggle("is-row-editing", activeSupplierInlineDraft.txId === id);
    });
  }
  updateSupplierTxSelectionUi();
}

function renderSupplierLedger() {
  const sup = getActiveSupplier();
  if (!sup) {
    supplierSubView = "list";
    renderSuppliersList();
    return;
  }

  initSupplierInlineEntryListeners();

  const serialBadge = document.getElementById("activeSupplierSerialBadge");
  const nameInput = document.getElementById("supplierNameInput");
  const pinBtn = document.getElementById("editorPinSupplierBtn");
  const tbody = document.getElementById("supplierLedgerTableBody");
  const scrollPane = document.getElementById("supplierLedgerScrollPane");
  const sumCreditEl = document.getElementById("supSummaryCreditVal");
  const sumDebitEl = document.getElementById("supSummaryDebitVal");
  const sumBalanceEl = document.getElementById("supSummaryBalanceVal");
  const footerCountEl = document.getElementById("supFooterTxCount");
  const footerDateEl = document.getElementById("supFooterDate");
  const footerBalEl = document.getElementById("supFooterBalance");
  const emptyLedgerRow = document.getElementById("supplierLedgerEmptyHint");
  const inlineDateInput = document.getElementById("supInlineDateInput");

  const savedScrollTop = scrollPane ? scrollPane.scrollTop : 0;

  if (inlineDateInput && !inlineDateInput.value) {
    inlineDateInput.value = formatSupplierDateInputValue(activeSupplierInlineDraft.dateTs || Date.now());
  }

  if (serialBadge) serialBadge.textContent = `#${sup.serialNumber}`;
  if (nameInput && document.activeElement !== nameInput) {
    nameInput.value = sup.name;
  }
  if (pinBtn) {
    pinBtn.classList.toggle("is-pin-active", Boolean(sup.pinned));
    pinBtn.textContent = sup.pinned ? "★" : "☆";
  }

  ["all", "credit", "debit", "with_photos"].forEach((m) => {
    const btn = document.getElementById(`supTxFilter_${m}`);
    if (btn) btn.classList.toggle("is-active", supplierTxFilterMode === m);
  });

  const ledger = computeSupplierLedgerData(sup);
  if (sumCreditEl) sumCreditEl.textContent = formatSupplierMoney(ledger.totalCredit);
  if (sumDebitEl) sumDebitEl.textContent = formatSupplierMoney(ledger.totalDebit);
  if (sumBalanceEl) {
    sumBalanceEl.textContent = formatBalanceWithLabel(ledger.currentBalance);
    sumBalanceEl.className = ledger.direction === "credit" ? "is-credit" : (ledger.direction === "debit" ? "is-debit" : "is-settled");
  }

  if (footerCountEl) footerCountEl.textContent = String(ledger.rowsNewestFirst.length);
  if (footerDateEl) footerDateEl.textContent = formatSupplierDateShort(Date.now());
  if (footerBalEl) footerBalEl.textContent = formatBalanceWithLabel(ledger.currentBalance);

  if (!tbody) return;
  initSupplierLedgerTableDelegation(tbody);
  tbody.innerHTML = "";

  let visibleRows = ledger.rowsNewestFirst;
  if (supplierTxFilterMode === "credit") {
    visibleRows = visibleRows.filter((r) => r.type === "credit");
  } else if (supplierTxFilterMode === "debit") {
    visibleRows = visibleRows.filter((r) => r.type === "debit");
  } else if (supplierTxFilterMode === "with_photos") {
    visibleRows = visibleRows.filter((r) => Array.isArray(r.photoIds) && r.photoIds.length > 0);
  }

  visibleLedgerRowIds = visibleRows.map((r) => r.id);

  if (visibleRows.length === 0) {
    if (emptyLedgerRow) emptyLedgerRow.classList.remove("hidden");
    updateSupplierTxSelectionUi();
    return;
  }
  if (emptyLedgerRow) emptyLedgerRow.classList.add("hidden");

  const invById = new Map((typeof allInvoices !== "undefined" ? allInvoices : []).map((i) => [i.id, i]));
  const thumbFn = typeof getInvoiceThumbSrc === "function"
    ? getInvoiceThumbSrc
    : (i) => i.thumbFileUrl || i.thumbDataUrl || i.hdFileUrl || i.hdDataUrl || "";

  const frag = document.createDocumentFragment();
  visibleRows.forEach((tx) => {
    frag.appendChild(createSupplierLedgerRowElement(tx, invById, thumbFn));
  });

  tbody.appendChild(frag);
  if (scrollPane && savedScrollTop > 0) {
    scrollPane.scrollTop = savedScrollTop;
  }
  updateSupplierTxSelectionUi();
}

/* ---------------- الإدخال الثابت بأعلى شاشة العمليات (بدون نافذة منبثقة) ---------------- */

function initSupplierInlineEntryListeners() {
  if (supplierInlineListenersBound) return;
  const amtInput = document.getElementById("supInlineAmountInput");
  const detInput = document.getElementById("supInlineDetailsInput");
  if (!amtInput && !detInput) return;
  supplierInlineListenersBound = true;
  [amtInput, detInput].forEach((el) => {
    if (!el) return;
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        saveSupplierInlineEntry();
      }
    });
  });
}

function showSupplierInlineFeedback(message) {
  const chip = document.getElementById("supInlineFeedbackChip");
  if (!chip) return;
  if (supplierFeedbackTimer) {
    clearTimeout(supplierFeedbackTimer);
    supplierFeedbackTimer = null;
  }
  if (!message) {
    chip.classList.add("hidden");
    chip.textContent = "";
    return;
  }
  chip.textContent = message;
  chip.classList.remove("hidden");
  supplierFeedbackTimer = setTimeout(() => {
    supplierFeedbackTimer = null;
    chip.classList.add("hidden");
  }, 3200);
}

function flashSupplierSaveButton(labelText) {
  const saveBtn = document.getElementById("supInlineSaveBtn");
  if (!saveBtn) return;
  if (supplierSuccessBtnTimer) {
    clearTimeout(supplierSuccessBtnTimer);
    supplierSuccessBtnTimer = null;
  }
  saveBtn.textContent = labelText;
  saveBtn.classList.add("is-added-flash");
  supplierSuccessBtnTimer = setTimeout(() => {
    supplierSuccessBtnTimer = null;
    saveBtn.classList.remove("is-added-flash");
    if (!activeSupplierInlineDraft.txId) {
      saveBtn.textContent = "+ إضافة عملية";
    }
  }, 1400);
}

function resetSupplierInlineForm(focusAmount = false) {
  if (supplierSuccessBtnTimer) {
    clearTimeout(supplierSuccessBtnTimer);
    supplierSuccessBtnTimer = null;
  }
  const now = Date.now();
  activeSupplierInlineDraft = {
    txId: null,
    type: "credit",
    dateTs: now,
    photoIds: []
  };
  const card = document.getElementById("supplierInlineEntryCard");
  const banner = document.getElementById("supInlineEditingBanner");
  const amtInput = document.getElementById("supInlineAmountInput");
  const dateInput = document.getElementById("supInlineDateInput");
  const detailsInput = document.getElementById("supInlineDetailsInput");
  const saveBtn = document.getElementById("supInlineSaveBtn");

  if (card) card.classList.remove("is-editing");
  if (banner) banner.classList.add("hidden");
  if (amtInput) amtInput.value = "";
  if (dateInput) dateInput.value = formatSupplierDateInputValue(now);
  if (detailsInput) detailsInput.value = "";
  if (saveBtn) {
    saveBtn.classList.remove("is-added-flash");
    saveBtn.textContent = "+ إضافة عملية";
  }

  setSupplierInlineType("credit");
  renderSupplierInlinePhotosPreview();
  syncSupplierLedgerRowStates();

  if (focusAmount && amtInput) {
    requestAnimationFrame(() => amtInput.focus());
  }
}

function loadTxIntoSupplierInlineForm(txId) {
  const sup = getActiveSupplier();
  if (!sup) return;
  const existingTx = txId ? (sup.transactions || []).find((t) => t.id === txId) : null;
  if (!existingTx) {
    resetSupplierInlineForm(true);
    return;
  }

  if (supplierSuccessBtnTimer) {
    clearTimeout(supplierSuccessBtnTimer);
    supplierSuccessBtnTimer = null;
  }

  activeSupplierInlineDraft = {
    txId: existingTx.id,
    type: existingTx.type === "debit" ? "debit" : "credit",
    dateTs: existingTx.dateTs || Date.now(),
    photoIds: [...(existingTx.photoIds || [])]
  };

  const card = document.getElementById("supplierInlineEntryCard");
  const banner = document.getElementById("supInlineEditingBanner");
  const amtInput = document.getElementById("supInlineAmountInput");
  const dateInput = document.getElementById("supInlineDateInput");
  const detailsInput = document.getElementById("supInlineDetailsInput");
  const saveBtn = document.getElementById("supInlineSaveBtn");
  const topPane = document.getElementById("supplierLedgerStickyTop");

  if (supplierTxSelectionMode) {
    supplierTxSelectionMode = false;
    selectedSupplierTxIds.clear();
  }

  if (card) card.classList.add("is-editing");
  if (banner) banner.classList.remove("hidden");
  if (amtInput) amtInput.value = existingTx.amount ? String(existingTx.amount) : "";
  if (dateInput) dateInput.value = formatSupplierDateInputValue(activeSupplierInlineDraft.dateTs);
  if (detailsInput) detailsInput.value = existingTx.details || "";
  if (saveBtn) {
    saveBtn.classList.remove("is-added-flash");
    saveBtn.textContent = "✓ حفظ التعديل";
  }

  setSupplierInlineType(activeSupplierInlineDraft.type);
  renderSupplierInlinePhotosPreview();
  syncSupplierLedgerRowStates();

  requestAnimationFrame(() => {
    if (topPane) topPane.scrollTop = topPane.scrollHeight;
    if (amtInput) {
      amtInput.focus();
      if (typeof amtInput.select === "function") amtInput.select();
    }
  });
}

function openSupplierTxFormModal(txId = null) {
  loadTxIntoSupplierInlineForm(txId);
}

function setSupplierInlineType(type) {
  activeSupplierInlineDraft.type = type === "debit" ? "debit" : "credit";
  const btnCredit = document.getElementById("supInlineTypeBtn_credit");
  const btnDebit = document.getElementById("supInlineTypeBtn_debit");
  if (btnCredit) btnCredit.classList.toggle("is-active", activeSupplierInlineDraft.type === "credit");
  if (btnDebit) btnDebit.classList.toggle("is-active", activeSupplierInlineDraft.type === "debit");
}

function renderSupplierInlinePhotosPreview() {
  const wrap = document.getElementById("supInlinePhotosPreview");
  if (!wrap) return;
  const invById = new Map((typeof allInvoices !== "undefined" ? allInvoices : []).map((i) => [i.id, i]));
  const thumbFn = typeof getInvoiceThumbSrc === "function"
    ? getInvoiceThumbSrc
    : (i) => i.thumbFileUrl || i.thumbDataUrl || i.hdFileUrl || i.hdDataUrl || "";

  const resolved = (activeSupplierInlineDraft.photoIds || []).map((pid) => invById.get(pid)).filter(Boolean);
  wrap.innerHTML = "";
  if (resolved.length === 0) {
    wrap.classList.add("hidden");
    return;
  }
  wrap.classList.remove("hidden");

  resolved.forEach((inv) => {
    const item = document.createElement("div");
    item.className = "sup-form-thumb-chip";
    item.style.width = "42px";
    item.style.height = "42px";
    item.innerHTML = `
      <img src="${thumbFn(inv)}" alt="${escapeHtml(inv.title || "صورة")}" class="sup-form-thumb-img" onerror="handleInvoiceImgError(this, '${inv.id}')" />
      <button type="button" class="sup-form-thumb-remove" aria-label="إزالة الصورة">✕</button>
    `;
    item.querySelector("img").onclick = () => {
      if (typeof openInvoiceViewer === "function") {
        openInvoiceViewer(inv.id, { photoIds: resolved.map((r) => r.id) });
      }
    };
    item.querySelector(".sup-form-thumb-remove").onclick = (e) => {
      e.stopPropagation();
      activeSupplierInlineDraft.photoIds = activeSupplierInlineDraft.photoIds.filter((id) => id !== inv.id);
      renderSupplierInlinePhotosPreview();
    };
    wrap.appendChild(item);
  });
}

async function saveSupplierInlineEntry() {
  if (supplierInlineSubmitLock) return;
  const sup = getActiveSupplier();
  if (!sup) return;

  const amtInput = document.getElementById("supInlineAmountInput");
  const dateInput = document.getElementById("supInlineDateInput");
  const detailsInput = document.getElementById("supInlineDetailsInput");
  const saveBtn = document.getElementById("supInlineSaveBtn");
  const scrollPane = document.getElementById("supplierLedgerScrollPane");

  const amount = normalizeSupplierAmount(amtInput ? amtInput.value : 0);
  const details = detailsInput ? detailsInput.value.trim() : "";
  const photoIds = sanitizeSupplierPhotoIds(activeSupplierInlineDraft.photoIds);

  if (amount <= 0 && !details && photoIds.length === 0) {
    showToast("أدخل المبلغ أو تفاصيل العملية أو أرفق صورة فاتورة");
    if (amtInput) amtInput.focus();
    return;
  }

  supplierInlineSubmitLock = true;
  if (saveBtn) saveBtn.disabled = true;

  try {
    const now = Date.now();
    const dateTs = parseSupplierDateInputValue(
      dateInput ? dateInput.value : "",
      activeSupplierInlineDraft.dateTs || now
    );
    const txType = activeSupplierInlineDraft.type === "debit" ? "debit" : "credit";

    if (!Array.isArray(sup.transactions)) sup.transactions = [];

    const wasEditId = activeSupplierInlineDraft.txId;
    let editedFound = false;
    if (wasEditId) {
      const idx = sup.transactions.findIndex((t) => t.id === wasEditId);
      if (idx >= 0) {
        sup.transactions[idx] = normalizeSupplierTransaction({
          ...sup.transactions[idx],
          dateTs,
          amount,
          details,
          type: txType,
          photoIds,
          updatedAt: now
        });
        editedFound = true;
      }
    }

    if (!editedFound) {
      sup.transactions.push(normalizeSupplierTransaction({
        id: generateSupplierTxId(),
        dateTs,
        amount,
        details,
        type: txType,
        photoIds,
        createdAt: now,
        updatedAt: now
      }));
    }

    sup.updatedAt = now;
    const savedScrollTop = scrollPane ? scrollPane.scrollTop : 0;
    resetSupplierInlineForm(false);
    await saveSupplierAccountsToStorage(true);
    if (typeof markHomeDashboardDirty === "function") markHomeDashboardDirty();
    if (typeof invoicesSectionTab !== "undefined" && invoicesSectionTab === "accounts" && supplierSubView === "ledger") {
      renderSupplierLedger();
    } else {
      renderInvoicesSectionView();
    }
    if (scrollPane && savedScrollTop > 0) {
      scrollPane.scrollTop = savedScrollTop;
    }

    const typeWord = txType === "debit" ? "عليه" : "له";
    flashSupplierSaveButton(editedFound ? "✓ تم التحديث" : "✓ تمت الإضافة");
    showSupplierInlineFeedback(
      editedFound
        ? `✓ تم تحديث عملية (${typeWord}) — ${formatSupplierMoney(amount)}`
        : `✓ تمت إضافة عملية (${typeWord}) — ${formatSupplierMoney(amount)}`
    );
    showToast(editedFound ? "تم تحديث العملية بنجاح" : "تمت إضافة العملية بنجاح");
  } finally {
    supplierInlineSubmitLock = false;
    if (saveBtn) saveBtn.disabled = false;
  }
}

function deleteActiveEditingSupplierTx() {
  const sup = getActiveSupplier();
  const txId = activeSupplierInlineDraft.txId;
  if (!sup || !txId) return;
  const tx = (sup.transactions || []).find((t) => t.id === txId);
  if (!tx) {
    resetSupplierInlineForm(false);
    return;
  }
  openConfirmModal({
    title: "حذف العملية",
    message: `هل تريد حذف عملية بمبلغ ${formatSupplierMoney(tx.amount)} (${tx.type === "debit" ? "عليه" : "له"})؟`,
    approveText: "حذف العملية",
    isDanger: true,
    onConfirm: async () => {
      const snapshot = JSON.parse(JSON.stringify(tx));
      sup.transactions = (sup.transactions || []).filter((t) => t.id !== txId);
      sup.updatedAt = Date.now();
      resetSupplierInlineForm(false);
      await saveSupplierAccountsToStorage(true);
      if (typeof markHomeDashboardDirty === "function") markHomeDashboardDirty();
      if (typeof invoicesSectionTab !== "undefined" && invoicesSectionTab === "accounts" && supplierSubView === "ledger") {
        renderSupplierLedger();
      } else {
        renderInvoicesSectionView();
      }
      showToast("تم حذف العملية", "تراجع", async () => {
        const targetSup = supplierAccounts.find((s) => s.id === sup.id);
        if (!targetSup) return;
        targetSup.transactions.push(normalizeSupplierTransaction(snapshot));
        targetSup.updatedAt = Date.now();
        await saveSupplierAccountsToStorage(true);
        if (typeof markHomeDashboardDirty === "function") markHomeDashboardDirty();
        if (typeof invoicesSectionTab !== "undefined" && invoicesSectionTab === "accounts" && supplierSubView === "ledger") {
          renderSupplierLedger();
        } else {
          renderInvoicesSectionView();
        }
      });
    }
  });
}

/* ---------------- تحديد العمليات ومشاركة إيصال صغير ---------------- */

function updateSupplierTxSelectionUi() {
  const bar = document.getElementById("supplierTxSelectionBar");
  const entryCard = document.getElementById("supplierInlineEntryCard");
  const countLabel = document.getElementById("supTxSelectedCountLabel");
  const toggleBtn = document.getElementById("supLedgerSelectToggleBtn");

  if (toggleBtn) {
    toggleBtn.classList.toggle("is-active", supplierTxSelectionMode);
    toggleBtn.textContent = supplierTxSelectionMode ? "إلغاء" : "تحديد";
  }

  if (!bar) return;
  if (!supplierTxSelectionMode) {
    bar.classList.add("hidden");
    if (entryCard) entryCard.classList.remove("hidden");
    return;
  }

  bar.classList.remove("hidden");
  if (entryCard) entryCard.classList.add("hidden");
  if (countLabel) {
    countLabel.textContent = `تم تحديد ${selectedSupplierTxIds.size} عملية`;
  }
}

function toggleSupplierTxSelectionMode() {
  if (supplierTxSelectionMode) {
    clearSupplierTxSelectionMode();
    return;
  }
  supplierTxSelectionMode = true;
  selectedSupplierTxIds.clear();
  syncSupplierLedgerRowStates();
}

function clearSupplierTxSelectionMode() {
  if (!supplierTxSelectionMode && selectedSupplierTxIds.size === 0) return;
  supplierTxSelectionMode = false;
  selectedSupplierTxIds.clear();
  syncSupplierLedgerRowStates();
}

function toggleSupplierTxRowSelection(txId) {
  if (!txId) return;
  if (selectedSupplierTxIds.has(txId)) {
    selectedSupplierTxIds.delete(txId);
  } else {
    selectedSupplierTxIds.add(txId);
  }
  if (selectedSupplierTxIds.size === 0) {
    supplierTxSelectionMode = false;
  }
  syncSupplierLedgerRowStates();
}

function selectAllVisibleSupplierTxs() {
  if (!supplierTxSelectionMode) supplierTxSelectionMode = true;
  if (visibleLedgerRowIds.length === 0) return;
  const allSelected = visibleLedgerRowIds.every((id) => selectedSupplierTxIds.has(id));
  if (allSelected) {
    selectedSupplierTxIds.clear();
  } else {
    visibleLedgerRowIds.forEach((id) => selectedSupplierTxIds.add(id));
  }
  syncSupplierLedgerRowStates();
}

function getSelectedLedgerTransactions() {
  const sup = getActiveSupplier();
  if (!sup) return [];
  const ledger = computeSupplierLedgerData(sup);
  return ledger.rowsNewestFirst.filter((t) => selectedSupplierTxIds.has(t.id));
}

async function openSelectedSupplierMiniReceiptPreview() {
  const sup = getActiveSupplier();
  if (!sup) return;
  const chosen = getSelectedLedgerTransactions();
  if (chosen.length === 0) {
    showToast("حدّد عملية واحدة على الأقل لإصدار إيصال صغير");
    return;
  }
  await openSupplierMiniReceiptPreview({
    mode: "transactions",
    supplier: sup,
    transactions: chosen,
    isSelectionSubset: true
  }, 58);
}

async function shareSingleTxMiniReceiptFromGallery() {
  const sup = getActiveSupplier();
  if (!sup || !activeSupplierTxModalId) return;
  const ledger = computeSupplierLedgerData(sup);
  const tx = ledger.rowsNewestFirst.find((t) => t.id === activeSupplierTxModalId);
  if (!tx) return;
  await openSupplierMiniReceiptPreview({
    mode: "transactions",
    supplier: sup,
    transactions: [tx],
    isSelectionSubset: true
  }, 58);
}

async function shareSelectedSupplierTxText() {
  const sup = getActiveSupplier();
  if (!sup) return;
  const chosen = getSelectedLedgerTransactions();
  if (chosen.length === 0) {
    showToast("حدّد عملية واحدة على الأقل للمشاركة");
    return;
  }
  const ledger = computeSupplierLedgerData(sup);
  let selCredit = 0;
  let selDebit = 0;
  const lines = [
    `إيصال عمليات — ${sup.name} (#${sup.serialNumber})`,
    "--------------------"
  ];
  chosen.forEach((tx) => {
    if (tx.type === "debit") selDebit += tx.amount;
    else selCredit += tx.amount;
    const tLabel = tx.type === "debit" ? "عليه" : "له";
    const det = tx.details ? ` | ${tx.details}` : "";
    lines.push(`${formatSupplierDateShort(tx.dateTs)} | ${formatSupplierMoney(tx.amount)} (${tLabel})${det}`);
  });
  const selNet = Math.round((selCredit - selDebit) * 100) / 100;
  lines.push("--------------------");
  lines.push(`المحددة: ${chosen.length} • الصافي: ${formatBalanceWithLabel(selNet)}`);
  lines.push(`الرصيد الكلي للحساب: ${formatBalanceWithLabel(ledger.currentBalance)}`);

  const text = lines.join("\n");
  const title = `إيصال ${sup.name}`;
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
  showToast(copied ? "تم نسخ الإيصال للحافظة" : "تعذر المشاركة");
}

function deleteSelectedSupplierTxs() {
  const sup = getActiveSupplier();
  if (!sup) return;
  const chosen = getSelectedLedgerTransactions();
  if (chosen.length === 0) {
    showToast("حدّد عملية واحدة على الأقل للحذف");
    return;
  }
  openConfirmModal({
    title: "حذف العمليات المحددة",
    message: `هل تريد حذف ${chosen.length} من العمليات المسجلة؟ ستبقى صور الفواتير في المعرض.`,
    approveText: `حذف (${chosen.length})`,
    isDanger: true,
    onConfirm: async () => {
      const snapshot = JSON.parse(JSON.stringify(chosen));
      const idsToDel = new Set(chosen.map((t) => t.id));
      sup.transactions = (sup.transactions || []).filter((t) => !idsToDel.has(t.id));
      sup.updatedAt = Date.now();
      clearSupplierTxSelectionMode();
      await saveSupplierAccountsToStorage(true);
      renderInvoicesSectionView();
      showToast(`تم حذف ${snapshot.length} عملية`, "تراجع", async () => {
        const target = supplierAccounts.find((s) => s.id === sup.id);
        if (!target) return;
        snapshot.forEach((t) => target.transactions.push(normalizeSupplierTransaction(t)));
        target.updatedAt = Date.now();
        await saveSupplierAccountsToStorage(true);
        renderInvoicesSectionView();
      });
    }
  });
}

/* ---------------- المعرض المصغر للعملية + العرض الكامل للصور ---------------- */

function openSupplierTxGalleryModal(txId) {
  const sup = getActiveSupplier();
  if (!sup) return;
  const ledger = computeSupplierLedgerData(sup);
  const tx = ledger.rowsNewestFirst.find((t) => t.id === txId);
  if (!tx) return;

  activeSupplierTxModalId = tx.id;

  const titleEl = document.getElementById("supTxGalleryModalTitle");
  const summaryEl = document.getElementById("supTxGallerySummaryBox");
  const gridEl = document.getElementById("supTxMiniGalleryGrid");
  const emptyPhotosEl = document.getElementById("supTxGalleryNoPhotosHint");
  const backdrop = document.getElementById("supplierTxGalleryModalBackdrop");
  if (!backdrop) return;

  if (titleEl) titleEl.textContent = `تفاصيل العملية — ${sup.name}`;

  const typeLabel = tx.type === "debit" ? "عليه" : "له";
  const typeClass = tx.type === "debit" ? "is-debit" : "is-credit";
  if (summaryEl) {
    summaryEl.innerHTML = `
      <div class="sup-tx-modal-top">
        <span class="sup-type-pill ${typeClass}" style="font-size:12px;padding:2px 10px;">${typeLabel}</span>
        <strong style="font-size:16px;color:var(--text);">${escapeHtml(formatSupplierMoney(tx.amount))}</strong>
        <span style="font-size:11.5px;color:var(--text-subtle);">${escapeHtml(formatSupplierDateShort(tx.dateTs))} • ${escapeHtml(formatSupplierTimeShort(tx.dateTs))}</span>
      </div>
      <div style="font-size:12.5px;font-weight:700;color:var(--text-muted);margin-top:5px;">
        الرصيد بعد العملية: <span style="color:var(--brand-dark);">${escapeHtml(formatBalanceWithLabel(tx.runningBalance))}</span>
      </div>
      ${tx.details ? `<div style="font-size:13px;font-weight:700;color:var(--text);margin-top:6px;padding-top:6px;border-top:1px dashed var(--border);">${escapeHtml(tx.details)}</div>` : ""}
    `;
  }

  const invById = new Map((typeof allInvoices !== "undefined" ? allInvoices : []).map((i) => [i.id, i]));
  const resolvedPhotos = (tx.photoIds || []).map((pid) => invById.get(pid)).filter(Boolean);
  const resolvedIds = resolvedPhotos.map((inv) => inv.id);
  const thumbFn = typeof getInvoiceThumbSrc === "function"
    ? getInvoiceThumbSrc
    : (i) => i.thumbFileUrl || i.thumbDataUrl || i.hdFileUrl || i.hdDataUrl || "";

  if (gridEl) {
    gridEl.innerHTML = "";
    if (resolvedPhotos.length === 0) {
      if (emptyPhotosEl) emptyPhotosEl.classList.remove("hidden");
    } else {
      if (emptyPhotosEl) emptyPhotosEl.classList.add("hidden");
      resolvedPhotos.forEach((inv) => {
        const safeTitle = escapeHtml(inv.title || `فاتورة #${inv.serialNumber}`);
        const card = document.createElement("div");
        card.className = "sup-mini-gallery-card";
        card.innerHTML = `
          <div class="sup-mini-gallery-media">
            <img src="${thumbFn(inv)}" alt="${safeTitle}" class="sup-mini-gallery-img" onerror="handleInvoiceImgError(this, '${inv.id}')" />
            <button type="button" class="note-photo-detach-btn" title="إزالة الصورة من هذه العملية" aria-label="إزالة الصورة">✕</button>
          </div>
          <div class="sup-mini-gallery-foot">
            <span class="sup-mini-gallery-title">${safeTitle}</span>
            <button type="button" class="btn-chip btn-chip-primary sup-mini-full-btn">عرض كاملة ⛶</button>
          </div>
        `;
        card.querySelector(".sup-mini-gallery-img").onclick = () => {
          if (typeof openInvoiceViewer === "function") {
            openInvoiceViewer(inv.id, { photoIds: resolvedIds });
          }
        };
        card.querySelector(".sup-mini-full-btn").onclick = (e) => {
          e.stopPropagation();
          if (typeof openInvoiceViewer === "function") {
            openInvoiceViewer(inv.id, { photoIds: resolvedIds });
          }
        };
        card.querySelector(".note-photo-detach-btn").onclick = async (e) => {
          e.stopPropagation();
          await detachPhotoFromSupplierTx(sup.id, tx.id, inv.id);
        };
        gridEl.appendChild(card);
      });
    }
  }

  backdrop.classList.remove("hidden");
}

function closeSupplierTxGalleryModal() {
  const backdrop = document.getElementById("supplierTxGalleryModalBackdrop");
  if (backdrop) backdrop.classList.add("hidden");
  activeSupplierTxModalId = null;
}

function editActiveSupplierTxFromGallery() {
  const txId = activeSupplierTxModalId;
  if (!txId) return;
  closeSupplierTxGalleryModal();
  loadTxIntoSupplierInlineForm(txId);
}

function deleteActiveSupplierTxFromGallery() {
  const sup = getActiveSupplier();
  const txId = activeSupplierTxModalId;
  if (!sup || !txId) return;
  const tx = (sup.transactions || []).find((t) => t.id === txId);
  if (!tx) return;

  openConfirmModal({
    title: "حذف العملية",
    message: `هل تريد حذف عملية بمبلغ ${formatSupplierMoney(tx.amount)} (${tx.type === "debit" ? "عليه" : "له"})؟`,
    approveText: "حذف العملية",
    isDanger: true,
    onConfirm: async () => {
      const snapshot = JSON.parse(JSON.stringify(tx));
      sup.transactions = (sup.transactions || []).filter((t) => t.id !== txId);
      sup.updatedAt = Date.now();
      closeSupplierTxGalleryModal();
      await saveSupplierAccountsToStorage(true);
      renderInvoicesSectionView();
      showToast("تم حذف العملية", "تراجع", async () => {
        const targetSup = supplierAccounts.find((s) => s.id === sup.id);
        if (!targetSup) return;
        targetSup.transactions.push(normalizeSupplierTransaction(snapshot));
        targetSup.updatedAt = Date.now();
        await saveSupplierAccountsToStorage(true);
        renderInvoicesSectionView();
      });
    }
  });
}

async function detachPhotoFromSupplierTx(supplierId, txId, invoiceId) {
  const sup = supplierAccounts.find((s) => s.id === supplierId);
  if (!sup) return;
  const tx = (sup.transactions || []).find((t) => t.id === txId);
  if (!tx) return;
  tx.photoIds = (tx.photoIds || []).filter((id) => id !== invoiceId);
  tx.updatedAt = Date.now();
  sup.updatedAt = Date.now();
  await saveSupplierAccountsToStorage(true);
  renderInvoicesSectionView();
  if (activeSupplierTxModalId === txId) {
    openSupplierTxGalleryModal(txId);
  }
  showToast("تمت إزالة الصورة من العملية");
}

/* ---------------- ربط والتقاط صور الفواتير داخل عمليات الموردين ---------------- */

async function attachInvoiceIdsToSupplierTarget(invoiceIds) {
  const ids = sanitizeSupplierPhotoIds(invoiceIds);
  if (ids.length === 0) return;

  if (pendingSupplierPhotoContext && pendingSupplierPhotoContext.mode === "inline") {
    activeSupplierInlineDraft.photoIds = sanitizeSupplierPhotoIds([
      ...(activeSupplierInlineDraft.photoIds || []),
      ...ids
    ]);
    renderSupplierInlinePhotosPreview();
    return;
  }

  if (pendingSupplierPhotoContext && pendingSupplierPhotoContext.mode === "tx") {
    const sup = supplierAccounts.find((s) => s.id === pendingSupplierPhotoContext.supplierId);
    const tx = sup && (sup.transactions || []).find((t) => t.id === pendingSupplierPhotoContext.txId);
    if (sup && tx) {
      tx.photoIds = sanitizeSupplierPhotoIds([...(tx.photoIds || []), ...ids]);
      tx.updatedAt = Date.now();
      sup.updatedAt = Date.now();
      await saveSupplierAccountsToStorage(true);
      renderInvoicesSectionView();
      if (activeSupplierTxModalId === tx.id) {
        openSupplierTxGalleryModal(tx.id);
      }
      showToast(`تم إرفاق ${ids.length === 1 ? "صورة الفاتورة" : `${ids.length} صور`} بالعملية`);
    }
  }
}

function registerSupplierPhotoHook(mode) {
  const sup = getActiveSupplier();
  if (mode === "tx" && sup && activeSupplierTxModalId) {
    pendingSupplierPhotoContext = { mode: "tx", supplierId: sup.id, txId: activeSupplierTxModalId };
  } else {
    pendingSupplierPhotoContext = { mode: "inline", supplierId: sup ? sup.id : null };
  }
  if (typeof setPendingExternalInvoiceTarget === "function") {
    setPendingExternalInvoiceTarget(async (invIds) => {
      await attachInvoiceIdsToSupplierTarget(invIds);
      pendingSupplierPhotoContext = null;
    });
  }
}

async function pickSupplierPhotosFromGallery(mode = "inline") {
  registerSupplierPhotoHook(mode);
  if (typeof startMultiPhotoPickerFlow === "function") {
    await startMultiPhotoPickerFlow(null);
  }
}

async function captureSupplierPhotoForTx(mode = "inline") {
  registerSupplierPhotoHook(mode);
  if (typeof captureNewInvoicePhoto === "function") {
    await captureNewInvoicePhoto(null);
  }
}

async function openSupplierLinkExistingInvoicesModal(mode = "inline") {
  if (typeof ensureInvoicesLoaded === "function") {
    await ensureInvoicesLoaded();
  }
  const sup = getActiveSupplier();
  if (!sup) return;

  if (mode === "tx" && activeSupplierTxModalId) {
    const tx = (sup.transactions || []).find((t) => t.id === activeSupplierTxModalId);
    if (!tx) return;
    activeSupplierLinkModalContext = { mode: "tx", supplierId: sup.id, txId: tx.id };
  } else {
    activeSupplierLinkModalContext = { mode: "inline" };
  }

  renderSupplierLinkExistingInvoicesList();
  const backdrop = document.getElementById("linkExistingInvoicesModalBackdrop");
  if (backdrop) backdrop.classList.remove("hidden");
}

function renderSupplierLinkExistingInvoicesList() {
  const listEl = document.getElementById("linkExistingInvoicesList");
  if (!listEl || !activeSupplierLinkModalContext) return;

  let currentPhotoIds = [];
  if (activeSupplierLinkModalContext.mode === "inline") {
    currentPhotoIds = activeSupplierInlineDraft.photoIds || [];
  } else if (activeSupplierLinkModalContext.mode === "tx") {
    const sup = supplierAccounts.find((s) => s.id === activeSupplierLinkModalContext.supplierId);
    const tx = sup && (sup.transactions || []).find((t) => t.id === activeSupplierLinkModalContext.txId);
    currentPhotoIds = tx ? (tx.photoIds || []) : [];
  }

  const linkedSet = new Set(currentPhotoIds);
  const sorted = typeof sortInvoicesNewestFirst === "function"
    ? sortInvoicesNewestFirst(allInvoices || [])
    : [...(allInvoices || [])];

  listEl.innerHTML = "";
  if (sorted.length === 0) {
    listEl.innerHTML = `
      <div style="text-align:center;padding:18px 10px;color:var(--text-subtle);font-size:12.5px;font-weight:700;">
        لا توجد صور فواتير محفوظة بعد. استخدم «+ صورة» أو «📷».
      </div>
    `;
    return;
  }

  const thumbFn = typeof getInvoiceThumbSrc === "function"
    ? getInvoiceThumbSrc
    : (i) => i.thumbFileUrl || i.thumbDataUrl || i.hdFileUrl || i.hdDataUrl || "";

  sorted.forEach((inv) => {
    const isLinked = linkedSet.has(inv.id);
    const row = document.createElement("button");
    row.type = "button";
    row.className = "link-existing-invoice-row" + (isLinked ? " is-linked" : "");
    const safeTitle = escapeHtml(inv.title || `فاتورة #${inv.serialNumber}`);
    row.innerHTML = `
      <img src="${thumbFn(inv)}" alt="${safeTitle}" class="link-existing-thumb" onerror="handleInvoiceImgError(this, '${inv.id}')" />
      <div style="flex:1;min-width:0;text-align:right;">
        <div style="font-size:12.5px;font-weight:700;color:var(--text);overflow-wrap:anywhere;">${safeTitle}</div>
        <div style="font-size:10.5px;color:var(--text-subtle);">#${inv.serialNumber} • ${escapeHtml(formatSupplierDateShort(inv.createdAt))}</div>
      </div>
      <span class="pill-badge" style="flex-shrink:0;">${isLinked ? "✓ مرفقة" : "+ إرفاق"}</span>
    `;
    row.addEventListener("click", async () => {
      if (activeSupplierLinkModalContext.mode === "inline") {
        if (linkedSet.has(inv.id)) {
          activeSupplierInlineDraft.photoIds = activeSupplierInlineDraft.photoIds.filter((id) => id !== inv.id);
        } else {
          activeSupplierInlineDraft.photoIds.push(inv.id);
        }
        renderSupplierInlinePhotosPreview();
      } else if (activeSupplierLinkModalContext.mode === "tx") {
        const sup = supplierAccounts.find((s) => s.id === activeSupplierLinkModalContext.supplierId);
        const tx = sup && (sup.transactions || []).find((t) => t.id === activeSupplierLinkModalContext.txId);
        if (sup && tx) {
          if (linkedSet.has(inv.id)) {
            tx.photoIds = (tx.photoIds || []).filter((id) => id !== inv.id);
          } else {
            tx.photoIds = sanitizeSupplierPhotoIds([...(tx.photoIds || []), inv.id]);
          }
          tx.updatedAt = Date.now();
          sup.updatedAt = Date.now();
          await saveSupplierAccountsToStorage(true);
          renderInvoicesSectionView();
          if (activeSupplierTxModalId === tx.id) {
            openSupplierTxGalleryModal(tx.id);
          }
        }
      }
      renderSupplierLinkExistingInvoicesList();
    });
    listEl.appendChild(row);
  });
}

/* ---------------- مشاركة ونسخ وتصدير كشف الحساب كصورة HD ---------------- */

function formatSupplierStatementForShare(sup) {
  const ledger = computeSupplierLedgerData(sup);
  const lines = [
    `كشف حساب المورد #${sup.serialNumber}: ${sup.name}`,
    `إجمالي له: ${formatSupplierMoney(ledger.totalCredit)} • إجمالي عليه: ${formatSupplierMoney(ledger.totalDebit)}`,
    `الرصيد الحالي: ${formatBalanceWithLabel(ledger.currentBalance)}`,
    "--------------------"
  ];
  if (ledger.rowsNewestFirst.length === 0) {
    lines.push("(لا توجد عمليات مسجلة)");
  } else {
    ledger.rowsNewestFirst.forEach((tx) => {
      const tType = tx.type === "debit" ? "عليه" : "له";
      const det = tx.details ? ` | ${tx.details}` : "";
      lines.push(`${formatSupplierDateShort(tx.dateTs)} | ${formatSupplierMoney(tx.amount)} (${tType})${det} | الرصيد: ${formatBalanceWithLabel(tx.runningBalance)}`);
    });
  }
  return lines.join("\n");
}

async function copySupplierStatementById(supId) {
  const sup = supplierAccounts.find((s) => s.id === supId);
  if (!sup) return;
  const text = formatSupplierStatementForShare(sup);
  const copied = typeof copyTextToClipboard === "function" ? await copyTextToClipboard(text) : false;
  showToast(copied ? `تم نسخ كشف حساب ${sup.name}` : "تعذر النسخ للحافظة");
}

async function shareSupplierStatementById(supId) {
  const sup = supplierAccounts.find((s) => s.id === supId);
  if (!sup) return;
  const title = `كشف حساب ${sup.name} (#${sup.serialNumber})`;
  const text = formatSupplierStatementForShare(sup);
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
  await copySupplierStatementById(supId);
}

async function shareActiveSupplierStatement() {
  const sup = getActiveSupplier();
  if (sup) await shareSupplierStatementById(sup.id);
}

async function openActiveSupplierImagePreview() {
  const sup = getActiveSupplier();
  if (!sup) return;
  await openSupplierImagePreview(sup);
}

async function openSupplierImagePreview(sup, requestedPaperMm = null) {
  if (!sup) return;
  const paperMm = (requestedPaperMm === 58 || requestedPaperMm === 80)
    ? (typeof setPreferredPaperWidthMm === "function" ? setPreferredPaperWidthMm(requestedPaperMm) : requestedPaperMm)
    : (typeof getPreferredPaperWidthMm === "function" ? getPreferredPaperWidthMm() : 80);
  if (typeof currentPreviewNoteObject !== "undefined") currentPreviewNoteObject = null;
  window.currentPreviewSupplierMiniOptions = null;
  window.currentPreviewFreeInvoiceOptions = null;
  window.currentPreviewSupplierObject = sup;
  if (typeof currentPreviewPaperMm !== "undefined") currentPreviewPaperMm = paperMm;
  if (typeof updateImagePaperSwitchButtons === "function") updateImagePaperSwitchButtons(paperMm);

  try {
    const rendered = await generateHdSupplierLedgerPng(sup, paperMm);
    if (typeof currentGeneratedImageState !== "undefined") {
      currentGeneratedImageState = rendered;
    }
    const imgEl = document.getElementById("receiptImagePreviewImg");
    const dimsEl = document.getElementById("receiptImageDimsBadge");
    if (imgEl) imgEl.src = rendered.dataUrl;
    if (dimsEl) dimsEl.textContent = `${paperMm}mm • ${rendered.width}×${rendered.height} HD`;
    const backdrop = document.getElementById("receiptImageModalBackdrop");
    if (backdrop) backdrop.classList.remove("hidden");
  } catch (err) {
    console.error("openSupplierImagePreview error:", err);
    showToast("تعذر توليد صورة كشف الحساب HD");
  }
}

async function openSupplierMiniReceiptPreview(options, requestedPaperMm = 58) {
  if (!options) return;
  const paperMm = requestedPaperMm === 80 ? 80 : 58;
  if (typeof currentPreviewNoteObject !== "undefined") currentPreviewNoteObject = null;
  window.currentPreviewSupplierObject = null;
  window.currentPreviewFreeInvoiceOptions = null;
  window.currentPreviewSupplierMiniOptions = options;
  if (typeof currentPreviewPaperMm !== "undefined") currentPreviewPaperMm = paperMm;
  if (typeof updateImagePaperSwitchButtons === "function") updateImagePaperSwitchButtons(paperMm);

  try {
    const rendered = await generateHdSupplierMiniReceiptPng(options, paperMm);
    if (typeof currentGeneratedImageState !== "undefined") {
      currentGeneratedImageState = rendered;
    }
    const imgEl = document.getElementById("receiptImagePreviewImg");
    const dimsEl = document.getElementById("receiptImageDimsBadge");
    if (imgEl) imgEl.src = rendered.dataUrl;
    if (dimsEl) dimsEl.textContent = `إيصال صغير ${paperMm}mm • ${rendered.width}×${rendered.height}`;
    const backdrop = document.getElementById("receiptImageModalBackdrop");
    if (backdrop) backdrop.classList.remove("hidden");
  } catch (err) {
    console.error("openSupplierMiniReceiptPreview error:", err);
    showToast("تعذر توليد الإيصال الصغير");
  }
}

async function generateHdSupplierMiniReceiptPng(options, requestedPaperMm = 58) {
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

  const isSuppliersMode = options.mode === "suppliers";
  const measureCanvas = document.createElement("canvas");
  const mCtx = measureCanvas.getContext("2d");
  mCtx.direction = "rtl";

  const rowFont = is80 ? 13 : 11;
  const headFont = is80 ? 12 : 10;
  const lineH = Math.round(rowFont * 1.25);

  if (isSuppliersMode) {
    const sups = Array.isArray(options.suppliers) ? options.suppliers : [];
    const colNameW = Math.round(CONTENT_W * 0.42);
    const colCredW = Math.round(CONTENT_W * 0.18);
    const colDebW = Math.round(CONTENT_W * 0.18);
    const colBalW = Math.max(54, CONTENT_W - colNameW - colCredW - colDebW);

    let gCred = 0;
    let gDeb = 0;
    mCtx.font = `700 ${rowFont}px ${FONT_FAMILY}`;
    const prepared = sups.map((sup) => {
      const l = computeSupplierLedgerData(sup);
      gCred += l.totalCredit;
      gDeb += l.totalDebit;
      const nameLines = typeof wrapCanvasArabicText === "function"
        ? wrapCanvasArabicText(mCtx, `#${sup.serialNumber} ${sup.name}`, colNameW - 8)
        : [`#${sup.serialNumber} ${sup.name}`];
      const rowH = Math.max(26, nameLines.length * lineH + 10);
      return { sup, ledger: l, nameLines, rowH };
    });
    const gNet = Math.round((gCred - gDeb) * 100) / 100;

    const headerH = 44;
    const headRowH = 24;
    const bodyH = prepared.reduce((s, r) => s + r.rowH, 0) || 30;
    const sumH = 38;
    const footerH = 24;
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
    ctx.font = `700 ${is80 ? 17 : 14}px ${FONT_FAMILY}`;
    ctx.fillText(`${storeLabel} • إيصال موردين`, LOGICAL_W / 2, y + 16);
    ctx.fillStyle = "#0d7a5f";
    ctx.font = `700 ${is80 ? 13 : 11}px ${FONT_FAMILY}`;
    ctx.fillText(`العدد: ${sups.length} • ${formatSupplierDateShort(Date.now())}`, LOGICAL_W / 2, y + 34);
    y += headerH;

    const rightEdge = SIDE_PAD + CONTENT_W;
    const cols = [
      { label: "المورد", xRight: rightEdge, w: colNameW },
      { label: "له", xRight: rightEdge - colNameW, w: colCredW },
      { label: "عليه", xRight: rightEdge - colNameW - colCredW, w: colDebW },
      { label: "الرصيد", xRight: rightEdge - colNameW - colCredW - colDebW, w: colBalW }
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

    prepared.forEach((item) => {
      const { ledger, nameLines, rowH } = item;
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(SIDE_PAD, y + rowH);
      ctx.lineTo(SIDE_PAD + CONTENT_W, y + rowH);
      ctx.stroke();

      ctx.font = `700 ${rowFont}px ${FONT_FAMILY}`;
      ctx.fillStyle = "#0f172a";
      const startY = y + (rowH - nameLines.length * lineH) / 2 + lineH - 2;
      nameLines.forEach((ln, li) => {
        ctx.fillText(ln, cols[0].xRight - cols[0].w / 2, startY + li * lineH);
      });
      const midY = y + rowH / 2 + 4;
      ctx.fillStyle = "#065f46";
      ctx.fillText(formatSupplierMoney(ledger.totalCredit), cols[1].xRight - cols[1].w / 2, midY);
      ctx.fillStyle = "#be123c";
      ctx.fillText(formatSupplierMoney(ledger.totalDebit), cols[2].xRight - cols[2].w / 2, midY);
      ctx.fillStyle = ledger.currentBalance > 0 ? "#065f46" : (ledger.currentBalance < 0 ? "#be123c" : "#475569");
      ctx.fillText(formatBalanceWithLabel(ledger.currentBalance), cols[3].xRight - cols[3].w / 2, midY);
      y += rowH;
    });

    y += 6;
    ctx.fillStyle = "#ecfdf5";
    ctx.strokeStyle = "#0d7a5f";
    ctx.fillRect(SIDE_PAD, y, CONTENT_W, 30);
    ctx.strokeRect(SIDE_PAD, y, CONTENT_W, 30);
    ctx.fillStyle = "#0f172a";
    ctx.font = `700 ${is80 ? 12.5 : 10.5}px ${FONT_FAMILY}`;
    ctx.fillText(`الصافي الإجمالي: ${formatBalanceWithLabel(gNet)}`, LOGICAL_W / 2, y + 19);

    return {
      dataUrl: canvas.toDataURL("image/png"),
      width: canvas.width,
      height: canvas.height,
      fileName: `Suppliers_MiniReceipt_${paperMm}mm.png`,
      title: "إيصال أرصدة موردين"
    };
  }

  // وضع العمليات المحددة لمورد واحد
  const sup = options.supplier;
  const txs = Array.isArray(options.transactions) ? options.transactions : [];
  const fullLedger = computeSupplierLedgerData(sup);

  const colDateW = Math.round(CONTENT_W * 0.22);
  const colAmtW = Math.round(CONTENT_W * 0.21);
  const colTypeW = Math.round(CONTENT_W * 0.14);
  const colDetW = Math.max(60, CONTENT_W - colDateW - colAmtW - colTypeW);

  let selCred = 0;
  let selDeb = 0;
  mCtx.font = `700 ${rowFont}px ${FONT_FAMILY}`;
  const prepared = txs.map((tx) => {
    const amt = normalizeSupplierAmount(tx.amount);
    if (tx.type === "debit") selDeb += amt;
    else selCred += amt;
    const detTxt = tx.details || (tx.photoIds && tx.photoIds.length > 0 ? `فاتورة (${tx.photoIds.length})` : "—");
    const detLines = typeof wrapCanvasArabicText === "function"
      ? wrapCanvasArabicText(mCtx, detTxt, colDetW - 8)
      : [detTxt];
    const rowH = Math.max(24, detLines.length * lineH + 9);
    return { tx, amt, detLines, rowH };
  });
  const selNet = Math.round((selCred - selDeb) * 100) / 100;

  const headerH = 44;
  const headRowH = 22;
  const bodyH = prepared.reduce((s, r) => s + r.rowH, 0) || 28;
  const sumH = 46;
  const footerH = 22;
  const LOGICAL_H = TOP_PAD + headerH + headRowH + bodyH + sumH + footerH + BOTTOM_PAD + 6;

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
  ctx.fillText(`${storeLabel} • إيصال عمليات`, LOGICAL_W / 2, y + 15);
  ctx.fillStyle = "#0d7a5f";
  ctx.font = `700 ${is80 ? 15 : 12.5}px ${FONT_FAMILY}`;
  ctx.fillText(`#${sup.serialNumber} ${sup.name}`, LOGICAL_W / 2, y + 34);
  y += headerH;

  const rightEdge = SIDE_PAD + CONTENT_W;
  const cols = [
    { label: "التاريخ", xRight: rightEdge, w: colDateW },
    { label: "المبلغ", xRight: rightEdge - colDateW, w: colAmtW },
    { label: "تفاصيل العملية", xRight: rightEdge - colDateW - colAmtW, w: colDetW },
    { label: "النوع", xRight: rightEdge - colDateW - colAmtW - colDetW, w: colTypeW }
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

  prepared.forEach((item) => {
    const { tx, amt, detLines, rowH } = item;
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(SIDE_PAD, y + rowH);
    ctx.lineTo(SIDE_PAD + CONTENT_W, y + rowH);
    ctx.stroke();

    const midY = y + rowH / 2 + 4;
    ctx.font = `700 ${rowFont}px ${FONT_FAMILY}`;
    ctx.fillStyle = "#0f172a";
    ctx.fillText(formatSupplierDateShort(tx.dateTs), cols[0].xRight - cols[0].w / 2, midY);
    ctx.fillText(formatSupplierMoney(amt), cols[1].xRight - cols[1].w / 2, midY);

    const startDetY = y + (rowH - detLines.length * lineH) / 2 + lineH - 2;
    detLines.forEach((ln, li) => {
      ctx.fillText(ln, cols[2].xRight - cols[2].w / 2, startDetY + li * lineH);
    });

    ctx.fillStyle = tx.type === "debit" ? "#be123c" : "#065f46";
    ctx.fillText(tx.type === "debit" ? "عليه" : "له", cols[3].xRight - cols[3].w / 2, midY);
    y += rowH;
  });

  y += 6;
  ctx.fillStyle = "#ecfdf5";
  ctx.strokeStyle = "#0d7a5f";
  ctx.lineWidth = 1;
  ctx.fillRect(SIDE_PAD, y, CONTENT_W, 40);
  ctx.strokeRect(SIDE_PAD, y, CONTENT_W, 40);
  ctx.fillStyle = "#0f172a";
  ctx.font = `700 ${is80 ? 12.5 : 10.5}px ${FONT_FAMILY}`;
  ctx.fillText(
    `العمليات: ${txs.length} • له: ${formatSupplierMoney(selCred)} • عليه: ${formatSupplierMoney(selDeb)}`,
    LOGICAL_W / 2,
    y + 15
  );
  ctx.fillStyle = "#0d7a5f";
  ctx.fillText(
    `صافي المحددة: ${formatBalanceWithLabel(selNet)} | الرصيد الكلي: ${formatBalanceWithLabel(fullLedger.currentBalance)}`,
    LOGICAL_W / 2,
    y + 32
  );
  y += 46;

  ctx.fillStyle = "#475569";
  ctx.font = `700 ${is80 ? 11 : 9.5}px ${FONT_FAMILY}`;
  ctx.fillText(`${formatSupplierDateShort(Date.now())} • ${storeLabel}`, LOGICAL_W / 2, y + 10);

  const cleanName = String(sup.name || "supplier").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 32);
  return {
    dataUrl: canvas.toDataURL("image/png"),
    width: canvas.width,
    height: canvas.height,
    fileName: `MiniReceipt_${cleanName}_${paperMm}mm.png`,
    title: `إيصال ${sup.name}`
  };
}

async function generateHdSupplierLedgerPng(sup, requestedPaperMm = 80) {
  if (document.fonts && document.fonts.ready) {
    try { await document.fonts.ready; } catch (_) {}
  }

  const paperMm = Number(requestedPaperMm) >= 70 ? 80 : 58;
  const is80 = paperMm === 80;
  const HD_SCALE = 2;
  const LOGICAL_W = is80 ? 540 : 384;
  const SIDE_PAD = is80 ? 12 : 8;
  const TOP_PAD = is80 ? 10 : 8;
  const BOTTOM_PAD = is80 ? 10 : 8;
  const CONTENT_W = LOGICAL_W - SIDE_PAD * 2;
  const FONT_FAMILY = "'Noto Sans Arabic', 'Tahoma', 'Arial', 'Amiri', sans-serif";

  const ledger = computeSupplierLedgerData(sup);
  const rows = ledger.rowsNewestFirst;

  const measureCanvas = document.createElement("canvas");
  const mCtx = measureCanvas.getContext("2d");
  mCtx.direction = "rtl";

  // تقسيم عرض الأعمدة الخمسة من اليمين لليسار: التاريخ | المبلغ | تفاصيل العملية | نوع العملية | الرصيد
  const colDateW = Math.round(CONTENT_W * 0.18);
  const colAmtW = Math.round(CONTENT_W * 0.18);
  const colTypeW = Math.round(CONTENT_W * 0.13);
  const colBalW = Math.round(CONTENT_W * 0.21);
  const colDetW = Math.max(64, CONTENT_W - colDateW - colAmtW - colTypeW - colBalW);

  const rowFontSize = is80 ? 13.5 : 10.5;
  const headFontSize = is80 ? 13 : 10;
  const lineH = Math.round(rowFontSize * 1.25);

  mCtx.font = `700 ${rowFontSize}px ${FONT_FAMILY}`;
  const measuredRows = rows.map((tx) => {
    const detLabel = tx.details || (tx.photoIds && tx.photoIds.length > 0 ? `فاتورة (${tx.photoIds.length} صورة)` : "—");
    const detLines = typeof wrapCanvasArabicText === "function"
      ? wrapCanvasArabicText(mCtx, detLabel, colDetW - 8)
      : [detLabel];
    const rowH = Math.max(is80 ? 28 : 24, detLines.length * lineH + 10);
    return { tx, detLines, rowH };
  });

  const storeLabel = typeof getEffectiveStoreName === "function" ? getEffectiveStoreName() : "بقالة العزي";
  const headerH = is80 ? 52 : 44;
  const summaryH = is80 ? 30 : 26;
  const tableHeadH = is80 ? 26 : 22;
  const tableBodyH = measuredRows.length > 0 ? measuredRows.reduce((s, r) => s + r.rowH, 0) : (is80 ? 34 : 28);
  const footerH = is80 ? 28 : 24;

  const LOGICAL_H = TOP_PAD + headerH + summaryH + tableHeadH + tableBodyH + footerH + BOTTOM_PAD + 16;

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
  ctx.font = `700 ${is80 ? 18 : 14.5}px ${FONT_FAMILY}`;
  ctx.fillText(`${storeLabel} • كشف حساب مورد`, LOGICAL_W / 2, y + (is80 ? 18 : 15));

  ctx.font = `700 ${is80 ? 16 : 13}px ${FONT_FAMILY}`;
  ctx.fillStyle = "#0d7a5f";
  ctx.fillText(`#${sup.serialNumber} ${sup.name}`, LOGICAL_W / 2, y + (is80 ? 40 : 34));
  y += headerH;

  // شريط الملخص
  ctx.fillStyle = "#ecfdf5";
  ctx.strokeStyle = "#0d7a5f";
  ctx.lineWidth = 1;
  ctx.fillRect(SIDE_PAD, y, CONTENT_W, summaryH - 4);
  ctx.strokeRect(SIDE_PAD, y, CONTENT_W, summaryH - 4);
  ctx.fillStyle = "#0f172a";
  ctx.font = `700 ${is80 ? 13 : 10.5}px ${FONT_FAMILY}`;
  ctx.fillText(
    `له: ${formatSupplierMoney(ledger.totalCredit)}  •  عليه: ${formatSupplierMoney(ledger.totalDebit)}  •  الرصيد: ${formatBalanceWithLabel(ledger.currentBalance)}`,
    LOGICAL_W / 2,
    y + Math.round((summaryH - 4) / 2) + 4
  );
  y += summaryH + 4;

  // حدود وأعمدة الجدول من اليمين إلى اليسار
  const rightEdge = SIDE_PAD + CONTENT_W;
  const cols = [
    { label: "التاريخ", xRight: rightEdge, w: colDateW },
    { label: "المبلغ", xRight: rightEdge - colDateW, w: colAmtW },
    { label: "تفاصيل العملية", xRight: rightEdge - colDateW - colAmtW, w: colDetW },
    { label: "النوع", xRight: rightEdge - colDateW - colAmtW - colDetW, w: colTypeW },
    { label: "الرصيد", xRight: rightEdge - colDateW - colAmtW - colDetW - colTypeW, w: colBalW }
  ];

  ctx.fillStyle = "#f1f5f9";
  ctx.fillRect(SIDE_PAD, y, CONTENT_W, tableHeadH);
  ctx.strokeStyle = "#0f172a";
  ctx.lineWidth = 1.2;
  ctx.strokeRect(SIDE_PAD, y, CONTENT_W, tableHeadH + tableBodyH);

  ctx.fillStyle = "#0f172a";
  ctx.font = `700 ${headFontSize}px ${FONT_FAMILY}`;
  ctx.textAlign = "center";
  cols.forEach((c, idx) => {
    ctx.fillText(c.label, c.xRight - c.w / 2, y + tableHeadH / 2 + 4);
    if (idx > 0) {
      ctx.beginPath();
      ctx.moveTo(c.xRight, y);
      ctx.lineTo(c.xRight, y + tableHeadH + tableBodyH);
      ctx.stroke();
    }
  });
  y += tableHeadH;

  if (measuredRows.length === 0) {
    ctx.font = `700 ${rowFontSize}px ${FONT_FAMILY}`;
    ctx.fillStyle = "#64748b";
    ctx.fillText("لا توجد عمليات مسجلة", LOGICAL_W / 2, y + tableBodyH / 2 + 4);
    y += tableBodyH;
  } else {
    measuredRows.forEach((item) => {
      const { tx, detLines, rowH } = item;
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(SIDE_PAD, y + rowH);
      ctx.lineTo(SIDE_PAD + CONTENT_W, y + rowH);
      ctx.stroke();

      const midY = y + rowH / 2 + 4;
      ctx.font = `700 ${rowFontSize}px ${FONT_FAMILY}`;
      ctx.fillStyle = "#0f172a";

      // 1) التاريخ
      ctx.fillText(formatSupplierDateShort(tx.dateTs), cols[0].xRight - cols[0].w / 2, midY);
      // 2) المبلغ
      ctx.fillText(formatSupplierMoney(tx.amount), cols[1].xRight - cols[1].w / 2, midY);
      // 3) تفاصيل العملية
      const startDetY = y + (rowH - detLines.length * lineH) / 2 + lineH - 2;
      detLines.forEach((ln, li) => {
        ctx.fillText(ln, cols[2].xRight - cols[2].w / 2, startDetY + li * lineH);
      });
      // 4) نوع العملية
      ctx.fillStyle = tx.type === "debit" ? "#be123c" : "#065f46";
      ctx.fillText(tx.type === "debit" ? "عليه" : "له", cols[3].xRight - cols[3].w / 2, midY);
      // 5) الرصيد
      ctx.fillStyle = tx.runningBalance > 0 ? "#065f46" : (tx.runningBalance < 0 ? "#be123c" : "#475569");
      ctx.fillText(formatBalanceWithLabel(tx.runningBalance), cols[4].xRight - cols[4].w / 2, midY);

      y += rowH;
    });
  }

  y += 6;
  ctx.fillStyle = "#475569";
  ctx.font = `700 ${is80 ? 11.5 : 9.5}px ${FONT_FAMILY}`;
  ctx.textAlign = "center";
  ctx.fillText(`العمليات: ${rows.length}  •  ${formatSupplierDateShort(Date.now())}  •  ${storeLabel}`, LOGICAL_W / 2, y + 12);

  const dataUrl = canvas.toDataURL("image/png");
  const cleanName = String(sup.name || "supplier").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 36);
  return {
    dataUrl,
    width: canvas.width,
    height: canvas.height,
    fileName: `Supplier_${cleanName}_${paperMm}mm_HD.png`,
    title: `كشف حساب ${sup.name}`
  };
}
