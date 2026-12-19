"use strict";

/* ============================================================================
 *  معرض الفواتير واستوديو الاقتصاص التلقائي وتحسين HD
 *  (تخزين محلي IndexedDB + تصدير HD لمجلد Download/مجلد النواقص/صور الفواتير)
 * ============================================================================ */

const INVOICES_VIEW_MODE_KEY = "smart_notes_invoices_view_mode_v1";
const INVOICES_AUTO_EXPORT_KEY = "smart_notes_invoices_auto_export_v1";
const INVOICES_SORT_MODE_KEY = "smart_notes_invoices_sort_mode_v1";

let allInvoices = [];
let invoicesViewMode = "cards"; // "cards" | "grid"
let invoicesSortMode = "newest"; // "newest" | "oldest" | "title"
let invoicesSearchQuery = "";
let activeViewerInvoiceId = null;
let viewerPhotoIdList = [];
let viewerSourceNoteId = null;
let viewerSavedScrollY = 0;
let viewerZoomScale = 1;
let viewerPanX = 0;
let viewerPanY = 0;
let invoicesLoaded = false;
let invoicesLoadPromise = null;
let cropRenderRafId = 0;
let cropTargetNoteId = null;
let pendingFallbackPhotoTargetNoteId = null;
let pendingExternalInvoiceTargetHandler = null;

function setPendingExternalInvoiceTarget(handler) {
  pendingExternalInvoiceTargetHandler = typeof handler === "function" ? handler : null;
}

// حالة استوديو الاقتصاص والتدوير والتراجع/التقدم
let cropSession = null;

// إدارة استيراد الصور المتعدد (مع مؤشر التقدم وحماية الفشل الجزئي ومنع التكرار)
const nativeMultiBatchHandlers = new Map();
let activeBatchImportState = null;

/* ---------------- أدوات المساعدة العامة والأسماء التلقائية ---------------- */

function computeDataUrlFingerprint(dataUrl) {
  const str = String(dataUrl || "");
  if (!str) return "";
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const len = str.length;
  const step = Math.max(1, Math.floor(len / 512));
  for (let i = 0; i < len; i += step) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 255);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `fp_${len.toString(36)}_${(h1 >>> 0).toString(16)}_${(h2 >>> 0).toString(16)}`;
}

function normalizeInvoiceAmountStr(val) {
  const raw = String(val === undefined || val === null ? "" : val).trim();
  if (!raw) return "";
  const norm = raw
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٫,]/g, ".");
  const cleaned = norm.replace(/[^0-9.]/g, "");
  if (!cleaned) return "";
  const parts = cleaned.split(".");
  return parts.length > 1 ? `${parts[0] || "0"}.${parts.slice(1).join("").slice(0, 2)}` : parts[0];
}

function getInvoiceHdSrc(inv) {
  if (!inv) return "";
  return String(inv.hdDataUrl || inv.hdFileUrl || "").trim();
}

function getInvoiceThumbSrc(inv) {
  if (!inv) return "";
  return String(inv.thumbDataUrl || inv.thumbFileUrl || inv.hdDataUrl || inv.hdFileUrl || "").trim();
}

function handleInvoiceImgError(imgEl, invId) {
  if (!imgEl) return;
  const inv = allInvoices.find((i) => i.id === invId);
  if (!inv) return;
  const sources = [
    inv.hdDataUrl,
    inv.thumbDataUrl,
    inv.hdFileUrl,
    inv.thumbFileUrl
  ].filter(Boolean);
  const step = parseInt(imgEl.dataset.errorStep || "0", 10) + 1;
  imgEl.dataset.errorStep = String(step);
  if (step < sources.length) {
    imgEl.src = sources[step];
  } else {
    imgEl.style.opacity = "0.4";
    imgEl.title = "تعذر تحميل صورة الفاتورة";
  }
}
if (typeof window !== "undefined") {
  window.handleInvoiceImgError = handleInvoiceImgError;
}


function offloadInvoiceToInternalStorage(record) {
  if (!record || typeof window === "undefined") return record;
  if (!window.AndroidBridge || typeof window.AndroidBridge.saveInternalInvoiceFile !== "function") {
    return record;
  }
  const ver = record.updatedAt || Date.now();
  try {
    if (record.hdDataUrl && record.hdDataUrl.startsWith("data:")) {
      const storedHd = window.AndroidBridge.saveInternalInvoiceFile(record.id, record.hdDataUrl, "hd");
      if (storedHd && typeof storedHd === "string") {
        record.hdFileUrl = storedHd.includes("?") ? storedHd : `${storedHd}?v=${ver}`;
      }
    }
    if (record.thumbDataUrl && record.thumbDataUrl.startsWith("data:")) {
      const storedThumb = window.AndroidBridge.saveInternalInvoiceFile(record.id, record.thumbDataUrl, "thumb");
      if (storedThumb && typeof storedThumb === "string") {
        record.thumbFileUrl = storedThumb.includes("?") ? storedThumb : `${storedThumb}?v=${ver}`;
      }
    }
  } catch (err) {
    console.warn("offloadInvoiceToInternalStorage fallback:", err);
  }
  return record;
}

async function imageSrcToDataUrl(src) {
  const clean = String(src || "").trim();
  if (!clean) return "";
  if (clean.startsWith("data:")) return clean;
  try {
    const resp = await fetch(clean);
    if (!resp.ok) return "";
    const blob = await resp.blob();
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : "");
      reader.onerror = () => resolve("");
      reader.readAsDataURL(blob);
    });
  } catch (_) {
    return "";
  }
}

let invoiceMigrationRunning = false;
async function migrateInvoicesToExternalFiles() {
  if (invoiceMigrationRunning || typeof window === "undefined") return;
  if (!window.AndroidBridge || typeof window.AndroidBridge.saveInternalInvoiceFile !== "function") return;
  invoiceMigrationRunning = true;
  try {
    for (const inv of allInvoices) {
      const hasInlineHd = Boolean(inv.hdDataUrl && inv.hdDataUrl.startsWith("data:"));
      const hasInlineThumb = Boolean(inv.thumbDataUrl && inv.thumbDataUrl.startsWith("data:"));
      if (!hasInlineHd && !hasInlineThumb) continue;
      offloadInvoiceToInternalStorage(inv);
      if (!inv.hdDataUrl && inv.hdFileUrl && typeof idbPutInvoice === "function") {
        await idbPutInvoice(inv).catch(() => {});
      }
      await new Promise((r) => setTimeout(r, 12));
    }
  } finally {
    invoiceMigrationRunning = false;
  }
}

function normalizeInvoiceRecord(inv, fallbackIndex = 1) {
  const created = Number(inv && inv.createdAt) || Date.now();
  const updated = Number(inv && inv.updatedAt) || created;
  const serial = Math.max(1, Number(inv && inv.serialNumber) || fallbackIndex);
  const rawTitle = String((inv && inv.title) || "").trim();
  const autoTitle = generateDefaultInvoiceTitle(serial, created);
  const hdDataUrl = String((inv && inv.hdDataUrl) || "");
  const hdFileUrl = String((inv && inv.hdFileUrl) || "");
  const thumbDataUrl = String((inv && inv.thumbDataUrl) || (hdFileUrl ? "" : hdDataUrl) || "");
  const thumbFileUrl = String((inv && inv.thumbFileUrl) || "");
  const rawHash = String((inv && inv.contentHash) || "").trim();
  const rawMode = String((inv && inv.enhanceMode) || "").trim();
  const legacyEnhanced = inv && typeof inv.hdEnhanced === "boolean" ? inv.hdEnhanced : true;
  const enhanceMode = ["original", "hd", "bw"].includes(rawMode)
    ? rawMode
    : (legacyEnhanced ? "hd" : "original");
  const rawStatus = String((inv && inv.paymentStatus) || "").trim();
  const paymentStatus = ["paid", "credit"].includes(rawStatus) ? rawStatus : "";
  return {
    id: String((inv && inv.id) || generateInvoiceId()),
    serialNumber: serial,
    title: rawTitle || autoTitle,
    isAutoTitle: Boolean(inv && inv.isAutoTitle) || !rawTitle,
    createdAt: created,
    updatedAt: updated,
    hdDataUrl,
    hdFileUrl,
    thumbDataUrl,
    thumbFileUrl,
    width: Math.max(0, Number(inv && inv.width) || 0),
    height: Math.max(0, Number(inv && inv.height) || 0),
    hdEnhanced: enhanceMode !== "original",
    enhanceMode,
    supplier: String((inv && inv.supplier) || "").trim().slice(0, 80),
    amount: normalizeInvoiceAmountStr(inv && inv.amount),
    paymentStatus,
    contentHash: rawHash || computeDataUrlFingerprint(hdDataUrl || hdFileUrl)
  };
}

function generateInvoiceId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return "inv_" + crypto.randomUUID();
  }
  return "inv_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 9);
}

function getNextInvoiceSerialNumber() {
  const maxSerial = allInvoices.reduce((m, item) => Math.max(m, Number(item.serialNumber) || 0), 0);
  return maxSerial + 1;
}

function formatInvoiceDateShort(ts) {
  const d = new Date(Number(ts) || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}/${m}/${day}`;
}

function formatInvoiceDateTime(ts) {
  const d = new Date(Number(ts) || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  let h = d.getHours();
  const min = String(d.getMinutes()).padStart(2, "0");
  const ampm = h >= 12 ? "م" : "ص";
  h = h % 12 || 12;
  return `${y}/${m}/${day} • ${h}:${min} ${ampm}`;
}

function generateDefaultInvoiceTitle(serialNumber, timestamp = Date.now()) {
  return `فاتورة #${serialNumber} — ${formatInvoiceDateShort(timestamp)}`;
}

function sortInvoicesNewestFirst(list) {
  return [...(Array.isArray(list) ? list : [])].sort((a, b) => {
    const diffCreated = (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
    if (diffCreated !== 0) return diffCreated;
    return (Number(b.serialNumber) || 0) - (Number(a.serialNumber) || 0);
  });
}

function sortInvoicesByMode(list, mode = invoicesSortMode) {
  const arr = [...(Array.isArray(list) ? list : [])];
  if (mode === "oldest") {
    return arr.sort((a, b) => {
      const diffCreated = (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
      if (diffCreated !== 0) return diffCreated;
      return (Number(a.serialNumber) || 0) - (Number(b.serialNumber) || 0);
    });
  }
  if (mode === "title") {
    return arr.sort((a, b) => {
      const cmp = String(a.title || "").localeCompare(String(b.title || ""), "ar");
      if (cmp !== 0) return cmp;
      return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
    });
  }
  if (mode === "credit") {
    return sortInvoicesNewestFirst(arr.filter((i) => i.paymentStatus === "credit"));
  }
  return sortInvoicesNewestFirst(arr);
}

function ensureInvoicesLoaded() {
  if (invoicesLoaded) return Promise.resolve(allInvoices);
  if (invoicesLoadPromise) return invoicesLoadPromise;
  invoicesLoadPromise = loadInvoicesFromStorage().finally(() => {
    invoicesLoadPromise = null;
  });
  return invoicesLoadPromise;
}

async function loadInvoicesFromStorage() {
  try {
    const savedMode = localStorage.getItem(INVOICES_VIEW_MODE_KEY);
    if (savedMode === "grid" || savedMode === "cards") {
      invoicesViewMode = savedMode;
    }
    const savedSort = localStorage.getItem(INVOICES_SORT_MODE_KEY);
    if (["newest", "oldest", "title", "credit"].includes(savedSort)) {
      invoicesSortMode = savedSort;
    }
  } catch (_) {}

  try {
    if (typeof idbGetAllInvoices === "function") {
      const loaded = await idbGetAllInvoices();
      allInvoices = sortInvoicesNewestFirst(
        loaded.map((inv, idx) => normalizeInvoiceRecord(inv, idx + 1))
      );
      invoicesLoaded = true;
    }
  } catch (err) {
    console.error("Failed loading invoices:", err);
    allInvoices = [];
  }
  updateInvoicesCountBadges();
  if (typeof renderNotePhotosSection === "function") renderNotePhotosSection();
  if (typeof syncWarmBootCounts === "function") syncWarmBootCounts();
  if (typeof window !== "undefined") {
    setTimeout(() => { migrateInvoicesToExternalFiles(); }, 650);
  }
  return allInvoices;
}

function updateInvoicesCountBadges(overrideCount = null) {
  const countNum = overrideCount !== null ? Number(overrideCount) || 0 : allInvoices.length;
  const countStr = String(countNum);
  const galTabBadge = document.getElementById("supTabGalleryCount");
  if (galTabBadge) galTabBadge.textContent = countStr;
  const navBadge = document.getElementById("invoicesCountNavBadge");
  const headerBadge = document.getElementById("invoicesCountHeaderBadge");
  const countLabel = document.getElementById("invoicesTotalCountLabel");
  if (navBadge) {
    if (typeof suppliersLoaded !== "undefined" && suppliersLoaded && typeof supplierAccounts !== "undefined") {
      navBadge.textContent = String(supplierAccounts.length);
    } else {
      navBadge.textContent = countStr;
    }
  }
  if (headerBadge) headerBadge.textContent = countStr;
  const homePhotoKpi = document.getElementById("homeKpiPhotos");
  const homePhotoCard = document.getElementById("homeCardPhotosCount");
  if (homePhotoKpi) homePhotoKpi.textContent = countStr;
  if (homePhotoCard) homePhotoCard.textContent = countStr;
  if (countLabel) {
    const sortDesc = invoicesSortMode === "oldest"
      ? "الأقدم أولاً"
      : invoicesSortMode === "title"
        ? "مرتبة حسب العنوان"
        : invoicesSortMode === "credit"
          ? "الفواتير الآجلة"
          : "الأحدث أولاً";
    countLabel.textContent = `${countNum} فاتورة • ${sortDesc}`;
  }
}

/* ---------------- التبديل بين العرض والترتيب والبحث ---------------- */

function setInvoicesViewMode(mode) {
  invoicesViewMode = mode === "grid" ? "grid" : "cards";
  try {
    localStorage.setItem(INVOICES_VIEW_MODE_KEY, invoicesViewMode);
  } catch (_) {}
  renderInvoicesGallery();
}

function setInvoicesSortMode(mode) {
  if (!["newest", "oldest", "title", "credit"].includes(mode)) return;
  invoicesSortMode = mode;
  try {
    localStorage.setItem(INVOICES_SORT_MODE_KEY, invoicesSortMode);
  } catch (_) {}
  renderInvoicesGallery();
}

function updateInvoicesViewModeButtons() {
  const cardsBtn = document.getElementById("invViewModeCardsBtn");
  const gridBtn = document.getElementById("invViewModeGridBtn");
  if (cardsBtn) cardsBtn.classList.toggle("is-active", invoicesViewMode === "cards");
  if (gridBtn) gridBtn.classList.toggle("is-active", invoicesViewMode === "grid");

  ["newest", "oldest", "title", "credit"].forEach((s) => {
    const btn = document.getElementById(`invSortBtn_${s}`);
    if (btn) btn.classList.toggle("is-active", invoicesSortMode === s);
  });
}

function handleInvoicesSearchInput() {
  const input = document.getElementById("invoicesSearchInput");
  const clearBtn = document.getElementById("clearInvoicesSearchBtn");
  invoicesSearchQuery = input ? input.value.trim() : "";
  if (clearBtn) clearBtn.classList.toggle("hidden", !invoicesSearchQuery);
  renderInvoicesGallery();
}

function clearInvoicesSearch() {
  const input = document.getElementById("invoicesSearchInput");
  if (input) input.value = "";
  invoicesSearchQuery = "";
  const clearBtn = document.getElementById("clearInvoicesSearchBtn");
  if (clearBtn) clearBtn.classList.add("hidden");
  renderInvoicesGallery();
}

function getLinkedNotesForInvoice(invoiceId) {
  if (typeof allNotes === "undefined" || !Array.isArray(allNotes) || !invoiceId) return [];
  return allNotes.filter((n) => Array.isArray(n.photoIds) && n.photoIds.includes(invoiceId));
}

function getFilteredSortedInvoices() {
  const ordered = sortInvoicesByMode(allInvoices, invoicesSortMode);
  const query = invoicesSearchQuery.trim();
  const normQ = typeof normalizeArabic === "function" ? normalizeArabic(query) : query.toLowerCase();
  if (!normQ) return ordered;

  return ordered.filter((inv) => {
    const linkedTitles = getLinkedNotesForInvoice(inv.id).map((n) => `${n.title} #${n.serialNumber}`).join(" ");
    const statusLabel = inv.paymentStatus === "credit" ? "آجل دين غير مدفوعة" : (inv.paymentStatus === "paid" ? "مدفوعة خالصة" : "");
    const hay = [
      inv.title,
      inv.supplier || "",
      inv.amount || "",
      statusLabel,
      `#${inv.serialNumber}`,
      String(inv.serialNumber),
      formatInvoiceDateShort(inv.createdAt),
      formatInvoiceDateTime(inv.createdAt),
      linkedTitles
    ].join(" ");
    const normHay = typeof normalizeArabic === "function" ? normalizeArabic(hay) : hay.toLowerCase();
    return normHay.includes(normQ);
  });
}

function renderInvoicesSummaryStats() {
  const box = document.getElementById("invoicesSummaryStats");
  if (!box) return;
  const totalCount = allInvoices.length;
  if (totalCount === 0) {
    box.classList.add("hidden");
    return;
  }
  const now = new Date();
  const curYear = now.getFullYear();
  const curMonth = now.getMonth();
  let creditCount = 0;
  let creditSum = 0;
  let paidCount = 0;
  let monthCount = 0;
  let monthSum = 0;
  allInvoices.forEach((inv) => {
    const amt = parseFloat(inv.amount || "0") || 0;
    const dt = new Date(Number(inv.createdAt) || 0);
    if (dt.getFullYear() === curYear && dt.getMonth() === curMonth) {
      monthCount += 1;
      monthSum += amt;
    }
    if (inv.paymentStatus === "credit") {
      creditCount += 1;
      creditSum += amt;
    } else if (inv.paymentStatus === "paid") {
      paidCount += 1;
    }
  });
  const parts = [`إجمالي: ${totalCount}`];
  if (monthCount > 0) {
    parts.push(`هذا الشهر: ${monthCount}${monthSum > 0 ? ` (${Number(monthSum.toFixed(2)).toString()})` : ""}`);
  }
  if (paidCount > 0) parts.push(`مدفوعة: ${paidCount}`);
  if (creditCount > 0) {
    parts.push(`آجل: ${creditCount}${creditSum > 0 ? ` (${Number(creditSum.toFixed(2)).toString()})` : ""}`);
  }
  box.textContent = parts.join("  •  ");
  box.classList.remove("hidden");
}

function renderInvoicesGallery() {
  updateInvoicesCountBadges();
  updateInvoicesViewModeButtons();
  renderInvoicesSummaryStats();

  const container = document.getElementById("invoicesGalleryContainer");
  const emptyState = document.getElementById("invoicesEmptyState");
  if (!container || !emptyState) return;

  const query = invoicesSearchQuery.trim();
  const filtered = getFilteredSortedInvoices();

  container.className = invoicesViewMode === "grid"
    ? "invoices-gallery-grid"
    : "invoices-cards-list";

  if (filtered.length === 0) {
    container.innerHTML = "";
    emptyState.classList.remove("hidden");
    const titleEl = document.getElementById("invoicesEmptyTitle");
    const subEl = document.getElementById("invoicesEmptySubtitle");
    if (query) {
      if (titleEl) titleEl.textContent = "لا توجد فواتير مطابقة للبحث";
      if (subEl) subEl.textContent = "جرّب كتابة اسم فاتورة أو مورد أو رقم تسلسلي مثل #1.";
    } else if (invoicesSortMode === "credit") {
      if (titleEl) titleEl.textContent = "لا توجد فواتير آجلة";
      if (subEl) subEl.textContent = "جميع الفواتير خالصة أو لم تُحدد لها حالة سداد.";
    } else {
      if (titleEl) titleEl.textContent = "لا توجد صور فواتير محفوظة بعد";
      if (subEl) subEl.textContent = "أضف صور الفواتير من الاستوديو دفعة واحدة أو التقط فاتورة بالكاميرا لحفظها بدقة HD.";
    }
    return;
  }

  emptyState.classList.add("hidden");
  container.innerHTML = "";
  const galleryIds = filtered.map((x) => x.id);

  filtered.forEach((inv) => {
    const safeTitle = typeof escapeHtml === "function" ? escapeHtml(inv.title) : inv.title;
    const dateLabel = formatInvoiceDateTime(inv.createdAt);
    const dimsText = inv.width && inv.height ? `${inv.width}×${inv.height} HD` : "HD";
    const thumbSrc = getInvoiceThumbSrc(inv);
    const linkedNotes = getLinkedNotesForInvoice(inv.id);
    const linkedBadgeHtml = linkedNotes.length > 0
      ? `<span class="invoice-linked-pill">مربوطة بـ ${linkedNotes.length === 1 ? `#${linkedNotes[0].serialNumber}` : `${linkedNotes.length} ملاحظات`}</span>`
      : "";
    const statusPillHtml = inv.paymentStatus === "credit"
      ? `<span class="invoice-status-pill is-credit">آجل</span>`
      : (inv.paymentStatus === "paid" ? `<span class="invoice-status-pill is-paid">مدفوعة</span>` : "");
    const supplierAmtParts = [];
    if (inv.supplier) supplierAmtParts.push(typeof escapeHtml === "function" ? escapeHtml(inv.supplier) : inv.supplier);
    if (inv.amount) supplierAmtParts.push(`المبلغ: ${typeof escapeHtml === "function" ? escapeHtml(inv.amount) : inv.amount}`);
    const extraMetaHtml = (supplierAmtParts.length > 0 || statusPillHtml)
      ? `<div class="invoice-extra-meta">${statusPillHtml}${supplierAmtParts.length > 0 ? `<span class="invoice-supplier-text">${supplierAmtParts.join(" • ")}</span>` : ""}</div>`
      : "";

    const card = document.createElement("article");
    card.className = invoicesViewMode === "grid" ? "invoice-grid-card" : "invoice-row-card";
    card.setAttribute("tabindex", "0");
    card.addEventListener("click", () => openInvoiceViewer(inv.id, { photoIds: galleryIds, noteId: null }));
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openInvoiceViewer(inv.id, { photoIds: galleryIds, noteId: null });
      }
    });

    if (invoicesViewMode === "grid") {
      card.innerHTML = `
        <div class="invoice-grid-thumb-wrap">
          <img src="${thumbSrc}" alt="${safeTitle}" class="invoice-grid-thumb" onerror="handleInvoiceImgError(this, '${inv.id}')" />
          <span class="invoice-serial-overlay">#${inv.serialNumber}</span>
          ${inv.hdEnhanced ? `<span class="invoice-hd-overlay">${inv.enhanceMode === "bw" ? "B&W" : "HD"}</span>` : ""}
        </div>
        <div class="invoice-grid-meta">
          <div class="invoice-title-text">${safeTitle}</div>
          <div class="invoice-date-text">${dateLabel}</div>
          ${extraMetaHtml}
          ${linkedBadgeHtml}
        </div>
      `;
    } else {
      card.innerHTML = `
        <div class="invoice-row-thumb-wrap">
          <img src="${thumbSrc}" alt="${safeTitle}" class="invoice-row-thumb" onerror="handleInvoiceImgError(this, '${inv.id}')" />
          <span class="invoice-serial-overlay">#${inv.serialNumber}</span>
        </div>
        <div class="invoice-row-body">
          <div class="invoice-row-head">
            <h3 class="invoice-title-text">${safeTitle}</h3>
            ${inv.hdEnhanced ? `<span class="pill-badge" style="font-size:9.5px;">${inv.enhanceMode === "bw" ? "حبر" : "HD"}</span>` : ""}
          </div>
          <div class="invoice-date-text">${dateLabel} • ${dimsText}</div>
          ${extraMetaHtml}
          ${linkedBadgeHtml}
          <div class="invoice-row-actions">
            <button type="button" class="mini-action-btn image" onclick="event.stopPropagation(); saveInvoiceHdToDeviceById('${inv.id}')">حفظ HD</button>
            <button type="button" class="mini-action-btn share" onclick="event.stopPropagation(); shareInvoiceById('${inv.id}')">مشاركة</button>
            <button type="button" class="mini-action-btn" onclick="event.stopPropagation(); openInvoiceViewer('${inv.id}', { noteId: null })">عرض</button>
            <button type="button" class="mini-action-btn delete" onclick="event.stopPropagation(); confirmDeleteInvoice('${inv.id}')">حذف</button>
          </div>
        </div>
      `;
    }
    container.appendChild(card);
  });
}

/* ---------------- استيراد صورة/صور الفواتير + التقدم + منع التكرار ---------------- */

function updateBatchProgressUi(visible, current = 0, total = 0, labelText = "") {
  const pct = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0;
  const targets = [
    {
      box: document.getElementById("noteBatchImportProgress"),
      text: document.getElementById("noteBatchProgressText"),
      fill: document.getElementById("noteBatchProgressFill")
    },
    {
      box: document.getElementById("galleryBatchImportProgress"),
      text: document.getElementById("galleryBatchProgressText"),
      fill: document.getElementById("galleryBatchProgressFill")
    }
  ];
  targets.forEach((t) => {
    if (!t.box) return;
    t.box.classList.toggle("hidden", !visible);
    if (visible) {
      if (t.text) t.textContent = labelText || `جارٍ تجهيز صورة ${current} من ${total}...`;
      if (t.fill) t.fill.style.width = `${pct}%`;
    }
  });
}

function findExistingInvoiceForCandidate(contentHash, hdDataUrl) {
  if (!Array.isArray(allInvoices) || allInvoices.length === 0) return null;
  const fp = computeDataUrlFingerprint(hdDataUrl);
  return allInvoices.find((inv) =>
    (contentHash && inv.contentHash && inv.contentHash === contentHash) ||
    (fp && inv.contentHash && inv.contentHash === fp) ||
    (hdDataUrl && inv.hdDataUrl === hdDataUrl)
  ) || null;
}

function isInvoiceAlreadyInNote(note, candidateId, candidateHash, candidateHdDataUrl, invoicesList = allInvoices) {
  if (!note || !Array.isArray(note.photoIds)) return false;
  if (candidateId && note.photoIds.includes(candidateId)) return true;
  const fp = computeDataUrlFingerprint(candidateHdDataUrl);
  const pool = Array.isArray(invoicesList) ? invoicesList : [];
  return note.photoIds.some((pid) => {
    const inv = pool.find((i) => i.id === pid);
    if (!inv) return false;
    if (candidateHash && inv.contentHash && inv.contentHash === candidateHash) return true;
    if (fp && inv.contentHash && inv.contentHash === fp) return true;
    if (candidateHdDataUrl && inv.hdDataUrl && inv.hdDataUrl === candidateHdDataUrl) return true;
    return false;
  });
}

async function processSingleImportedPhotoForBatch({ hdDataUrl, thumbDataUrl, width, height, contentHash }, targetNoteId = null) {
  await ensureInvoicesLoaded();
  const fp = contentHash || computeDataUrlFingerprint(hdDataUrl);
  const existingInv = findExistingInvoiceForCandidate(fp, hdDataUrl);
  const targetNote = targetNoteId && typeof allNotes !== "undefined"
    ? allNotes.find((n) => n.id === targetNoteId)
    : null;

  if (targetNote) {
    if (isInvoiceAlreadyInNote(targetNote, existingInv ? existingInv.id : null, fp, hdDataUrl)) {
      return { status: "duplicate", invoiceId: existingInv ? existingInv.id : null };
    }
  } else if (existingInv && !pendingExternalInvoiceTargetHandler) {
    return { status: "duplicate", invoiceId: existingInv.id };
  }

  let savedRecord = existingInv;
  if (!savedRecord) {
    const serial = getNextInvoiceSerialNumber();
    const now = Date.now();
    savedRecord = offloadInvoiceToInternalStorage(normalizeInvoiceRecord({
      id: generateInvoiceId(),
      serialNumber: serial,
      title: generateDefaultInvoiceTitle(serial, now),
      isAutoTitle: true,
      createdAt: now,
      updatedAt: now,
      hdDataUrl,
      thumbDataUrl: thumbDataUrl || hdDataUrl,
      width: Number(width) || 0,
      height: Number(height) || 0,
      hdEnhanced: false,
      contentHash: fp
    }));
    if (typeof idbPutInvoice === "function") {
      await idbPutInvoice(savedRecord);
    }
    allInvoices.unshift(savedRecord);
    allInvoices = sortInvoicesNewestFirst(allInvoices);
    invoicesLoaded = true;
  }

  if (targetNote) {
    if (!Array.isArray(targetNote.photoIds)) targetNote.photoIds = [];
    if (!targetNote.photoIds.includes(savedRecord.id)) {
      targetNote.photoIds.push(savedRecord.id);
      targetNote.updatedAt = Date.now();
    }
  }

  return { status: "added", invoiceId: savedRecord.id, record: savedRecord };
}

async function onAndroidMultiPhotoBatch(callbackId, phase, current, total, payloadOrToken, errorMsg) {
  const handler = nativeMultiBatchHandlers.get(callbackId);
  if (!handler) return;
  await handler(phase, Number(current) || 0, Number(total) || 0, String(payloadOrToken || ""), String(errorMsg || ""));
}
if (typeof window !== "undefined") {
  window.onAndroidMultiPhotoBatch = onAndroidMultiPhotoBatch;
}

async function startMultiPhotoPickerFlow(targetNoteId = null) {
  await ensureInvoicesLoaded();

  if (window.AndroidBridge && typeof window.AndroidBridge.pickMultipleInvoicePhotos === "function") {
    const callbackId = `inv_multi_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    let addedCount = 0;
    let duplicateCount = 0;
    let failedCount = 0;
    const collectedInvoiceIds = [];
    let itemQueue = Promise.resolve();

    const finishBatchSummary = async () => {
      updateBatchProgressUi(false);
      nativeMultiBatchHandlers.delete(callbackId);
      activeBatchImportState = null;

      if (targetNoteId && addedCount > 0 && typeof flushSaveActiveNote === "function") {
        if (typeof markNoteDirty === "function") markNoteDirty();
        await flushSaveActiveNote();
      }

      const extHandler = !targetNoteId ? pendingExternalInvoiceTargetHandler : null;
      pendingExternalInvoiceTargetHandler = null;
      if (typeof extHandler === "function" && collectedInvoiceIds.length > 0) {
        try {
          await extHandler(collectedInvoiceIds);
        } catch (err) {
          console.error("external batch target handler error:", err);
        }
      }

      updateInvoicesCountBadges();
      if (typeof renderNotePhotosSection === "function") renderNotePhotosSection();
      if (typeof syncWarmBootCounts === "function") syncWarmBootCounts();
      if (typeof currentView !== "undefined" && currentView === "invoices") {
        if (typeof renderInvoicesSectionView === "function") renderInvoicesSectionView();
        else renderInvoicesGallery();
      } else if (typeof invoicesRenderDirty !== "undefined") {
        invoicesRenderDirty = true;
      }

      if (typeof extHandler === "function") return;

      const parts = [];
      if (addedCount > 0) {
        parts.push(targetNoteId
          ? `تمت إضافة ${addedCount} ${addedCount === 1 ? "صورة" : "صور"} للملاحظة`
          : `تمت إضافة ${addedCount} ${addedCount === 1 ? "فاتورة" : "فواتير"}`);
      }
      if (duplicateCount > 0) parts.push(`تم تخطي ${duplicateCount} مكررة`);
      if (failedCount > 0) parts.push(`تعذر تجهيز ${failedCount}`);
      if (parts.length > 0 && typeof showToast === "function") {
        showToast(parts.join(" • "));
      }
    };

    nativeMultiBatchHandlers.set(callbackId, async (phase, current, total, payloadOrToken, errorMsg) => {
      if (phase === "cancelled" || phase === "error") {
        nativeMultiBatchHandlers.delete(callbackId);
        activeBatchImportState = null;
        pendingExternalInvoiceTargetHandler = null;
        updateBatchProgressUi(false);
        if (errorMsg && typeof showToast === "function") showToast(errorMsg);
        return;
      }
      if (phase === "start") {
        activeBatchImportState = { total, current: 0, targetNoteId };
        updateBatchProgressUi(true, 0, total, `جارٍ تجهيز ${total} صور...`);
        return;
      }
      if (phase === "item") {
        itemQueue = itemQueue.then(async () => {
          updateBatchProgressUi(true, current, total, `جارٍ تجهيز صورة ${current} من ${total}...`);
          if (!payloadOrToken) {
            failedCount += 1;
            return;
          }
          try {
            const rawJson = typeof unpackChunkedBridgeMessage === "function"
              ? unpackChunkedBridgeMessage(payloadOrToken)
              : payloadOrToken;
            const parsed = JSON.parse(rawJson);
            if (!parsed || !parsed.ok || !parsed.hdDataUrl) {
              failedCount += 1;
              return;
            }
            const res = await processSingleImportedPhotoForBatch(parsed, targetNoteId);
            if (res && res.invoiceId && !collectedInvoiceIds.includes(res.invoiceId)) {
              collectedInvoiceIds.push(res.invoiceId);
            }
            if (res.status === "added") {
              addedCount += 1;
              if (typeof renderNotePhotosSection === "function" && targetNoteId) renderNotePhotosSection();
            } else if (res.status === "duplicate") {
              duplicateCount += 1;
            }
          } catch (err) {
            console.error("batch item error:", err);
            failedCount += 1;
          }
        });
        await itemQueue;
        return;
      }
      if (phase === "done") {
        await itemQueue;
        await finishBatchSummary();
      }
    });

    const started = window.AndroidBridge.pickMultipleInvoicePhotos(callbackId);
    if (started) return;
    nativeMultiBatchHandlers.delete(callbackId);
  }

  // بديل المتصفح (يدعم اختيار عدة صور دفعة واحدة)
  pendingFallbackPhotoTargetNoteId = targetNoteId || null;
  const multiInput = document.getElementById("invoiceMultiFallbackFileInput");
  if (multiInput) {
    multiInput.value = "";
    multiInput.click();
    return;
  }
  const singleInput = document.getElementById("invoiceFallbackFileInput");
  if (singleInput) {
    singleInput.value = "";
    singleInput.removeAttribute("capture");
    singleInput.click();
  }
}

async function encodeImageDataUrlForBatchBrowser(dataUrl, hdMaxDim = 1800, thumbMaxDim = 320) {
  const img = await loadHtmlImage(dataUrl);
  const srcW = img.naturalWidth || img.width || 1;
  const srcH = img.naturalHeight || img.height || 1;
  const scale = Math.min(1, hdMaxDim / Math.max(srcW, srcH));
  const outW = Math.max(1, Math.round(srcW * scale));
  const outH = Math.max(1, Math.round(srcH * scale));

  const c = document.createElement("canvas");
  c.width = outW;
  c.height = outH;
  c.getContext("2d").drawImage(img, 0, 0, outW, outH);
  const hdDataUrl = c.toDataURL("image/jpeg", 0.88);

  const tScale = Math.min(1, thumbMaxDim / Math.max(outW, outH));
  const tW = Math.max(64, Math.round(outW * tScale));
  const tH = Math.max(64, Math.round(outH * tScale));
  const tc = document.createElement("canvas");
  tc.width = tW;
  tc.height = tH;
  tc.getContext("2d").drawImage(c, 0, 0, tW, tH);
  const thumbDataUrl = tc.toDataURL("image/jpeg", 0.8);

  tc.width = 0; tc.height = 0;
  c.width = 0; c.height = 0;
  return {
    hdDataUrl,
    thumbDataUrl,
    width: outW,
    height: outH,
    contentHash: computeDataUrlFingerprint(hdDataUrl)
  };
}

async function handleInvoiceMultiFallbackFilesSelected(e) {
  const files = e && e.target && e.target.files ? Array.from(e.target.files) : [];
  const targetNoteId = pendingFallbackPhotoTargetNoteId;
  pendingFallbackPhotoTargetNoteId = null;
  if (files.length === 0) {
    pendingExternalInvoiceTargetHandler = null;
    return;
  }

  if (files.length === 1 && !targetNoteId) {
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result || "");
      if (dataUrl.startsWith("data:image/")) {
        await startInvoiceCropStudioFromDataUrl(dataUrl, null, null);
      } else {
        pendingExternalInvoiceTargetHandler = null;
        if (typeof showToast === "function") showToast("تعذر قراءة الصورة المختارة");
      }
    };
    reader.onerror = () => {
      pendingExternalInvoiceTargetHandler = null;
      if (typeof showToast === "function") showToast("تعذر فتح ملف الصورة");
    };
    reader.readAsDataURL(files[0]);
    return;
  }

  let added = 0;
  let dupes = 0;
  let failed = 0;
  const collectedIds = [];
  const total = files.length;
  updateBatchProgressUi(true, 0, total, `جارٍ تجهيز ${total} صور...`);

  for (let i = 0; i < total; i++) {
    updateBatchProgressUi(true, i + 1, total, `جارٍ تجهيز صورة ${i + 1} من ${total}...`);
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("read error"));
        reader.readAsDataURL(files[i]);
      });
      if (!dataUrl.startsWith("data:image/")) {
        failed += 1;
        continue;
      }
      const encoded = await encodeImageDataUrlForBatchBrowser(dataUrl);
      const res = await processSingleImportedPhotoForBatch(encoded, targetNoteId);
      if (res && res.invoiceId && !collectedIds.includes(res.invoiceId)) {
        collectedIds.push(res.invoiceId);
      }
      if (res.status === "added") added += 1;
      else if (res.status === "duplicate") dupes += 1;
    } catch (_) {
      failed += 1;
    }
  }

  updateBatchProgressUi(false);
  if (targetNoteId && added > 0 && typeof flushSaveActiveNote === "function") {
    if (typeof markNoteDirty === "function") markNoteDirty();
    await flushSaveActiveNote();
  }

  const extHandler = !targetNoteId ? pendingExternalInvoiceTargetHandler : null;
  pendingExternalInvoiceTargetHandler = null;
  if (typeof extHandler === "function" && collectedIds.length > 0) {
    try {
      await extHandler(collectedIds);
    } catch (err) {
      console.error("fallback external handler error:", err);
    }
  }

  updateInvoicesCountBadges();
  if (typeof renderNotePhotosSection === "function") renderNotePhotosSection();
  if (typeof syncWarmBootCounts === "function") syncWarmBootCounts();
  if (typeof currentView !== "undefined" && currentView === "invoices") {
    if (typeof renderInvoicesSectionView === "function") renderInvoicesSectionView();
    else renderInvoicesGallery();
  } else if (typeof invoicesRenderDirty !== "undefined") {
    invoicesRenderDirty = true;
  }

  if (typeof extHandler === "function") return;

  const parts = [];
  if (added > 0) parts.push(`تمت إضافة ${added} صور`);
  if (dupes > 0) parts.push(`تم تخطي ${dupes} مكررة`);
  if (failed > 0) parts.push(`تعذر ${failed}`);
  if (parts.length > 0 && typeof showToast === "function") {
    showToast(parts.join(" • "));
  }
}

async function captureNewInvoicePhoto(targetNoteId = null) {
  cropTargetNoteId = targetNoteId || null;
  if (window.AndroidBridge && typeof window.AndroidBridge.captureInvoicePhoto === "function") {
    const callbackId = `inv_cam_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const resultPromise = waitNativeImageResult(callbackId, 180000);
    const started = window.AndroidBridge.captureInvoicePhoto(callbackId);
    if (started) {
      const res = await resultPromise;
      if (!res.success) {
        cropTargetNoteId = null;
        pendingExternalInvoiceTargetHandler = null;
        if (res.message) showToast(res.message);
        return;
      }
      await startInvoiceCropStudioFromDataUrl(res.message, null, targetNoteId);
      return;
    }
    nativeImageCallbacks.delete(callbackId);
  }

  // بديل المتصفح (يدعم الكاميرا على الهواتف عبر capture="environment")
  pendingFallbackPhotoTargetNoteId = targetNoteId || null;
  const input = document.getElementById("invoiceFallbackFileInput");
  if (input) {
    input.value = "";
    input.setAttribute("capture", "environment");
    input.click();
  }
}

async function pickNewInvoicePhoto() {
  await startMultiPhotoPickerFlow(null);
}

async function pickSingleInvoicePhotoWithCrop(targetNoteId = null) {
  cropTargetNoteId = targetNoteId || null;
  if (window.AndroidBridge && typeof window.AndroidBridge.pickInvoicePhoto === "function") {
    const callbackId = `inv_pick_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const resultPromise = waitNativeImageResult(callbackId, 180000);
    const started = window.AndroidBridge.pickInvoicePhoto(callbackId);
    if (started) {
      const res = await resultPromise;
      if (!res.success) {
        cropTargetNoteId = null;
        pendingExternalInvoiceTargetHandler = null;
        if (res.message) showToast(res.message);
        return;
      }
      await startInvoiceCropStudioFromDataUrl(res.message, null, targetNoteId);
      return;
    }
    nativeImageCallbacks.delete(callbackId);
  }

  pendingFallbackPhotoTargetNoteId = targetNoteId || null;
  const input = document.getElementById("invoiceFallbackFileInput");
  if (input) {
    input.value = "";
    input.removeAttribute("capture");
    input.click();
  }
}

function handleInvoiceFallbackFileSelected(e) {
  const file = e && e.target && e.target.files && e.target.files[0];
  const targetNoteId = pendingFallbackPhotoTargetNoteId;
  pendingFallbackPhotoTargetNoteId = null;
  if (!file) {
    pendingExternalInvoiceTargetHandler = null;
    return;
  }
  const reader = new FileReader();
  reader.onload = async () => {
    const dataUrl = String(reader.result || "");
    if (dataUrl.startsWith("data:image/")) {
      await startInvoiceCropStudioFromDataUrl(dataUrl, null, targetNoteId);
    } else {
      pendingExternalInvoiceTargetHandler = null;
      showToast("تعذر قراءة الصورة المختارة");
    }
  };
  reader.onerror = () => {
    pendingExternalInvoiceTargetHandler = null;
    showToast("تعذر فتح ملف الصورة");
  };
  reader.readAsDataURL(file);
}

/* ---------------- خوارزمية الاقتصاص التلقائي لحواف الفاتورة ---------------- */

function loadHtmlImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("تعذر تحميل الصورة"));
    img.src = src;
  });
}

function getDefaultInsetCorners(margin = 0.045) {
  return {
    tl: { x: margin, y: margin },
    tr: { x: 1 - margin, y: margin },
    br: { x: 1 - margin, y: 1 - margin },
    bl: { x: margin, y: 1 - margin }
  };
}

function cloneCorners(c) {
  return {
    tl: { x: c.tl.x, y: c.tl.y },
    tr: { x: c.tr.x, y: c.tr.y },
    br: { x: c.br.x, y: c.br.y },
    bl: { x: c.bl.x, y: c.bl.y }
  };
}

/**
 * كشف تلقائي لحدود ورقة الفاتورة عبر تحليل التباين والسطوع وإسقاط الحواف.
 * يقبل { data, width, height } أو عنصر HTMLImageElement / HTMLCanvasElement.
 */
function detectReceiptAutoCropCorners(source) {
  try {
    let w = 0;
    let h = 0;
    let rgba = null;

    if (source && source.data && source.width && source.height) {
      w = source.width;
      h = source.height;
      rgba = source.data;
    } else if (source && typeof document !== "undefined") {
      const natW = source.naturalWidth || source.videoWidth || source.width || 0;
      const natH = source.naturalHeight || source.videoHeight || source.height || 0;
      if (!natW || !natH) return getDefaultInsetCorners(0.05);
      const scale = Math.min(1, 220 / Math.max(natW, natH));
      w = Math.max(24, Math.round(natW * scale));
      h = Math.max(24, Math.round(natH * scale));
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d");
      ctx.drawImage(source, 0, 0, w, h);
      rgba = ctx.getImageData(0, 0, w, h).data;
    } else {
      return getDefaultInsetCorners(0.05);
    }

    const lum = new Float32Array(w * h);
    let centerLumSum = 0;
    let centerCount = 0;
    let borderLumSum = 0;
    let borderCount = 0;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const l = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
        lum[y * w + x] = l;
        if (x > w * 0.3 && x < w * 0.7 && y > h * 0.25 && y < h * 0.75) {
          centerLumSum += l;
          centerCount++;
        } else if (x < w * 0.08 || x > w * 0.92 || y < h * 0.08 || y > h * 0.92) {
          borderLumSum += l;
          borderCount++;
        }
      }
    }

    const centerMean = centerCount ? centerLumSum / centerCount : 180;
    const borderMean = borderCount ? borderLumSum / borderCount : 90;
    const contrastDiff = centerMean - borderMean;

    // إذا كان وسط الصورة أفتح بوضوح من الخلفية، نحدد حدود الورقة بالسطوع + التدرج
    const threshold = borderMean + Math.max(18, contrastDiff * 0.45);
    const minRowHits = Math.max(4, Math.floor(w * 0.16));
    const minColHits = Math.max(4, Math.floor(h * 0.16));

    let topY = 0;
    let bottomY = h - 1;
    let leftX = 0;
    let rightX = w - 1;

    if (contrastDiff > 20) {
      for (let y = 1; y < h - 1; y++) {
        let hits = 0;
        for (let x = Math.floor(w * 0.1); x < Math.ceil(w * 0.9); x++) {
          if (lum[y * w + x] >= threshold) hits++;
        }
        if (hits >= minRowHits) {
          topY = y;
          break;
        }
      }
      for (let y = h - 2; y > topY; y--) {
        let hits = 0;
        for (let x = Math.floor(w * 0.1); x < Math.ceil(w * 0.9); x++) {
          if (lum[y * w + x] >= threshold) hits++;
        }
        if (hits >= minRowHits) {
          bottomY = y;
          break;
        }
      }
      for (let x = 1; x < w - 1; x++) {
        let hits = 0;
        for (let y = topY; y <= bottomY; y++) {
          if (lum[y * w + x] >= threshold) hits++;
        }
        if (hits >= Math.max(4, Math.floor((bottomY - topY + 1) * 0.25))) {
          leftX = x;
          break;
        }
      }
      for (let x = w - 2; x > leftX; x--) {
        let hits = 0;
        for (let y = topY; y <= bottomY; y++) {
          if (lum[y * w + x] >= threshold) hits++;
        }
        if (hits >= Math.max(4, Math.floor((bottomY - topY + 1) * 0.25))) {
          rightX = x;
          break;
        }
      }
    } else {
      // بديل يعتمد على كثافة الحواف (Sobel gradient) عندما تكون الخلفية فاتحة
      const rowEdge = new Float32Array(h);
      const colEdge = new Float32Array(w);
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const gx = Math.abs(lum[y * w + (x + 1)] - lum[y * w + (x - 1)]);
          const gy = Math.abs(lum[(y + 1) * w + x] - lum[(y - 1) * w + x]);
          const mag = gx + gy;
          if (mag > 28) {
            rowEdge[y] += mag;
            colEdge[x] += mag;
          }
        }
      }
      let maxRow = 0;
      for (let y = 1; y < h - 1; y++) maxRow = Math.max(maxRow, rowEdge[y]);
      let maxCol = 0;
      for (let x = 1; x < w - 1; x++) maxCol = Math.max(maxCol, colEdge[x]);

      for (let y = 2; y < h - 2; y++) {
        if (rowEdge[y] > maxRow * 0.22) {
          topY = y;
          break;
        }
      }
      for (let y = h - 3; y > topY; y--) {
        if (rowEdge[y] > maxRow * 0.22) {
          bottomY = y;
          break;
        }
      }
      for (let x = 2; x < w - 2; x++) {
        if (colEdge[x] > maxCol * 0.22) {
          leftX = x;
          break;
        }
      }
      for (let x = w - 3; x > leftX; x--) {
        if (colEdge[x] > maxCol * 0.22) {
          rightX = x;
          break;
        }
      }
    }

    const boxW = (rightX - leftX) / w;
    const boxH = (bottomY - topY) / h;
    if (boxW < 0.24 || boxH < 0.24 || boxW * boxH < 0.14) {
      return getDefaultInsetCorners(0.045);
    }

    // هامش أمان بسيط 1.5% حتى لا ينقصّ طرف من النص
    const padX = 0.015;
    const padY = 0.015;
    const x1 = Math.max(0.01, Math.min(0.45, leftX / w - padX));
    const x2 = Math.min(0.99, Math.max(0.55, rightX / w + padX));
    const y1 = Math.max(0.01, Math.min(0.45, topY / h - padY));
    const y2 = Math.min(0.99, Math.max(0.55, bottomY / h + padY));

    // إذا كان الصندوق يغطي كامل الإطار تقريباً، نترك هامشاً أنيقاً قابلاً للسحب
    if (x1 <= 0.02 && x2 >= 0.98 && y1 <= 0.02 && y2 >= 0.98) {
      return getDefaultInsetCorners(0.04);
    }

    return {
      tl: { x: x1, y: y1 },
      tr: { x: x2, y: y1 },
      br: { x: x2, y: y2 },
      bl: { x: x1, y: y2 }
    };
  } catch (err) {
    console.warn("detectReceiptAutoCropCorners fallback:", err);
    return getDefaultInsetCorners(0.045);
  }
}

/* ---------------- استوديو الاقتصاص والتدوير والتراجع والتقدم وتحسين HD ---------------- */

function buildRotatedSourceCanvas(img, rotationDeg) {
  const normDeg = ((rotationDeg % 360) + 360) % 360;
  const swap = normDeg === 90 || normDeg === 270;
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  const outW = swap ? srcH : srcW;
  const outH = swap ? srcW : srcH;

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.translate(outW / 2, outH / 2);
  ctx.rotate((normDeg * Math.PI) / 180);
  ctx.drawImage(img, -srcW / 2, -srcH / 2);
  ctx.restore();
  return canvas;
}

function rotateCornersClockwise90(corners) {
  const rot = (p) => ({ x: 1 - p.y, y: p.x });
  return {
    tl: rot(corners.bl),
    tr: rot(corners.tl),
    br: rot(corners.tr),
    bl: rot(corners.br)
  };
}

function buildCropPreviewCanvas(rotatedCanvas, enhanceModeOrBool) {
  const mode = typeof enhanceModeOrBool === "string"
    ? enhanceModeOrBool
    : (enhanceModeOrBool ? "hd" : "original");
  const srcW = rotatedCanvas.width || 1;
  const srcH = rotatedCanvas.height || 1;
  const maxPreviewEdge = 960;
  const scale = Math.min(1, maxPreviewEdge / Math.max(srcW, srcH));
  const pW = Math.max(48, Math.round(srcW * scale));
  const pH = Math.max(48, Math.round(srcH * scale));
  const preview = document.createElement("canvas");
  preview.width = pW;
  preview.height = pH;
  const pCtx = preview.getContext("2d");
  if ("filter" in pCtx) {
    if (mode === "bw") {
      pCtx.filter = "grayscale(1) contrast(1.45) brightness(1.08)";
    } else if (mode === "hd") {
      pCtx.filter = "contrast(1.12) brightness(1.04) saturate(1.05)";
    }
  }
  pCtx.drawImage(rotatedCanvas, 0, 0, pW, pH);
  return preview;
}

function scheduleCropCanvasRender() {
  if (cropRenderRafId) return;
  cropRenderRafId = requestAnimationFrame(() => {
    cropRenderRafId = 0;
    renderInvoiceCropCanvas();
  });
}

async function startInvoiceCropStudioFromDataUrl(dataUrl, editingInvoiceId = null, targetNoteId = null) {
  try {
    await ensureInvoicesLoaded();
    const img = await loadHtmlImage(dataUrl);
    const existing = editingInvoiceId ? allInvoices.find((i) => i.id === editingInvoiceId) : null;
    const nextSerial = existing ? existing.serialNumber : getNextInvoiceSerialNumber();
    const nowTs = existing ? existing.createdAt : Date.now();
    const autoName = generateDefaultInvoiceTitle(nextSerial, nowTs);
    const enhanceMode = existing ? (existing.enhanceMode || (existing.hdEnhanced ? "hd" : "original")) : "hd";

    const rotatedCanvas = buildRotatedSourceCanvas(img, 0);
    const previewCanvas = buildCropPreviewCanvas(rotatedCanvas, enhanceMode);
    const autoCorners = detectReceiptAutoCropCorners(previewCanvas);

    cropSession = {
      sourceImg: img,
      sourceDataUrl: dataUrl,
      rotatedCanvas,
      previewCanvas,
      editingInvoiceId: existing ? existing.id : null,
      targetNoteId: targetNoteId || cropTargetNoteId || null,
      serialNumber: nextSerial,
      createdAt: nowTs,
      autoTitle: autoName,
      rotationDeg: 0,
      enhanceMode,
      hdEnhanced: enhanceMode !== "original",
      comparingOriginal: false,
      corners: cloneCorners(autoCorners),
      history: [],
      historyIndex: -1,
      activeHandle: null,
      dragStartPointer: null,
      dragStartCorners: null,
      drawRect: { x: 0, y: 0, w: 1, h: 1 }
    };
    cropTargetNoteId = null;

    pushCropHistorySnapshot();

    const titleInput = document.getElementById("cropInvoiceTitleInput");
    const supplierInput = document.getElementById("cropInvoiceSupplierInput");
    const amountInput = document.getElementById("cropInvoiceAmountInput");
    const statusSelect = document.getElementById("cropInvoiceStatusSelect");
    const autoHint = document.getElementById("cropAutoTitleHint");
    const autoExportChk = document.getElementById("cropAutoExportHdCheckbox");

    if (titleInput) {
      titleInput.placeholder = autoName;
      titleInput.value = existing && !existing.isAutoTitle ? existing.title : "";
    }
    if (supplierInput) supplierInput.value = existing ? (existing.supplier || "") : "";
    if (amountInput) amountInput.value = existing ? (existing.amount || "") : "";
    if (statusSelect) statusSelect.value = existing ? (existing.paymentStatus || "") : "";

    if (autoHint) {
      autoHint.textContent = `إذا تركت الاسم فارغاً سيُحفظ تلقائياً باسم: ${autoName}`;
    }
    if (autoExportChk) {
      const canSilentExport = isRunningInsideAndroidWrapper();
      autoExportChk.closest(".crop-export-toggle")?.classList.toggle("hidden", !canSilentExport);
      try {
        const storedPref = localStorage.getItem(INVOICES_AUTO_EXPORT_KEY);
        autoExportChk.checked = storedPref === null ? true : storedPref === "true";
      } catch (_) {
        autoExportChk.checked = true;
      }
    }

    document.getElementById("invoiceCropModalBackdrop").classList.remove("hidden");
    initInvoiceCropPointerEvents();
    updateCropStudioControlsUi();
    requestAnimationFrame(() => renderInvoiceCropCanvas());
  } catch (err) {
    console.error("startInvoiceCropStudio error:", err);
    showToast("تعذر فتح صورة الفاتورة في محرر الاقتصاص");
  }
}

function pushCropHistorySnapshot() {
  if (!cropSession) return;
  const snap = {
    corners: cloneCorners(cropSession.corners),
    rotationDeg: cropSession.rotationDeg,
    enhanceMode: cropSession.enhanceMode,
    hdEnhanced: cropSession.hdEnhanced
  };
  if (cropSession.historyIndex < cropSession.history.length - 1) {
    cropSession.history = cropSession.history.slice(0, cropSession.historyIndex + 1);
  }
  cropSession.history.push(snap);
  cropSession.historyIndex = cropSession.history.length - 1;
  updateCropStudioControlsUi();
}

function cropUndo() {
  if (!cropSession || cropSession.historyIndex <= 0) return;
  cropSession.historyIndex -= 1;
  applyCropHistorySnapshot(cropSession.history[cropSession.historyIndex]);
}

function cropRedo() {
  if (!cropSession || cropSession.historyIndex >= cropSession.history.length - 1) return;
  cropSession.historyIndex += 1;
  applyCropHistorySnapshot(cropSession.history[cropSession.historyIndex]);
}

function applyCropHistorySnapshot(snap) {
  if (!cropSession || !snap) return;
  const nextMode = snap.enhanceMode || (snap.hdEnhanced ? "hd" : "original");
  let needsPreviewRebuild = cropSession.enhanceMode !== nextMode;
  if (cropSession.rotationDeg !== snap.rotationDeg) {
    cropSession.rotationDeg = snap.rotationDeg;
    if (cropSession.rotatedCanvas) {
      cropSession.rotatedCanvas.width = 0;
      cropSession.rotatedCanvas.height = 0;
    }
    cropSession.rotatedCanvas = buildRotatedSourceCanvas(cropSession.sourceImg, cropSession.rotationDeg);
    needsPreviewRebuild = true;
  }
  cropSession.corners = cloneCorners(snap.corners);
  cropSession.enhanceMode = nextMode;
  cropSession.hdEnhanced = nextMode !== "original";
  if (needsPreviewRebuild) {
    if (cropSession.previewCanvas) {
      cropSession.previewCanvas.width = 0;
      cropSession.previewCanvas.height = 0;
    }
    cropSession.previewCanvas = buildCropPreviewCanvas(cropSession.rotatedCanvas, cropSession.enhanceMode);
  }
  updateCropStudioControlsUi();
  scheduleCropCanvasRender();
}

function cropRotate90() {
  if (!cropSession) return;
  cropSession.rotationDeg = (cropSession.rotationDeg + 90) % 360;
  if (cropSession.rotatedCanvas) {
    cropSession.rotatedCanvas.width = 0;
    cropSession.rotatedCanvas.height = 0;
  }
  cropSession.rotatedCanvas = buildRotatedSourceCanvas(cropSession.sourceImg, cropSession.rotationDeg);
  if (cropSession.previewCanvas) {
    cropSession.previewCanvas.width = 0;
    cropSession.previewCanvas.height = 0;
  }
  cropSession.previewCanvas = buildCropPreviewCanvas(cropSession.rotatedCanvas, cropSession.enhanceMode);
  cropSession.corners = rotateCornersClockwise90(cropSession.corners);
  pushCropHistorySnapshot();
  scheduleCropCanvasRender();
}

function cropRunAutoDetect() {
  if (!cropSession) return;
  cropSession.corners = detectReceiptAutoCropCorners(cropSession.previewCanvas || cropSession.rotatedCanvas);
  pushCropHistorySnapshot();
  scheduleCropCanvasRender();
  showToast("تم تحديد حدود الفاتورة تلقائياً");
}

function cropResetFullFrame() {
  if (!cropSession) return;
  cropSession.corners = getDefaultInsetCorners(0.015);
  pushCropHistorySnapshot();
  scheduleCropCanvasRender();
}

function setCropEnhanceMode(mode) {
  if (!cropSession || !["original", "hd", "bw"].includes(mode)) return;
  cropSession.enhanceMode = mode;
  cropSession.hdEnhanced = mode !== "original";
  if (cropSession.previewCanvas) {
    cropSession.previewCanvas.width = 0;
    cropSession.previewCanvas.height = 0;
  }
  cropSession.previewCanvas = buildCropPreviewCanvas(cropSession.rotatedCanvas, cropSession.enhanceMode);
  pushCropHistorySnapshot();
  scheduleCropCanvasRender();
}

function toggleCropHdEnhance() {
  if (!cropSession) return;
  const order = ["original", "hd", "bw"];
  const curIdx = order.indexOf(cropSession.enhanceMode || "hd");
  const nextMode = order[(curIdx + 1) % order.length];
  setCropEnhanceMode(nextMode);
}

function setCropCompareMode(active) {
  if (!cropSession) return;
  cropSession.comparingOriginal = Boolean(active);
  updateCropStudioControlsUi();
  scheduleCropCanvasRender();
}

function toggleCropCompareMode() {
  if (!cropSession) return;
  setCropCompareMode(!cropSession.comparingOriginal);
}

function updateCropStudioControlsUi() {
  if (!cropSession) return;
  const undoBtn = document.getElementById("cropUndoBtn");
  const redoBtn = document.getElementById("cropRedoBtn");
  const hdBtn = document.getElementById("cropHdToggleBtn");
  const compareBtn = document.getElementById("cropCompareHoldBtn");
  const canUndo = cropSession.historyIndex > 0;
  const canRedo = cropSession.historyIndex < cropSession.history.length - 1;
  const mode = cropSession.enhanceMode || "hd";

  if (undoBtn) undoBtn.disabled = !canUndo;
  if (redoBtn) redoBtn.disabled = !canRedo;
  if (hdBtn) {
    hdBtn.classList.toggle("is-active", mode !== "original");
    hdBtn.textContent = mode === "bw"
      ? "النمط: حبر أسود"
      : (mode === "hd" ? "النمط: توضيح HD" : "النمط: أصلي");
  }
  if (compareBtn) {
    compareBtn.classList.toggle("is-active", Boolean(cropSession.comparingOriginal));
    compareBtn.textContent = cropSession.comparingOriginal ? "عرض: الأصل" : "قبل / بعد";
  }
  ["original", "hd", "bw"].forEach((m) => {
    const b = document.getElementById(`cropModeBtn_${m}`);
    if (b) b.classList.toggle("is-active", mode === m);
  });
}

function closeInvoiceCropModal(preserveExternalTarget = false) {
  if (cropRenderRafId) {
    cancelAnimationFrame(cropRenderRafId);
    cropRenderRafId = 0;
  }
  const backdrop = document.getElementById("invoiceCropModalBackdrop");
  if (backdrop) backdrop.classList.add("hidden");
  if (cropSession) {
    if (cropSession.previewCanvas) {
      cropSession.previewCanvas.width = 0;
      cropSession.previewCanvas.height = 0;
    }
    if (cropSession.rotatedCanvas) {
      cropSession.rotatedCanvas.width = 0;
      cropSession.rotatedCanvas.height = 0;
    }
  }
  cropSession = null;
  if (!preserveExternalTarget) {
    pendingExternalInvoiceTargetHandler = null;
  }
}

function renderInvoiceCropCanvas() {
  if (!cropSession) return;
  const canvas = document.getElementById("invoiceCropCanvas");
  const stage = document.getElementById("invoiceCropStage");
  if (!canvas || !stage) return;

  const rect = stage.getBoundingClientRect();
  const cssW = Math.max(220, Math.floor(rect.width));
  const cssH = Math.max(220, Math.floor(rect.height));
  const dpr = Math.min(2.0, window.devicePixelRatio || 1);

  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cssW, cssH);

  const src = cropSession.comparingOriginal
    ? (cropSession.rotatedCanvas || cropSession.previewCanvas)
    : (cropSession.previewCanvas || cropSession.rotatedCanvas);
  const pad = 16;
  const availW = Math.max(60, cssW - pad * 2);
  const availH = Math.max(60, cssH - pad * 2);
  const scale = Math.min(availW / src.width, availH / src.height);
  const drawW = src.width * scale;
  const drawH = src.height * scale;
  const drawX = (cssW - drawW) / 2;
  const drawY = (cssH - drawH) / 2;
  cropSession.drawRect = { x: drawX, y: drawY, w: drawW, h: drawH };

  ctx.drawImage(src, drawX, drawY, drawW, drawH);

  if (cropSession.comparingOriginal) {
    ctx.save();
    ctx.fillStyle = "rgba(245, 158, 11, 0.92)";
    ctx.fillRect(cssW / 2 - 68, 10, 136, 24);
    ctx.fillStyle = "#0f172a";
    ctx.font = "bold 11px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("الأصل (قبل التحسين)", cssW / 2, 22);
    ctx.restore();
  }

  const toPx = (pt) => ({
    x: drawX + pt.x * drawW,
    y: drawY + pt.y * drawH
  });

  const c = cropSession.corners;
  const pTL = toPx(c.tl);
  const pTR = toPx(c.tr);
  const pBR = toPx(c.br);
  const pBL = toPx(c.bl);

  // تعتيم المنطقة الخارجية عن نطاق الفاتورة المحدد
  ctx.save();
  ctx.fillStyle = "rgba(15, 23, 42, 0.56)";
  ctx.beginPath();
  ctx.rect(0, 0, cssW, cssH);
  ctx.moveTo(pTL.x, pTL.y);
  ctx.lineTo(pBL.x, pBL.y);
  ctx.lineTo(pBR.x, pBR.y);
  ctx.lineTo(pTR.x, pTR.y);
  ctx.closePath();
  ctx.fill("evenodd");
  ctx.restore();

  // شبكة إرشادية داخل الإطار
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  for (const t of [1 / 3, 2 / 3]) {
    const lx = pTL.x + (pBL.x - pTL.x) * t;
    const ly = pTL.y + (pBL.y - pTL.y) * t;
    const rx = pTR.x + (pBR.x - pTR.x) * t;
    const ry = pTR.y + (pBR.y - pTR.y) * t;
    ctx.beginPath();
    ctx.moveTo(lx, ly);
    ctx.lineTo(rx, ry);
    ctx.stroke();

    const tx = pTL.x + (pTR.x - pTL.x) * t;
    const ty = pTL.y + (pTR.y - pTL.y) * t;
    const bx = pBL.x + (pBR.x - pBL.x) * t;
    const by = pBL.y + (pBR.y - pBL.y) * t;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(bx, by);
    ctx.stroke();
  }
  ctx.restore();

  // الإطار المحيط بالفاتورة
  ctx.save();
  ctx.strokeStyle = "#10b981";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(pTL.x, pTL.y);
  ctx.lineTo(pTR.x, pTR.y);
  ctx.lineTo(pBR.x, pBR.y);
  ctx.lineTo(pBL.x, pBL.y);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();

  // مقابض الحواف الأربعة (للسحب السلس على كل حافة)
  const edges = [
    { a: pTL, b: pTR, key: "top" },
    { a: pTR, b: pBR, key: "right" },
    { a: pBR, b: pBL, key: "bottom" },
    { a: pBL, b: pTL, key: "left" }
  ];
  edges.forEach((edge) => {
    const mx = (edge.a.x + edge.b.x) / 2;
    const my = (edge.a.y + edge.b.y) / 2;
    const angle = Math.atan2(edge.b.y - edge.a.y, edge.b.x - edge.a.x);
    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(angle);
    ctx.fillStyle = cropSession.activeHandle === edge.key ? "#f59e0b" : "#ffffff";
    ctx.strokeStyle = "#0d7a5f";
    ctx.lineWidth = 2;
    const rx = -13, ry = -4.5, rw = 26, rh = 9, rr = 4.5;
    ctx.beginPath();
    ctx.moveTo(rx + rr, ry);
    ctx.lineTo(rx + rw - rr, ry);
    ctx.quadraticCurveTo(rx + rw, ry, rx + rw, ry + rr);
    ctx.lineTo(rx + rw, ry + rh - rr);
    ctx.quadraticCurveTo(rx + rw, ry + rh, rx + rw - rr, ry + rh);
    ctx.lineTo(rx + rr, ry + rh);
    ctx.quadraticCurveTo(rx, ry + rh, rx, ry + rh - rr);
    ctx.lineTo(rx, ry + rr);
    ctx.quadraticCurveTo(rx, ry, rx + rr, ry);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  });

  // مقابض الزوايا الأربعة
  const cornerPts = [
    { pt: pTL, key: "tl" },
    { pt: pTR, key: "tr" },
    { pt: pBR, key: "br" },
    { pt: pBL, key: "bl" }
  ];
  cornerPts.forEach(({ pt, key }) => {
    const isHot = cropSession.activeHandle === key;
    ctx.save();
    ctx.fillStyle = isHot ? "#f59e0b" : "#0d7a5f";
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, isHot ? 12 : 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  });

  // عدسة مكبّرة عائمة عند سحب أي زاوية لضبط الحواف بدقة دون حجب الإصبع
  if (["tl", "tr", "br", "bl"].includes(cropSession.activeHandle)) {
    const activePtNorm = cropSession.corners[cropSession.activeHandle];
    const activePtPx = toPx(activePtNorm);
    const radius = Math.min(48, Math.max(36, Math.round(Math.min(cssW, cssH) * 0.14)));
    const placeLeft = activePtPx.x > cssW * 0.45;
    const lx = placeLeft ? radius + 12 : cssW - radius - 12;
    const ly = radius + 12;
    const srcPtX = activePtNorm.x * src.width;
    const srcPtY = activePtNorm.y * src.height;
    const zoomSampleHalf = Math.max(24, Math.min(src.width, src.height) * 0.08);

    ctx.save();
    ctx.beginPath();
    ctx.arc(lx, ly, radius, 0, Math.PI * 2);
    ctx.fillStyle = "#0f172a";
    ctx.fill();
    ctx.clip();
    ctx.drawImage(
      src,
      srcPtX - zoomSampleHalf,
      srcPtY - zoomSampleHalf,
      zoomSampleHalf * 2,
      zoomSampleHalf * 2,
      lx - radius,
      ly - radius,
      radius * 2,
      radius * 2
    );
    ctx.strokeStyle = "rgba(16, 185, 129, 0.9)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(lx - 14, ly);
    ctx.lineTo(lx + 14, ly);
    ctx.moveTo(lx, ly - 14);
    ctx.lineTo(lx, ly + 14);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.arc(lx, ly, radius, 0, Math.PI * 2);
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

function initInvoiceCropPointerEvents() {
  const canvas = document.getElementById("invoiceCropCanvas");
  if (!canvas || canvas.dataset.bound === "1") return;
  canvas.dataset.bound = "1";

  const clamp01 = (v) => Math.max(0.0, Math.min(1.0, v));

  const eventToLocal = (e) => {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const toCanvasPt = (normPt) => ({
    x: cropSession.drawRect.x + normPt.x * cropSession.drawRect.w,
    y: cropSession.drawRect.y + normPt.y * cropSession.drawRect.h
  });

  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  const isInsideQuad = (p, pts) => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].x, yi = pts[i].y;
      const xj = pts[j].x, yj = pts[j].y;
      const intersect = ((yi > p.y) !== (yj > p.y)) &&
        (p.x < (xj - xi) * (p.y - yi) / ((yj - yi) || 1e-6) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  };

  canvas.addEventListener("pointerdown", (e) => {
    if (!cropSession) return;
    e.preventDefault();
    const pos = eventToLocal(e);
    const c = cropSession.corners;
    const pts = {
      tl: toCanvasPt(c.tl),
      tr: toCanvasPt(c.tr),
      br: toCanvasPt(c.br),
      bl: toCanvasPt(c.bl)
    };

    let bestHandle = null;
    let bestDist = 34;

    for (const k of ["tl", "tr", "br", "bl"]) {
      const d = dist(pos, pts[k]);
      if (d < bestDist) {
        bestDist = d;
        bestHandle = k;
      }
    }

    if (!bestHandle) {
      const edgeMid = {
        top: { x: (pts.tl.x + pts.tr.x) / 2, y: (pts.tl.y + pts.tr.y) / 2 },
        right: { x: (pts.tr.x + pts.br.x) / 2, y: (pts.tr.y + pts.br.y) / 2 },
        bottom: { x: (pts.br.x + pts.bl.x) / 2, y: (pts.br.y + pts.bl.y) / 2 },
        left: { x: (pts.bl.x + pts.tl.x) / 2, y: (pts.bl.y + pts.tl.y) / 2 }
      };
      let bestEdgeDist = 34;
      for (const ek of ["top", "right", "bottom", "left"]) {
        const d = dist(pos, edgeMid[ek]);
        if (d < bestEdgeDist) {
          bestEdgeDist = d;
          bestHandle = ek;
        }
      }
    }

    if (!bestHandle && isInsideQuad(pos, [pts.tl, pts.tr, pts.br, pts.bl])) {
      bestHandle = "move";
    }

    if (!bestHandle) return;

    cropSession.activeHandle = bestHandle;
    cropSession.dragStartPointer = pos;
    cropSession.dragStartCorners = cloneCorners(c);
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    renderInvoiceCropCanvas();
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!cropSession || !cropSession.activeHandle) return;
    e.preventDefault();
    const pos = eventToLocal(e);
    const dr = cropSession.drawRect;
    if (!dr.w || !dr.h) return;

    const dx = (pos.x - cropSession.dragStartPointer.x) / dr.w;
    const dy = (pos.y - cropSession.dragStartPointer.y) / dr.h;
    const base = cropSession.dragStartCorners;
    const h = cropSession.activeHandle;
    const next = cloneCorners(base);

    if (h === "tl" || h === "tr" || h === "br" || h === "bl") {
      next[h].x = clamp01(base[h].x + dx);
      next[h].y = clamp01(base[h].y + dy);
    } else if (h === "top") {
      next.tl.y = clamp01(base.tl.y + dy);
      next.tr.y = clamp01(base.tr.y + dy);
    } else if (h === "bottom") {
      next.bl.y = clamp01(base.bl.y + dy);
      next.br.y = clamp01(base.br.y + dy);
    } else if (h === "left") {
      next.tl.x = clamp01(base.tl.x + dx);
      next.bl.x = clamp01(base.bl.x + dx);
    } else if (h === "right") {
      next.tr.x = clamp01(base.tr.x + dx);
      next.br.x = clamp01(base.br.x + dx);
    } else if (h === "move") {
      const minX = Math.min(base.tl.x, base.tr.x, base.br.x, base.bl.x);
      const maxX = Math.max(base.tl.x, base.tr.x, base.br.x, base.bl.x);
      const minY = Math.min(base.tl.y, base.tr.y, base.br.y, base.bl.y);
      const maxY = Math.max(base.tl.y, base.tr.y, base.br.y, base.bl.y);
      const clampedDx = Math.max(-minX, Math.min(1 - maxX, dx));
      const clampedDy = Math.max(-minY, Math.min(1 - maxY, dy));
      for (const k of ["tl", "tr", "br", "bl"]) {
        next[k].x = base[k].x + clampedDx;
        next[k].y = base[k].y + clampedDy;
      }
    }

    // ضمان حد أدنى للمساحة حتى لا تتقاطع المقابض بعشوائية
    const avgTop = (next.tl.y + next.tr.y) / 2;
    const avgBottom = (next.bl.y + next.br.y) / 2;
    const avgLeft = (next.tl.x + next.bl.x) / 2;
    const avgRight = (next.tr.x + next.br.x) / 2;
    if (avgBottom - avgTop >= 0.08 && avgRight - avgLeft >= 0.08) {
      cropSession.corners = next;
      scheduleCropCanvasRender();
    }
  });

  const endDrag = () => {
    if (!cropSession || !cropSession.activeHandle) return;
    cropSession.activeHandle = null;
    cropSession.dragStartPointer = null;
    cropSession.dragStartCorners = null;
    pushCropHistorySnapshot();
    scheduleCropCanvasRender();
  };

  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
}

/* ---------------- تحويل منظوري دقيق وتحسين HD ---------------- */

function solveLinearSystem8(A, b) {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    const tmp = M[col];
    M[col] = M[pivot];
    M[pivot] = tmp;
    const diag = M[col][col];
    if (Math.abs(diag) < 1e-10) continue;
    for (let j = col; j <= n; j++) M[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j <= n; j++) {
        M[r][j] -= factor * M[col][j];
      }
    }
  }
  return M.map((row) => row[n]);
}

/**
 * يحسب مصفوفة التحويل المنظوري من مستطيل الإخراج (dstW × dstH) إلى نقاط المصدر بالبكسل.
 */
function computeProjectiveTransform(dstW, dstH, srcQuadPx) {
  const dstPts = [
    { x: 0, y: 0 },
    { x: dstW, y: 0 },
    { x: dstW, y: dstH },
    { x: 0, y: dstH }
  ];
  const srcPts = [srcQuadPx.tl, srcQuadPx.tr, srcQuadPx.br, srcQuadPx.bl];
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const X = dstPts[i].x;
    const Y = dstPts[i].y;
    const u = srcPts[i].x;
    const v = srcPts[i].y;
    A.push([X, Y, 1, 0, 0, 0, -X * u, -Y * u]);
    b.push(u);
    A.push([0, 0, 0, X, Y, 1, -X * v, -Y * v]);
    b.push(v);
  }
  return solveLinearSystem8(A, b);
}

function applyBwReceiptEnhancementToCanvas(canvas) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext("2d");
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  let sum = 0;
  let count = 0;
  const step = w * h > 350000 ? 4 : 1;
  for (let i = 0; i < w * h; i += step) {
    const p = i * 4;
    sum += 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
    count += 1;
  }
  const meanLum = count > 0 ? sum / count : 165;
  const highCut = Math.min(242, Math.max(150, meanLum * 1.06));
  const lowCut = Math.max(20, Math.min(110, meanLum * 0.52));
  const span = Math.max(40, highCut - lowCut);

  for (let p = 0; p < d.length; p += 4) {
    const lum = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
    let norm = ((lum - lowCut) / span) * 255;
    if (norm > 212) norm = 255;
    else if (norm < 42) norm = 0;
    else {
      const t = (norm - 42) / 170;
      norm = Math.round((t * t * (3 - 2 * t)) * 255);
    }
    const clamped = Math.max(0, Math.min(255, norm));
    d[p] = clamped;
    d[p + 1] = clamped;
    d[p + 2] = clamped;
  }
  ctx.putImageData(imgData, 0, 0);
}

function applyHdEnhancementToCanvas(canvas) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext("2d");
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  const totalPixels = w * h;

  // حساب هيستوغرام السطوع لضبط النقطة البيضاء والحبر تلقائياً دون فقدان ألوان الفاتورة
  const hist = new Int32Array(256);
  const step = totalPixels > 400000 ? 4 : 1;
  let sampled = 0;
  for (let i = 0; i < totalPixels; i += step) {
    const p = i * 4;
    const l = Math.min(255, Math.max(0, Math.round(0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2])));
    hist[l]++;
    sampled++;
  }

  let lowTarget = Math.max(1, Math.floor(sampled * 0.03));
  let highTarget = Math.max(1, Math.floor(sampled * 0.94));
  let acc = 0;
  let blackPt = 12;
  let whitePt = 240;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc <= lowTarget) blackPt = i;
    if (acc >= highTarget) {
      whitePt = i;
      break;
    }
  }
  if (whitePt - blackPt < 45) {
    blackPt = Math.max(0, blackPt - 15);
    whitePt = Math.min(255, blackPt + 75);
  }

  const contrastGain = 255 / (whitePt - blackPt);
  for (let p = 0; p < d.length; p += 4) {
    for (let ch = 0; ch < 3; ch++) {
      const stretched = (d[p + ch] - blackPt) * contrastGain;
      // دفعة خفيفة للوضوح مع حماية النصوص الداكنة
      const gamma = Math.max(0, Math.min(255, stretched * 1.03));
      d[p + ch] = gamma;
    }
  }

  // فلتر حدة خفيف (Unsharp 3x3) لوضوح الكتابة والأرقام في الفاتورة HD
  const copy = new Uint8ClampedArray(d);
  const amount = 0.28;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = (y * w + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const center = copy[idx + ch];
        const blur = (
          copy[idx - 4 + ch] +
          copy[idx + 4 + ch] +
          copy[idx - w * 4 + ch] +
          copy[idx + w * 4 + ch]
        ) * 0.25;
        const sharp = center + (center - blur) * amount;
        d[idx + ch] = Math.max(0, Math.min(255, sharp));
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
}

function renderCroppedHdResult(session) {
  const src = session.rotatedCanvas;
  const sw = src.width;
  const sh = src.height;
  const c = session.corners;

  const q = {
    tl: { x: c.tl.x * sw, y: c.tl.y * sh },
    tr: { x: c.tr.x * sw, y: c.tr.y * sh },
    br: { x: c.br.x * sw, y: c.br.y * sh },
    bl: { x: c.bl.x * sw, y: c.bl.y * sh }
  };

  const wTop = Math.hypot(q.tr.x - q.tl.x, q.tr.y - q.tl.y);
  const wBottom = Math.hypot(q.br.x - q.bl.x, q.br.y - q.bl.y);
  const hLeft = Math.hypot(q.bl.x - q.tl.x, q.bl.y - q.tl.y);
  const hRight = Math.hypot(q.br.x - q.tr.x, q.br.y - q.tr.y);

  let outW = Math.max(300, Math.round((wTop + wBottom) * 0.5));
  let outH = Math.max(300, Math.round((hLeft + hRight) * 0.5));

  // تحديد الحد الأقصى بدقة HD (حتى 1600px لأطول ضلع لحفظ وضوح عالٍ وحجم متوازن)
  const maxLongEdge = 1600;
  const longEdge = Math.max(outW, outH);
  if (longEdge > maxLongEdge) {
    const r = maxLongEdge / longEdge;
    outW = Math.max(240, Math.round(outW * r));
    outH = Math.max(240, Math.round(outH * r));
  } else if (longEdge < 1100) {
    const r = Math.min(1.5, 1100 / longEdge);
    outW = Math.round(outW * r);
    outH = Math.round(outH * r);
  }

  const outCanvas = document.createElement("canvas");
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext("2d");

  const isAxisAligned =
    Math.abs(q.tl.y - q.tr.y) < 1.5 &&
    Math.abs(q.bl.y - q.br.y) < 1.5 &&
    Math.abs(q.tl.x - q.bl.x) < 1.5 &&
    Math.abs(q.tr.x - q.br.x) < 1.5;

  if (isAxisAligned) {
    const sx = Math.max(0, Math.min(q.tl.x, q.tr.x));
    const sy = Math.max(0, Math.min(q.tl.y, q.bl.y));
    const sW = Math.max(1, Math.min(sw - sx, Math.max(q.tr.x, q.br.x) - sx));
    const sH = Math.max(1, Math.min(sh - sy, Math.max(q.bl.y, q.br.y) - sy));
    outCtx.drawImage(src, sx, sy, sW, sH, 0, 0, outW, outH);
  } else {
    const srcCtx = src.getContext("2d");
    const srcData = srcCtx.getImageData(0, 0, sw, sh).data;
    const dstImg = outCtx.createImageData(outW, outH);
    const dstData = dstImg.data;

    const h = computeProjectiveTransform(outW, outH, q);
    const h0 = h[0], h1 = h[1], h2 = h[2];
    const h3 = h[3], h4 = h[4], h5 = h[5];
    const h6 = h[6], h7 = h[7];

    for (let y = 0; y < outH; y++) {
      for (let x = 0; x < outW; x++) {
        const denom = h6 * x + h7 * y + 1;
        const sx = (h0 * x + h1 * y + h2) / denom;
        const sy = (h3 * x + h4 * y + h5) / denom;

        const ix = Math.floor(sx);
        const iy = Math.floor(sy);
        const dstIdx = (y * outW + x) * 4;

        if (ix >= 0 && ix < sw - 1 && iy >= 0 && iy < sh - 1) {
          const fx = sx - ix;
          const fy = sy - iy;
          const invFx = 1 - fx;
          const invFy = 1 - fy;
          const w00 = invFx * invFy;
          const w10 = fx * invFy;
          const w01 = invFx * fy;
          const w11 = fx * fy;

          const p00 = (iy * sw + ix) * 4;
          const p10 = p00 + 4;
          const p01 = p00 + sw * 4;
          const p11 = p01 + 4;

          dstData[dstIdx] = srcData[p00] * w00 + srcData[p10] * w10 + srcData[p01] * w01 + srcData[p11] * w11;
          dstData[dstIdx + 1] = srcData[p00 + 1] * w00 + srcData[p10 + 1] * w10 + srcData[p01 + 1] * w01 + srcData[p11 + 1] * w11;
          dstData[dstIdx + 2] = srcData[p00 + 2] * w00 + srcData[p10 + 2] * w10 + srcData[p01 + 2] * w01 + srcData[p11 + 2] * w11;
          dstData[dstIdx + 3] = 255;
        } else {
          const cx = Math.max(0, Math.min(sw - 1, Math.round(sx)));
          const cy = Math.max(0, Math.min(sh - 1, Math.round(sy)));
          const cp = (cy * sw + cx) * 4;
          dstData[dstIdx] = srcData[cp];
          dstData[dstIdx + 1] = srcData[cp + 1];
          dstData[dstIdx + 2] = srcData[cp + 2];
          dstData[dstIdx + 3] = 255;
        }
      }
    }

    outCtx.putImageData(dstImg, 0, 0);
  }

  const enhanceMode = session.enhanceMode || (session.hdEnhanced ? "hd" : "original");
  if (enhanceMode === "bw") {
    applyBwReceiptEnhancementToCanvas(outCanvas);
  } else if (enhanceMode === "hd") {
    applyHdEnhancementToCanvas(outCanvas);
  }

  const hdDataUrl = outCanvas.toDataURL("image/jpeg", 0.92);

  // إنشاء صورة مصغرة سريعة للعرض في البطاقات والشبكة
  const thumbScale = Math.min(1, 340 / Math.max(outW, outH));
  const tW = Math.max(64, Math.round(outW * thumbScale));
  const tH = Math.max(64, Math.round(outH * thumbScale));
  const thumbCanvas = document.createElement("canvas");
  thumbCanvas.width = tW;
  thumbCanvas.height = tH;
  const tCtx = thumbCanvas.getContext("2d");
  tCtx.drawImage(outCanvas, 0, 0, tW, tH);
  const thumbDataUrl = thumbCanvas.toDataURL("image/jpeg", 0.82);

  thumbCanvas.width = 0;
  thumbCanvas.height = 0;
  outCanvas.width = 0;
  outCanvas.height = 0;

  return { hdDataUrl, thumbDataUrl, width: outW, height: outH };
}

async function commitCroppedInvoiceHd() {
  if (!cropSession) return;
  const saveBtn = document.getElementById("cropSaveHdBtn");
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = "جارٍ التحسين HD...";
  }

  try {
    await new Promise((r) => setTimeout(r, 20));
    const rendered = renderCroppedHdResult(cropSession);
    const titleInput = document.getElementById("cropInvoiceTitleInput");
    const supplierInput = document.getElementById("cropInvoiceSupplierInput");
    const amountInput = document.getElementById("cropInvoiceAmountInput");
    const statusSelect = document.getElementById("cropInvoiceStatusSelect");
    const typedTitle = titleInput ? titleInput.value.trim() : "";
    const isAutoTitle = !typedTitle;
    const finalTitle = typedTitle || cropSession.autoTitle;
    const now = Date.now();
    const enhanceMode = cropSession.enhanceMode || (cropSession.hdEnhanced ? "hd" : "original");

    const targetNoteId = cropSession.targetNoteId || null;
    const record = offloadInvoiceToInternalStorage(normalizeInvoiceRecord({
      id: cropSession.editingInvoiceId || generateInvoiceId(),
      serialNumber: cropSession.serialNumber,
      title: finalTitle,
      isAutoTitle,
      createdAt: cropSession.createdAt,
      updatedAt: now,
      hdDataUrl: rendered.hdDataUrl,
      thumbDataUrl: rendered.thumbDataUrl,
      width: rendered.width,
      height: rendered.height,
      hdEnhanced: enhanceMode !== "original",
      enhanceMode,
      supplier: supplierInput ? supplierInput.value.trim() : "",
      amount: amountInput ? amountInput.value.trim() : "",
      paymentStatus: statusSelect ? statusSelect.value : "",
      contentHash: computeDataUrlFingerprint(rendered.hdDataUrl)
    }));

    if (typeof idbPutInvoice === "function") {
      await idbPutInvoice(record);
    }

    const idx = allInvoices.findIndex((i) => i.id === record.id);
    if (idx >= 0) allInvoices[idx] = record;
    else allInvoices.unshift(record);
    allInvoices = sortInvoicesNewestFirst(allInvoices);
    invoicesLoaded = true;
    if (typeof syncWarmBootCounts === "function") syncWarmBootCounts();

    if (targetNoteId && typeof allNotes !== "undefined") {
      const targetNote = allNotes.find((n) => n.id === targetNoteId);
      if (targetNote) {
        if (!Array.isArray(targetNote.photoIds)) targetNote.photoIds = [];
        if (!targetNote.photoIds.includes(record.id)) {
          targetNote.photoIds.push(record.id);
          targetNote.updatedAt = Date.now();
        }
        if (typeof markNoteDirty === "function") markNoteDirty();
        if (typeof flushSaveActiveNote === "function") await flushSaveActiveNote();
      }
    }

    const autoExportChk = document.getElementById("cropAutoExportHdCheckbox");
    const shouldAutoExport = Boolean(autoExportChk && autoExportChk.checked && isRunningInsideAndroidWrapper());
    if (autoExportChk) {
      try { localStorage.setItem(INVOICES_AUTO_EXPORT_KEY, String(autoExportChk.checked)); } catch (_) {}
    }

    const extHandler = !targetNoteId ? pendingExternalInvoiceTargetHandler : null;
    pendingExternalInvoiceTargetHandler = null;

    closeInvoiceCropModal(true);
    if (typeof extHandler === "function") {
      try {
        await extHandler([record.id]);
      } catch (err) {
        console.error("crop external target handler error:", err);
      }
      updateInvoicesCountBadges();
      if (typeof invoicesRenderDirty !== "undefined") invoicesRenderDirty = true;
    } else if (targetNoteId) {
      if (typeof renderNotePhotosSection === "function") renderNotePhotosSection();
      if (typeof invoicesRenderDirty !== "undefined") invoicesRenderDirty = true;
      updateInvoicesCountBadges();
    } else {
      switchView("invoices");
      if (typeof renderInvoicesSectionView === "function") renderInvoicesSectionView();
      else renderInvoicesGallery();
    }

    if (shouldAutoExport) {
      const exportedMsg = await exportInvoiceHdImageNativeOrDownload(record, true);
      showToast(exportedMsg || `تم حفظ ${record.title} بدقة HD`);
    } else if (typeof extHandler !== "function") {
      showToast(targetNoteId
        ? `تم إرفاق ${record.title} بالملاحظة بدقة HD`
        : `تم حفظ ${record.title} بدقة HD (${record.width}×${record.height})`);
    } else {
      showToast(`تمت إضافة ${record.title} وإرفاقها بالعملية`);
    }
  } catch (err) {
    console.error("commitCroppedInvoiceHd error:", err);
    showToast("حدث خطأ أثناء معالجة صورة الفاتورة HD");
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = "حفظ الفاتورة HD";
    }
  }
}

/* ---------------- ربط صور متعددة بالملاحظة وإزالتها بأمان ---------------- */

function renderNotePhotosSection() {
  const section = document.getElementById("notePhotosSection");
  const countBadge = document.getElementById("notePhotosCountBadge");
  const grid = document.getElementById("notePhotosThumbGrid");
  const emptyHint = document.getElementById("notePhotosEmptyHint");
  if (!section || !grid) return;

  const note = typeof getActiveNote === "function" ? getActiveNote() : null;
  if (!note) {
    section.classList.add("hidden");
    return;
  }
  section.classList.remove("hidden");

  const photoIds = Array.isArray(note.photoIds) ? note.photoIds : [];
  const attachedInvoices = photoIds
    .map((pid) => allInvoices.find((i) => i.id === pid))
    .filter(Boolean);

  if (countBadge) {
    const countVal = invoicesLoaded ? attachedInvoices.length : photoIds.length;
    countBadge.textContent = String(countVal);
  }

  const shareBundleBtn = document.getElementById("noteShareBundleBtn");
  if (shareBundleBtn) {
    shareBundleBtn.classList.toggle("hidden", attachedInvoices.length === 0);
  }

  grid.innerHTML = "";
  if (attachedInvoices.length === 0) {
    if (emptyHint) emptyHint.classList.remove("hidden");
    return;
  }
  if (emptyHint) emptyHint.classList.add("hidden");

  const resolvedIds = attachedInvoices.map((i) => i.id);
  attachedInvoices.forEach((inv, index) => {
    const safeTitle = typeof escapeHtml === "function" ? escapeHtml(inv.title) : inv.title;
    const thumbSrc = getInvoiceThumbSrc(inv);
    const item = document.createElement("div");
    item.className = "note-photo-thumb-card";
    item.setAttribute("tabindex", "0");
    item.setAttribute("role", "button");
    item.setAttribute("aria-label", `عرض ${inv.title}`);
    item.innerHTML = `
      <div class="note-photo-thumb-media">
        <img src="${thumbSrc}" alt="${safeTitle}" class="note-photo-thumb-img" onerror="handleInvoiceImgError(this, '${inv.id}')" />
        <span class="note-photo-order-pill">${index + 1}</span>
        <button type="button" class="note-photo-detach-btn" title="إزالة الصورة من هذه الملاحظة" aria-label="إزالة الصورة من الملاحظة">✕</button>
      </div>
      <div class="note-photo-thumb-caption">${safeTitle}</div>
    `;
    item.addEventListener("click", (e) => {
      if (e.target.closest(".note-photo-detach-btn")) {
        e.stopPropagation();
        detachPhotoFromNote(note.id, inv.id);
        return;
      }
      openInvoiceViewer(inv.id, { photoIds: resolvedIds, noteId: note.id });
    });
    item.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openInvoiceViewer(inv.id, { photoIds: resolvedIds, noteId: note.id });
      }
    });
    grid.appendChild(item);
  });
}

async function addMultiplePhotosToActiveNote() {
  const note = typeof getActiveNote === "function" ? getActiveNote() : null;
  if (!note) {
    if (typeof showToast === "function") showToast("افتح ملاحظة أولاً لإضافة الصور إليها");
    return;
  }
  await startMultiPhotoPickerFlow(note.id);
}

async function capturePhotoForActiveNote() {
  const note = typeof getActiveNote === "function" ? getActiveNote() : null;
  if (!note) {
    if (typeof showToast === "function") showToast("افتح ملاحظة أولاً لتصوير فاتورة لها");
    return;
  }
  await captureNewInvoicePhoto(note.id);
}

async function detachPhotoFromNote(noteId, photoId) {
  if (typeof allNotes === "undefined") return;
  const note = allNotes.find((n) => n.id === noteId);
  if (!note || !Array.isArray(note.photoIds)) return;
  const beforeLen = note.photoIds.length;
  note.photoIds = note.photoIds.filter((id) => id !== photoId);
  if (note.photoIds.length === beforeLen) return;
  note.updatedAt = Date.now();
  if (typeof markNoteDirty === "function") markNoteDirty();
  if (typeof flushSaveActiveNote === "function") await flushSaveActiveNote();
  renderNotePhotosSection();
  if (typeof historyRenderDirty !== "undefined") historyRenderDirty = true;
  if (typeof currentView !== "undefined" && currentView === "invoices") renderInvoicesGallery();
  if (typeof showToast === "function") showToast("تمت إزالة الصورة من الملاحظة دون حذف بقية الصور");
}

async function openLinkExistingInvoicesModal() {
  if (typeof activeSupplierLinkModalContext !== "undefined") {
    activeSupplierLinkModalContext = null;
  }
  const note = typeof getActiveNote === "function" ? getActiveNote() : null;
  if (!note) {
    if (typeof showToast === "function") showToast("افتح ملاحظة أولاً");
    return;
  }
  await ensureInvoicesLoaded();
  renderLinkExistingInvoicesList();
  const backdrop = document.getElementById("linkExistingInvoicesModalBackdrop");
  if (backdrop) backdrop.classList.remove("hidden");
}

function closeLinkExistingInvoicesModal() {
  const backdrop = document.getElementById("linkExistingInvoicesModalBackdrop");
  if (backdrop) backdrop.classList.add("hidden");
  if (typeof activeSupplierLinkModalContext !== "undefined") {
    activeSupplierLinkModalContext = null;
  }
}

function renderLinkExistingInvoicesList() {
  const listEl = document.getElementById("linkExistingInvoicesList");
  const note = typeof getActiveNote === "function" ? getActiveNote() : null;
  if (!listEl || !note) return;
  const notePhotoIds = new Set(Array.isArray(note.photoIds) ? note.photoIds : []);
  const sorted = sortInvoicesNewestFirst(allInvoices);

  listEl.innerHTML = "";
  if (sorted.length === 0) {
    listEl.innerHTML = `
      <div style="text-align:center;padding:18px 10px;color:#64748b;font-size:12.5px;font-weight:700;">
        لا توجد صور فواتير محفوظة في المعرض بعد. استخدم «إضافة صور» أو «تصوير» أولاً.
      </div>
    `;
    return;
  }

  sorted.forEach((inv) => {
    const isLinked = notePhotoIds.has(inv.id);
    const row = document.createElement("button");
    row.type = "button";
    row.className = "link-existing-invoice-row" + (isLinked ? " is-linked" : "");
    const safeTitle = typeof escapeHtml === "function" ? escapeHtml(inv.title) : inv.title;
    row.innerHTML = `
      <img src="${getInvoiceThumbSrc(inv)}" alt="${safeTitle}" class="link-existing-thumb" onerror="handleInvoiceImgError(this, '${inv.id}')" />
      <div style="flex:1;min-width:0;text-align:right;">
        <div style="font-size:12.5px;font-weight:700;color:#0f172a;overflow-wrap:anywhere;">${safeTitle}</div>
        <div style="font-size:10.5px;color:#64748b;">#${inv.serialNumber} • ${formatInvoiceDateTime(inv.createdAt)}</div>
      </div>
      <span class="pill-badge" style="flex-shrink:0;">${isLinked ? "✓ مرفقة" : "+ إرفاق"}</span>
    `;
    row.addEventListener("click", async () => {
      if (!Array.isArray(note.photoIds)) note.photoIds = [];
      if (note.photoIds.includes(inv.id)) {
        await detachPhotoFromNote(note.id, inv.id);
      } else {
        note.photoIds.push(inv.id);
        note.updatedAt = Date.now();
        if (typeof markNoteDirty === "function") markNoteDirty();
        if (typeof flushSaveActiveNote === "function") await flushSaveActiveNote();
        renderNotePhotosSection();
      }
      renderLinkExistingInvoicesList();
    });
    listEl.appendChild(row);
  });
}

/* ---------------- عارض الفاتورة HD: التكبير/التصغير + السابق/التالي + التعديل ---------------- */

function applyViewerZoomTransform() {
  const imgEl = document.getElementById("viewerInvoiceHdImg");
  const zoomLabel = document.getElementById("viewerZoomResetBtn");
  const stage = document.getElementById("viewerImageStage");
  if (imgEl) {
    imgEl.style.transform = `translate3d(${viewerPanX}px, ${viewerPanY}px, 0) scale(${viewerZoomScale})`;
  }
  if (zoomLabel) {
    zoomLabel.textContent = `${Math.round(viewerZoomScale * 100)}%`;
  }
  if (stage) {
    stage.classList.toggle("is-zoomed", viewerZoomScale > 1.02);
  }
}

function viewerResetZoom() {
  viewerZoomScale = 1;
  viewerPanX = 0;
  viewerPanY = 0;
  applyViewerZoomTransform();
}

function viewerZoomIn() {
  viewerZoomScale = Math.min(4, +(viewerZoomScale + 0.5).toFixed(2));
  applyViewerZoomTransform();
}

function viewerZoomOut() {
  viewerZoomScale = Math.max(1, +(viewerZoomScale - 0.5).toFixed(2));
  if (viewerZoomScale <= 1) {
    viewerPanX = 0;
    viewerPanY = 0;
  }
  applyViewerZoomTransform();
}

function initViewerTouchGestures() {
  const stage = document.getElementById("viewerImageStage");
  if (!stage || stage.dataset.bound === "1") return;
  stage.dataset.bound = "1";

  let pinchStartDist = 0;
  let pinchStartScale = 1;
  let panStartX = 0;
  let panStartY = 0;
  let startPanX = 0;
  let startPanY = 0;
  let swipeStartX = 0;
  let swipeStartY = 0;
  let lastTapAt = 0;
  let singleTapTimer = 0;
  let lastTouchEndTime = 0;
  let gestureMoved = false;

  const touchDist = (t0, t1) => Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY);

  stage.addEventListener("touchstart", (e) => {
    gestureMoved = false;
    if (e.touches.length === 2) {
      if (singleTapTimer) {
        clearTimeout(singleTapTimer);
        singleTapTimer = 0;
      }
      pinchStartDist = touchDist(e.touches[0], e.touches[1]) || 1;
      pinchStartScale = viewerZoomScale;
    } else if (e.touches.length === 1) {
      const t = e.touches[0];
      swipeStartX = t.clientX;
      swipeStartY = t.clientY;
      panStartX = t.clientX;
      panStartY = t.clientY;
      startPanX = viewerPanX;
      startPanY = viewerPanY;
    }
  }, { passive: true });

  stage.addEventListener("touchmove", (e) => {
    if (e.touches.length === 2 && pinchStartDist > 0) {
      e.preventDefault();
      gestureMoved = true;
      if (singleTapTimer) {
        clearTimeout(singleTapTimer);
        singleTapTimer = 0;
      }
      const d = touchDist(e.touches[0], e.touches[1]);
      viewerZoomScale = Math.max(1, Math.min(4, +(pinchStartScale * (d / pinchStartDist)).toFixed(2)));
      if (viewerZoomScale <= 1) {
        viewerPanX = 0;
        viewerPanY = 0;
      }
      applyViewerZoomTransform();
    } else if (e.touches.length === 1) {
      const t = e.touches[0];
      if (Math.hypot(t.clientX - swipeStartX, t.clientY - swipeStartY) > 10) {
        gestureMoved = true;
        if (singleTapTimer) {
          clearTimeout(singleTapTimer);
          singleTapTimer = 0;
        }
      }
      if (viewerZoomScale > 1.05) {
        e.preventDefault();
        const maxPan = 220 * viewerZoomScale;
        viewerPanX = Math.max(-maxPan, Math.min(maxPan, startPanX + (t.clientX - panStartX)));
        viewerPanY = Math.max(-maxPan, Math.min(maxPan, startPanY + (t.clientY - panStartY)));
        applyViewerZoomTransform();
      }
    }
  }, { passive: false });

  stage.addEventListener("touchend", (e) => {
    pinchStartDist = 0;
    lastTouchEndTime = Date.now();
    if (e.touches.length === 0 && e.changedTouches.length === 1) {
      const t = e.changedTouches[0];
      const dx = t.clientX - swipeStartX;
      const dy = t.clientY - swipeStartY;
      if (viewerZoomScale <= 1.05 && Math.abs(dx) > 58 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        if (singleTapTimer) {
          clearTimeout(singleTapTimer);
          singleTapTimer = 0;
        }
        if (dx > 0) viewerNavigatePrev();
        else viewerNavigateNext();
        return;
      }
      if (!gestureMoved) {
        const now = Date.now();
        if (now - lastTapAt < 280) {
          lastTapAt = 0;
          if (singleTapTimer) {
            clearTimeout(singleTapTimer);
            singleTapTimer = 0;
          }
          if (viewerZoomScale > 1.2) viewerResetZoom();
          else {
            viewerZoomScale = 2.2;
            applyViewerZoomTransform();
          }
        } else {
          lastTapAt = now;
          if (singleTapTimer) clearTimeout(singleTapTimer);
          singleTapTimer = setTimeout(() => {
            singleTapTimer = 0;
            const modal = document.getElementById("invoiceViewerModalBackdrop");
            if (modal && !modal.classList.contains("hidden")) {
              toggleViewerImmersiveMode();
            }
          }, 270);
        }
      }
    }
  }, { passive: true });

  stage.addEventListener("click", (e) => {
    if (Date.now() - lastTouchEndTime < 450) return;
    if (e.target && e.target.closest("button, input, select")) return;
    toggleViewerImmersiveMode();
  });
}

function updateViewerNavControls() {
  const posPill = document.getElementById("viewerPositionPill");
  const prevBtn = document.getElementById("viewerPrevBtn");
  const nextBtn = document.getElementById("viewerNextBtn");
  const detachBtn = document.getElementById("viewerDetachFromNoteBtn");
  const idx = viewerPhotoIdList.indexOf(activeViewerInvoiceId);
  const total = viewerPhotoIdList.length;

  if (posPill) {
    posPill.textContent = idx >= 0 && total > 0 ? `${idx + 1} / ${total}` : "1 / 1";
  }
  if (prevBtn) prevBtn.disabled = idx <= 0;
  if (nextBtn) nextBtn.disabled = idx < 0 || idx >= total - 1;
  if (detachBtn) detachBtn.classList.toggle("hidden", !viewerSourceNoteId);
}

function viewerNavigatePrev() {
  const idx = viewerPhotoIdList.indexOf(activeViewerInvoiceId);
  if (idx > 0) {
    openInvoiceViewer(viewerPhotoIdList[idx - 1], { photoIds: viewerPhotoIdList, noteId: viewerSourceNoteId, preserveScroll: true });
  }
}

function viewerNavigateNext() {
  const idx = viewerPhotoIdList.indexOf(activeViewerInvoiceId);
  if (idx >= 0 && idx < viewerPhotoIdList.length - 1) {
    openInvoiceViewer(viewerPhotoIdList[idx + 1], { photoIds: viewerPhotoIdList, noteId: viewerSourceNoteId, preserveScroll: true });
  }
}

async function detachActiveViewerPhotoFromNote() {
  if (!viewerSourceNoteId || !activeViewerInvoiceId) return;
  const noteId = viewerSourceNoteId;
  const targetId = activeViewerInvoiceId;
  const curIdx = viewerPhotoIdList.indexOf(targetId);
  await detachPhotoFromNote(noteId, targetId);
  viewerPhotoIdList = viewerPhotoIdList.filter((id) => id !== targetId);
  if (viewerPhotoIdList.length === 0) {
    closeInvoiceViewer();
    return;
  }
  const nextId = viewerPhotoIdList[Math.min(curIdx, viewerPhotoIdList.length - 1)];
  openInvoiceViewer(nextId, { photoIds: viewerPhotoIdList, noteId, preserveScroll: true });
}

function toggleViewerImmersiveMode() {
  const backdrop = document.getElementById("invoiceViewerModalBackdrop");
  if (!backdrop) return;
  backdrop.classList.toggle("is-immersive");
}

function openInvoiceViewer(invoiceId, options = {}) {
  const inv = allInvoices.find((i) => i.id === invoiceId);
  if (!inv) return;
  if (!options.preserveScroll) {
    const activeContainer = typeof getViewScrollContainer === "function" && typeof currentView !== "undefined"
      ? getViewScrollContainer(currentView)
      : null;
    viewerSavedScrollY = activeContainer ? activeContainer.scrollTop : (window.scrollY || document.documentElement.scrollTop || 0);
  }
  activeViewerInvoiceId = inv.id;
  if (Object.prototype.hasOwnProperty.call(options, "noteId")) {
    viewerSourceNoteId = options.noteId || null;
  } else if (!options.preserveScroll) {
    viewerSourceNoteId = null;
  }
  if (Array.isArray(options.photoIds) && options.photoIds.length > 0) {
    viewerPhotoIdList = options.photoIds.filter((id) => allInvoices.some((x) => x.id === id));
  } else if (!viewerPhotoIdList.includes(inv.id)) {
    viewerPhotoIdList = getFilteredSortedInvoices().map((x) => x.id);
  }
  if (!viewerPhotoIdList.includes(inv.id)) {
    viewerPhotoIdList = [inv.id];
  }

  viewerZoomScale = 1;
  viewerPanX = 0;
  viewerPanY = 0;

  const badge = document.getElementById("viewerInvoiceSerialBadge");
  const titleInput = document.getElementById("viewerInvoiceTitleInput");
  const supplierInput = document.getElementById("viewerInvoiceSupplierInput");
  const amountInput = document.getElementById("viewerInvoiceAmountInput");
  const statusSelect = document.getElementById("viewerInvoiceStatusSelect");
  const metaLabel = document.getElementById("viewerInvoiceMetaLabel");
  const imgEl = document.getElementById("viewerInvoiceHdImg");
  const backdrop = document.getElementById("invoiceViewerModalBackdrop");

  if (backdrop) backdrop.classList.remove("is-immersive");
  if (badge) badge.textContent = `#${inv.serialNumber}`;
  if (titleInput) titleInput.value = inv.title;
  if (supplierInput) supplierInput.value = inv.supplier || "";
  if (amountInput) amountInput.value = inv.amount || "";
  if (statusSelect) statusSelect.value = inv.paymentStatus || "";
  if (metaLabel) {
    const dims = inv.width && inv.height ? `${inv.width}×${inv.height} HD` : "HD";
    metaLabel.textContent = `${formatInvoiceDateTime(inv.createdAt)} • ${dims}`;
  }
  if (imgEl) {
    imgEl.dataset.errorStep = "0";
    imgEl.style.opacity = "1";
    imgEl.src = "";
    imgEl.src = getInvoiceHdSrc(inv);
    imgEl.alt = inv.title;
    imgEl.onerror = () => handleInvoiceImgError(imgEl, inv.id);
  }

  applyViewerZoomTransform();
  updateViewerNavControls();
  initViewerTouchGestures();
  if (backdrop) backdrop.classList.remove("hidden");
}

function closeInvoiceViewer() {
  const backdrop = document.getElementById("invoiceViewerModalBackdrop");
  const wasOpen = backdrop && !backdrop.classList.contains("hidden");
  if (backdrop) {
    backdrop.classList.remove("is-immersive");
    backdrop.classList.add("hidden");
  }
  activeViewerInvoiceId = null;
  viewerSourceNoteId = null;
  viewerZoomScale = 1;
  viewerPanX = 0;
  viewerPanY = 0;
  if (wasOpen) {
    const restoreY = viewerSavedScrollY;
    requestAnimationFrame(() => {
      const activeContainer = typeof getViewScrollContainer === "function" && typeof currentView !== "undefined"
        ? getViewScrollContainer(currentView)
        : null;
      if (activeContainer) {
        activeContainer.scrollTop = restoreY;
      } else {
        window.scrollTo({ top: restoreY, behavior: "auto" });
      }
      if (window.scrollY !== 0 || window.scrollX !== 0) {
        window.scrollTo(0, 0);
      }
    });
  }
}

async function saveViewerInvoiceTitle() {
  if (!activeViewerInvoiceId) return;
  const inv = allInvoices.find((i) => i.id === activeViewerInvoiceId);
  if (!inv) return;
  const input = document.getElementById("viewerInvoiceTitleInput");
  const supplierInput = document.getElementById("viewerInvoiceSupplierInput");
  const amountInput = document.getElementById("viewerInvoiceAmountInput");
  const statusSelect = document.getElementById("viewerInvoiceStatusSelect");
  const typed = input ? input.value.trim() : "";
  const updated = normalizeInvoiceRecord({
    ...inv,
    title: typed || generateDefaultInvoiceTitle(inv.serialNumber, inv.createdAt),
    isAutoTitle: !typed,
    supplier: supplierInput ? supplierInput.value.trim() : inv.supplier,
    amount: amountInput ? amountInput.value.trim() : inv.amount,
    paymentStatus: statusSelect ? statusSelect.value : inv.paymentStatus,
    updatedAt: Date.now()
  });
  if (input && !typed) input.value = updated.title;

  try {
    if (typeof idbPutInvoice === "function") await idbPutInvoice(updated);
    const idx = allInvoices.findIndex((i) => i.id === updated.id);
    if (idx >= 0) allInvoices[idx] = updated;
    renderInvoicesGallery();
    showToast("تم حفظ بيانات الفاتورة");
  } catch (err) {
    console.error("saveViewerInvoiceTitle error:", err);
    showToast("تعذر تحديث بيانات الفاتورة");
  }
}

async function recropActiveViewerInvoice() {
  if (!activeViewerInvoiceId) return;
  const inv = allInvoices.find((i) => i.id === activeViewerInvoiceId);
  const hdSrc = getInvoiceHdSrc(inv);
  if (!inv || !hdSrc) return;
  const targetId = inv.id;
  closeInvoiceViewer();
  await startInvoiceCropStudioFromDataUrl(hdSrc, targetId);
}

function buildInvoiceExportFileName(inv) {
  const cleanTitle = (inv.title || `فاتورة_${inv.serialNumber}`)
    .replace(/[\\/:*?"<>|\s]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 42);
  return `${cleanTitle || "invoice"}_HD_${inv.serialNumber}.jpg`;
}

async function exportInvoiceHdImageNativeOrDownload(inv, silentFallback = false) {
  const hdSrc = getInvoiceHdSrc(inv);
  if (!inv || !hdSrc) return "";
  const fileName = buildInvoiceExportFileName(inv);

  if (window.AndroidBridge && typeof window.AndroidBridge.saveInvoiceImage === "function") {
    const callbackId = `inv_save_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const resultPromise = waitNativeImageResult(callbackId, 60000);
    const started = typeof uploadLargeBridgePayload === "function" && hdSrc.length > 200000 &&
      typeof window.AndroidBridge.finishSaveInvoiceImageTransfer === "function"
      ? (() => {
          const tid = uploadLargeBridgePayload(hdSrc);
          return tid ? window.AndroidBridge.finishSaveInvoiceImageTransfer(tid, fileName, callbackId) : false;
        })()
      : window.AndroidBridge.saveInvoiceImage(hdSrc, fileName, callbackId);
    if (started) {
      const res = await resultPromise;
      return res.message || (res.success ? "تم حفظ الفاتورة HD" : "تعذر حفظ الفاتورة");
    }
    nativeImageCallbacks.delete(callbackId);
  }

  if (silentFallback) return "";

  try {
    const a = document.createElement("a");
    a.href = hdSrc;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return "تم تنزيل صورة الفاتورة HD";
  } catch (_) {
    return "تعذر تنزيل صورة الفاتورة";
  }
}

async function saveInvoiceHdToDeviceById(invoiceId) {
  const inv = allInvoices.find((i) => i.id === invoiceId);
  if (!inv) return;
  const msg = await exportInvoiceHdImageNativeOrDownload(inv, false);
  if (msg) showToast(msg);
}

async function saveActiveViewerInvoiceHd() {
  if (!activeViewerInvoiceId) return;
  await saveInvoiceHdToDeviceById(activeViewerInvoiceId);
}

async function shareInvoiceById(invoiceId) {
  const inv = allInvoices.find((i) => i.id === invoiceId);
  const hdSrc = getInvoiceHdSrc(inv);
  if (!inv || !hdSrc) return;
  const fileName = buildInvoiceExportFileName(inv);

  if (window.AndroidBridge && typeof window.AndroidBridge.shareInvoiceImage === "function") {
    const callbackId = `inv_share_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const resultPromise = waitNativeImageResult(callbackId, 30000);
    const started = typeof uploadLargeBridgePayload === "function" && hdSrc.length > 200000 &&
      typeof window.AndroidBridge.finishShareInvoiceImageTransfer === "function"
      ? (() => {
          const tid = uploadLargeBridgePayload(hdSrc);
          return tid ? window.AndroidBridge.finishShareInvoiceImageTransfer(tid, inv.title, fileName, callbackId) : false;
        })()
      : window.AndroidBridge.shareInvoiceImage(hdSrc, inv.title, fileName, callbackId);
    if (started) {
      const res = await resultPromise;
      if (!res.success && res.message) showToast(res.message);
      return;
    }
    nativeImageCallbacks.delete(callbackId);
  }

  try {
    const dataUrl = await imageSrcToDataUrl(hdSrc);
    const blob = dataUrlToBlob(dataUrl);
    const file = new File([blob], fileName, { type: "image/jpeg" });
    if (navigator.canShare && navigator.canShare({ files: [file] }) && typeof navigator.share === "function") {
      await navigator.share({ title: inv.title, files: [file] });
      return;
    }
  } catch (err) {
    if (err && err.name === "AbortError") return;
  }
  await saveInvoiceHdToDeviceById(invoiceId);
}

async function shareActiveViewerInvoice() {
  if (!activeViewerInvoiceId) return;
  await shareInvoiceById(activeViewerInvoiceId);
}

function confirmDeleteInvoice(invoiceId) {
  const inv = allInvoices.find((i) => i.id === invoiceId);
  if (!inv) return;
  const linkedCount = getLinkedNotesForInvoice(inv.id).length;
  const linkedNotice = linkedCount > 0
    ? ` هذه الصورة مرفقة حالياً بـ ${linkedCount === 1 ? "ملاحظة واحدة" : `${linkedCount} ملاحظات`} وستُزال منها أيضاً.`
    : "";
  openConfirmModal({
    title: "حذف صورة الفاتورة",
    message: `هل تريد حذف «${inv.title}» نهائياً؟${linkedNotice} لا يمكن التراجع بعد الحذف.`,
    approveText: "حذف الفاتورة",
    isDanger: true,
    onConfirm: async () => {
      try {
        if (window.AndroidBridge && typeof window.AndroidBridge.deleteInternalInvoiceFiles === "function") {
          window.AndroidBridge.deleteInternalInvoiceFiles(inv.id);
        }
        if (typeof idbDeleteInvoice === "function") await idbDeleteInvoice(inv.id);
        allInvoices = allInvoices.filter((i) => i.id !== inv.id);
        if (typeof allNotes !== "undefined" && Array.isArray(allNotes)) {
          for (const note of allNotes) {
            if (Array.isArray(note.photoIds) && note.photoIds.includes(inv.id)) {
              note.photoIds = note.photoIds.filter((id) => id !== inv.id);
              if (typeof idbPutNote === "function") await idbPutNote(note).catch(() => {});
            }
          }
          if (typeof historyRenderDirty !== "undefined") historyRenderDirty = true;
        }
        if (typeof syncWarmBootCounts === "function") syncWarmBootCounts();
        if (typeof renderNotePhotosSection === "function") renderNotePhotosSection();
        if (typeof removeDeletedInvoiceFromSuppliers === "function") removeDeletedInvoiceFromSuppliers(inv.id);
        if (activeViewerInvoiceId === inv.id) {
          viewerPhotoIdList = viewerPhotoIdList.filter((id) => id !== inv.id);
          if (viewerPhotoIdList.length > 0) {
            openInvoiceViewer(viewerPhotoIdList[0], { photoIds: viewerPhotoIdList, noteId: viewerSourceNoteId, preserveScroll: true });
          } else {
            closeInvoiceViewer();
          }
        }
        renderInvoicesGallery();
        showToast(`تم حذف ${inv.title}`);
      } catch (err) {
        console.error("delete invoice error:", err);
        showToast("تعذر حذف الفاتورة");
      }
    }
  });
}

function deleteActiveViewerInvoice() {
  if (!activeViewerInvoiceId) return;
  confirmDeleteInvoice(activeViewerInvoiceId);
}

if (typeof window !== "undefined") {
  window.addEventListener("resize", () => {
    if (cropSession) renderInvoiceCropCanvas();
  });
}
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    detectReceiptAutoCropCorners,
    sortInvoicesNewestFirst,
    sortInvoicesByMode,
    generateDefaultInvoiceTitle,
    normalizeInvoiceRecord,
    normalizeInvoiceAmountStr,
    computeDataUrlFingerprint,
    isInvoiceAlreadyInNote,
    getInvoiceHdSrc,
    getInvoiceThumbSrc
  };
}
