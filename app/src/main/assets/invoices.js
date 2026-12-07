"use strict";

/* ============================================================================
 *  معرض الفواتير واستوديو الاقتصاص التلقائي وتحسين HD
 *  (تخزين محلي IndexedDB + تصدير HD لمجلد Download/مجلد النواقص/صور الفواتير)
 * ============================================================================ */

const INVOICES_VIEW_MODE_KEY = "smart_notes_invoices_view_mode_v1";
const INVOICES_AUTO_EXPORT_KEY = "smart_notes_invoices_auto_export_v1";

let allInvoices = [];
let invoicesViewMode = "cards"; // "cards" | "grid"
let invoicesSearchQuery = "";
let activeViewerInvoiceId = null;
let invoicesLoaded = false;
let invoicesLoadPromise = null;
let cropRenderRafId = 0;

// حالة استوديو الاقتصاص والتدوير والتراجع/التقدم
let cropSession = null;

/* ---------------- أدوات المساعدة العامة والأسماء التلقائية ---------------- */

function normalizeInvoiceRecord(inv, fallbackIndex = 1) {
  const created = Number(inv && inv.createdAt) || Date.now();
  const updated = Number(inv && inv.updatedAt) || created;
  const serial = Math.max(1, Number(inv && inv.serialNumber) || fallbackIndex);
  const rawTitle = String((inv && inv.title) || "").trim();
  const autoTitle = generateDefaultInvoiceTitle(serial, created);
  return {
    id: String((inv && inv.id) || generateInvoiceId()),
    serialNumber: serial,
    title: rawTitle || autoTitle,
    isAutoTitle: Boolean(inv && inv.isAutoTitle) || !rawTitle,
    createdAt: created,
    updatedAt: updated,
    hdDataUrl: String((inv && inv.hdDataUrl) || ""),
    thumbDataUrl: String((inv && inv.thumbDataUrl) || (inv && inv.hdDataUrl) || ""),
    width: Math.max(0, Number(inv && inv.width) || 0),
    height: Math.max(0, Number(inv && inv.height) || 0),
    hdEnhanced: inv && typeof inv.hdEnhanced === "boolean" ? inv.hdEnhanced : true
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
  if (typeof syncWarmBootCounts === "function") syncWarmBootCounts();
  return allInvoices;
}

function updateInvoicesCountBadges(overrideCount = null) {
  const countNum = overrideCount !== null ? Number(overrideCount) || 0 : allInvoices.length;
  const countStr = String(countNum);
  const navBadge = document.getElementById("invoicesCountNavBadge");
  const headerBadge = document.getElementById("invoicesCountHeaderBadge");
  const countLabel = document.getElementById("invoicesTotalCountLabel");
  if (navBadge) navBadge.textContent = countStr;
  if (headerBadge) headerBadge.textContent = countStr;
  if (countLabel) {
    countLabel.textContent = `${countNum} فاتورة • مرتبة حسب الأحدث أولاً`;
  }
}

/* ---------------- التبديل بين عرض البطاقات وعرض الشبكة ---------------- */

function setInvoicesViewMode(mode) {
  invoicesViewMode = mode === "grid" ? "grid" : "cards";
  try {
    localStorage.setItem(INVOICES_VIEW_MODE_KEY, invoicesViewMode);
  } catch (_) {}
  renderInvoicesGallery();
}

function updateInvoicesViewModeButtons() {
  const cardsBtn = document.getElementById("invViewModeCardsBtn");
  const gridBtn = document.getElementById("invViewModeGridBtn");
  if (cardsBtn) cardsBtn.classList.toggle("is-active", invoicesViewMode === "cards");
  if (gridBtn) gridBtn.classList.toggle("is-active", invoicesViewMode === "grid");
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

function renderInvoicesGallery() {
  updateInvoicesCountBadges();
  updateInvoicesViewModeButtons();

  const container = document.getElementById("invoicesGalleryContainer");
  const emptyState = document.getElementById("invoicesEmptyState");
  if (!container || !emptyState) return;

  const ordered = sortInvoicesNewestFirst(allInvoices);
  const query = invoicesSearchQuery.trim();
  const normQ = typeof normalizeArabic === "function" ? normalizeArabic(query) : query.toLowerCase();

  const filtered = !normQ
    ? ordered
    : ordered.filter((inv) => {
        const hay = [
          inv.title,
          `#${inv.serialNumber}`,
          String(inv.serialNumber),
          formatInvoiceDateShort(inv.createdAt),
          formatInvoiceDateTime(inv.createdAt)
        ].join(" ");
        const normHay = typeof normalizeArabic === "function" ? normalizeArabic(hay) : hay.toLowerCase();
        return normHay.includes(normQ);
      });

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
      if (subEl) subEl.textContent = "جرّب كتابة اسم فاتورة آخر أو رقم تسلسلي مثل #1 أو التاريخ.";
    } else {
      if (titleEl) titleEl.textContent = "لا توجد صور فواتير محفوظة بعد";
      if (subEl) subEl.textContent = "التقط صورة فاتورة بالكاميرا أو اخترها من الاستوديو ليتم اقتصاصها تلقائياً وحفظها بدقة HD.";
    }
    return;
  }

  emptyState.classList.add("hidden");
  container.innerHTML = "";

  filtered.forEach((inv) => {
    const safeTitle = typeof escapeHtml === "function" ? escapeHtml(inv.title) : inv.title;
    const dateLabel = formatInvoiceDateTime(inv.createdAt);
    const dimsText = inv.width && inv.height ? `${inv.width}×${inv.height} HD` : "HD";
    const thumbSrc = inv.thumbDataUrl || inv.hdDataUrl;

    const card = document.createElement("article");
    card.className = invoicesViewMode === "grid" ? "invoice-grid-card" : "invoice-row-card";
    card.setAttribute("tabindex", "0");
    card.addEventListener("click", () => openInvoiceViewer(inv.id));
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openInvoiceViewer(inv.id);
      }
    });

    if (invoicesViewMode === "grid") {
      card.innerHTML = `
        <div class="invoice-grid-thumb-wrap">
          <img src="${thumbSrc}" alt="${safeTitle}" class="invoice-grid-thumb" loading="lazy" />
          <span class="invoice-serial-overlay">#${inv.serialNumber}</span>
          ${inv.hdEnhanced ? '<span class="invoice-hd-overlay">HD</span>' : ""}
        </div>
        <div class="invoice-grid-meta">
          <div class="invoice-title-text">${safeTitle}</div>
          <div class="invoice-date-text">${dateLabel}</div>
        </div>
      `;
    } else {
      card.innerHTML = `
        <div class="invoice-row-thumb-wrap">
          <img src="${thumbSrc}" alt="${safeTitle}" class="invoice-row-thumb" loading="lazy" />
          <span class="invoice-serial-overlay">#${inv.serialNumber}</span>
        </div>
        <div class="invoice-row-body">
          <div class="invoice-row-head">
            <h3 class="invoice-title-text">${safeTitle}</h3>
            ${inv.hdEnhanced ? '<span class="pill-badge" style="font-size:9.5px;">HD</span>' : ""}
          </div>
          <div class="invoice-date-text">${dateLabel} • ${dimsText}</div>
          <div class="invoice-row-actions">
            <button type="button" class="mini-action-btn image" onclick="event.stopPropagation(); saveInvoiceHdToDeviceById('${inv.id}')">حفظ HD</button>
            <button type="button" class="mini-action-btn share" onclick="event.stopPropagation(); shareInvoiceById('${inv.id}')">مشاركة</button>
            <button type="button" class="mini-action-btn" onclick="event.stopPropagation(); openInvoiceViewer('${inv.id}')">عرض</button>
            <button type="button" class="mini-action-btn delete" onclick="event.stopPropagation(); confirmDeleteInvoice('${inv.id}')">حذف</button>
          </div>
        </div>
      `;
    }
    container.appendChild(card);
  });
}

/* ---------------- استيراد صورة فاتورة (كاميرا مباشرة أو استوديو) ---------------- */

async function captureNewInvoicePhoto() {
  if (window.AndroidBridge && typeof window.AndroidBridge.captureInvoicePhoto === "function") {
    const callbackId = `inv_cam_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const resultPromise = waitNativeImageResult(callbackId, 180000);
    const started = window.AndroidBridge.captureInvoicePhoto(callbackId);
    if (started) {
      const res = await resultPromise;
      if (!res.success) {
        if (res.message) showToast(res.message);
        return;
      }
      await startInvoiceCropStudioFromDataUrl(res.message, null);
      return;
    }
    nativeImageCallbacks.delete(callbackId);
  }

  // بديل المتصفح (يدعم الكاميرا على الهواتف عبر capture="environment")
  const input = document.getElementById("invoiceFallbackFileInput");
  if (input) {
    input.value = "";
    input.setAttribute("capture", "environment");
    input.click();
  }
}

async function pickNewInvoicePhoto() {
  if (window.AndroidBridge && typeof window.AndroidBridge.pickInvoicePhoto === "function") {
    const callbackId = `inv_pick_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const resultPromise = waitNativeImageResult(callbackId, 180000);
    const started = window.AndroidBridge.pickInvoicePhoto(callbackId);
    if (started) {
      const res = await resultPromise;
      if (!res.success) {
        if (res.message) showToast(res.message);
        return;
      }
      await startInvoiceCropStudioFromDataUrl(res.message, null);
      return;
    }
    nativeImageCallbacks.delete(callbackId);
  }

  const input = document.getElementById("invoiceFallbackFileInput");
  if (input) {
    input.value = "";
    input.removeAttribute("capture");
    input.click();
  }
}

function handleInvoiceFallbackFileSelected(e) {
  const file = e && e.target && e.target.files && e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    const dataUrl = String(reader.result || "");
    if (dataUrl.startsWith("data:image/")) {
      await startInvoiceCropStudioFromDataUrl(dataUrl, null);
    } else {
      showToast("تعذر قراءة الصورة المختارة");
    }
  };
  reader.onerror = () => showToast("تعذر فتح ملف الصورة");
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

function buildCropPreviewCanvas(rotatedCanvas, hdEnhanced) {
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
  if (hdEnhanced && "filter" in pCtx) {
    pCtx.filter = "contrast(1.12) brightness(1.04) saturate(1.05)";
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

async function startInvoiceCropStudioFromDataUrl(dataUrl, editingInvoiceId = null) {
  try {
    await ensureInvoicesLoaded();
    const img = await loadHtmlImage(dataUrl);
    const existing = editingInvoiceId ? allInvoices.find((i) => i.id === editingInvoiceId) : null;
    const nextSerial = existing ? existing.serialNumber : getNextInvoiceSerialNumber();
    const nowTs = existing ? existing.createdAt : Date.now();
    const autoName = generateDefaultInvoiceTitle(nextSerial, nowTs);
    const hdEnabled = existing ? existing.hdEnhanced : true;

    const rotatedCanvas = buildRotatedSourceCanvas(img, 0);
    const previewCanvas = buildCropPreviewCanvas(rotatedCanvas, hdEnabled);
    const autoCorners = detectReceiptAutoCropCorners(previewCanvas);

    cropSession = {
      sourceImg: img,
      sourceDataUrl: dataUrl,
      rotatedCanvas,
      previewCanvas,
      editingInvoiceId: existing ? existing.id : null,
      serialNumber: nextSerial,
      createdAt: nowTs,
      autoTitle: autoName,
      rotationDeg: 0,
      hdEnhanced: hdEnabled,
      corners: cloneCorners(autoCorners),
      history: [],
      historyIndex: -1,
      activeHandle: null,
      dragStartPointer: null,
      dragStartCorners: null,
      drawRect: { x: 0, y: 0, w: 1, h: 1 }
    };

    pushCropHistorySnapshot();

    const titleInput = document.getElementById("cropInvoiceTitleInput");
    const autoHint = document.getElementById("cropAutoTitleHint");
    const autoExportChk = document.getElementById("cropAutoExportHdCheckbox");

    if (titleInput) {
      titleInput.placeholder = autoName;
      titleInput.value = existing && !existing.isAutoTitle ? existing.title : "";
    }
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
  let needsPreviewRebuild = cropSession.hdEnhanced !== snap.hdEnhanced;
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
  cropSession.hdEnhanced = snap.hdEnhanced;
  if (needsPreviewRebuild) {
    if (cropSession.previewCanvas) {
      cropSession.previewCanvas.width = 0;
      cropSession.previewCanvas.height = 0;
    }
    cropSession.previewCanvas = buildCropPreviewCanvas(cropSession.rotatedCanvas, cropSession.hdEnhanced);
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
  cropSession.previewCanvas = buildCropPreviewCanvas(cropSession.rotatedCanvas, cropSession.hdEnhanced);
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

function toggleCropHdEnhance() {
  if (!cropSession) return;
  cropSession.hdEnhanced = !cropSession.hdEnhanced;
  if (cropSession.previewCanvas) {
    cropSession.previewCanvas.width = 0;
    cropSession.previewCanvas.height = 0;
  }
  cropSession.previewCanvas = buildCropPreviewCanvas(cropSession.rotatedCanvas, cropSession.hdEnhanced);
  pushCropHistorySnapshot();
  scheduleCropCanvasRender();
}

function updateCropStudioControlsUi() {
  if (!cropSession) return;
  const undoBtn = document.getElementById("cropUndoBtn");
  const redoBtn = document.getElementById("cropRedoBtn");
  const hdBtn = document.getElementById("cropHdToggleBtn");
  const canUndo = cropSession.historyIndex > 0;
  const canRedo = cropSession.historyIndex < cropSession.history.length - 1;

  if (undoBtn) undoBtn.disabled = !canUndo;
  if (redoBtn) redoBtn.disabled = !canRedo;
  if (hdBtn) {
    hdBtn.classList.toggle("is-active", cropSession.hdEnhanced);
    hdBtn.textContent = cropSession.hdEnhanced ? "تحسين HD: مفعّل" : "تحسين HD: عادي";
  }
}

function closeInvoiceCropModal() {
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

  const src = cropSession.previewCanvas || cropSession.rotatedCanvas;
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

  if (session.hdEnhanced) {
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
    const typedTitle = titleInput ? titleInput.value.trim() : "";
    const isAutoTitle = !typedTitle;
    const finalTitle = typedTitle || cropSession.autoTitle;
    const now = Date.now();

    const record = normalizeInvoiceRecord({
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
      hdEnhanced: cropSession.hdEnhanced
    });

    if (typeof idbPutInvoice === "function") {
      await idbPutInvoice(record);
    }

    const idx = allInvoices.findIndex((i) => i.id === record.id);
    if (idx >= 0) allInvoices[idx] = record;
    else allInvoices.unshift(record);
    allInvoices = sortInvoicesNewestFirst(allInvoices);
    invoicesLoaded = true;
    if (typeof syncWarmBootCounts === "function") syncWarmBootCounts();

    const autoExportChk = document.getElementById("cropAutoExportHdCheckbox");
    const shouldAutoExport = Boolean(autoExportChk && autoExportChk.checked && isRunningInsideAndroidWrapper());
    if (autoExportChk) {
      try { localStorage.setItem(INVOICES_AUTO_EXPORT_KEY, String(autoExportChk.checked)); } catch (_) {}
    }

    closeInvoiceCropModal();
    switchView("invoices");
    renderInvoicesGallery();

    if (shouldAutoExport) {
      const exportedMsg = await exportInvoiceHdImageNativeOrDownload(record, true);
      showToast(exportedMsg || `تم حفظ ${record.title} بدقة HD`);
    } else {
      showToast(`تم حفظ ${record.title} بدقة HD (${record.width}×${record.height})`);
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

/* ---------------- عارض الفاتورة HD وإعادة التسمية والتصدير ---------------- */

function openInvoiceViewer(invoiceId) {
  const inv = allInvoices.find((i) => i.id === invoiceId);
  if (!inv) return;
  activeViewerInvoiceId = inv.id;

  const badge = document.getElementById("viewerInvoiceSerialBadge");
  const titleInput = document.getElementById("viewerInvoiceTitleInput");
  const metaLabel = document.getElementById("viewerInvoiceMetaLabel");
  const imgEl = document.getElementById("viewerInvoiceHdImg");

  if (badge) badge.textContent = `#${inv.serialNumber}`;
  if (titleInput) titleInput.value = inv.title;
  if (metaLabel) {
    const dims = inv.width && inv.height ? `${inv.width}×${inv.height} HD` : "HD";
    metaLabel.textContent = `${formatInvoiceDateTime(inv.createdAt)} • ${dims}`;
  }
  if (imgEl) {
    imgEl.src = inv.hdDataUrl || inv.thumbDataUrl;
    imgEl.alt = inv.title;
  }

  document.getElementById("invoiceViewerModalBackdrop").classList.remove("hidden");
}

function closeInvoiceViewer() {
  const backdrop = document.getElementById("invoiceViewerModalBackdrop");
  if (backdrop) backdrop.classList.add("hidden");
  activeViewerInvoiceId = null;
}

async function saveViewerInvoiceTitle() {
  if (!activeViewerInvoiceId) return;
  const inv = allInvoices.find((i) => i.id === activeViewerInvoiceId);
  if (!inv) return;
  const input = document.getElementById("viewerInvoiceTitleInput");
  const typed = input ? input.value.trim() : "";
  const updated = {
    ...inv,
    title: typed || generateDefaultInvoiceTitle(inv.serialNumber, inv.createdAt),
    isAutoTitle: !typed,
    updatedAt: Date.now()
  };
  if (input && !typed) input.value = updated.title;

  try {
    if (typeof idbPutInvoice === "function") await idbPutInvoice(updated);
    const idx = allInvoices.findIndex((i) => i.id === updated.id);
    if (idx >= 0) allInvoices[idx] = updated;
    renderInvoicesGallery();
    showToast("تم حفظ اسم الفاتورة");
  } catch (err) {
    console.error("saveViewerInvoiceTitle error:", err);
    showToast("تعذر تحديث اسم الفاتورة");
  }
}

async function recropActiveViewerInvoice() {
  if (!activeViewerInvoiceId) return;
  const inv = allInvoices.find((i) => i.id === activeViewerInvoiceId);
  if (!inv || !inv.hdDataUrl) return;
  const targetId = inv.id;
  const srcUrl = inv.hdDataUrl;
  closeInvoiceViewer();
  await startInvoiceCropStudioFromDataUrl(srcUrl, targetId);
}

function buildInvoiceExportFileName(inv) {
  const cleanTitle = (inv.title || `فاتورة_${inv.serialNumber}`)
    .replace(/[\\/:*?"<>|\s]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 42);
  return `${cleanTitle || "invoice"}_HD_${inv.serialNumber}.jpg`;
}

async function exportInvoiceHdImageNativeOrDownload(inv, silentFallback = false) {
  if (!inv || !inv.hdDataUrl) return "";
  const fileName = buildInvoiceExportFileName(inv);

  if (window.AndroidBridge && typeof window.AndroidBridge.saveInvoiceImage === "function") {
    const callbackId = `inv_save_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const resultPromise = waitNativeImageResult(callbackId, 60000);
    const started = typeof uploadLargeBridgePayload === "function" && inv.hdDataUrl.length > 200000 &&
      typeof window.AndroidBridge.finishSaveInvoiceImageTransfer === "function"
      ? (() => {
          const tid = uploadLargeBridgePayload(inv.hdDataUrl);
          return tid ? window.AndroidBridge.finishSaveInvoiceImageTransfer(tid, fileName, callbackId) : false;
        })()
      : window.AndroidBridge.saveInvoiceImage(inv.hdDataUrl, fileName, callbackId);
    if (started) {
      const res = await resultPromise;
      return res.message || (res.success ? "تم حفظ الفاتورة HD" : "تعذر حفظ الفاتورة");
    }
    nativeImageCallbacks.delete(callbackId);
  }

  if (silentFallback) return "";

  try {
    const a = document.createElement("a");
    a.href = inv.hdDataUrl;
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
  if (!inv || !inv.hdDataUrl) return;
  const fileName = buildInvoiceExportFileName(inv);

  if (window.AndroidBridge && typeof window.AndroidBridge.shareInvoiceImage === "function") {
    const callbackId = `inv_share_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const resultPromise = waitNativeImageResult(callbackId, 30000);
    const started = typeof uploadLargeBridgePayload === "function" && inv.hdDataUrl.length > 200000 &&
      typeof window.AndroidBridge.finishShareInvoiceImageTransfer === "function"
      ? (() => {
          const tid = uploadLargeBridgePayload(inv.hdDataUrl);
          return tid ? window.AndroidBridge.finishShareInvoiceImageTransfer(tid, inv.title, fileName, callbackId) : false;
        })()
      : window.AndroidBridge.shareInvoiceImage(inv.hdDataUrl, inv.title, fileName, callbackId);
    if (started) {
      const res = await resultPromise;
      if (!res.success && res.message) showToast(res.message);
      return;
    }
    nativeImageCallbacks.delete(callbackId);
  }

  try {
    const blob = dataUrlToBlob(inv.hdDataUrl);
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
  openConfirmModal({
    title: "حذف صورة الفاتورة",
    message: `هل تريد حذف «${inv.title}» نهائياً؟ لا يمكن التراجع بعد الحذف.`,
    approveText: "حذف الفاتورة",
    isDanger: true,
    onConfirm: async () => {
      try {
        if (typeof idbDeleteInvoice === "function") await idbDeleteInvoice(inv.id);
        allInvoices = allInvoices.filter((i) => i.id !== inv.id);
        if (typeof syncWarmBootCounts === "function") syncWarmBootCounts();
        if (activeViewerInvoiceId === inv.id) closeInvoiceViewer();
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
    generateDefaultInvoiceTitle,
    normalizeInvoiceRecord
  };
}
