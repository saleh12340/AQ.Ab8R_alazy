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
    assertTrue(BuildConfig.VERSION_CODE >= 1106)
    assertTrue(BuildConfig.VERSION_NAME.isNotBlank())
  }

  @Test
  fun `index html enforces centered contained cells, 58mm print sheet, and responsive grids`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val html = context.assets.open("index.html").bufferedReader().use { it.readText() }
    assertTrue(html.contains(".name-cell-area"))
    assertTrue(html.contains("text-align: center;"))
    assertTrue(html.contains("vertical-align: middle;"))
    assertTrue(html.contains("overflow-wrap: anywhere;"))
    assertTrue(html.contains("size: 58mm auto;"))
    assertTrue(html.contains("id=\"printOnlyReceipt\""))
    assertTrue(html.contains("printThermal58mm"))
    assertTrue(html.contains("pt-top-row"))
  }

  @Test
  fun `native 58mm thermal adapter sizes receipt tightly to data without empty footer`() {
    val emptyPayload =
      ThermalReceiptPayload.fromJson(
        """{"storeName":"بقالة العزي","title":"فارغة","serialNumber":1,"dateText":"2026/12/06","rightRows":[],"leftRows":[],"bodyText":"","itemCount":0,"totalQty":0}"""
      )
    assertNotNull(emptyPayload)
    val emptyAdapter = Thermal58mmPrintDocumentAdapter("empty", emptyPayload!!)
    assertTrue("Empty 58mm receipt should stay compact (${emptyAdapter.measuredHeightMm}mm)", emptyAdapter.measuredHeightMm <= 30)

    val shortPayload =
      ThermalReceiptPayload.fromJson(
        """{"storeName":"بقالة العزي","title":"نواقص الصباح","serialNumber":2,"dateText":"2026/12/06","rightRows":[{"qty":"2","name":"سكر"},{"qty":"1","name":"شاي"}],"leftRows":[],"bodyText":"","itemCount":2,"totalQty":3}"""
      )
    assertNotNull(shortPayload)
    val shortAdapter = Thermal58mmPrintDocumentAdapter("short", shortPayload!!)
    assertTrue("Short 58mm receipt must stop tightly after data (${shortAdapter.measuredHeightMm}mm)", shortAdapter.measuredHeightMm in 22..50)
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

    val appInfo = context.applicationInfo
    assertFalse(
      "Cleartext HTTP traffic must be disabled",
      (appInfo.flags and ApplicationInfo.FLAG_USES_CLEARTEXT_TRAFFIC) != 0,
    )

    val providerInfo =
      context.packageManager.resolveContentProvider(
        "${context.packageName}.fileprovider",
        PackageManager.MATCH_DEFAULT_ONLY,
      )
    assertNotNull("FileProvider must be registered for ${context.packageName}", providerInfo)
  }
}
