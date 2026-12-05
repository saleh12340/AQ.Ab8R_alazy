package com.example

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.MediaStore
import android.util.Base64
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import com.example.ui.theme.MyApplicationTheme
import java.io.File
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.util.concurrent.Executors
import org.json.JSONObject

private const val LOCAL_APP_HOST = "appassets.androidplatform.net"
private const val LOCAL_APP_URL = "https://$LOCAL_APP_HOST/index.html"

class MainActivity : ComponentActivity() {

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()
    WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars = true

    setContent {
      MyApplicationTheme {
        WrappedNotesAppScreen(onExitRequested = { finish() })
      }
    }
  }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun WrappedNotesAppScreen(onExitRequested: () -> Unit) {
  val context = LocalContext.current
  var webViewRef by remember { mutableStateOf<WebView?>(null) }
  var isPageReady by remember { mutableStateOf(false) }
  val ioExecutor = remember { Executors.newSingleThreadExecutor() }

  var pendingLegacyBytes by remember { mutableStateOf<ByteArray?>(null) }
  var pendingLegacyCallback by remember { mutableStateOf<((Boolean, String) -> Unit)?>(null) }

  var pendingBackupBytes by remember { mutableStateOf<ByteArray?>(null) }
  var pendingBackupSaveCallback by remember { mutableStateOf<((Boolean, String) -> Unit)?>(null) }

  var pendingBackupPickCallback by remember { mutableStateOf<((Boolean, String) -> Unit)?>(null) }
  var pendingWebFileChooserCallback by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }

  val createImageLauncher =
    rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("image/png")) { uri: Uri? ->
      val bytes = pendingLegacyBytes
      val callback = pendingLegacyCallback
      pendingLegacyBytes = null
      pendingLegacyCallback = null
      if (uri == null || bytes == null) {
        callback?.invoke(false, "تم إلغاء حفظ الصورة")
        return@rememberLauncherForActivityResult
      }
      ioExecutor.execute {
        val saved =
          try {
            context.contentResolver.openOutputStream(uri)?.use { stream ->
              stream.write(bytes)
              stream.flush()
              true
            } ?: false
          } catch (_: Exception) {
            false
          }
        if (saved) {
          callback?.invoke(true, "تم حفظ صورة الإيصال بنجاح")
        } else {
          callback?.invoke(false, "تعذر حفظ الصورة في المسار المحدد")
        }
      }
    }

  val createBackupLauncher =
    rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri: Uri? ->
      val bytes = pendingBackupBytes
      val callback = pendingBackupSaveCallback
      pendingBackupBytes = null
      pendingBackupSaveCallback = null
      if (uri == null || bytes == null) {
        callback?.invoke(false, "تم إلغاء حفظ النسخة الاحتياطية")
        return@rememberLauncherForActivityResult
      }
      ioExecutor.execute {
        val saved =
          try {
            context.contentResolver.openOutputStream(uri)?.use { stream ->
              stream.write(bytes)
              stream.flush()
              true
            } ?: false
          } catch (_: Exception) {
            false
          }
        if (saved) {
          callback?.invoke(true, "تم حفظ ملف النسخ الاحتياطي (JSON) بنجاح")
        } else {
          callback?.invoke(false, "تعذر كتابة ملف النسخ الاحتياطي")
        }
      }
    }

  val pickBackupLauncher =
    rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
      val callback = pendingBackupPickCallback
      pendingBackupPickCallback = null
      if (uri == null) {
        callback?.invoke(false, "تم إلغاء اختيار الملف")
        return@rememberLauncherForActivityResult
      }
      ioExecutor.execute {
        try {
          val text =
            context.contentResolver.openInputStream(uri)?.use { stream ->
              stream.readBytes().toString(StandardCharsets.UTF_8)
            }
          if (text.isNullOrBlank()) {
            callback?.invoke(false, "الملف المحدد فارغ")
          } else {
            callback?.invoke(true, text)
          }
        } catch (_: Exception) {
          callback?.invoke(false, "تعذر قراءة ملف النسخة الاحتياطية")
        }
      }
    }

  val webFileChooserLauncher =
    rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
      val callback = pendingWebFileChooserCallback
      pendingWebFileChooserCallback = null
      if (callback != null) {
        callback.onReceiveValue(if (uri != null) arrayOf(uri) else null)
      }
    }

  BackHandler(enabled = true) {
    val wv = webViewRef
    if (wv == null) {
      onExitRequested()
      return@BackHandler
    }
    wv.evaluateJavascript("(function(){return window.handleAndroidBack ? window.handleAndroidBack() : false;})()") { result ->
      if (result != "true") {
        onExitRequested()
      }
    }
  }

  DisposableEffect(Unit) {
    onDispose {
      pendingWebFileChooserCallback?.onReceiveValue(null)
      pendingWebFileChooserCallback = null
      webViewRef?.apply {
        removeJavascriptInterface("AndroidBridge")
        destroy()
      }
      webViewRef = null
      ioExecutor.shutdown()
    }
  }

  Box(
    modifier =
      Modifier
        .fillMaxSize()
        .background(Color(0xFFF1F5F9))
        .windowInsetsPadding(WindowInsets.safeDrawing)
  ) {
    AndroidView(
      modifier = Modifier.fillMaxSize(),
      factory = { ctx ->
        WebView(ctx).apply {
          layoutParams =
            ViewGroup.LayoutParams(
              ViewGroup.LayoutParams.MATCH_PARENT,
              ViewGroup.LayoutParams.MATCH_PARENT,
            )
          setBackgroundColor(AndroidColor.parseColor("#F1F5F9"))

          @Suppress("DEPRECATION")
          settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            cacheMode = WebSettings.LOAD_DEFAULT
            mediaPlaybackRequiresUserGesture = true
          }

          val bridge =
            AndroidAppBridge(
              context = ctx,
              webView = this,
              ioExecutor = ioExecutor,
              onRequestLegacyCreateImage = { bytes, suggestedName, cb ->
                post {
                  pendingLegacyBytes = bytes
                  pendingLegacyCallback = cb
                  createImageLauncher.launch(suggestedName)
                }
              },
              onRequestCreateBackup = { bytes, suggestedName, cb ->
                post {
                  pendingBackupBytes = bytes
                  pendingBackupSaveCallback = cb
                  createBackupLauncher.launch(suggestedName)
                }
              },
              onRequestPickBackup = { cb ->
                post {
                  pendingBackupPickCallback = cb
                  pickBackupLauncher.launch(arrayOf("application/json", "text/plain", "*/*"))
                }
              },
            )
          addJavascriptInterface(bridge, "AndroidBridge")

          webChromeClient =
            object : WebChromeClient() {
              override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?,
              ): Boolean {
                if (filePathCallback == null) return false
                pendingWebFileChooserCallback?.onReceiveValue(null)
                pendingWebFileChooserCallback = filePathCallback
                return try {
                  webFileChooserLauncher.launch(arrayOf("application/json", "text/plain", "*/*"))
                  true
                } catch (_: Exception) {
                  pendingWebFileChooserCallback = null
                  filePathCallback.onReceiveValue(null)
                  false
                }
              }
            }
          webViewClient =
            object : WebViewClient() {
              override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
              ): WebResourceResponse? {
                val url = request.url ?: return null
                if (url.host != LOCAL_APP_HOST) return null

                val rawPath = (url.encodedPath ?: "").trimStart('/')
                val assetPath = if (rawPath.isEmpty()) "index.html" else rawPath
                if (assetPath.contains("..")) return null

                return try {
                  val stream = ctx.assets.open(assetPath)
                  val mimeType = resolveMimeType(assetPath)
                  WebResourceResponse(
                    mimeType,
                    "UTF-8",
                    200,
                    "OK",
                    mapOf("Cache-Control" to "no-cache"),
                    stream,
                  )
                } catch (_: IOException) {
                  null
                }
              }

              override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest,
              ): Boolean {
                val uri = request.url ?: return false
                if (uri.host == LOCAL_APP_HOST) return false
                val scheme = uri.scheme?.lowercase()
                if (scheme == "http" || scheme == "https") {
                  runCatching {
                    ctx.startActivity(Intent(Intent.ACTION_VIEW, uri))
                  }
                }
                return true
              }

              override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                isPageReady = true
              }
            }

          loadUrl(LOCAL_APP_URL)
          webViewRef = this
        }
      },
      update = { webView -> webViewRef = webView },
    )

    if (!isPageReady) {
      Box(
        modifier = Modifier.fillMaxSize().background(Color(0xFFF1F5F9)),
        contentAlignment = Alignment.Center,
      ) {
        CircularProgressIndicator(color = MaterialTheme.colorScheme.primary)
      }
    }
  }
}

private fun resolveMimeType(path: String): String {
  val lower = path.lowercase()
  return when {
    lower.endsWith(".html") || lower.endsWith(".htm") -> "text/html"
    lower.endsWith(".js") || lower.endsWith(".mjs") -> "application/javascript"
    lower.endsWith(".webmanifest") || lower.endsWith(".json") -> "application/manifest+json"
    lower.endsWith(".css") -> "text/css"
    lower.endsWith(".png") -> "image/png"
    lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> "image/jpeg"
    lower.endsWith(".svg") -> "image/svg+xml"
    lower.endsWith(".ttf") -> "font/ttf"
    lower.endsWith(".woff2") -> "font/woff2"
    lower.endsWith(".ico") -> "image/x-icon"
    else -> "application/octet-stream"
  }
}

class AndroidAppBridge(
  private val context: Context,
  private val webView: WebView,
  private val ioExecutor: java.util.concurrent.ExecutorService,
  private val onRequestLegacyCreateImage: (ByteArray, String, (Boolean, String) -> Unit) -> Unit,
  private val onRequestCreateBackup: (ByteArray, String, (Boolean, String) -> Unit) -> Unit,
  private val onRequestPickBackup: ((Boolean, String) -> Unit) -> Unit,
) {
  @JavascriptInterface
  fun isWrappedAndroidApp(): Boolean = true

  @JavascriptInterface
  fun getAppVersion(): String = "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})"

  @JavascriptInterface
  fun shareText(title: String?, text: String?): Boolean {
    val safeText = text?.trim().orEmpty()
    if (safeText.isEmpty()) return false
    val safeTitle = title?.trim().orEmpty().ifEmpty { "مشاركة ملاحظة" }
    return try {
      webView.post {
        val sendIntent =
          Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, safeTitle)
            putExtra(Intent.EXTRA_TEXT, safeText)
          }
        val chooser = Intent.createChooser(sendIntent, safeTitle).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(chooser)
      }
      true
    } catch (_: Exception) {
      false
    }
  }

  @JavascriptInterface
  fun copyToClipboard(text: String?): Boolean {
    val safeText = text.orEmpty()
    if (safeText.isEmpty()) return false
    return try {
      val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        ?: return false
      clipboard.setPrimaryClip(ClipData.newPlainText("SmartNotes80mm", safeText))
      true
    } catch (_: Exception) {
      false
    }
  }

  @JavascriptInterface
  fun printReceipt(): Boolean = printReceiptWithSize(null, 150)

  @JavascriptInterface
  fun printReceiptWithSize(title: String?, heightMm: Int): Boolean {
    return try {
      webView.post {
        val printManager = context.getSystemService(Context.PRINT_SERVICE) as? PrintManager
          ?: return@post
        val safeTitle = title?.trim().orEmpty().ifEmpty { "إيصال_نواقص_العزي" }
        val sanitizedJobName = safeTitle.replace(Regex("[\\\\/:*?\"<>|]"), "_").take(40)
        val clampedMm = heightMm.coerceIn(75, 450)
        // 80mm thermal paper width = 3150 mils
        val widthMils = 3150
        val heightMils = ((clampedMm / 25.4f) * 1000f).toInt().coerceAtLeast(2950)
        val receiptMediaSize =
          PrintAttributes.MediaSize(
            "THERMAL_RECEIPT_80MM",
            "إيصال صغير 80mm",
            widthMils,
            heightMils,
          )
        val printAttributes =
          PrintAttributes.Builder()
            .setMediaSize(receiptMediaSize)
            .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
            .setColorMode(PrintAttributes.COLOR_MODE_MONOCHROME)
            .build()
        val printAdapter = webView.createPrintDocumentAdapter(sanitizedJobName)
        printManager.print(sanitizedJobName, printAdapter, printAttributes)
      }
      true
    } catch (_: Exception) {
      false
    }
  }

  @JavascriptInterface
  fun saveReceiptImage(base64DataUrl: String?, fileName: String?, callbackId: String?): Boolean {
    val bytes = decodePngDataUrl(base64DataUrl)
    if (bytes == null) {
      notifyImageResult(callbackId, false, "تعذر قراءة بيانات الصورة")
      return false
    }
    val safeName = sanitizePngFileName(fileName)

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      ioExecutor.execute {
        val resolver = context.contentResolver
        val values =
          ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, safeName)
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
            put(
              MediaStore.Images.Media.RELATIVE_PATH,
              "${Environment.DIRECTORY_PICTURES}/نواقص العزي",
            )
            put(MediaStore.Images.Media.IS_PENDING, 1)
          }
        var insertedUri: Uri? = null
        try {
          insertedUri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
          if (insertedUri == null) {
            notifyImageResult(callbackId, false, "تعذر إنشاء ملف الصورة في المعرض")
            return@execute
          }
          val written =
            resolver.openOutputStream(insertedUri)?.use { stream ->
              stream.write(bytes)
              stream.flush()
              true
            } ?: false
          if (!written) {
            resolver.delete(insertedUri, null, null)
            notifyImageResult(callbackId, false, "تعذر كتابة ملف الصورة")
            return@execute
          }
          values.clear()
          values.put(MediaStore.Images.Media.IS_PENDING, 0)
          resolver.update(insertedUri, values, null, null)
          notifyImageResult(callbackId, true, "تم حفظ صورة الإيصال HD في المعرض (Pictures)")
        } catch (_: Exception) {
          insertedUri?.let { runCatching { resolver.delete(it, null, null) } }
          notifyImageResult(callbackId, false, "حدث خطأ أثناء حفظ الصورة")
        }
      }
    } else {
      onRequestLegacyCreateImage(bytes, safeName) { ok, msg ->
        notifyImageResult(callbackId, ok, msg)
      }
    }
    return true
  }

  @JavascriptInterface
  fun shareReceiptImage(
    base64DataUrl: String?,
    title: String?,
    fileName: String?,
    callbackId: String?,
  ): Boolean {
    val bytes = decodePngDataUrl(base64DataUrl)
    if (bytes == null) {
      notifyImageResult(callbackId, false, "تعذر تجهيز صورة الإيصال للمشاركة")
      return false
    }
    val safeName = sanitizePngFileName(fileName)
    val safeTitle = title?.trim().orEmpty().ifEmpty { "مشاركة صورة إيصال" }

    ioExecutor.execute {
      try {
        val receiptsDir = File(context.cacheDir, "receipts").apply { mkdirs() }
        val cutoffMs = System.currentTimeMillis() - 3_600_000L
        receiptsDir.listFiles()?.forEach { oldFile ->
          if (oldFile.lastModified() < cutoffMs) {
            runCatching { oldFile.delete() }
          }
        }
        val imageFile = File(receiptsDir, safeName)
        imageFile.outputStream().use { out ->
          out.write(bytes)
          out.flush()
        }
        val uri =
          FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            imageFile,
          )
        webView.post {
          try {
            val shareIntent =
              Intent(Intent.ACTION_SEND).apply {
                type = "image/png"
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_SUBJECT, safeTitle)
                clipData = ClipData.newUri(context.contentResolver, safeTitle, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
              }
            val chooser =
              Intent.createChooser(shareIntent, safeTitle).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
              }
            context.startActivity(chooser)
            notifyImageResult(callbackId, true, "تم فتح مشاركة صورة الإيصال HD")
          } catch (_: Exception) {
            notifyImageResult(callbackId, false, "تعذر فتح نافذة مشاركة الصورة")
          }
        }
      } catch (_: Exception) {
        notifyImageResult(callbackId, false, "تعذر حفظ الصورة المؤقتة للمشاركة")
      }
    }
    return true
  }

  @JavascriptInterface
  fun saveBackupFile(jsonContent: String?, fileName: String?, callbackId: String?): Boolean {
    val content = jsonContent.orEmpty()
    if (content.isBlank()) {
      notifyImageResult(callbackId, false, "لا توجد بيانات صالحة للنسخ الاحتياطي")
      return false
    }
    val bytes = content.toByteArray(StandardCharsets.UTF_8)
    val safeName = sanitizeExtensionFileName(fileName, "json", "AlEzzi_Notes_Backup")
    onRequestCreateBackup(bytes, safeName) { ok, msg ->
      notifyImageResult(callbackId, ok, msg)
    }
    return true
  }

  @JavascriptInterface
  fun shareBackupFile(jsonContent: String?, fileName: String?, callbackId: String?): Boolean {
    val content = jsonContent.orEmpty()
    if (content.isBlank()) {
      notifyImageResult(callbackId, false, "لا توجد بيانات صالحة للمشاركة")
      return false
    }
    val bytes = content.toByteArray(StandardCharsets.UTF_8)
    val safeName = sanitizeExtensionFileName(fileName, "json", "AlEzzi_Notes_Backup")

    ioExecutor.execute {
      try {
        val receiptsDir = File(context.cacheDir, "receipts").apply { mkdirs() }
        val backupFile = File(receiptsDir, safeName)
        backupFile.outputStream().use { out ->
          out.write(bytes)
          out.flush()
        }
        val uri =
          FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            backupFile,
          )
        webView.post {
          try {
            val shareIntent =
              Intent(Intent.ACTION_SEND).apply {
                type = "application/json"
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_SUBJECT, "نسخة احتياطية - ملاحظات بقالة العزي")
                clipData = ClipData.newUri(context.contentResolver, safeName, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
              }
            val chooser =
              Intent.createChooser(shareIntent, "مشاركة ملف النسخ الاحتياطي").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
              }
            context.startActivity(chooser)
            notifyImageResult(callbackId, true, "تم فتح مشاركة ملف النسخ الاحتياطي")
          } catch (_: Exception) {
            notifyImageResult(callbackId, false, "تعذر فتح نافذة مشاركة الملف")
          }
        }
      } catch (_: Exception) {
        notifyImageResult(callbackId, false, "تعذر تجهيز ملف النسخ الاحتياطي")
      }
    }
    return true
  }

  @JavascriptInterface
  fun pickBackupFile(callbackId: String?): Boolean {
    onRequestPickBackup { ok, dataOrMessage ->
      notifyImageResult(callbackId, ok, dataOrMessage)
    }
    return true
  }

  private fun decodePngDataUrl(base64DataUrl: String?): ByteArray? {
    val raw = base64DataUrl?.trim().orEmpty()
    if (raw.isEmpty()) return null
    val commaIdx = raw.indexOf(',')
    val base64Part = if (commaIdx >= 0) raw.substring(commaIdx + 1) else raw
    return try {
      val decoded = Base64.decode(base64Part, Base64.DEFAULT)
      if (decoded.isEmpty()) null else decoded
    } catch (_: Exception) {
      null
    }
  }

  private fun sanitizePngFileName(fileName: String?): String =
    sanitizeExtensionFileName(fileName, "png", "receipt_hd_${System.currentTimeMillis()}")

  private fun sanitizeExtensionFileName(fileName: String?, ext: String, fallbackPrefix: String): String {
    val base =
      fileName
        ?.trim()
        .orEmpty()
        .replace(Regex("[\\\\/:*?\"<>|\\s]+"), "_")
        .trim('_')
        .ifEmpty { fallbackPrefix }
    val cleanExt = ext.lowercase()
    val withoutExt =
      if (base.lowercase().endsWith(".$cleanExt")) {
        base.dropLast(cleanExt.length + 1)
      } else {
        base
      }
    return "${withoutExt.take(64)}.$cleanExt"
  }

  private fun notifyImageResult(callbackId: String?, success: Boolean, message: String) {
    if (callbackId.isNullOrBlank()) return
    val js =
      "window.onAndroidImageResult && window.onAndroidImageResult(" +
        "${JSONObject.quote(callbackId)}, $success, ${JSONObject.quote(message)});"
    webView.post { webView.evaluateJavascript(js, null) }
  }
}
