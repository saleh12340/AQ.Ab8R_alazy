package com.example

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.webkit.WebView
import androidx.test.core.app.ApplicationProvider
import androidx.webkit.WebViewAssetLoader
import java.io.File
import java.util.concurrent.Executors
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ExampleRobolectricTest {

  @Test
  fun `read string from context`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val appName = context.getString(R.string.app_name)
    assertEquals("نواقص بقالة العزي", appName)
    assertTrue(context.getString(R.string.exit_confirm_title).isNotBlank())
    assertTrue(context.getString(R.string.exit_confirm_message).isNotBlank())
  }

  @Test
  fun `wrapper package id and monotonic version are preserved`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    assertEquals("com.aistudio.smartnotes80mm.qrxmzk", context.packageName)
    assertTrue(
      "Expected monotonic versionCode >= 1116, got ${BuildConfig.VERSION_CODE}",
      BuildConfig.VERSION_CODE >= 1116,
    )
    assertTrue(
      "Expected valid versionName (e.g. 1.0.23 or CI 1.0.<code), got ${BuildConfig.VERSION_NAME}",
      Regex("""^\d+\.\d+\.\d+.*$""").matches(BuildConfig.VERSION_NAME),
    )
  }

  @Test
  fun `index html enforces centered contained cells, dual 58mm and 80mm print, HD image, and written-note inline search`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val html = context.assets.open("index.html").bufferedReader().use { it.readText() }
    assertTrue(html.contains(".name-cell-area"))
    assertTrue(html.contains("text-align: center;"))
    assertTrue(html.contains("vertical-align: middle;"))
    assertTrue(html.contains("overflow-wrap: anywhere;"))
    assertTrue(html.contains("size: 58mm auto;"))
    assertTrue(html.contains("print-paper-80mm"))
    assertTrue(html.contains("id=\"printOnlyReceipt\""))
    assertTrue(html.contains("id=\"printSizeModalBackdrop\""))
    assertTrue(html.contains("id=\"imgPaperBtn_58\""))
    assertTrue(html.contains("id=\"imgPaperBtn_80\""))
    assertTrue(html.contains("printThermalReceipt"))
    assertTrue(html.contains("pt-top-row"))
    assertTrue(html.contains("id=\"inlineSmartSearchCard\""))
    assertTrue(html.contains("id=\"smartSearchInlinePanel\""))
    assertTrue(html.contains("id=\"smartSearchInput\""))
    assertTrue(html.contains("id=\"smartTab_current\""))
    assertTrue(html.contains("collectActiveNoteMatches"))
    assertTrue(html.contains("jumpToActiveNoteMatch"))
    assertFalse(html.contains("id=\"smartTab_items\""))
    assertFalse(html.contains("الأصناف المحفوظة المطابقة"))
    assertFalse(html.contains("id=\"smartSearchModalBackdrop\""))
    assertFalse(html.contains("id=\"headerSmartSearchBtn\""))
    assertFalse(html.contains("onclick=\"focusTitleRename()\""))
    assertTrue(html.contains("id=\"suggestionsSearchInput\""))
    assertTrue(html.contains("scoreNoteSmartSearch"))
    assertTrue(html.contains("highlightSmartMatches"))
    assertTrue(html.contains("smart-hit"))
  }

  @Test
  fun `native 58mm and 80mm thermal adapter sizes receipt tightly to data without empty footer`() {
    val emptyPayload =
      ThermalReceiptPayload.fromJson(
        """{"storeName":"بقالة العزي","title":"فارغة","serialNumber":1,"dateText":"2026/12/06","rightRows":[],"leftRows":[],"bodyText":"","itemCount":0,"totalQty":0}"""
      )
    assertNotNull(emptyPayload)
    val empty58 = ThermalPrintDocumentAdapter("empty58", emptyPayload!!, 58)
    assertEquals(58, empty58.paperWidthMm)
    assertEquals(164, empty58.pageWidthPt)
    assertTrue("Empty 58mm receipt should stay compact (${empty58.measuredHeightMm}mm)", empty58.measuredHeightMm <= 30)

    val empty80 = ThermalPrintDocumentAdapter("empty80", emptyPayload, 80)
    assertEquals(80, empty80.paperWidthMm)
    assertEquals(227, empty80.pageWidthPt)
    assertTrue("Empty 80mm receipt should stay compact (${empty80.measuredHeightMm}mm)", empty80.measuredHeightMm <= 32)

    val shortPayload =
      ThermalReceiptPayload.fromJson(
        """{"storeName":"بقالة العزي","title":"نواقص الصباح","serialNumber":2,"dateText":"2026/12/06","rightRows":[{"qty":"2","name":"سكر"},{"qty":"1","name":"شاي"}],"leftRows":[],"bodyText":"","itemCount":2,"totalQty":3}"""
      )
    assertNotNull(shortPayload)
    val short58 = ThermalPrintDocumentAdapter("short58", shortPayload!!, 58)
    assertTrue("Short 58mm receipt must stop tightly after data (${short58.measuredHeightMm}mm)", short58.measuredHeightMm in 22..50)

    val short80 = ThermalPrintDocumentAdapter("short80", shortPayload, 80)
    assertTrue("Short 80mm receipt must stop tightly after data (${short80.measuredHeightMm}mm)", short80.measuredHeightMm in 22..56)
  }

  @Test
  fun `native clipboard bridge copies and reads Arabic text`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val webView = WebView(context)
    val executor = Executors.newSingleThreadExecutor()
    try {
      val bridge =
        AndroidAppBridge(
          context = context,
          webView = webView,
          ioExecutor = executor,
          onRequestLegacyCreateImage = { _, _, _ -> },
          onRequestCreateBackup = { _, _, _ -> },
          onRequestPickBackup = { _ -> },
        )
      val sampleText = "2 × سكر\n3 × حليب الموز"
      assertTrue(bridge.copyToClipboard(sampleText))
      assertEquals(sampleText, bridge.readFromClipboard())
    } finally {
      webView.destroy()
      executor.shutdown()
    }
  }

  @Test
  fun `wrapped offline web assets, WebViewAssetLoader, and file provider are configured`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val assets = context.assets.list("")?.toSet().orEmpty()
    assertTrue("index.html missing", assets.contains("index.html"))
    assertTrue("sw.js missing", assets.contains("sw.js"))
    assertTrue("manifest.webmanifest missing", assets.contains("manifest.webmanifest"))

    val assetLoader =
      WebViewAssetLoader.Builder()
        .setDomain("appassets.androidplatform.net")
        .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(context))
        .build()

    val htmlResponse =
      assetLoader.shouldInterceptRequest(Uri.parse("https://appassets.androidplatform.net/index.html"))
    assertNotNull("WebViewAssetLoader must serve index.html", htmlResponse)
    assertNotNull("WebViewAssetLoader response data missing", htmlResponse?.data)

    val swResponse =
      assetLoader.shouldInterceptRequest(Uri.parse("https://appassets.androidplatform.net/sw.js"))
    assertNotNull("WebViewAssetLoader must serve sw.js", swResponse)

    assertTrue("invoices.js missing", assets.contains("invoices.js"))
    val invoicesJsResponse =
      assetLoader.shouldInterceptRequest(Uri.parse("https://appassets.androidplatform.net/invoices.js"))
    assertNotNull("WebViewAssetLoader must serve invoices.js", invoicesJsResponse)

    val appInfo = context.applicationInfo
    assertFalse(
      "Cleartext HTTP traffic must be disabled",
      (appInfo.flags and ApplicationInfo.FLAG_USES_CLEARTEXT_TRAFFIC) != 0,
    )

    val pkgInfo =
      context.packageManager.getPackageInfo(
        context.packageName,
        PackageManager.GET_PERMISSIONS,
      )
    val permissions = pkgInfo.requestedPermissions?.toSet().orEmpty()
    assertTrue("CAMERA permission must be declared", permissions.contains(android.Manifest.permission.CAMERA))
    assertFalse("Do not request READ_EXTERNAL_STORAGE", permissions.contains("android.permission.READ_EXTERNAL_STORAGE"))
    assertFalse("Do not request READ_MEDIA_IMAGES", permissions.contains("android.permission.READ_MEDIA_IMAGES"))

    val providerInfo =
      context.packageManager.resolveContentProvider(
        "${context.packageName}.fileprovider",
        PackageManager.MATCH_DEFAULT_ONLY,
      )
    assertNotNull("FileProvider must be registered for ${context.packageName}", providerInfo)
  }

  @Test
  fun `invoices gallery screen, crop studio controls, startup optimizations, and backup v2 exist in assets`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val html = context.assets.open("index.html").bufferedReader().use { it.readText() }
    val invoicesJs = context.assets.open("invoices.js").bufferedReader().use { it.readText() }

    assertTrue(html.contains("id=\"invoicesView\""))
    assertTrue(html.contains("id=\"navInvoicesBtn\""))
    assertTrue(html.contains("id=\"invoiceCropModalBackdrop\""))
    assertTrue(html.contains("id=\"invoiceViewerModalBackdrop\""))
    assertTrue(html.contains("id=\"cropUndoBtn\""))
    assertTrue(html.contains("id=\"cropRedoBtn\""))
    assertTrue(html.contains("id=\"cropHdToggleBtn\""))
    assertTrue(html.contains("STORE_INVOICES = \"invoices\""))
    assertTrue(html.contains("DB_VERSION = 2"))
    assertTrue(html.contains("./invoices.js"))
    assertTrue(html.contains("Download/مجلد النواقص"))
    assertTrue(html.contains("WARM_BOOT_SNAPSHOT_KEY"))
    assertTrue(html.contains("ensureDatabaseReady"))
    assertTrue(html.contains("getSmartGroupsCached"))
    assertTrue(html.contains("getDynamicSuggestionEntries"))
    assertTrue(html.contains("id=\"suggestionsFilterBar\""))
    assertTrue(html.contains("id=\"suggestionsQtyBar\""))
    assertTrue(html.contains("id=\"multiAddToggleBtn\""))
    assertTrue(html.contains("showQuickPicksInlineBar"))
    assertTrue(html.contains("batchResizeTextareas"))
    assertTrue(html.contains("notifyNativeAppReady"))

    assertTrue(invoicesJs.contains("detectReceiptAutoCropCorners"))
    assertTrue(invoicesJs.contains("sortInvoicesNewestFirst"))
    assertTrue(invoicesJs.contains("generateDefaultInvoiceTitle"))
    assertTrue(invoicesJs.contains("commitCroppedInvoiceHd"))
    assertTrue(invoicesJs.contains("ensureInvoicesLoaded"))
    assertTrue(invoicesJs.contains("buildCropPreviewCanvas"))
    assertTrue(invoicesJs.contains("scheduleCropCanvasRender"))
    assertTrue(invoicesJs.contains("cropUndo"))
    assertTrue(invoicesJs.contains("cropRedo"))
    assertFalse("Avoid ctx.roundRect for Android WebView < 99 compatibility", invoicesJs.contains("roundRect("))
    assertTrue(html.contains("uploadLargeBridgePayload"))
    assertTrue(html.contains("unpackChunkedBridgeMessage"))
  }

  @Test
  fun `bridge rejects non-MediaStore URIs and supports large chunked transfer lifecycle`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val webView = WebView(context)
    val executor = Executors.newSingleThreadExecutor()
    try {
      var readyNotified = false
      val bridge =
        AndroidAppBridge(
          context = context,
          webView = webView,
          ioExecutor = executor,
          onRequestLegacyCreateImage = { _, _, _ -> },
          onRequestCreateBackup = { _, _, _ -> },
          onRequestPickBackup = { _ -> },
          onAppReady = { readyNotified = true },
        )

      bridge.notifyAppReady()
      assertTrue(readyNotified)

      assertFalse(bridge.beginLargeTransfer(""))
      assertFalse(bridge.appendLargeTransferChunk("missing", "abc"))
      assertTrue(bridge.beginLargeTransfer("tx_1"))
      assertTrue(bridge.appendLargeTransferChunk("tx_1", "hello "))
      assertTrue(bridge.appendLargeTransferChunk("tx_1", "world"))
      assertTrue(bridge.abortLargeTransfer("tx_1"))
      assertFalse(bridge.abortLargeTransfer("tx_1"))
      assertFalse(bridge.appendLargeTransferChunk("tx_1", "after_abort"))
      assertEquals("", bridge.readBridgeResultChunk("unknown", 0, 10))
      assertFalse(bridge.releaseBridgeResult("unknown"))

      assertFalse(bridge.readBackupContentUri("file:///etc/passwd", "cb_1"))
      assertFalse(bridge.readBackupContentUri("content://com.untrusted.provider/item/1", "cb_2"))
      assertFalse(bridge.readBackupContentUri("", "cb_3"))
    } finally {
      webView.destroy()
      executor.shutdown()
    }
  }

  @Test
  fun `two-tab navigation, note photo attachments, gallery sorting, and HD viewer controls are wired`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val html = context.assets.open("index.html").bufferedReader().use { it.readText() }
    val invoicesJs = context.assets.open("invoices.js").bufferedReader().use { it.readText() }

    // 2 primary bottom tabs (Notes + Invoices), duplicate header/editor buttons removed
    assertTrue(html.contains("id=\"navHistoryBtn\""))
    assertTrue(html.contains("id=\"navInvoicesBtn\""))
    assertTrue(html.contains("id=\"notesCountNavBadge\""))
    assertTrue(html.contains("id=\"invoicesCountNavBadge\""))
    assertFalse(html.contains("id=\"headerHistoryBtn\""))
    assertFalse(html.contains("id=\"navEditorBtn\""))

    // Notes screen, back flow, sorting, and multi-photo attachments
    assertTrue(html.contains("id=\"editorBackToNotesBtn\""))
    assertTrue(html.contains("id=\"notesSortBar\""))
    assertTrue(html.contains("id=\"notePhotosSection\""))
    assertTrue(html.contains("id=\"notePhotosThumbGrid\""))
    assertTrue(html.contains("id=\"linkExistingInvoicesModalBackdrop\""))
    assertTrue(html.contains("sanitizePhotoIds"))
    assertTrue(html.contains("viewScrollPositions"))
    assertTrue(html.contains("switchToPrimarySection"))
    assertTrue(html.contains("window.handleAndroidBack"))

    // Invoice gallery sorting, batch import progress, and HD viewer zoom + prev/next
    assertTrue(html.contains("id=\"invSortBar\""))
    assertTrue(html.contains("id=\"galleryBatchImportProgress\""))
    assertTrue(html.contains("id=\"invoiceMultiFallbackFileInput\""))
    assertTrue(html.contains("id=\"viewerPrevBtn\""))
    assertTrue(html.contains("id=\"viewerNextBtn\""))
    assertTrue(html.contains("id=\"viewerZoomInBtn\""))
    assertTrue(html.contains("id=\"viewerZoomOutBtn\""))
    assertTrue(html.contains("id=\"viewerZoomResetBtn\""))
    assertTrue(html.contains("id=\"viewerDetachFromNoteBtn\""))

    assertTrue(invoicesJs.contains("computeDataUrlFingerprint"))
    assertTrue(invoicesJs.contains("sortInvoicesByMode"))
    assertTrue(invoicesJs.contains("isInvoiceAlreadyInNote"))
    assertTrue(invoicesJs.contains("window.onAndroidMultiPhotoBatch"))
    assertTrue(invoicesJs.contains("addMultiplePhotosToActiveNote"))
    assertTrue(invoicesJs.contains("detachPhotoFromNote"))
    assertTrue(invoicesJs.contains("renderNotePhotosSection"))
  }

  @Test
  fun `bridge multi-photo picker validates callbackId and invokes launcher`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val webView = WebView(context)
    val executor = Executors.newSingleThreadExecutor()
    try {
      var capturedCallbackId = ""
      val bridge =
        AndroidAppBridge(
          context = context,
          webView = webView,
          ioExecutor = executor,
          onRequestLegacyCreateImage = { _, _, _ -> },
          onRequestCreateBackup = { _, _, _ -> },
          onRequestPickBackup = { _ -> },
          onRequestPickMultipleInvoicePhotos = { cbId -> capturedCallbackId = cbId },
        )

      assertFalse(bridge.pickMultipleInvoicePhotos(""))
      assertFalse(bridge.pickMultipleInvoicePhotos("   "))
      assertFalse(bridge.pickMultipleInvoicePhotos(null))
      assertTrue(bridge.pickMultipleInvoicePhotos("batch_cb_42"))
      assertEquals("batch_cb_42", capturedCallbackId)
    } finally {
      webView.destroy()
      executor.shutdown()
    }
  }

  @Test
  fun `settings, dark mode, checklist, row tools, note pin-done, categories, invoice metadata, and crop 3 modes exist`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val html = context.assets.open("index.html").bufferedReader().use { it.readText() }
    val invoicesJs = context.assets.open("invoices.js").bufferedReader().use { it.readText() }

    assertTrue(html.contains("id=\"headerSettingsBtn\""))
    assertTrue(html.contains("id=\"settingsModalBackdrop\""))
    assertTrue(html.contains("body.theme-dark"))
    assertTrue(html.contains("body.font-large"))
    assertTrue(html.contains("id=\"settingsStoreNameInput\""))
    assertTrue(html.contains("id=\"settingsFooterNoteInput\""))
    assertTrue(html.contains("id=\"checklistModeBtn\""))
    assertTrue(html.contains("id=\"checklistProgressPill\""))
    assertTrue(html.contains("id=\"editorPinNoteBtn\""))
    assertTrue(html.contains("id=\"editorDoneNoteBtn\""))
    assertTrue(html.contains("id=\"rowQuickToolsBar\""))
    assertTrue(html.contains("id=\"rowInlineSmartHint\""))
    assertTrue(html.contains("id=\"notePhotosCollapseBtn\""))
    assertTrue(html.contains("id=\"noteShareBundleBtn\""))
    assertTrue(html.contains("id=\"historyMultiSelectBtn\""))
    assertTrue(html.contains("id=\"historyMultiSelectBar\""))
    assertTrue(html.contains("id=\"notesSortBtn_pinned\""))
    assertTrue(html.contains("id=\"notesSortBtn_done\""))
    assertTrue(html.contains("id=\"notesSortBtn_today\""))
    assertTrue(html.contains("classifyGroceryItemCategory"))
    assertTrue(html.contains("id=\"suggFilter_cat_dairy\""))
    assertTrue(html.contains("id=\"backupIncludeImagesChk\""))
    assertTrue(html.contains("id=\"cropModeBtn_original\""))
    assertTrue(html.contains("id=\"cropModeBtn_hd\""))
    assertTrue(html.contains("id=\"cropModeBtn_bw\""))
    assertTrue(html.contains("id=\"cropInvoiceSupplierInput\""))
    assertTrue(html.contains("id=\"viewerInvoiceSupplierInput\""))
    assertTrue(html.contains("id=\"viewerImmersiveBtn\""))
    assertTrue(html.contains("id=\"invoicesSummaryStats\""))
    assertTrue(html.contains("id=\"invSortBtn_credit\""))

    assertTrue(invoicesJs.contains("setCropEnhanceMode"))
    assertTrue(invoicesJs.contains("toggleViewerImmersiveMode"))
    assertTrue(invoicesJs.contains("renderInvoicesSummaryStats"))
    assertTrue(invoicesJs.contains("normalizeInvoiceAmountStr"))
  }

  @Test
  fun `bridge handles dark theme callback and shareNoteBundle validation`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val webView = WebView(context)
    val executor = Executors.newSingleThreadExecutor()
    try {
      var darkState: Boolean? = null
      val bridge =
        AndroidAppBridge(
          context = context,
          webView = webView,
          ioExecutor = executor,
          onRequestLegacyCreateImage = { _, _, _ -> },
          onRequestCreateBackup = { _, _, _ -> },
          onRequestPickBackup = { _ -> },
          onDarkThemeChanged = { isDark -> darkState = isDark },
        )

      bridge.setDarkThemeAppearance(true)
      assertEquals(true, darkState)
      bridge.setDarkThemeAppearance(false)
      assertEquals(false, darkState)

      assertFalse(bridge.shareNoteBundle("", "cb_bundle_1"))
      assertFalse(bridge.shareNoteBundle("not-json", "cb_bundle_2"))
      assertFalse(bridge.shareNoteBundle("""{"title":"اختبار","text":"","images":[]}""", "cb_bundle_3"))
      assertFalse(bridge.finishShareNoteBundleTransfer("missing_tid", "cb_bundle_4"))
    } finally {
      webView.destroy()
      executor.shutdown()
    }
  }

  @Test
  fun `internal invoice file storage offloads images, serves via asset loader, and cleans up on delete`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val webView = WebView(context)
    val executor = Executors.newSingleThreadExecutor()
    try {
      val bridge =
        AndroidAppBridge(
          context = context,
          webView = webView,
          ioExecutor = executor,
          onRequestLegacyCreateImage = { _, _, _ -> },
          onRequestCreateBackup = { _, _, _ -> },
          onRequestPickBackup = { _ -> },
        )

      val sampleHdBytes = byteArrayOf(-1, -40, -1, -32, 0x00, 0x10, 0x4A, 0x46)
      val sampleHdDataUrl = "data:image/jpeg;base64," + android.util.Base64.encodeToString(sampleHdBytes, android.util.Base64.NO_WRAP)
      val hdUrl = bridge.saveInternalInvoiceFile("inv_test_1", sampleHdDataUrl, "hd")
      val thumbUrl = bridge.saveInternalInvoiceFile("inv_test_1", sampleHdDataUrl, "thumb")

      assertTrue("HD URL should use local-invoices prefix: $hdUrl", hdUrl.startsWith("https://appassets.androidplatform.net/local-invoices/"))
      assertTrue("Thumb URL should use local-invoices prefix: $thumbUrl", thumbUrl.startsWith("https://appassets.androidplatform.net/local-invoices/"))

      val localInvoicesDir = File(context.filesDir, "invoices").apply { mkdirs() }
      val loader =
        WebViewAssetLoader.Builder()
          .setDomain("appassets.androidplatform.net")
          .addPathHandler("/local-invoices/", WebViewAssetLoader.InternalStoragePathHandler(context, localInvoicesDir))
          .build()

      val response = loader.shouldInterceptRequest(Uri.parse(hdUrl))
      assertNotNull("WebViewAssetLoader must serve offloaded invoice image", response)
      assertNotNull(response?.data)

      val emptyInvalid = bridge.saveInternalInvoiceFile("inv_test_2", "!!!", "hd")
      assertEquals("", emptyInvalid)
      assertEquals("", bridge.saveInternalInvoiceFile("", sampleHdDataUrl, "hd"))

      assertTrue(bridge.deleteInternalInvoiceFiles("inv_test_1"))
      assertFalse(bridge.deleteInternalInvoiceFiles("inv_test_1"))
    } finally {
      webView.destroy()
      executor.shutdown()
    }
  }

  @Test
  fun `backup ZIP packs invoices cleanly and rehydrates backup JSON without losing image data`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val webView = WebView(context)
    val executor = Executors.newSingleThreadExecutor()
    try {
      val bridge =
        AndroidAppBridge(
          context = context,
          webView = webView,
          ioExecutor = executor,
          onRequestLegacyCreateImage = { _, _, _ -> },
          onRequestCreateBackup = { _, _, _ -> },
          onRequestPickBackup = { _ -> },
        )

      val fakeJpeg = byteArrayOf(0x11, 0x22, 0x33, 0x44, 0x55)
      val b64 = android.util.Base64.encodeToString(fakeJpeg, android.util.Base64.NO_WRAP)
      val hdUrl = bridge.saveInternalInvoiceFile("inv_zip_1", "data:image/jpeg;base64,$b64", "hd")
      val thumbUrl = bridge.saveInternalInvoiceFile("inv_zip_1", "data:image/jpeg;base64,$b64", "thumb")
      assertTrue(hdUrl.isNotEmpty())
      assertTrue(thumbUrl.isNotEmpty())

      val rawBackupJson =
        JSONObject()
          .put("app", "SmartNotes80mm")
          .put("version", 2)
          .put(
            "notes",
            org.json.JSONArray().put(JSONObject().put("id", "note_1").put("serialNumber", 1).put("title", "تجربة")),
          )
          .put(
            "invoices",
            org.json.JSONArray().put(
              JSONObject()
                .put("id", "inv_zip_1")
                .put("serialNumber", 1)
                .put("title", "فاتورة 1")
                .put("hdFileUrl", hdUrl)
                .put("thumbFileUrl", thumbUrl)
            ),
          )
          .toString()

      val zipBytes =
        buildBackupZipBytesFromResolver(rawBackupJson) { src ->
          val rawName = src.orEmpty().removePrefix("https://appassets.androidplatform.net/local-invoices/")
          val fileName = rawName.substringBefore('?').substringBefore('#')
          val f = File(File(context.filesDir, "invoices"), fileName)
          if (f.exists()) Triple(f.readBytes(), "image/jpeg", "jpg") else null
        }
      assertNotNull("ZIP bytes should not be null", zipBytes)
      assertTrue("ZIP bytes should not be empty", zipBytes!!.isNotEmpty())

      val restoredJsonStr = extractBackupJsonFromBytes(zipBytes)
      assertNotNull("ZIP extractor must recover backup JSON", restoredJsonStr)
      val restoredObj = JSONObject(restoredJsonStr!!)
      assertEquals(1, restoredObj.getJSONArray("notes").length())
      val restoredInv = restoredObj.getJSONArray("invoices").getJSONObject(0)
      assertTrue(
        "Rehydrated hdDataUrl should contain base64 JPEG",
        restoredInv.optString("hdDataUrl").startsWith("data:image/jpeg;base64,"),
      )
      assertTrue(
        "Rehydrated thumbDataUrl should contain base64 JPEG",
        restoredInv.optString("thumbDataUrl").startsWith("data:image/jpeg;base64,"),
      )

      // Plain UTF-8 JSON passthrough works too
      assertEquals(rawBackupJson, extractBackupJsonFromBytes(rawBackupJson.toByteArray()))
      bridge.deleteInternalInvoiceFiles("inv_zip_1")
    } finally {
      webView.destroy()
      executor.shutdown()
    }
  }

  @Test
  fun `saveInternalInvoiceFile handles swapped args and cache busting query string`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val webView = WebView(context)
    val executor = Executors.newSingleThreadExecutor()
    try {
      val bridge = AndroidAppBridge(
        context = context,
        webView = webView,
        ioExecutor = executor,
        onRequestLegacyCreateImage = { _, _, _ -> },
        onRequestCreateBackup = { _, _, _ -> },
        onRequestPickBackup = { _ -> },
      )
      val sampleDataUrl = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA="
      val resUrl = bridge.saveInternalInvoiceFile("inv_test_swap", "hd", sampleDataUrl)
      assertTrue("Should save and return local-invoices prefix with query", resUrl.startsWith("https://appassets.androidplatform.net/local-invoices/inv_test_swap_hd.jpg?v="))

      val resolved = bridge.resolveImageSourceToBytes(resUrl)
      assertNotNull("Should resolve image bytes even with ?v= query string", resolved)
      assertEquals("image/jpeg", resolved?.second)
      assertTrue("Resolved bytes should not be empty", resolved!!.first.isNotEmpty())

      bridge.deleteInternalInvoiceFiles("inv_test_swap")
    } finally {
      webView.destroy()
      executor.shutdown()
    }
  }

  @Test
  fun `v1_0_23 usability upgrades exist in index html and invoices js`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val html = context.assets.open("index.html").bufferedReader().use { it.readText() }
    val invoicesJs = context.assets.open("invoices.js").bufferedReader().use { it.readText() }

    assertTrue(html.contains("id=\"toggleSmartSearchBarBtn\""))
    assertTrue(html.contains("id=\"checklistProgressWrap\""))
    assertTrue(html.contains("id=\"checklistProgressText\""))
    assertTrue(html.contains("id=\"frequentBatchBar\""))
    assertTrue(html.contains("id=\"addAllFrequentItemsBtn\""))
    assertTrue(html.contains("id=\"saveBackupZipBtn\""))
    assertTrue(html.contains("id=\"shareBackupZipBtn\""))
    assertTrue(html.contains("id=\"noteRevisionsModalBackdrop\""))
    assertTrue(html.contains("id=\"trashModalBackdrop\""))
    assertTrue(html.contains("id=\"toastActionBtn\""))
    assertTrue(html.contains("id=\"setKeepWhiteBtn_true\""))
    assertTrue(html.contains("id=\"settingsCustomCatKeyword\""))
    assertTrue(html.contains("id=\"cropCompareHoldBtn\""))
    assertTrue(html.contains("receipt-always-white"))
    assertTrue(html.contains("captureNoteRevisionSnapshot"))
    assertTrue(html.contains("restoreDeletedNotesBatch"))
    assertTrue(html.contains("batchAddFrequentItemsToNote"))

    assertTrue(invoicesJs.contains("offloadInvoiceToInternalStorage"))
    assertTrue(invoicesJs.contains("getInvoiceHdSrc"))
    assertTrue(invoicesJs.contains("getInvoiceThumbSrc"))
    assertTrue(invoicesJs.contains("toggleCropCompareMode"))
    assertTrue(invoicesJs.contains("هذا الشهر:"))
    assertFalse("Avoid ctx.roundRect for Android WebView < 99 compatibility", invoicesJs.contains("roundRect("))
  }

  @Test
  fun `suggestions box display edit and delete upgrades exist in index html`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val html = context.assets.open("index.html").bufferedReader().use { it.readText() }

    assertTrue(html.contains("id=\"suggestionsViewModeBtn\""))
    assertTrue(html.contains("id=\"suggestionsSortSelect\""))
    assertTrue(html.contains("id=\"suggestionsVisibleCountBadge\""))
    assertTrue(html.contains("id=\"quickAddSuggestionBtn\""))
    assertTrue(html.contains("id=\"suggestionsManageBar\""))
    assertTrue(html.contains("id=\"suggSelectAllBtn\""))
    assertTrue(html.contains("id=\"suggBatchPinBtn\""))
    assertTrue(html.contains("id=\"suggBatchDeleteBtn\""))
    assertTrue(html.contains("id=\"suggRestoreDefaultsBtn\""))
    assertTrue(html.contains("id=\"suggestionEditModalBackdrop\""))
    assertTrue(html.contains("id=\"suggEditNameInput\""))
    assertTrue(html.contains("id=\"suggEditVariantsList\""))
    assertTrue(html.contains("id=\"suggEditQtyInput\""))
    assertTrue(html.contains("id=\"suggEditCategorySelect\""))
    assertTrue(html.contains("id=\"suggEditPinChk\""))
    assertTrue(html.contains("id=\"suggEditUpdateNoteChk\""))
    assertTrue(html.contains("id=\"suggEditDeleteBtn\""))
    assertTrue(html.contains("id=\"variantEditGroupBtn\""))

    assertTrue(html.contains("toggleSuggestionsViewMode"))
    assertTrue(html.contains("setSuggestionsSortMode"))
    assertTrue(html.contains("openSuggestionEditModal"))
    assertTrue(html.contains("saveSuggestionEditModal"))
    assertTrue(html.contains("deleteSuggestionGroupWithUndo"))
    assertTrue(html.contains("batchDeleteSelectedSuggestions"))
    assertTrue(html.contains("restoreMissingDefaultSuggestions"))
    assertTrue(html.contains("editActiveVariantGroup"))
    assertTrue(html.contains("openSuggestionsManageFromSettings"))
    assertTrue(html.contains("closeSuggestionEditModal"))
    assertTrue(html.contains("suggestions-grid-inner"))
    assertTrue(html.contains("suggestion-card-main"))
  }

  @Test
  fun `long-press item multi-select deletion and supplier accounts single-table 5-column ledger exist and load via WebViewAssetLoader`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val assets = context.assets.list("")?.toSet().orEmpty()
    assertTrue("suppliers.js missing from assets", assets.contains("suppliers.js"))

    val assetLoader =
      WebViewAssetLoader.Builder()
        .setDomain("appassets.androidplatform.net")
        .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(context))
        .build()
    val suppliersJsResponse =
      assetLoader.shouldInterceptRequest(Uri.parse("https://appassets.androidplatform.net/suppliers.js"))
    assertNotNull("WebViewAssetLoader must serve suppliers.js", suppliersJsResponse)
    assertNotNull(suppliersJsResponse?.data)

    val html = context.assets.open("index.html").bufferedReader().use { it.readText() }
    val suppliersJs = context.assets.open("suppliers.js").bufferedReader().use { it.readText() }
    val invoicesJs = context.assets.open("invoices.js").bufferedReader().use { it.readText() }
    val swJs = context.assets.open("sw.js").bufferedReader().use { it.readText() }

    // Long-press multi-select & batch deletion of items + quantities
    assertTrue(html.contains("id=\"editorRowSelectionBar\""))
    assertTrue(html.contains("id=\"editorRowSelectedCountLabel\""))
    assertTrue(html.contains("id=\"editorDeleteSelectedRowsBtn\""))
    assertTrue(html.contains("selectAllEditorRows"))
    assertTrue(html.contains("deleteSelectedEditorRows"))
    assertTrue(html.contains("clearEditorRowSelectionMode"))
    assertTrue(html.contains("toggleEditorRowSelection"))
    assertTrue(html.contains("selectedEditorRowRefs"))
    assertTrue(html.contains("is-row-selected"))

    // Supplier accounts: compact table rows list + single 5-col ledger + inline fixed entry + mini receipt selection + micro thumbs + mini/full gallery
    assertTrue(html.contains("./suppliers.js"))
    assertTrue(swJs.contains("./suppliers.js"))
    assertTrue(html.contains("id=\"suppliersSectionTabs\""))
    assertTrue(html.contains("id=\"suppliersAccountsSection\""))
    assertTrue(html.contains("id=\"suppliersListView\""))
    assertTrue(html.contains("id=\"suppliersListTableBody\""))
    assertTrue(html.contains("id=\"suppliersListSelectionBar\""))
    assertTrue(html.contains("id=\"supplierLedgerView\""))
    assertTrue(html.contains("id=\"supplierLedgerStickyTop\""))
    assertTrue(html.contains("id=\"supplierInlineEntryCard\""))
    assertTrue(html.contains("id=\"supInlineAmountInput\""))
    assertTrue(html.contains("id=\"supInlineDetailsInput\""))
    assertTrue(html.contains("id=\"supInlineSaveBtn\""))
    assertTrue(html.contains("id=\"supplierTxSelectionBar\""))
    assertTrue(html.contains("id=\"supplierLedgerTableBody\""))
    assertFalse("Inline entry form replaces popup modal", html.contains("id=\"supplierTxFormModalBackdrop\""))
    assertTrue(html.contains("id=\"supplierTxGalleryModalBackdrop\""))
    assertTrue(html.contains("id=\"supTxMiniGalleryGrid\""))
    assertTrue(html.contains("<th class=\"col-sup-date\">التاريخ</th>"))
    assertTrue(html.contains("<th class=\"col-sup-amt\">المبلغ</th>"))
    assertTrue(html.contains("<th class=\"col-sup-details\">تفاصيل العملية</th>"))
    assertTrue(html.contains("<th class=\"col-sup-type\">نوع العملية</th>"))
    assertTrue(html.contains("<th class=\"col-sup-bal\">الرصيد</th>"))
    assertTrue(html.contains("sup-tx-micro-img"))
    assertTrue(html.contains("supplierAccounts"))
    assertTrue(html.contains("lastSupplierSerialNumber"))

    assertTrue(suppliersJs.contains("computeSupplierLedgerData"))
    assertTrue(suppliersJs.contains("rowsNewestFirst"))
    assertTrue(suppliersJs.contains("sup-tx-micro-img"))
    assertTrue(suppliersJs.contains("openSupplierTxGalleryModal"))
    assertTrue(suppliersJs.contains("openInvoiceViewer"))
    assertTrue(suppliersJs.contains("saveSupplierInlineEntry"))
    assertTrue(suppliersJs.contains("openSelectedSupplierMiniReceiptPreview"))
    assertTrue(suppliersJs.contains("generateHdSupplierMiniReceiptPng"))
    assertTrue(suppliersJs.contains("generateHdSupplierLedgerPng"))
    assertFalse("Avoid ctx.roundRect in suppliers.js for WebView compatibility", suppliersJs.contains("roundRect("))

    assertTrue(invoicesJs.contains("setPendingExternalInvoiceTarget"))
    assertTrue(invoicesJs.contains("removeDeletedInvoiceFromSuppliers"))
  }

  @Test
  fun `free invoices and unified home hub dashboard exist and load via WebViewAssetLoader`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val assets = context.assets.list("")?.toSet().orEmpty()
    assertTrue("free_invoices.js missing from assets", assets.contains("free_invoices.js"))

    val assetLoader =
      WebViewAssetLoader.Builder()
        .setDomain("appassets.androidplatform.net")
        .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(context))
        .build()
    val freeInvJsResponse =
      assetLoader.shouldInterceptRequest(Uri.parse("https://appassets.androidplatform.net/free_invoices.js"))
    assertNotNull("WebViewAssetLoader must serve free_invoices.js", freeInvJsResponse)
    assertNotNull(freeInvJsResponse?.data)

    val html = context.assets.open("index.html").bufferedReader().use { it.readText() }
    val freeInvJs = context.assets.open("free_invoices.js").bufferedReader().use { it.readText() }
    val swJs = context.assets.open("sw.js").bufferedReader().use { it.readText() }

    // Free Invoice tab, sticky inline form, inferred unit price, backup integration
    assertTrue(html.contains("./free_invoices.js"))
    assertTrue(swJs.contains("./free_invoices.js"))
    assertTrue(html.contains("id=\"supSectionTab_free_invoices\""))
    assertTrue(html.contains("id=\"supTabFreeInvoicesCount\""))
    assertTrue(html.contains("id=\"freeInvoicesSection\""))
    assertTrue(html.contains("id=\"freeInvoiceInlineEntryCard\""))
    assertTrue(html.contains("id=\"fiInlineTotalInput\""))
    assertTrue(html.contains("id=\"fiInlineQtyInput\""))
    assertTrue(html.contains("id=\"fiInlineDetailsInput\""))
    assertTrue(html.contains("id=\"fiInlineUnitPricePreview\""))
    assertTrue(html.contains("id=\"freeInvoiceTableBody\""))
    assertTrue(html.contains("fi-quick-entry-card"))
    assertTrue(html.contains("fi-ledger-table"))
    assertTrue(html.contains("fi-grand-total-banner"))
    assertTrue(html.contains("<th class=\"col-fi-total\">الإجمالي</th>"))
    assertTrue(html.contains("<th class=\"col-fi-qty\">الكمية</th>"))
    assertTrue(html.contains("<th class=\"col-fi-details\">اسم الصنف</th>"))
    assertTrue(html.contains("<th class=\"col-fi-unit\">السعر</th>"))
    assertTrue(html.contains("freeInvoices"))
    assertTrue(html.contains("lastFreeInvoiceSerialNumber"))

    assertTrue(freeInvJs.contains("computeFreeInvoiceUnitPrice"))
    assertTrue(freeInvJs.contains("generateHdFreeInvoicePng"))
    assertFalse("Avoid ctx.roundRect in free_invoices.js for WebView compatibility", freeInvJs.contains("roundRect("))

    // Unified Home Hub dashboard & 3-tab bottom navigation
    assertTrue(html.contains("id=\"homeView\""))
    assertTrue(html.contains("id=\"navHomeBtn\""))
    assertTrue(html.contains("id=\"homeKpiNotes\""))
    assertTrue(html.contains("id=\"homeKpiSuppliers\""))
    assertTrue(html.contains("id=\"homeKpiFreeInv\""))
    assertTrue(html.contains("id=\"homeKpiPhotos\""))
    assertTrue(html.contains("id=\"homeStatSuppliersNet\""))
    assertTrue(html.contains("id=\"homeStatFreeInvTotal\""))
    assertTrue(html.contains("id=\"homeContinueNoteBtn\""))
    assertTrue(html.contains("renderHomeDashboard"))
    assertTrue(html.contains("openHomeTabShortcut"))
    assertTrue(html.contains("openHomeTabShortcut('notes')"))
    assertTrue(html.contains("openHomeTabShortcut('suppliers')"))
    assertTrue(html.contains("openHomeTabShortcut('free_invoices')"))
    assertTrue(html.contains("openHomeTabShortcut('gallery')"))
    assertTrue(html.contains("openHomeTabShortcut('suggestions')"))
    assertTrue(html.contains("openHomeTabShortcut('backup')"))
    assertTrue(html.contains("openHomeTabShortcut('settings')"))
    assertTrue(html.contains("openHomeTabShortcut('trash')"))
  }

  @Test
  fun `v1_0_27 four-region screen stability, full-width add buttons, locks, and delegated listeners are wired`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    assertEquals("com.aistudio.smartnotes80mm.qrxmzk", context.packageName)
    assertTrue(
      "Expected versionCode >= 1117, got ${BuildConfig.VERSION_CODE}",
      BuildConfig.VERSION_CODE >= 1117,
    )

    val html = context.assets.open("index.html").bufferedReader().use { it.readText() }
    val freeInvJs = context.assets.open("free_invoices.js").bufferedReader().use { it.readText() }
    val suppliersJs = context.assets.open("suppliers.js").bufferedReader().use { it.readText() }
    val invoicesJs = context.assets.open("invoices.js").bufferedReader().use { it.readText() }
    val swJs = context.assets.open("sw.js").bufferedReader().use { it.readText() }

    assertTrue(
      "Expected sw.js CACHE_VERSION >= 1.0.27",
      Regex("smart-notes-80mm-v1\\.0\\.(2[7-9]|[3-9]\\d)").containsMatchIn(swJs),
    )

    // 4-region independent scroll shell & visual viewport stability
    assertTrue(html.contains("app-view-shell"))
    assertTrue(html.contains("view-top-pane"))
    assertTrue(html.contains("view-scroll-pane"))
    assertTrue(html.contains("id=\"homeMainScrollPane\""))
    assertTrue(html.contains("id=\"editorMainScrollPane\""))
    assertTrue(html.contains("id=\"historyMainScrollPane\""))
    assertTrue(html.contains("id=\"suppliersListScrollPane\""))
    assertTrue(html.contains("id=\"supplierLedgerScrollPane\""))
    assertTrue(html.contains("id=\"freeInvoicesListScrollPane\""))
    assertTrue(html.contains("id=\"freeInvoiceScrollPane\""))
    assertTrue(html.contains("id=\"invoicesGalleryScrollPane\""))
    assertTrue(html.contains("syncAppViewportStability"))
    assertTrue(html.contains("getViewScrollContainer"))
    assertTrue(html.contains("--card:"))
    assertTrue(html.contains("--surface-soft:"))
    assertTrue(html.contains("--text-main:"))
    assertFalse("Bottom nav must stay visible during keyboard editing", html.contains("body.keyboard-editing .bottom-nav"))

    // Prominent full-width add buttons, feedback chips, and inline edit delete actions
    assertTrue(html.contains("id=\"fiInlineSaveBtn\""))
    assertTrue(html.contains("fi-quick-submit-btn"))
    assertTrue(html.contains("id=\"fiInlineFeedbackChip\""))
    assertTrue(html.contains("id=\"supInlineSaveBtn\""))
    assertTrue(html.contains("sup-inline-submit-btn"))
    assertTrue(html.contains("id=\"supInlineFeedbackChip\""))
    assertTrue(html.contains("deleteActiveEditingFreeInvoiceItem"))
    assertTrue(html.contains("deleteActiveEditingSupplierTx"))

    // Double-submit locks, delegated listeners, scroll preservation, WebView compatibility
    assertTrue(freeInvJs.contains("freeInvoiceInlineSubmitLock"))
    assertTrue(freeInvJs.contains("initFreeInvoiceEditorTableDelegation"))
    assertTrue(freeInvJs.contains("initFreeInvoicesListTableDelegation"))
    assertTrue(freeInvJs.contains("syncFreeInvoiceRowStates"))
    assertTrue(freeInvJs.contains("deleteActiveEditingFreeInvoiceItem"))
    assertFalse("free_invoices.js should not call window.scrollTo", freeInvJs.contains("window.scrollTo"))
    assertFalse(freeInvJs.contains("roundRect("))

    assertTrue(suppliersJs.contains("supplierInlineSubmitLock"))
    assertTrue(suppliersJs.contains("initSupplierLedgerTableDelegation"))
    assertTrue(suppliersJs.contains("initSuppliersListTableDelegation"))
    assertTrue(suppliersJs.contains("syncSupplierLedgerRowStates"))
    assertTrue(suppliersJs.contains("deleteActiveEditingSupplierTx"))
    assertFalse("suppliers.js should not call window.scrollTo", suppliersJs.contains("window.scrollTo"))
    assertFalse(suppliersJs.contains("roundRect("))

    assertTrue(invoicesJs.contains("getViewScrollContainer"))
    assertFalse(invoicesJs.contains("roundRect("))
  }

  @Test
  fun `v1_0_28 home balance fix, suggestions caching, keyboard-safe bar, and dirty-guarded renders are wired`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    assertEquals("com.aistudio.smartnotes80mm.qrxmzk", context.packageName)
    assertTrue(
      "Expected versionCode >= 1118, got ${BuildConfig.VERSION_CODE}",
      BuildConfig.VERSION_CODE >= 1118,
    )

    val html = context.assets.open("index.html").bufferedReader().use { it.readText() }
    val freeInvJs = context.assets.open("free_invoices.js").bufferedReader().use { it.readText() }
    val suppliersJs = context.assets.open("suppliers.js").bufferedReader().use { it.readText() }
    val swJs = context.assets.open("sw.js").bufferedReader().use { it.readText() }

    assertTrue(
      "Expected sw.js CACHE_VERSION >= 1.0.28",
      Regex("smart-notes-80mm-v1\\.0\\.(2[89]|[3-9]\\d)").containsMatchIn(swJs),
    )

    // Home Dashboard supplier balance bug fixed (currentBalance + formatSupplierMoney)
    assertTrue(html.contains("ledger.currentBalance"))
    assertTrue(html.contains("formatSupplierMoney(Math.abs(supNet))"))
    assertFalse("Old undefined computeSupplierLedgerData(s).balance must be gone", html.contains("computeSupplierLedgerData(s).balance"))
    assertFalse("Old undefined formatSupplierAmount must be gone", html.contains("formatSupplierAmount("))

    // Dirty-guarded Home Dashboard refresh
    assertTrue(html.contains("function markHomeDashboardDirty()"))
    assertTrue(html.contains("homeDashboardDirty"))
    assertTrue(freeInvJs.contains("markHomeDashboardDirty"))
    assertTrue(suppliersJs.contains("markHomeDashboardDirty"))

    // Suggestions engine precomputed index & single-pass rendering
    assertTrue(html.contains("getSavedItemsNormSet"))
    assertTrue(html.contains("cachedMissingDefaultsCount"))
    assertTrue(html.contains("scorePrecomputedSmartMatch"))
    assertTrue(html.contains("buildEnrichedSuggestionEntries"))
    assertTrue(html.contains("filterAndSortSuggestionEntries"))
    assertTrue(html.contains("_normKeys"))
    assertTrue(html.contains("_variantCats"))
    assertTrue(html.contains("_selKey"))

    // Keyboard-safe inlineWordBar using visualViewport & scroll-sync
    assertTrue(html.contains("activeInlineWordInputEl"))
    assertTrue(html.contains("vpHeight"))
    assertTrue(html.contains("edScroll.addEventListener(\"scroll\""))
    assertTrue(html.contains("max-height: 36%"))
    assertFalse(html.contains("roundRect("))
  }

  @Test
  fun `v1_0_29 suggestions bottom sheet, inline variants, quantity steppers, and multi-add default are wired`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    assertEquals("com.aistudio.smartnotes80mm.qrxmzk", context.packageName)
    assertTrue(
      "Expected versionCode >= 1119, got ${BuildConfig.VERSION_CODE}",
      BuildConfig.VERSION_CODE >= 1119,
    )

    val html = context.assets.open("index.html").bufferedReader().use { it.readText() }
    val swJs = context.assets.open("sw.js").bufferedReader().use { it.readText() }
    assertTrue(
      "Expected SW cache version >= 1.0.29",
      Regex("smart-notes-80mm-v1\\.0\\.(29|[3-9]\\d)").containsMatchIn(swJs),
    )

    // Bottom sheet layout & sticky Done footer
    assertTrue(html.contains("suggestions-sheet-backdrop"))
    assertTrue(html.contains("suggestions-sheet"))
    assertTrue(html.contains("suggestions-sheet-handle"))
    assertTrue(html.contains("id=\"suggestionsSheetFooter\""))
    assertTrue(html.contains("id=\"suggestionsDoneBtn\""))
    assertTrue(html.contains("updateSuggestionsSheetFooter"))

    // Clean list view & multi-add enabled by default
    assertTrue(html.contains("let suggestionsViewMode = \"list\";"))
    assertTrue(html.contains("let suggestionsMultiAdd = true;"))
    assertTrue(html.contains("smart_notes_sugg_view_mode_v2"))

    // Direct one-tap inline variant chips & inline +/- steppers
    assertTrue(html.contains("function adjustNoteItemQty("))
    assertTrue(html.contains("sugg-inline-stepper"))
    assertTrue(html.contains("sugg-quick-add-btn"))
    assertTrue(html.contains("sugg-variant-chip-group"))
    assertTrue(html.contains("sugg-variant-add-btn"))
    assertTrue(html.contains("sugg-variant-minus-btn"))
    assertTrue(html.contains("savedScrollTop"))

    // Inline word bar variant expansion & dismiss chip
    assertTrue(html.contains("expandInlineWordBarVariants"))
    assertTrue(html.contains("appendInlineWordDismissChip"))
    assertTrue(html.contains("is-back-chip"))
    assertTrue(html.contains("is-dismiss-chip"))
    assertFalse(html.contains("roundRect("))
  }

  @Test
  fun `v1_0_30 deduplicated vertical steady suggestions and faster startup are wired`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    assertEquals("com.aistudio.smartnotes80mm.qrxmzk", context.packageName)
    assertTrue(
      "Expected versionCode >= 1120, got ${BuildConfig.VERSION_CODE}",
      BuildConfig.VERSION_CODE >= 1120,
    )

    val html = context.assets.open("index.html").bufferedReader().use { it.readText() }
    val swJs = context.assets.open("sw.js").bufferedReader().use { it.readText() }
    assertTrue(swJs.contains("smart-notes-80mm-v1.0.30"))

    // Strict deduplication & Arabic tatweel/zero-width normalization
    assertTrue(html.contains("function dedupeSavedItemsList("))
    assertTrue(html.contains("\\u0640"))
    assertTrue(html.contains("finalByTitle"))
    assertTrue(html.contains("seenRenderKeys"))

    // Vertical steady inline word bar without bounce/slide animations
    val inlineBarCss = Regex("\\.inline-word-bar\\s*\\{[^}]*\\}").find(html)?.value ?: ""
    assertTrue(
      "Expected vertical flex-direction: column on .inline-word-bar",
      inlineBarCss.contains("flex-direction: column"),
    )
    assertTrue(inlineBarCss.contains("overflow-anchor: none"))
    assertFalse(inlineBarCss.contains("inlineBarPopIn"))
    assertFalse(html.contains("animation: sheetSlideUp"))
    assertTrue(html.contains("bar.dataset.renderSig"))

    // In-place qty sync without clearing grid DOM
    assertTrue(html.contains("function syncSuggestionItemQtyInPlace("))
    assertTrue(html.contains("data-sugg-single-norm") || html.contains("dataset.suggSingleNorm"))
    assertTrue(html.contains("data-sugg-variant-norm") || html.contains("dataset.suggVariantNorm"))
    assertTrue(html.contains("overflow-anchor: none;"))
    assertTrue(html.contains("is-grid-view"))

    // Faster startup: deferred secondary JS scripts & plain inline script tag for CI
    assertTrue(html.contains("<script defer src=\"./invoices.js\"></script>"))
    assertTrue(html.contains("<script defer src=\"./suppliers.js\"></script>"))
    assertTrue(html.contains("<script defer src=\"./free_invoices.js\"></script>"))
    assertTrue(html.contains("  <script>\n    \"use strict\";"))

    // Keyboard avoidance: suggestions never appear behind the open keyboard
    assertTrue(html.contains("--app-vv-top"))
    assertTrue(html.contains("body.keyboard-editing .suggestions-sheet-backdrop .suggestions-sheet"))
    assertTrue(html.contains("const clampedMaxH = Math.floor(Math.min(220, availSpace));"))
    assertTrue(html.contains("if (availSpace < 64)"))
    assertTrue(html.contains("activeEl.id !== \"suggestionsSearchInput\""))
    assertFalse(html.contains("roundRect("))
  }
}
