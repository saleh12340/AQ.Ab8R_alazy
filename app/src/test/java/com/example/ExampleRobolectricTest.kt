package com.example

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.webkit.WebView
import androidx.test.core.app.ApplicationProvider
import androidx.webkit.WebViewAssetLoader
import java.util.concurrent.Executors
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
    assertTrue(BuildConfig.VERSION_CODE >= 1114)
    assertTrue(BuildConfig.VERSION_NAME.isNotBlank())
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
}
