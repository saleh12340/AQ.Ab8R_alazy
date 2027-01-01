package com.example

import android.Manifest
import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color as AndroidColor
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import android.provider.MediaStore
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.util.Base64
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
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
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color as ComposeColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.webkit.WebViewAssetLoader
import com.example.ui.theme.EmeraldDark
import com.example.ui.theme.EmeraldPrimary
import com.example.ui.theme.MyApplicationTheme
import com.example.ui.theme.SlateBackground
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

private const val LOCAL_APP_HOST = "appassets.androidplatform.net"
private const val LOCAL_APP_URL = "https://$LOCAL_APP_HOST/index.html"
private const val LOCAL_INVOICES_PREFIX = "https://$LOCAL_APP_HOST/local-invoices/"
private const val LOCAL_INVOICES_DIR = "invoices"
private const val WRAPPER_PREFS_NAME = "wrapper_upgrade_prefs"
private const val KEY_LAST_VERSION_CODE = "last_launched_version_code"
private const val UNIFIED_DEBUG_SHA1_HEX = "c8538acc65a72bc415a637df6907fcb131354466"
private const val APP_ROOT_DOWNLOAD_FOLDER = "مجلد النواقص"
private const val FOLDER_SHORTAGES_IMAGES = "صور النواقص"
private const val FOLDER_INVOICES_IMAGES = "صور الفواتير"
private const val FOLDER_BACKUPS = "النسخ الاحتياطية"

class MainActivity : ComponentActivity() {

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()
    WindowCompat.getInsetsController(window, window.decorView).apply {
      isAppearanceLightStatusBars = true
      isAppearanceLightNavigationBars = true
    }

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
  val hostView = LocalView.current
  val lifecycleOwner = LocalLifecycleOwner.current
  var webViewRef by remember { mutableStateOf<WebView?>(null) }
  var isPageReady by remember { mutableStateOf(false) }
  var hasPageError by remember { mutableStateOf(false) }
  var isDarkThemeWrapper by remember { mutableStateOf(false) }
  var showExitConfirmDialog by remember { mutableStateOf(false) }
  var reloadGeneration by remember { mutableIntStateOf(0) }
  var autoCrashRecoveries by remember { mutableIntStateOf(0) }
  val ioExecutor = remember { Executors.newFixedThreadPool(2) }
  val prefs = remember { context.getSharedPreferences(WRAPPER_PREFS_NAME, Context.MODE_PRIVATE) }

  SideEffect {
    val window = (context as? android.app.Activity)?.window
    if (window != null) {
      WindowCompat.getInsetsController(window, hostView).apply {
        isAppearanceLightStatusBars = !isDarkThemeWrapper
        isAppearanceLightNavigationBars = !isDarkThemeWrapper
      }
    }
    webViewRef?.setBackgroundColor(
      AndroidColor.parseColor(if (isDarkThemeWrapper) "#0F172A" else "#F1F5F9")
    )
  }
  val upgradeFromVersionCode = remember {
    val prev = prefs.getInt(KEY_LAST_VERSION_CODE, -1)
    if (prev in 1 until BuildConfig.VERSION_CODE) prev else -1
  }
  var upgradeNotifiedThisSession by remember { mutableStateOf(false) }

  var pendingLegacyBytes by remember { mutableStateOf<ByteArray?>(null) }
  var pendingLegacyCallback by remember { mutableStateOf<((Boolean, String) -> Unit)?>(null) }

  var pendingBackupBytes by remember { mutableStateOf<ByteArray?>(null) }
  var pendingBackupSaveCallback by remember { mutableStateOf<((Boolean, String) -> Unit)?>(null) }

  var pendingBackupPickCallback by remember { mutableStateOf<((Boolean, String) -> Unit)?>(null) }
  var pendingWebFileChooserCallback by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }

  var pendingPhotoCallback by remember { mutableStateOf<((Boolean, String) -> Unit)?>(null) }
  var pendingMultiPhotoCallbackId by remember { mutableStateOf<String?>(null) }
  var pendingCameraFile by remember { mutableStateOf<File?>(null) }
  var pendingCameraPermissionCallback by remember { mutableStateOf<((Boolean) -> Unit)?>(null) }

  val createImageLauncher =
    rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("image/*")) { uri: Uri? ->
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
          callback?.invoke(true, "تم حفظ الصورة HD بنجاح")
        } else {
          callback?.invoke(false, "تعذر حفظ الصورة في المسار المحدد")
        }
      }
    }

  val takePictureLauncher =
    rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { success: Boolean ->
      val captureFile = pendingCameraFile
      val callback = pendingPhotoCallback
      pendingCameraFile = null
      pendingPhotoCallback = null
      if (!success || captureFile == null || !captureFile.exists() || captureFile.length() == 0L) {
        runCatching { captureFile?.delete() }
        callback?.invoke(false, "تم إلغاء التقاط صورة الفاتورة")
        return@rememberLauncherForActivityResult
      }
      ioExecutor.execute {
        val dataUrl = decodeFileToOrientedJpegDataUrl(captureFile, maxDim = 2200)
        runCatching { captureFile.delete() }
        if (dataUrl != null) {
          callback?.invoke(true, dataUrl)
        } else {
          callback?.invoke(false, "تعذر معالجة صورة الكاميرا")
        }
      }
    }

  val cameraPermissionLauncher =
    rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted: Boolean ->
      val cb = pendingCameraPermissionCallback
      pendingCameraPermissionCallback = null
      cb?.invoke(granted)
    }

  val pickVisualMediaLauncher =
    rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri: Uri? ->
      val callback = pendingPhotoCallback
      pendingPhotoCallback = null
      if (uri == null) {
        callback?.invoke(false, "تم إلغاء اختيار الصورة من الاستوديو")
        return@rememberLauncherForActivityResult
      }
      ioExecutor.execute {
        val dataUrl = decodeUriToOrientedJpegDataUrl(context, uri, maxDim = 2200)
        if (dataUrl != null) {
          callback?.invoke(true, dataUrl)
        } else {
          callback?.invoke(false, "تعذر قراءة الصورة المختارة")
        }
      }
    }

  val pickMultipleVisualMediaLauncher =
    rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(20)) { uris: List<Uri> ->
      val callbackId = pendingMultiPhotoCallbackId
      pendingMultiPhotoCallbackId = null
      val wv = webViewRef ?: return@rememberLauncherForActivityResult
      if (callbackId.isNullOrBlank()) return@rememberLauncherForActivityResult
      if (uris.isEmpty()) {
        val cancelJs =
          "window.onAndroidMultiPhotoBatch && window.onAndroidMultiPhotoBatch(" +
            "${JSONObject.quote(callbackId)}, \"cancelled\", 0, 0, \"\", ${JSONObject.quote("تم إلغاء اختيار الصور")});"
        wv.post { wv.evaluateJavascript(cancelJs, null) }
        return@rememberLauncherForActivityResult
      }
      val total = uris.size
      val startJs =
        "window.onAndroidMultiPhotoBatch && window.onAndroidMultiPhotoBatch(" +
          "${JSONObject.quote(callbackId)}, \"start\", 0, $total, \"\", \"\");"
      wv.post { wv.evaluateJavascript(startJs, null) }

      ioExecutor.execute {
        uris.forEachIndexed { idx, uri ->
          val current = idx + 1
          try {
            val encoded = decodeUriToEncodedBatchPhoto(context, uri, hdMaxDim = 1800, thumbMaxDim = 320)
            if (encoded != null) {
              val payloadJson =
                JSONObject()
                  .put("ok", true)
                  .put("hdDataUrl", encoded.hdDataUrl)
                  .put("thumbDataUrl", encoded.thumbDataUrl)
                  .put("width", encoded.width)
                  .put("height", encoded.height)
                  .put("contentHash", encoded.contentHash)
                  .toString()
              val token = storeLargeMultiResult(payloadJson)
              val itemJs =
                "window.onAndroidMultiPhotoBatch && window.onAndroidMultiPhotoBatch(" +
                  "${JSONObject.quote(callbackId)}, \"item\", $current, $total, ${JSONObject.quote(token)}, \"\");"
              wv.post { wv.evaluateJavascript(itemJs, null) }
            } else {
              val itemJs =
                "window.onAndroidMultiPhotoBatch && window.onAndroidMultiPhotoBatch(" +
                  "${JSONObject.quote(callbackId)}, \"item\", $current, $total, \"\", ${JSONObject.quote("تعذر قراءة الصورة رقم $current")});"
              wv.post { wv.evaluateJavascript(itemJs, null) }
            }
          } catch (_: OutOfMemoryError) {
            val itemJs =
              "window.onAndroidMultiPhotoBatch && window.onAndroidMultiPhotoBatch(" +
                "${JSONObject.quote(callbackId)}, \"item\", $current, $total, \"\", ${JSONObject.quote("الصورة رقم $current كبيرة جداً على الذاكرة")});"
            wv.post { wv.evaluateJavascript(itemJs, null) }
          } catch (_: Exception) {
            val itemJs =
              "window.onAndroidMultiPhotoBatch && window.onAndroidMultiPhotoBatch(" +
                "${JSONObject.quote(callbackId)}, \"item\", $current, $total, \"\", ${JSONObject.quote("تعذر تجهيز الصورة رقم $current")});"
            wv.post { wv.evaluateJavascript(itemJs, null) }
          }
        }
        val doneJs =
          "window.onAndroidMultiPhotoBatch && window.onAndroidMultiPhotoBatch(" +
            "${JSONObject.quote(callbackId)}, \"done\", $total, $total, \"\", \"\");"
        wv.post { wv.evaluateJavascript(doneJs, null) }
      }
    }

  val createBackupLauncher =
    rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { uri: Uri? ->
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
          callback?.invoke(true, "تم حفظ ملف النسخ الاحتياطي بنجاح")
        } else {
          callback?.invoke(false, "تعذر كتابة ملف النسخ الاحتياطية")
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
          val rawBytes =
            context.contentResolver.openInputStream(uri)?.use { stream ->
              stream.readBytes()
            }
          if (rawBytes == null || rawBytes.isEmpty()) {
            callback?.invoke(false, "الملف المحدد فارغ")
          } else {
            val resolvedJson = extractBackupJsonFromBytes(rawBytes)
            if (resolvedJson.isNullOrBlank()) {
              callback?.invoke(false, "تعذر استخراج بيانات النسخة الاحتياطية من الملف")
            } else {
              callback?.invoke(true, resolvedJson)
            }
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
    if (showExitConfirmDialog) {
      showExitConfirmDialog = false
      return@BackHandler
    }
    val wv = webViewRef
    if (wv == null) {
      showExitConfirmDialog = true
      return@BackHandler
    }
    wv.evaluateJavascript("(function(){return window.handleAndroidBack ? window.handleAndroidBack() : false;})()") { result ->
      if (result != "true") {
        showExitConfirmDialog = true
      }
    }
  }

  DisposableEffect(lifecycleOwner) {
    val observer = LifecycleEventObserver { _, event ->
      when (event) {
        Lifecycle.Event.ON_RESUME -> webViewRef?.onResume()
        Lifecycle.Event.ON_PAUSE -> webViewRef?.onPause()
        else -> Unit
      }
    }
    lifecycleOwner.lifecycle.addObserver(observer)
    onDispose {
      lifecycleOwner.lifecycle.removeObserver(observer)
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
        .background(if (isDarkThemeWrapper) ComposeColor(0xFF0F172A) else SlateBackground)
        .windowInsetsPadding(WindowInsets.safeDrawing)
  ) {
    androidx.compose.runtime.key(reloadGeneration) {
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
            overScrollMode = android.view.View.OVER_SCROLL_NEVER
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false

            // Upon APK upgrade, flush stale HTTP disk cache ONLY (preserves IndexedDB & localStorage)
            if (upgradeFromVersionCode > 0 && !upgradeNotifiedThisSession) {
              runCatching { clearCache(false) }
            }

            @Suppress("DEPRECATION")
            settings.apply {
              javaScriptEnabled = true
              domStorageEnabled = true
              databaseEnabled = true
              allowFileAccess = false
              allowContentAccess = false
              allowFileAccessFromFileURLs = false
              allowUniversalAccessFromFileURLs = false
              mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
              useWideViewPort = true
              loadWithOverviewMode = true
              setSupportZoom(false)
              builtInZoomControls = false
              displayZoomControls = false
              cacheMode = WebSettings.LOAD_DEFAULT
              mediaPlaybackRequiresUserGesture = true
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                offscreenPreRaster = true
              }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
              setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true)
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
                    pickBackupLauncher.launch(arrayOf("application/zip", "application/json", "text/plain", "*/*"))
                  }
                },
                onRequestCaptureInvoicePhoto = { cb ->
                  post {
                    val launchCamera = {
                      try {
                        val cameraDir = File(ctx.cacheDir, "camera").apply { mkdirs() }
                        val cutoff = System.currentTimeMillis() - 3_600_000L
                        cameraDir.listFiles()?.forEach { old ->
                          if (old.lastModified() < cutoff) runCatching { old.delete() }
                        }
                        val outFile = File(cameraDir, "invoice_cap_${System.currentTimeMillis()}.jpg")
                        val uri =
                          FileProvider.getUriForFile(
                            ctx,
                            "${ctx.packageName}.fileprovider",
                            outFile,
                          )
                        pendingCameraFile = outFile
                        pendingPhotoCallback = cb
                        takePictureLauncher.launch(uri)
                      } catch (_: Exception) {
                        pendingCameraFile = null
                        pendingPhotoCallback = null
                        cb(false, "تعذر تشغيل الكاميرا على هذا الجهاز")
                      }
                    }

                    val hasPermission =
                      ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) ==
                        PackageManager.PERMISSION_GRANTED
                    if (hasPermission) {
                      launchCamera()
                    } else {
                      pendingCameraPermissionCallback = { granted ->
                        if (granted) {
                          launchCamera()
                        } else {
                          cb(false, "يرجى منح صلاحية الكاميرا لالتقاط صورة الفاتورة")
                        }
                      }
                      cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                    }
                  }
                },
                onRequestPickInvoicePhoto = { cb ->
                  post {
                    try {
                      pendingPhotoCallback = cb
                      pickVisualMediaLauncher.launch(
                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                      )
                    } catch (_: Exception) {
                      pendingPhotoCallback = null
                      cb(false, "تعذر فتح منتقي الصور")
                    }
                  }
                },
                onRequestPickMultipleInvoicePhotos = { callbackId ->
                  post {
                    try {
                      pendingMultiPhotoCallbackId = callbackId
                      pickMultipleVisualMediaLauncher.launch(
                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                      )
                    } catch (_: Exception) {
                      pendingMultiPhotoCallbackId = null
                      val errJs =
                        "window.onAndroidMultiPhotoBatch && window.onAndroidMultiPhotoBatch(" +
                          "${JSONObject.quote(callbackId)}, \"error\", 0, 0, \"\", ${JSONObject.quote("تعذر فتح منتقي الصور المتعدد")});"
                      evaluateJavascript(errJs, null)
                    }
                  }
                },
                onAppReady = {
                  post {
                    if (!hasPageError) {
                      isPageReady = true
                      autoCrashRecoveries = 0
                    }
                  }
                },
                onDarkThemeChanged = { dark ->
                  post {
                    isDarkThemeWrapper = dark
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
                    webFileChooserLauncher.launch(arrayOf("application/zip", "application/json", "text/plain", "*/*"))
                    true
                  } catch (_: Exception) {
                    pendingWebFileChooserCallback = null
                    filePathCallback.onReceiveValue(null)
                    false
                  }
                }
              }
            val internalInvoicesDir = File(ctx.filesDir, LOCAL_INVOICES_DIR).apply { mkdirs() }
            val assetLoader =
              WebViewAssetLoader.Builder()
                .setDomain(LOCAL_APP_HOST)
                .addPathHandler("/local-invoices/", WebViewAssetLoader.InternalStoragePathHandler(ctx, internalInvoicesDir))
                .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(ctx))
                .build()

            webViewClient =
            object : WebViewClient() {
              override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
              ): WebResourceResponse? {
                val url = request.url ?: return null
                if (url.host != LOCAL_APP_HOST) return null

                val rawPath = (url.encodedPath ?: "").trimStart('/')
                val cleanPath = rawPath.substringBefore('?').substringBefore('#')
                val cleanUri =
                  url.buildUpon()
                    .encodedPath("/$cleanPath")
                    .query(null)
                    .fragment(null)
                    .build()

                val response = assetLoader.shouldInterceptRequest(cleanUri) ?: run {
                  if (cleanPath.startsWith("local-invoices/")) {
                    return WebResourceResponse(
                      "text/plain",
                      "utf-8",
                      404,
                      "Not Found",
                      mapOf("Cache-Control" to "no-store"),
                      ByteArrayInputStream(ByteArray(0))
                    )
                  }
                  return null
                }
                val lowerPath = cleanPath.lowercase()
                val mimeType = when {
                  lowerPath.endsWith(".png") -> "image/png"
                  lowerPath.endsWith(".jpg") || lowerPath.endsWith(".jpeg") -> "image/jpeg"
                  lowerPath.endsWith(".webmanifest") -> "application/manifest+json"
                  else -> response.mimeType
                }
                response.mimeType = mimeType
                val cacheHeader =
                  when {
                    cleanPath.startsWith("local-invoices/") ->
                      "no-store, no-cache, must-revalidate"
                    lowerPath.endsWith(".ttf") || lowerPath.endsWith(".png") ->
                      "public, max-age=31536000, immutable"
                    lowerPath.endsWith(".js") || lowerPath.endsWith(".webmanifest") ->
                      "public, max-age=86400"
                    else -> "no-cache"
                  }
                val mergedHeaders =
                  (response.responseHeaders?.toMutableMap() ?: mutableMapOf()).apply {
                    put("Cache-Control", cacheHeader)
                  }
                response.responseHeaders = mergedHeaders
                return response
              }

              override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest,
              ): Boolean {
                val uri = request.url ?: return false
                if (uri.host == LOCAL_APP_HOST) return false
                val scheme = uri.scheme?.lowercase()
                if (scheme == "http" || scheme == "https" || scheme == "tel" || scheme == "mailto") {
                  runCatching {
                    val intentAction = if (scheme == "tel") Intent.ACTION_DIAL else Intent.ACTION_VIEW
                    ctx.startActivity(Intent(intentAction, uri))
                  }
                }
                return true
              }

              override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
              ) {
                super.onReceivedError(view, request, error)
                if (request.isForMainFrame) {
                  hasPageError = true
                }
              }

              override fun onRenderProcessGone(
                view: WebView,
                detail: RenderProcessGoneDetail,
              ): Boolean {
                val killedByOs = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) !detail.didCrash() else false
                if (killedByOs && autoCrashRecoveries < 2) {
                  autoCrashRecoveries += 1
                  hasPageError = false
                  isPageReady = false
                  reloadGeneration += 1
                  return true
                }
                hasPageError = true
                isPageReady = false
                return true
              }

              override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                if (!hasPageError) {
                  isPageReady = true
                  autoCrashRecoveries = 0
                }
                prefs.edit().putInt(KEY_LAST_VERSION_CODE, BuildConfig.VERSION_CODE).apply()
                if (upgradeFromVersionCode > 0 && !upgradeNotifiedThisSession) {
                  upgradeNotifiedThisSession = true
                  val notifyJs =
                    "window.onAppUpgraded && window.onAppUpgraded(" +
                      "$upgradeFromVersionCode, ${BuildConfig.VERSION_CODE}, ${JSONObject.quote(BuildConfig.VERSION_NAME)});"
                  view.post { view.evaluateJavascript(notifyJs, null) }
                }
              }
            }

            loadUrl(LOCAL_APP_URL)
            webViewRef = this
          }
        },
        update = { webView -> webViewRef = webView },
      )
    }

    AnimatedVisibility(
      visible = !isPageReady && !hasPageError,
      enter = fadeIn(animationSpec = tween(50)),
      exit = fadeOut(animationSpec = tween(80)),
    ) {
      Box(
        modifier =
          Modifier
            .fillMaxSize()
            .background(
              Brush.verticalGradient(
                colors = listOf(SlateBackground, EmeraldPrimary.copy(alpha = 0.08f))
              )
            ),
        contentAlignment = Alignment.Center,
      ) {
        Column(
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.Center,
          modifier = Modifier.padding(24.dp),
        ) {
          Surface(
            color = EmeraldPrimary,
            shape = RoundedCornerShape(16.dp),
            shadowElevation = 4.dp,
          ) {
            Text(
              text = stringResource(R.string.wrapper_loading_title),
              color = MaterialTheme.colorScheme.onPrimary,
              fontSize = 20.sp,
              fontWeight = FontWeight.Bold,
              modifier = Modifier.padding(horizontal = 20.dp, vertical = 10.dp),
            )
          }
          Spacer(modifier = Modifier.height(16.dp))
          CircularProgressIndicator(
            color = EmeraldPrimary,
            strokeWidth = 3.dp,
            modifier = Modifier.size(34.dp),
          )
          Spacer(modifier = Modifier.height(12.dp))
          Text(
            text = stringResource(R.string.wrapper_loading_subtitle),
            color = EmeraldDark,
            fontSize = 14.sp,
            fontWeight = FontWeight.Medium,
            textAlign = TextAlign.Center,
          )
        }
      }
    }

    AnimatedVisibility(
      visible = hasPageError,
      enter = fadeIn(),
      exit = fadeOut(),
    ) {
      Box(
        modifier = Modifier.fillMaxSize().background(SlateBackground).padding(24.dp),
        contentAlignment = Alignment.Center,
      ) {
        Surface(
          shape = RoundedCornerShape(16.dp),
          tonalElevation = 2.dp,
          modifier = Modifier.fillMaxWidth().widthIn(max = 420.dp),
        ) {
          Column(
            modifier = Modifier.padding(20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
          ) {
            Text(
              text = stringResource(R.string.wrapper_error_title),
              fontSize = 18.sp,
              fontWeight = FontWeight.Bold,
              color = MaterialTheme.colorScheme.onSurface,
              textAlign = TextAlign.Center,
            )
            Spacer(modifier = Modifier.height(8.dp))
            Text(
              text = stringResource(R.string.wrapper_error_message),
              fontSize = 14.sp,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              textAlign = TextAlign.Center,
            )
            Spacer(modifier = Modifier.height(16.dp))
            Button(
              onClick = {
                hasPageError = false
                isPageReady = false
                reloadGeneration += 1
              },
              colors = ButtonDefaults.buttonColors(containerColor = EmeraldPrimary),
              modifier = Modifier.testTag("error_retry_button"),
            ) {
              Text(text = stringResource(R.string.wrapper_error_retry), fontWeight = FontWeight.Bold)
            }
          }
        }
      }
    }

    if (showExitConfirmDialog) {
      AlertDialog(
        onDismissRequest = { showExitConfirmDialog = false },
        title = {
          Text(
            text = stringResource(R.string.exit_confirm_title),
            fontWeight = FontWeight.Bold,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
          )
        },
        text = {
          Text(
            text = stringResource(R.string.exit_confirm_message),
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
          )
        },
        confirmButton = {
          Button(
            onClick = {
              showExitConfirmDialog = false
              onExitRequested()
            },
            colors = ButtonDefaults.buttonColors(containerColor = EmeraldPrimary),
            modifier = Modifier.testTag("exit_confirm_button"),
          ) {
            Text(text = stringResource(R.string.exit_confirm_leave), fontWeight = FontWeight.Bold)
          }
        },
        dismissButton = {
          TextButton(
            onClick = { showExitConfirmDialog = false },
            modifier = Modifier.testTag("exit_stay_button"),
          ) {
            Text(text = stringResource(R.string.exit_confirm_stay), fontWeight = FontWeight.Bold)
          }
        },
      )
    }
  }
}

class AndroidAppBridge(
  private val context: Context,
  private val webView: WebView,
  private val ioExecutor: java.util.concurrent.ExecutorService,
  private val onRequestLegacyCreateImage: (ByteArray, String, (Boolean, String) -> Unit) -> Unit,
  private val onRequestCreateBackup: (ByteArray, String, (Boolean, String) -> Unit) -> Unit,
  private val onRequestPickBackup: ((Boolean, String) -> Unit) -> Unit,
  private val onRequestCaptureInvoicePhoto: ((Boolean, String) -> Unit) -> Unit = { _ -> },
  private val onRequestPickInvoicePhoto: ((Boolean, String) -> Unit) -> Unit = { _ -> },
  private val onRequestPickMultipleInvoicePhotos: (String) -> Unit = { _ -> },
  private val onAppReady: () -> Unit = {},
  private val onDarkThemeChanged: (Boolean) -> Unit = {},
) {
  private val incomingTransfers = ConcurrentHashMap<String, StringBuilder>()
  private val pendingLargeResults = sharedLargeBridgeResults

  @JavascriptInterface
  fun notifyAppReady() {
    onAppReady()
  }

  @JavascriptInterface
  fun setDarkThemeAppearance(isDark: Boolean) {
    onDarkThemeChanged(isDark)
  }

  @JavascriptInterface
  fun beginLargeTransfer(transferId: String?): Boolean {
    val id = transferId?.trim().orEmpty()
    if (id.isEmpty()) return false
    if (incomingTransfers.size > 6) {
      incomingTransfers.clear()
    }
    incomingTransfers[id] = StringBuilder()
    return true
  }

  @JavascriptInterface
  fun abortLargeTransfer(transferId: String?): Boolean {
    val id = transferId?.trim().orEmpty()
    if (id.isEmpty()) return false
    return incomingTransfers.remove(id) != null
  }

  @JavascriptInterface
  fun appendLargeTransferChunk(transferId: String?, chunk: String?): Boolean {
    val id = transferId?.trim().orEmpty()
    val sb = incomingTransfers[id] ?: return false
    if (!chunk.isNullOrEmpty()) sb.append(chunk)
    return true
  }

  @JavascriptInterface
  fun finishSaveBackupTransfer(transferId: String?, fileName: String?, callbackId: String?): Boolean {
    val content = incomingTransfers.remove(transferId?.trim().orEmpty())?.toString()
    return saveBackupFile(content, fileName, callbackId)
  }

  @JavascriptInterface
  fun finishShareBackupTransfer(transferId: String?, fileName: String?, callbackId: String?): Boolean {
    val content = incomingTransfers.remove(transferId?.trim().orEmpty())?.toString()
    return shareBackupFile(content, fileName, callbackId)
  }

  @JavascriptInterface
  fun finishSaveBackupZipTransfer(transferId: String?, fileName: String?, callbackId: String?): Boolean {
    val content = incomingTransfers.remove(transferId?.trim().orEmpty())?.toString()
    return saveBackupZipFile(content, fileName, callbackId)
  }

  @JavascriptInterface
  fun finishShareBackupZipTransfer(transferId: String?, fileName: String?, callbackId: String?): Boolean {
    val content = incomingTransfers.remove(transferId?.trim().orEmpty())?.toString()
    return shareBackupZipFile(content, fileName, callbackId)
  }

  @JavascriptInterface
  fun finishSaveInvoiceImageTransfer(transferId: String?, fileName: String?, callbackId: String?): Boolean {
    val content = incomingTransfers.remove(transferId?.trim().orEmpty())?.toString()
    return saveInvoiceImage(content, fileName, callbackId)
  }

  @JavascriptInterface
  fun finishShareInvoiceImageTransfer(
    transferId: String?,
    title: String?,
    fileName: String?,
    callbackId: String?,
  ): Boolean {
    val content = incomingTransfers.remove(transferId?.trim().orEmpty())?.toString()
    return shareInvoiceImage(content, title, fileName, callbackId)
  }

  @JavascriptInterface
  fun finishShareNoteBundleTransfer(transferId: String?, callbackId: String?): Boolean {
    val content = incomingTransfers.remove(transferId?.trim().orEmpty())?.toString()
    return shareNoteBundle(content, callbackId)
  }

  @JavascriptInterface
  fun readBridgeResultChunk(token: String?, start: Int, end: Int): String {
    val data = pendingLargeResults[token?.trim().orEmpty()] ?: return ""
    val s = start.coerceIn(0, data.length)
    val e = end.coerceIn(s, data.length)
    return data.substring(s, e)
  }

  @JavascriptInterface
  fun releaseBridgeResult(token: String?): Boolean {
    return pendingLargeResults.remove(token?.trim().orEmpty()) != null
  }

  @JavascriptInterface
  fun isWrappedAndroidApp(): Boolean = true

  @JavascriptInterface
  fun getAppVersion(): String = "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})"

  @JavascriptInterface
  fun getAppDiagnosticInfo(): String {
    val sha1Hex = readSigningCertSha1Hex(context)
    val shortSha = if (sha1Hex.length >= 12) sha1Hex.take(12).uppercase() else "UNKNOWN"
    val isUnifiedDebug = sha1Hex.equals(UNIFIED_DEBUG_SHA1_HEX, ignoreCase = true)
    return JSONObject()
      .put("applicationId", context.packageName)
      .put("versionName", BuildConfig.VERSION_NAME)
      .put("versionCode", BuildConfig.VERSION_CODE)
      .put("signatureSha1", sha1Hex.uppercase())
      .put("signatureShort", shortSha)
      .put("signingType", if (isUnifiedDebug) "Debug Unified" else "Custom Keystore")
      .toString()
  }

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
    val writeAction = {
      val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
      if (clipboard != null) {
        clipboard.setPrimaryClip(ClipData.newPlainText("SmartNotes80mm", safeText))
        true
      } else {
        false
      }
    }
    return try {
      if (Looper.myLooper() == Looper.getMainLooper()) {
        writeAction()
      } else {
        val result = AtomicBoolean(false)
        val latch = CountDownLatch(1)
        Handler(Looper.getMainLooper()).post {
          try {
            result.set(writeAction())
          } catch (_: Exception) {
            result.set(false)
          } finally {
            latch.countDown()
          }
        }
        latch.await(1500, TimeUnit.MILLISECONDS)
        result.get()
      }
    } catch (_: Exception) {
      false
    }
  }

  @JavascriptInterface
  fun readFromClipboard(): String {
    val readAction = {
      val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
      val clip = clipboard?.primaryClip
      if (clip != null && clip.itemCount > 0) {
        clip.getItemAt(0).coerceToText(context)?.toString().orEmpty()
      } else {
        ""
      }
    }
    return try {
      if (Looper.myLooper() == Looper.getMainLooper()) {
        readAction()
      } else {
        val result = AtomicReference("")
        val latch = CountDownLatch(1)
        Handler(Looper.getMainLooper()).post {
          try {
            result.set(readAction())
          } catch (_: Exception) {
            result.set("")
          } finally {
            latch.countDown()
          }
        }
        latch.await(1500, TimeUnit.MILLISECONDS)
        result.get()
      }
    } catch (_: Exception) {
      ""
    }
  }

  @JavascriptInterface
  fun printThermal58mm(payloadJson: String?): Boolean = printThermalReceipt(payloadJson, 58)

  @JavascriptInterface
  fun printThermal80mm(payloadJson: String?): Boolean = printThermalReceipt(payloadJson, 80)

  @JavascriptInterface
  fun printThermalReceipt(payloadJson: String?, paperWidthMm: Int): Boolean {
    val receipt = ThermalReceiptPayload.fromJson(payloadJson) ?: return false
    val normalizedMm = if (paperWidthMm >= 70) 80 else 58
    return try {
      webView.post {
        val printManager = context.getSystemService(Context.PRINT_SERVICE) as? PrintManager
          ?: return@post
        val safeTitle = receipt.title.trim().ifEmpty { "إيصال_نواقص_العزي" }
        val sanitizedJobName = safeTitle.replace(Regex("[\\\\/:*?\"<>|]"), "_").take(40)
        val adapter = ThermalPrintDocumentAdapter(sanitizedJobName, receipt, normalizedMm)
        val exactHeightMm = adapter.measuredHeightMm.coerceIn(20, 1400)
        // 58mm = 2283 mils, 80mm = 3150 mils
        val widthMils = if (normalizedMm == 80) 3150 else 2283
        val heightMils = ((exactHeightMm / 25.4f) * 1000f).roundToInt().coerceAtLeast(787)
        val receiptMediaSize =
          PrintAttributes.MediaSize(
            if (normalizedMm == 80) "THERMAL_RECEIPT_80MM" else "THERMAL_RECEIPT_58MM",
            if (normalizedMm == 80) "إيصال حراري 80mm" else "إيصال حراري 58mm",
            widthMils,
            heightMils,
          )
        val printAttributes =
          PrintAttributes.Builder()
            .setMediaSize(receiptMediaSize)
            .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
            .setColorMode(PrintAttributes.COLOR_MODE_MONOCHROME)
            .build()
        printManager.print(sanitizedJobName, adapter, printAttributes)
      }
      true
    } catch (_: Exception) {
      false
    }
  }

  @JavascriptInterface
  fun printReceipt(): Boolean = printReceiptWithPaper(null, 60, 58)

  @JavascriptInterface
  fun printReceiptWithSize(title: String?, heightMm: Int): Boolean =
    printReceiptWithPaper(title, heightMm, 58)

  @JavascriptInterface
  fun printReceiptWithPaper(title: String?, heightMm: Int, paperWidthMm: Int): Boolean {
    val normalizedMm = if (paperWidthMm >= 70) 80 else 58
    return try {
      webView.post {
        val printManager = context.getSystemService(Context.PRINT_SERVICE) as? PrintManager
          ?: return@post
        val safeTitle = title?.trim().orEmpty().ifEmpty { "إيصال_نواقص_العزي" }
        val sanitizedJobName = safeTitle.replace(Regex("[\\\\/:*?\"<>|]"), "_").take(40)
        val clampedMm = heightMm.coerceIn(20, 1400)
        val widthMils = if (normalizedMm == 80) 3150 else 2283
        val heightMils = ((clampedMm / 25.4f) * 1000f).roundToInt().coerceAtLeast(787)
        val receiptMediaSize =
          PrintAttributes.MediaSize(
            if (normalizedMm == 80) "THERMAL_RECEIPT_80MM" else "THERMAL_RECEIPT_58MM",
            if (normalizedMm == 80) "إيصال حراري 80mm" else "إيصال حراري 58mm",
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
  fun captureInvoicePhoto(callbackId: String?): Boolean {
    onRequestCaptureInvoicePhoto { ok, dataUrlOrMessage ->
      notifyImageResult(callbackId, ok, dataUrlOrMessage)
    }
    return true
  }

  @JavascriptInterface
  fun pickInvoicePhoto(callbackId: String?): Boolean {
    onRequestPickInvoicePhoto { ok, dataUrlOrMessage ->
      notifyImageResult(callbackId, ok, dataUrlOrMessage)
    }
    return true
  }

  @JavascriptInterface
  fun pickMultipleInvoicePhotos(callbackId: String?): Boolean {
    val id = callbackId?.trim().orEmpty()
    if (id.isEmpty()) return false
    onRequestPickMultipleInvoicePhotos(id)
    return true
  }

  @JavascriptInterface
  fun saveInternalInvoiceFile(invoiceId: String?, arg2: String?, arg3: String?): String {
    val safeId =
      invoiceId
        ?.trim()
        .orEmpty()
        .replace(Regex("[^a-zA-Z0-9_-]"), "")
        .take(64)
    if (safeId.isEmpty()) return ""
    val base64DataUrl = if (arg2?.startsWith("data:") == true) arg2 else (if (arg3?.startsWith("data:") == true) arg3 else arg2)
    val kind = if (arg3?.startsWith("data:") == true) arg2 else arg3
    val safeKind = if (kind?.trim().equals("thumb", ignoreCase = true)) "thumb" else "hd"
    val decoded = decodeImageDataUrl(base64DataUrl) ?: return ""
    val (bytes, _, ext) = decoded
    return try {
      val dir = File(context.filesDir, LOCAL_INVOICES_DIR).apply { mkdirs() }
      val fileName = "${safeId}_${safeKind}.$ext"
      val tmpFile = File(dir, "$fileName.tmp")
      val outFile = File(dir, fileName)
      tmpFile.outputStream().use { out ->
        out.write(bytes)
        out.flush()
      }
      if (outFile.exists()) outFile.delete()
      if (!tmpFile.renameTo(outFile)) {
        outFile.outputStream().use { out ->
          out.write(bytes)
          out.flush()
        }
        tmpFile.delete()
      }
      "$LOCAL_INVOICES_PREFIX$fileName?v=${System.currentTimeMillis()}"
    } catch (_: Exception) {
      ""
    }
  }

  @JavascriptInterface
  fun deleteInternalInvoiceFiles(invoiceId: String?): Boolean {
    val safeId =
      invoiceId
        ?.trim()
        .orEmpty()
        .replace(Regex("[^a-zA-Z0-9_-]"), "")
        .take(64)
    if (safeId.isEmpty()) return false
    return try {
      val dir = File(context.filesDir, LOCAL_INVOICES_DIR)
      if (!dir.exists()) return true
      var deletedAny = false
      listOf("hd", "thumb").forEach { kind ->
        listOf("jpg", "png").forEach { ext ->
          val f = File(dir, "${safeId}_${kind}.$ext")
          if (f.exists() && f.delete()) deletedAny = true
        }
      }
      deletedAny
    } catch (_: Exception) {
      false
    }
  }

  @JavascriptInterface
  fun saveReceiptImage(base64DataUrl: String?, fileName: String?, callbackId: String?): Boolean {
    val decoded = resolveImageSourceToBytes(base64DataUrl)
    if (decoded == null) {
      notifyImageResult(callbackId, false, "تعذر قراءة بيانات الصورة")
      return false
    }
    val (bytes, mimeType, ext) = decoded
    val safeName = sanitizeExtensionFileName(fileName, ext, "shortage_hd_${System.currentTimeMillis()}")
    return saveFileToAppDownloadsSubfolder(
      bytes = bytes,
      fileName = safeName,
      mimeType = mimeType,
      subfolder = FOLDER_SHORTAGES_IMAGES,
      successMessage = "تم حفظ صورة النواقص HD في Download/$APP_ROOT_DOWNLOAD_FOLDER/$FOLDER_SHORTAGES_IMAGES",
      callbackId = callbackId,
      fallbackLegacy = {
        onRequestLegacyCreateImage(bytes, safeName) { ok, msg ->
          notifyImageResult(callbackId, ok, msg)
        }
      },
    )
  }

  @JavascriptInterface
  fun saveInvoiceImage(base64DataUrl: String?, fileName: String?, callbackId: String?): Boolean {
    val decoded = resolveImageSourceToBytes(base64DataUrl)
    if (decoded == null) {
      notifyImageResult(callbackId, false, "تعذر قراءة بيانات صورة الفاتورة")
      return false
    }
    val (bytes, mimeType, ext) = decoded
    val safeName = sanitizeExtensionFileName(fileName, ext, "invoice_hd_${System.currentTimeMillis()}")
    return saveFileToAppDownloadsSubfolder(
      bytes = bytes,
      fileName = safeName,
      mimeType = mimeType,
      subfolder = FOLDER_INVOICES_IMAGES,
      successMessage = "تم حفظ صورة الفاتورة HD في Download/$APP_ROOT_DOWNLOAD_FOLDER/$FOLDER_INVOICES_IMAGES",
      callbackId = callbackId,
      fallbackLegacy = {
        onRequestLegacyCreateImage(bytes, safeName) { ok, msg ->
          notifyImageResult(callbackId, ok, msg)
        }
      },
    )
  }

  private fun saveFileToAppDownloadsSubfolder(
    bytes: ByteArray,
    fileName: String,
    mimeType: String,
    subfolder: String,
    successMessage: String,
    callbackId: String?,
    fallbackLegacy: () -> Unit,
  ): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      ioExecutor.execute {
        val resolver = context.contentResolver
        val relativeFolder = "${Environment.DIRECTORY_DOWNLOADS}/$APP_ROOT_DOWNLOAD_FOLDER/$subfolder"
        val values =
          ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, fileName)
            put(MediaStore.Downloads.MIME_TYPE, mimeType)
            put(MediaStore.Downloads.RELATIVE_PATH, relativeFolder)
            put(MediaStore.Downloads.IS_PENDING, 1)
          }
        var insertedUri: Uri? = null
        try {
          insertedUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
          if (insertedUri == null) {
            notifyImageResult(callbackId, false, "تعذر إنشاء الملف داخل مجلد التنزيلات")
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
            notifyImageResult(callbackId, false, "تعذر كتابة الملف")
            return@execute
          }
          values.clear()
          values.put(MediaStore.Downloads.IS_PENDING, 0)
          resolver.update(insertedUri, values, null, null)
          notifyImageResult(callbackId, true, successMessage)
        } catch (_: Exception) {
          insertedUri?.let { runCatching { resolver.delete(it, null, null) } }
          notifyImageResult(callbackId, false, "حدث خطأ أثناء حفظ الملف")
        }
      }
    } else {
      fallbackLegacy()
    }
    return true
  }

  @JavascriptInterface
  fun shareReceiptImage(
    base64DataUrl: String?,
    title: String?,
    fileName: String?,
    callbackId: String?,
  ): Boolean = shareImageDataUrl(base64DataUrl, title, fileName, callbackId, "مشاركة صورة إيصال")

  @JavascriptInterface
  fun shareInvoiceImage(
    base64DataUrl: String?,
    title: String?,
    fileName: String?,
    callbackId: String?,
  ): Boolean = shareImageDataUrl(base64DataUrl, title, fileName, callbackId, "مشاركة صورة فاتورة HD")

  private fun shareImageDataUrl(
    base64DataUrl: String?,
    title: String?,
    fileName: String?,
    callbackId: String?,
    defaultTitle: String,
  ): Boolean {
    val decoded = resolveImageSourceToBytes(base64DataUrl)
    if (decoded == null) {
      notifyImageResult(callbackId, false, "تعذر تجهيز الصورة للمشاركة")
      return false
    }
    val (bytes, mimeType, ext) = decoded
    val safeName = sanitizeExtensionFileName(fileName, ext, "image_hd_${System.currentTimeMillis()}")
    val safeTitle = title?.trim().orEmpty().ifEmpty { defaultTitle }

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
                type = mimeType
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
            notifyImageResult(callbackId, true, "تم فتح مشاركة الصورة HD")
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
  fun shareNoteBundle(bundleJson: String?, callbackId: String?): Boolean {
    val raw = bundleJson?.trim().orEmpty()
    if (raw.isEmpty()) {
      notifyImageResult(callbackId, false, "لا توجد بيانات صالحة للمشاركة")
      return false
    }
    val parsed =
      try {
        JSONObject(raw)
      } catch (_: Exception) {
        notifyImageResult(callbackId, false, "تعذر قراءة حزمة المشاركة")
        return false
      }
    val safeTitle = parsed.optString("title", "مشاركة ملاحظة").trim().ifEmpty { "مشاركة ملاحظة" }
    val safeText = parsed.optString("text", "").trim()
    val imagesArr = parsed.optJSONArray("images")

    if (imagesArr == null || imagesArr.length() == 0) {
      if (safeText.isEmpty()) {
        notifyImageResult(callbackId, false, "لا يوجد محتوى للمشاركة")
        return false
      }
      val ok = shareText(safeTitle, safeText)
      notifyImageResult(callbackId, ok, if (ok) "تم فتح نافذة المشاركة" else "تعذر فتح المشاركة")
      return ok
    }

    ioExecutor.execute {
      try {
        val receiptsDir = File(context.cacheDir, "receipts").apply { mkdirs() }
        val cutoffMs = System.currentTimeMillis() - 3_600_000L
        receiptsDir.listFiles()?.forEach { oldFile ->
          if (oldFile.lastModified() < cutoffMs) {
            runCatching { oldFile.delete() }
          }
        }

        val uris = ArrayList<Uri>()
        var clipData: ClipData? = null
        val maxImages = imagesArr.length().coerceAtMost(20)
        for (i in 0 until maxImages) {
          val item = imagesArr.optJSONObject(i) ?: continue
          val decoded = resolveImageSourceToBytes(item.optString("dataUrl", "")) ?: continue
          val (bytes, _, ext) = decoded
          val safeName =
            sanitizeExtensionFileName(
              item.optString("fileName", ""),
              ext,
              "note_invoice_${System.currentTimeMillis()}_${i + 1}",
            )
          val imgFile = File(receiptsDir, safeName)
          imgFile.outputStream().use { out ->
            out.write(bytes)
            out.flush()
          }
          val uri =
            FileProvider.getUriForFile(
              context,
              "${context.packageName}.fileprovider",
              imgFile,
            )
          uris.add(uri)
          clipData =
            if (clipData == null) {
              ClipData.newUri(context.contentResolver, safeTitle, uri)
            } else {
              clipData.apply { addItem(ClipData.Item(uri)) }
            }
        }

        if (uris.isEmpty()) {
          if (safeText.isNotEmpty()) {
            val ok = shareText(safeTitle, safeText)
            notifyImageResult(callbackId, ok, if (ok) "تم فتح مشاركة النص" else "تعذر فتح المشاركة")
          } else {
            notifyImageResult(callbackId, false, "تعذر تجهيز صور الملاحظة للمشاركة")
          }
          return@execute
        }

        webView.post {
          try {
            val shareIntent =
              if (uris.size == 1) {
                Intent(Intent.ACTION_SEND).apply {
                  type = "image/*"
                  putExtra(Intent.EXTRA_STREAM, uris[0])
                  putExtra(Intent.EXTRA_SUBJECT, safeTitle)
                  if (safeText.isNotEmpty()) putExtra(Intent.EXTRA_TEXT, safeText)
                  this.clipData = clipData
                  addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
              } else {
                Intent(Intent.ACTION_SEND_MULTIPLE).apply {
                  type = "image/*"
                  putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
                  putExtra(Intent.EXTRA_SUBJECT, safeTitle)
                  if (safeText.isNotEmpty()) putExtra(Intent.EXTRA_TEXT, safeText)
                  this.clipData = clipData
                  addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
              }
            val chooser =
              Intent.createChooser(shareIntent, safeTitle).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
              }
            context.startActivity(chooser)
            notifyImageResult(callbackId, true, "تم فتح مشاركة الملاحظة مع ${uris.size} صور")
          } catch (_: Exception) {
            notifyImageResult(callbackId, false, "تعذر فتح نافذة المشاركة الجماعية")
          }
        }
      } catch (_: Exception) {
        notifyImageResult(callbackId, false, "تعذر تجهيز المرفقات للمشاركة")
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
    return saveFileToAppDownloadsSubfolder(
      bytes = bytes,
      fileName = safeName,
      mimeType = "application/json",
      subfolder = FOLDER_BACKUPS,
      successMessage = "تم حفظ النسخة الاحتياطية في Download/$APP_ROOT_DOWNLOAD_FOLDER/$FOLDER_BACKUPS",
      callbackId = callbackId,
      fallbackLegacy = {
        onRequestCreateBackup(bytes, safeName) { ok, msg ->
          notifyImageResult(callbackId, ok, msg)
        }
      },
    )
  }

  @JavascriptInterface
  fun listAppFolderBackupsJson(): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return "[]"
    return try {
      val resolver = context.contentResolver
      val projection =
        arrayOf(
          MediaStore.Downloads._ID,
          MediaStore.Downloads.DISPLAY_NAME,
          MediaStore.Downloads.SIZE,
          MediaStore.Downloads.DATE_MODIFIED,
        )
      val selection = "${MediaStore.Downloads.RELATIVE_PATH} LIKE ?"
      val selectionArgs = arrayOf("%$APP_ROOT_DOWNLOAD_FOLDER/$FOLDER_BACKUPS%")
      val sortOrder = "${MediaStore.Downloads.DATE_MODIFIED} DESC"
      val arr = JSONArray()
      resolver.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, projection, selection, selectionArgs, sortOrder)?.use { cursor ->
        val idCol = cursor.getColumnIndexOrThrow(MediaStore.Downloads._ID)
        val nameCol = cursor.getColumnIndexOrThrow(MediaStore.Downloads.DISPLAY_NAME)
        val sizeCol = cursor.getColumnIndexOrThrow(MediaStore.Downloads.SIZE)
        val modCol = cursor.getColumnIndexOrThrow(MediaStore.Downloads.DATE_MODIFIED)
        while (cursor.moveToNext() && arr.length() < 25) {
          val id = cursor.getLong(idCol)
          val name = cursor.getString(nameCol) ?: continue
          val lower = name.lowercase()
          if (!lower.endsWith(".json") && !lower.endsWith(".zip")) continue
          val itemUri = ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, id)
          arr.put(
            JSONObject()
              .put("uri", itemUri.toString())
              .put("name", name)
              .put("size", cursor.getLong(sizeCol))
              .put("modifiedAt", cursor.getLong(modCol) * 1000L)
          )
        }
      }
      arr.toString()
    } catch (_: Exception) {
      "[]"
    }
  }

  @JavascriptInterface
  fun readBackupContentUri(uriStr: String?, callbackId: String?): Boolean {
    val raw = uriStr?.trim().orEmpty()
    val parsed = runCatching { Uri.parse(raw) }.getOrNull()
    if (parsed == null || parsed.scheme != "content" || parsed.authority != MediaStore.AUTHORITY) {
      notifyImageResult(callbackId, false, "رابط الملف غير صالح")
      return false
    }
    ioExecutor.execute {
      try {
        val rawBytes =
          context.contentResolver.openInputStream(parsed)?.use { stream ->
            stream.readBytes()
          }
        if (rawBytes == null || rawBytes.isEmpty()) {
          notifyImageResult(callbackId, false, "ملف النسخة الاحتياطية فارغ")
        } else {
          val resolved = extractBackupJsonFromBytes(rawBytes)
          if (resolved.isNullOrBlank()) {
            notifyImageResult(callbackId, false, "ملف النسخة الاحتياطية غير صالح")
          } else {
            notifyImageResult(callbackId, true, resolved)
          }
        }
      } catch (_: Exception) {
        notifyImageResult(callbackId, false, "تعذر قراءة ملف النسخة الاحتياطية")
      }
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
  fun saveBackupZipFile(jsonContent: String?, fileName: String?, callbackId: String?): Boolean {
    val content = jsonContent.orEmpty()
    if (content.isBlank()) {
      notifyImageResult(callbackId, false, "لا توجد بيانات صالحة لضغط النسخة الاحتياطية")
      return false
    }
    val safeName = sanitizeExtensionFileName(fileName, "zip", "AlEzzi_Notes_Backup")
    ioExecutor.execute {
      val zipBytes = buildBackupZipBytes(content)
      if (zipBytes == null || zipBytes.isEmpty()) {
        notifyImageResult(callbackId, false, "تعذر ضغط ملف النسخة الاحتياطية (ZIP)")
        return@execute
      }
      saveFileToAppDownloadsSubfolder(
        bytes = zipBytes,
        fileName = safeName,
        mimeType = "application/zip",
        subfolder = FOLDER_BACKUPS,
        successMessage = "تم حفظ النسخة المضغوطة (ZIP) في Download/$APP_ROOT_DOWNLOAD_FOLDER/$FOLDER_BACKUPS",
        callbackId = callbackId,
        fallbackLegacy = {
          onRequestCreateBackup(zipBytes, safeName) { ok, msg ->
            notifyImageResult(callbackId, ok, msg)
          }
        },
      )
    }
    return true
  }

  @JavascriptInterface
  fun shareBackupZipFile(jsonContent: String?, fileName: String?, callbackId: String?): Boolean {
    val content = jsonContent.orEmpty()
    if (content.isBlank()) {
      notifyImageResult(callbackId, false, "لا توجد بيانات صالحة لمشاركة النسخة المضغوطة")
      return false
    }
    val safeName = sanitizeExtensionFileName(fileName, "zip", "AlEzzi_Notes_Backup")
    ioExecutor.execute {
      try {
        val zipBytes = buildBackupZipBytes(content)
        if (zipBytes == null || zipBytes.isEmpty()) {
          notifyImageResult(callbackId, false, "تعذر ضغط ملف النسخة الاحتياطية")
          return@execute
        }
        val receiptsDir = File(context.cacheDir, "receipts").apply { mkdirs() }
        val backupFile = File(receiptsDir, safeName)
        backupFile.outputStream().use { out ->
          out.write(zipBytes)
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
                type = "application/zip"
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_SUBJECT, "نسخة احتياطية مضغوطة (ZIP) - نواقص العزي")
                clipData = ClipData.newUri(context.contentResolver, safeName, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
              }
            val chooser =
              Intent.createChooser(shareIntent, "مشاركة النسخة المضغوطة (ZIP)").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
              }
            context.startActivity(chooser)
            notifyImageResult(callbackId, true, "تم فتح مشاركة النسخة المضغوطة (ZIP)")
          } catch (_: Exception) {
            notifyImageResult(callbackId, false, "تعذر فتح نافذة مشاركة ملف ZIP")
          }
        }
      } catch (_: Exception) {
        notifyImageResult(callbackId, false, "تعذر تجهيز ملف النسخة المضغوطة")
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

  private fun buildBackupZipBytes(rawJson: String): ByteArray? =
    buildBackupZipBytesFromResolver(rawJson) { src -> resolveImageSourceToBytes(src) }

  internal fun resolveImageSourceToBytes(source: String?): Triple<ByteArray, String, String>? {
    val raw = source?.trim().orEmpty()
    if (raw.isEmpty()) return null
    if (raw.startsWith(LOCAL_INVOICES_PREFIX) || raw.startsWith("local-invoices/")) {
      val rawName = raw.substringAfterLast('/')
      val fileName = rawName.substringBefore('?').substringBefore('#')
      if (fileName.isBlank() || fileName.contains("..")) return null
      val dir = File(context.filesDir, LOCAL_INVOICES_DIR)
      val target = File(dir, fileName)
      return try {
        if (!target.canonicalPath.startsWith(dir.canonicalPath) || !target.exists()) {
          null
        } else {
          val bytes = target.readBytes()
          val lower = fileName.lowercase()
          val isPng = lower.endsWith(".png")
          if (bytes.isEmpty()) null else Triple(bytes, if (isPng) "image/png" else "image/jpeg", if (isPng) "png" else "jpg")
        }
      } catch (_: Exception) {
        null
      }
    }
    return decodeImageDataUrl(raw)
  }

  private fun decodeImageDataUrl(base64DataUrl: String?): Triple<ByteArray, String, String>? {
    val raw = base64DataUrl?.trim().orEmpty()
    if (raw.isEmpty()) return null
    val commaIdx = raw.indexOf(',')
    val header = if (commaIdx >= 0) raw.substring(0, commaIdx).lowercase() else ""
    val isJpeg = header.contains("image/jpeg") || header.contains("image/jpg")
    val mimeType = if (isJpeg) "image/jpeg" else "image/png"
    val ext = if (isJpeg) "jpg" else "png"
    val base64Part = if (commaIdx >= 0) raw.substring(commaIdx + 1) else raw
    return try {
      val decoded = Base64.decode(base64Part, Base64.DEFAULT)
      if (decoded.isEmpty()) null else Triple(decoded, mimeType, ext)
    } catch (_: Exception) {
      null
    }
  }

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
    val outgoing =
      if (success && message.length > 220_000) {
        if (pendingLargeResults.size > 6) {
          pendingLargeResults.clear()
        }
        val token = UUID.randomUUID().toString()
        pendingLargeResults[token] = message
        "__CHUNKED_RESULT__:$token:${message.length}"
      } else {
        message
      }
    val js =
      "window.onAndroidImageResult && window.onAndroidImageResult(" +
        "${JSONObject.quote(callbackId)}, $success, ${JSONObject.quote(outgoing)});"
    webView.post { webView.evaluateJavascript(js, null) }
  }
}

private fun decodeFileToOrientedJpegDataUrl(file: File, maxDim: Int): String? {
  fun attempt(targetMaxDim: Int): String? {
    val exifOrientation =
      runCatching {
        ExifInterface(file.absolutePath).getAttributeInt(
          ExifInterface.TAG_ORIENTATION,
          ExifInterface.ORIENTATION_NORMAL,
        )
      }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)

    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.absolutePath, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

    val sampleSize = calculateInSampleSize(bounds.outWidth, bounds.outHeight, targetMaxDim)
    val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
    val rawBitmap = BitmapFactory.decodeFile(file.absolutePath, decodeOpts) ?: return null
    return encodeOrientedBitmapToDataUrl(rawBitmap, exifOrientation, targetMaxDim)
  }

  return try {
    attempt(maxDim)
  } catch (_: OutOfMemoryError) {
    runCatching { attempt(min(maxDim, 1280)) }.getOrNull()
  } catch (_: Throwable) {
    null
  }
}

private fun decodeUriToOrientedJpegDataUrl(context: Context, uri: Uri, maxDim: Int): String? {
  fun attempt(targetMaxDim: Int): String? {
    val resolver = context.contentResolver
    val exifOrientation =
      resolver.openInputStream(uri)?.use { stream ->
        runCatching {
          ExifInterface(stream).getAttributeInt(
            ExifInterface.TAG_ORIENTATION,
            ExifInterface.ORIENTATION_NORMAL,
          )
        }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)
      } ?: ExifInterface.ORIENTATION_NORMAL

    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(uri)?.use { stream ->
      BitmapFactory.decodeStream(stream, null, bounds)
    }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

    val sampleSize = calculateInSampleSize(bounds.outWidth, bounds.outHeight, targetMaxDim)
    val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
    val rawBitmap =
      resolver.openInputStream(uri)?.use { stream ->
        BitmapFactory.decodeStream(stream, null, decodeOpts)
      } ?: return null

    return encodeOrientedBitmapToDataUrl(rawBitmap, exifOrientation, targetMaxDim)
  }

  return try {
    attempt(maxDim)
  } catch (_: OutOfMemoryError) {
    runCatching { attempt(min(maxDim, 1280)) }.getOrNull()
  } catch (_: Throwable) {
    null
  }
}

private fun calculateInSampleSize(width: Int, height: Int, maxDim: Int): Int {
  var inSampleSize = 1
  var longest = max(width, height)
  while (longest / inSampleSize > maxDim) {
    inSampleSize *= 2
  }
  return max(1, inSampleSize)
}

private fun encodeOrientedBitmapToDataUrl(rawBitmap: Bitmap, exifOrientation: Int, maxDim: Int): String? {
  var rotated: Bitmap? = null
  var scaled: Bitmap? = null
  return try {
    val matrix = Matrix()
    when (exifOrientation) {
      ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
      ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
      ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
      ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
      ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
      ExifInterface.ORIENTATION_TRANSPOSE -> {
        matrix.postRotate(90f)
        matrix.postScale(-1f, 1f)
      }
      ExifInterface.ORIENTATION_TRANSVERSE -> {
        matrix.postRotate(270f)
        matrix.postScale(-1f, 1f)
      }
    }
    rotated =
      if (!matrix.isIdentity) {
        Bitmap.createBitmap(rawBitmap, 0, 0, rawBitmap.width, rawBitmap.height, matrix, true)
      } else {
        rawBitmap
      }
    val longest = max(rotated.width, rotated.height)
    scaled =
      if (longest > maxDim) {
        val ratio = maxDim.toFloat() / longest.toFloat()
        val targetW = max(1, (rotated.width * ratio).roundToInt())
        val targetH = max(1, (rotated.height * ratio).roundToInt())
        Bitmap.createScaledBitmap(rotated, targetW, targetH, true)
      } else {
        rotated
      }
    val baos = ByteArrayOutputStream()
    var quality = 90
    scaled.compress(Bitmap.CompressFormat.JPEG, quality, baos)
    while (baos.size() > 480_000 && quality > 72) {
      baos.reset()
      quality -= 8
      scaled.compress(Bitmap.CompressFormat.JPEG, quality, baos)
    }
    val b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
    "data:image/jpeg;base64,$b64"
  } catch (_: Exception) {
    null
  } finally {
    if (scaled != null && scaled !== rotated && scaled !== rawBitmap) scaled.recycle()
    if (rotated != null && rotated !== rawBitmap) rotated.recycle()
    rawBitmap.recycle()
  }
}

private val sharedLargeBridgeResults = ConcurrentHashMap<String, String>()

private fun storeLargeMultiResult(payload: String): String {
  if (sharedLargeBridgeResults.size > 24) {
    sharedLargeBridgeResults.clear()
  }
  val token = UUID.randomUUID().toString()
  sharedLargeBridgeResults[token] = payload
  return "__CHUNKED_RESULT__:$token:${payload.length}"
}

private data class EncodedBatchPhoto(
  val hdDataUrl: String,
  val thumbDataUrl: String,
  val width: Int,
  val height: Int,
  val contentHash: String,
)

private fun decodeUriToEncodedBatchPhoto(
  context: Context,
  uri: Uri,
  hdMaxDim: Int,
  thumbMaxDim: Int,
): EncodedBatchPhoto? {
  fun attempt(targetMaxDim: Int): EncodedBatchPhoto? {
    val resolver = context.contentResolver
    val exifOrientation =
      resolver.openInputStream(uri)?.use { stream ->
        runCatching {
          ExifInterface(stream).getAttributeInt(
            ExifInterface.TAG_ORIENTATION,
            ExifInterface.ORIENTATION_NORMAL,
          )
        }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)
      } ?: ExifInterface.ORIENTATION_NORMAL

    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(uri)?.use { stream ->
      BitmapFactory.decodeStream(stream, null, bounds)
    }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

    val sampleSize = calculateInSampleSize(bounds.outWidth, bounds.outHeight, targetMaxDim)
    val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
    val rawBitmap =
      resolver.openInputStream(uri)?.use { stream ->
        BitmapFactory.decodeStream(stream, null, decodeOpts)
      } ?: return null

    var rotated: Bitmap? = null
    var hdScaled: Bitmap? = null
    var thumbScaled: Bitmap? = null
    return try {
      val matrix = Matrix()
      when (exifOrientation) {
        ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
        ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
        ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
        ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
        ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
        ExifInterface.ORIENTATION_TRANSPOSE -> {
          matrix.postRotate(90f)
          matrix.postScale(-1f, 1f)
        }
        ExifInterface.ORIENTATION_TRANSVERSE -> {
          matrix.postRotate(270f)
          matrix.postScale(-1f, 1f)
        }
      }
      rotated =
        if (!matrix.isIdentity) {
          Bitmap.createBitmap(rawBitmap, 0, 0, rawBitmap.width, rawBitmap.height, matrix, true)
        } else {
          rawBitmap
        }

      val longest = max(rotated.width, rotated.height)
      hdScaled =
        if (longest > targetMaxDim) {
          val ratio = targetMaxDim.toFloat() / longest.toFloat()
          Bitmap.createScaledBitmap(
            rotated,
            max(1, (rotated.width * ratio).roundToInt()),
            max(1, (rotated.height * ratio).roundToInt()),
            true,
          )
        } else {
          rotated
        }

      val hdBaos = ByteArrayOutputStream()
      var quality = 88
      hdScaled.compress(Bitmap.CompressFormat.JPEG, quality, hdBaos)
      while (hdBaos.size() > 420_000 && quality > 70) {
        hdBaos.reset()
        quality -= 8
        hdScaled.compress(Bitmap.CompressFormat.JPEG, quality, hdBaos)
      }
      val hdBytes = hdBaos.toByteArray()
      val hdDataUrl = "data:image/jpeg;base64,${Base64.encodeToString(hdBytes, Base64.NO_WRAP)}"

      val thumbScale = min(1f, thumbMaxDim.toFloat() / max(1, max(hdScaled.width, hdScaled.height)).toFloat())
      val tW = max(64, (hdScaled.width * thumbScale).roundToInt())
      val tH = max(64, (hdScaled.height * thumbScale).roundToInt())
      thumbScaled = Bitmap.createScaledBitmap(hdScaled, tW, tH, true)
      val thumbBaos = ByteArrayOutputStream()
      thumbScaled.compress(Bitmap.CompressFormat.JPEG, 78, thumbBaos)
      val thumbDataUrl =
        "data:image/jpeg;base64,${Base64.encodeToString(thumbBaos.toByteArray(), Base64.NO_WRAP)}"

      val digest = MessageDigest.getInstance("SHA-256").digest(hdBytes)
      val contentHash = digest.take(16).joinToString("") { "%02x".format(it) }

      EncodedBatchPhoto(
        hdDataUrl = hdDataUrl,
        thumbDataUrl = thumbDataUrl,
        width = hdScaled.width,
        height = hdScaled.height,
        contentHash = contentHash,
      )
    } catch (_: Exception) {
      null
    } finally {
      if (thumbScaled != null && thumbScaled !== hdScaled && thumbScaled !== rotated && thumbScaled !== rawBitmap) {
        thumbScaled.recycle()
      }
      if (hdScaled != null && hdScaled !== rotated && hdScaled !== rawBitmap) hdScaled.recycle()
      if (rotated != null && rotated !== rawBitmap) rotated.recycle()
      rawBitmap.recycle()
    }
  }

  return try {
    attempt(hdMaxDim)
  } catch (_: OutOfMemoryError) {
    runCatching { attempt(min(hdMaxDim, 1100)) }.getOrNull()
  } catch (_: Throwable) {
    null
  }
}

@Suppress("DEPRECATION")
private fun readSigningCertSha1Hex(context: Context): String {
  return try {
    val pm = context.packageManager
    val certBytes: ByteArray? =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        val info = pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
        val signingInfo = info.signingInfo
        val sig =
          if (signingInfo?.hasMultipleSigners() == true) {
            signingInfo.apkContentsSigners?.firstOrNull()
          } else {
            signingInfo?.signingCertificateHistory?.firstOrNull()
          }
        sig?.toByteArray()
      } else {
        val info = pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNATURES)
        info.signatures?.firstOrNull()?.toByteArray()
      }
    if (certBytes == null) {
      ""
    } else {
      val digest = MessageDigest.getInstance("SHA-1").digest(certBytes)
      digest.joinToString("") { "%02x".format(it) }
    }
  } catch (_: Exception) {
    ""
  }
}

data class ThermalRowItem(val qty: String, val name: String)

data class ThermalReceiptPayload(
  val storeName: String,
  val title: String,
  val serialNumber: Int,
  val dateText: String,
  val rightRows: List<ThermalRowItem>,
  val leftRows: List<ThermalRowItem>,
  val bodyText: String,
  val itemCount: Int,
  val totalQty: Int,
) {
  companion object {
    fun fromJson(rawJson: String?): ThermalReceiptPayload? {
      if (rawJson.isNullOrBlank()) return null
      return try {
        val obj = JSONObject(rawJson)
        fun parseRows(arr: JSONArray?): List<ThermalRowItem> {
          if (arr == null) return emptyList()
          val list = ArrayList<ThermalRowItem>(arr.length())
          for (i in 0 until arr.length()) {
            val rowObj = arr.optJSONObject(i) ?: continue
            val name = rowObj.optString("name", "").trim()
            val qty = rowObj.optString("qty", "").trim()
            if (name.isNotEmpty() || qty.isNotEmpty()) {
              list.add(ThermalRowItem(qty = qty.ifEmpty { "1" }, name = name))
            }
          }
          return list
        }
        ThermalReceiptPayload(
          storeName = obj.optString("storeName", "بقالة العزي").trim().ifEmpty { "بقالة العزي" },
          title = obj.optString("title", "ملاحظة").trim().ifEmpty { "ملاحظة" },
          serialNumber = obj.optInt("serialNumber", 1),
          dateText = obj.optString("dateText", "").trim(),
          rightRows = parseRows(obj.optJSONArray("rightRows")),
          leftRows = parseRows(obj.optJSONArray("leftRows")),
          bodyText = obj.optString("bodyText", "").trim(),
          itemCount = obj.optInt("itemCount", 0),
          totalQty = obj.optInt("totalQty", 0),
        )
      } catch (_: Exception) {
        null
      }
    }
  }
}

/**
 * محرك طباعة PDF متجه حقيقي بمقاسين: 58mm (384 نقطة) أو 80mm (576 نقطة)
 * يضمن وضوحاً تاماً بالأسود الصافي وتوقفاً دقيقاً فور انتهاء البيانات دون تذييل فارغ أو ورق مهدر.
 */
open class ThermalPrintDocumentAdapter(
  private val jobName: String,
  private val receipt: ThermalReceiptPayload,
  requestedPaperMm: Int = 58,
) : PrintDocumentAdapter() {

  val paperWidthMm: Int = if (requestedPaperMm >= 70) 80 else 58
  private val is80mm: Boolean = paperWidthMm == 80

  val logicalWidth: Float = if (is80mm) 576f else 384f
  val pageWidthPt: Int = if (is80mm) 227 else 164 // 80mm=227pt, 58mm=164pt
  private val sidePad: Float = if (is80mm) 12f else 8f
  private val topPad: Float = if (is80mm) 6f else 4f
  private val bottomPad: Float = if (is80mm) 6f else 4f
  private val contentWidth: Float = logicalWidth - sidePad * 2f

  private val storeFontSize: Float = if (is80mm) 17.5f else 14.5f
  private val dateFontSize: Float = if (is80mm) 16.5f else 14f
  private val titleFontSize: Float = if (is80mm) 19.5f else 16f
  private val bodyFontSize: Float = if (is80mm) 18.5f else 16f
  private val footerFontSize: Float = if (is80mm) 17.5f else 14.5f
  private val colGap: Float = if (is80mm) 8f else 6f
  private val badgeH: Float = if (is80mm) 26f else 22f

  private data class MeasuredTableRow(
    val qtyLayout: StaticLayout,
    val nameLayout: StaticLayout,
    val rowH: Float,
  )

  private data class MeasuredHalf(
    val qtyW: Float,
    val nameW: Float,
    val headH: Float,
    val headSize: Float,
    val rows: List<MeasuredTableRow>,
    val totalH: Float,
  )

  private data class PrecomputedLayout(
    val storeText: String,
    val storeBoxW: Float,
    val dateText: String,
    val dateW: Float,
    val noteTitleLayout: StaticLayout,
    val headerRowH: Float,
    val useTwoHalves: Boolean,
    val rightHalf: MeasuredHalf?,
    val leftHalf: MeasuredHalf?,
    val singleHalf: MeasuredHalf?,
    val tablesSectionH: Float,
    val emptyMessageLayout: StaticLayout?,
    val bodyLayout: StaticLayout?,
    val bodySectionH: Float,
    val showFooter: Boolean,
    val footerH: Float,
    val totalLogicalHeight: Float,
  )

  private val boldTypeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)

  private val blackFillPaint =
    Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = AndroidColor.BLACK
      style = Paint.Style.FILL
    }

  private val whiteFillPaint =
    Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = AndroidColor.WHITE
      style = Paint.Style.FILL
    }

  private val borderPaint =
    Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = AndroidColor.BLACK
      style = Paint.Style.STROKE
      strokeWidth = if (is80mm) 1.6f else 1.4f
    }

  private val rulePaint =
    Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = AndroidColor.BLACK
      style = Paint.Style.STROKE
      strokeWidth = if (is80mm) 2.2f else 2.0f
    }

  private fun makeTextPaint(size: Float, color: Int = AndroidColor.BLACK): TextPaint =
    TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      this.color = color
      textSize = size
      typeface = boldTypeface
    }

  private fun buildCenteredLayout(text: String, paint: TextPaint, width: Int): StaticLayout {
    val safeWidth = max(16, width)
    return StaticLayout.Builder.obtain(text, 0, text.length, paint, safeWidth)
      .setAlignment(Layout.Alignment.ALIGN_CENTER)
      .setLineSpacing(0f, 1.06f)
      .setIncludePad(false)
      .build()
  }

  private fun measureHalf(
    rows: List<ThermalRowItem>,
    halfW: Float,
    isSingle: Boolean,
  ): MeasuredHalf {
    val fontSize =
      if (isSingle) {
        if (is80mm) 23f else 19f
      } else {
        if (is80mm) 20f else 17f
      }
    val headSize =
      if (isSingle) {
        if (is80mm) 18.5f else 15.5f
      } else {
        if (is80mm) 17f else 14.5f
      }
    val itemPaint = makeTextPaint(fontSize)
    val headPaint = makeTextPaint(headSize)

    val headQtyW = headPaint.measureText("العدد")
    val maxQtyTextW =
      rows.maxOfOrNull { itemPaint.measureText(it.qty) } ?: headQtyW
    val minQtyW =
      if (isSingle) {
        if (is80mm) 56f else 44f
      } else {
        if (is80mm) 48f else 36f
      }
    val maxQtyW =
      if (isSingle) {
        if (is80mm) 120f else 92f
      } else {
        if (is80mm) 94f else 72f
      }
    val qtyW = min(maxQtyW, max(minQtyW, max(headQtyW, maxQtyTextW) + 12f))
    val nameW = max(56f, halfW - qtyW)

    val headH =
      if (isSingle) {
        if (is80mm) 28f else 24f
      } else {
        if (is80mm) 26f else 22f
      }
    val minRowH =
      if (isSingle) {
        if (is80mm) 31f else 26f
      } else {
        if (is80mm) 28f else 24f
      }
    val measuredRows =
      rows.map { r ->
        val qLayout = buildCenteredLayout(r.qty, itemPaint, (qtyW - 4f).roundToInt())
        val nLayout = buildCenteredLayout(r.name.ifEmpty { " " }, itemPaint, (nameW - 8f).roundToInt())
        val rowH = max(minRowH, max(qLayout.height, nLayout.height) + 8f)
        MeasuredTableRow(qLayout, nLayout, rowH)
      }
    val totalH = headH + measuredRows.sumOf { it.rowH.toDouble() }.toFloat()
    return MeasuredHalf(qtyW, nameW, headH, headSize, measuredRows, totalH)
  }

  private val computed: PrecomputedLayout by lazy {
    val storePaint = makeTextPaint(storeFontSize, AndroidColor.WHITE)
    val datePaint = makeTextPaint(dateFontSize)
    val titlePaint = makeTextPaint(titleFontSize)

    val storeText = receipt.storeName
    val storeBoxW = storePaint.measureText(storeText) + (if (is80mm) 18f else 14f)
    val dateText = receipt.dateText
    val dateW = if (dateText.isNotEmpty()) datePaint.measureText(dateText) else 0f

    val middleAvailW = max(90f, contentWidth - storeBoxW - dateW - 12f)
    val fullTitleText = "#${receipt.serialNumber} ${receipt.title}"
    val noteTitleLayout = buildCenteredLayout(fullTitleText, titlePaint, middleAvailW.roundToInt())
    val headerRowH = max(if (is80mm) 28f else 24f, noteTitleLayout.height + 6f)

    val hasRight = receipt.rightRows.isNotEmpty()
    val hasLeft = receipt.leftRows.isNotEmpty()
    val useTwoHalves = hasRight && hasLeft

    var rightHalf: MeasuredHalf? = null
    var leftHalf: MeasuredHalf? = null
    var singleHalf: MeasuredHalf? = null
    var tablesSectionH = 0f
    var emptyMsgLayout: StaticLayout? = null

    if (useTwoHalves) {
      val halfW = (contentWidth - colGap) / 2f
      rightHalf = measureHalf(receipt.rightRows, halfW, isSingle = false)
      leftHalf = measureHalf(receipt.leftRows, halfW, isSingle = false)
      tablesSectionH = max(rightHalf.totalH, leftHalf.totalH)
    } else if (hasRight || hasLeft) {
      val combined = if (hasRight) receipt.rightRows else receipt.leftRows
      singleHalf = measureHalf(combined, contentWidth, isSingle = true)
      tablesSectionH = singleHalf.totalH
    } else if (receipt.bodyText.isEmpty()) {
      emptyMsgLayout =
        buildCenteredLayout("لا توجد أصناف مدخلة", makeTextPaint(bodyFontSize), contentWidth.roundToInt())
      tablesSectionH = emptyMsgLayout.height + 10f
    }

    val bodyLayout =
      if (receipt.bodyText.isNotEmpty()) {
        buildCenteredLayout(receipt.bodyText, makeTextPaint(bodyFontSize), (contentWidth - 14f).roundToInt())
      } else {
        null
      }
    val bodySectionH = if (bodyLayout != null) bodyLayout.height + 12f else 0f

    val showFooter = receipt.itemCount > 0
    val footerH = if (showFooter) (if (is80mm) 26f else 22f) else 0f

    var totalH = topPad + headerRowH + 5f
    if (tablesSectionH > 0f) totalH += tablesSectionH + 4f
    if (bodySectionH > 0f) totalH += bodySectionH + 4f
    if (showFooter) totalH += footerH + 2f
    totalH += bottomPad

    PrecomputedLayout(
      storeText = storeText,
      storeBoxW = storeBoxW,
      dateText = dateText,
      dateW = dateW,
      noteTitleLayout = noteTitleLayout,
      headerRowH = headerRowH,
      useTwoHalves = useTwoHalves,
      rightHalf = rightHalf,
      leftHalf = leftHalf,
      singleHalf = singleHalf,
      tablesSectionH = tablesSectionH,
      emptyMessageLayout = emptyMsgLayout,
      bodyLayout = bodyLayout,
      bodySectionH = bodySectionH,
      showFooter = showFooter,
      footerH = footerH,
      totalLogicalHeight = totalH,
    )
  }

  val measuredHeightMm: Int
    get() =
      ceil(computed.totalLogicalHeight / logicalWidth * paperWidthMm.toFloat())
        .toInt()
        .coerceIn(20, 1400)

  override fun onLayout(
    oldAttributes: PrintAttributes?,
    newAttributes: PrintAttributes,
    cancellationSignal: CancellationSignal?,
    callback: LayoutResultCallback,
    extras: Bundle?,
  ) {
    if (cancellationSignal?.isCanceled == true) {
      callback.onLayoutCancelled()
      return
    }
    val info =
      PrintDocumentInfo.Builder(jobName)
        .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
        .setPageCount(1)
        .build()
    callback.onLayoutFinished(info, true)
  }

  override fun onWrite(
    pages: Array<out PageRange>?,
    destination: ParcelFileDescriptor,
    cancellationSignal: CancellationSignal?,
    callback: WriteResultCallback,
  ) {
    if (cancellationSignal?.isCanceled == true) {
      callback.onWriteCancelled()
      return
    }

    val pdf = PdfDocument()
    try {
      val scale = pageWidthPt.toFloat() / logicalWidth
      val pageHeightPt = (computed.totalLogicalHeight * scale).roundToInt().coerceAtLeast(56)
      val pageInfo = PdfDocument.PageInfo.Builder(pageWidthPt, pageHeightPt, 1).create()
      val page = pdf.startPage(pageInfo)
      drawReceiptOnCanvas(page.canvas, scale)
      pdf.finishPage(page)

      FileOutputStream(destination.fileDescriptor).use { out ->
        pdf.writeTo(out)
      }
      callback.onWriteFinished(arrayOf(PageRange.ALL_PAGES))
    } catch (e: Exception) {
      callback.onWriteFailed(e.message)
    } finally {
      pdf.close()
    }
  }

  private fun drawReceiptOnCanvas(canvas: Canvas, scale: Float) {
    val layout = computed
    canvas.save()
    canvas.scale(scale, scale)

    // خلفية بيضاء صافية 100%
    canvas.drawRect(0f, 0f, logicalWidth, layout.totalLogicalHeight, whiteFillPaint)

    val leftEdge = sidePad
    val rightEdge = logicalWidth - sidePad
    var cursorY = topPad

    // صف الرأس الواحد: العنوان (يمين) + اسم الملاحظة (وسط) + التاريخ (يسار)
    val badgeTop = cursorY + (layout.headerRowH - badgeH) / 2f
    val badgeRect = RectF(rightEdge - layout.storeBoxW, badgeTop, rightEdge, badgeTop + badgeH)
    canvas.drawRoundRect(badgeRect, 3f, 3f, blackFillPaint)

    val storeTextPaint =
      makeTextPaint(storeFontSize, AndroidColor.WHITE).apply {
        textAlign = Paint.Align.CENTER
      }
    val storeFm = storeTextPaint.fontMetrics
    val storeBaseline = badgeRect.centerY() - (storeFm.ascent + storeFm.descent) / 2f
    canvas.drawText(layout.storeText, badgeRect.centerX(), storeBaseline, storeTextPaint)

    if (layout.dateText.isNotEmpty()) {
      val datePaint =
        makeTextPaint(dateFontSize).apply {
          textAlign = Paint.Align.LEFT
        }
      val dateFm = datePaint.fontMetrics
      val dateBaseline = cursorY + layout.headerRowH / 2f - (dateFm.ascent + dateFm.descent) / 2f
      canvas.drawText(layout.dateText, leftEdge, dateBaseline, datePaint)
    }

    val middleLeft = leftEdge + (if (layout.dateW > 0f) layout.dateW + 6f else 0f)
    val titleY = cursorY + (layout.headerRowH - layout.noteTitleLayout.height) / 2f
    canvas.save()
    canvas.translate(middleLeft, titleY)
    layout.noteTitleLayout.draw(canvas)
    canvas.restore()

    cursorY += layout.headerRowH + 2f
    canvas.drawLine(leftEdge, cursorY, rightEdge, cursorY, rulePaint)
    cursorY += 4f

    fun drawHalfTable(x: Float, y: Float, half: MeasuredHalf) {
      val totalW = half.qtyW + half.nameW
      // في العربية (RTL): عمود العدد على اليمين، عمود الصنف على اليسار
      val splitX = x + half.nameW

      val headPaint =
        makeTextPaint(half.headSize).apply {
          textAlign = Paint.Align.CENTER
        }
      val headFm = headPaint.fontMetrics
      val headBaseline = y + half.headH / 2f - (headFm.ascent + headFm.descent) / 2f
      canvas.drawText("العدد", splitX + half.qtyW / 2f, headBaseline, headPaint)
      canvas.drawText("الصنف", x + half.nameW / 2f, headBaseline, headPaint)

      var rowY = y + half.headH
      canvas.drawLine(x, rowY, x + totalW, rowY, rulePaint)

      half.rows.forEach { row ->
        val qY = rowY + (row.rowH - row.qtyLayout.height) / 2f
        canvas.save()
        canvas.translate(splitX + 2f, qY)
        row.qtyLayout.draw(canvas)
        canvas.restore()

        val nY = rowY + (row.rowH - row.nameLayout.height) / 2f
        canvas.save()
        canvas.translate(x + 4f, nY)
        row.nameLayout.draw(canvas)
        canvas.restore()

        rowY += row.rowH
        canvas.drawLine(x, rowY, x + totalW, rowY, borderPaint)
      }

      canvas.drawRect(x, y, x + totalW, y + half.totalH, borderPaint)
      canvas.drawLine(splitX, y, splitX, y + half.totalH, borderPaint)
    }

    val rightHalf = layout.rightHalf
    val leftHalf = layout.leftHalf
    val singleHalf = layout.singleHalf
    val emptyMessageLayout = layout.emptyMessageLayout
    val bodyLayout = layout.bodyLayout

    if (layout.useTwoHalves && rightHalf != null && leftHalf != null) {
      val halfW = (contentWidth - colGap) / 2f
      drawHalfTable(rightEdge - halfW, cursorY, rightHalf)
      drawHalfTable(leftEdge, cursorY, leftHalf)
      cursorY += layout.tablesSectionH + 4f
    } else if (singleHalf != null) {
      drawHalfTable(leftEdge, cursorY, singleHalf)
      cursorY += layout.tablesSectionH + 4f
    } else if (emptyMessageLayout != null) {
      canvas.save()
      canvas.translate(leftEdge, cursorY + 4f)
      emptyMessageLayout.draw(canvas)
      canvas.restore()
      cursorY += layout.tablesSectionH + 4f
    }

    if (bodyLayout != null) {
      canvas.drawRect(leftEdge, cursorY, rightEdge, cursorY + layout.bodySectionH, borderPaint)
      canvas.save()
      canvas.translate(leftEdge + 7f, cursorY + 6f)
      bodyLayout.draw(canvas)
      canvas.restore()
      cursorY += layout.bodySectionH + 4f
    }

    // التذييل يُطبع فقط عند وجود أصناف ولا يُطبع أبداً إذا كان فارغاً
    if (layout.showFooter) {
      canvas.drawLine(leftEdge, cursorY, rightEdge, cursorY, rulePaint)
      cursorY += 2f
      val footerPaint = makeTextPaint(footerFontSize)
      val fm = footerPaint.fontMetrics
      val baseline = cursorY + layout.footerH / 2f - (fm.ascent + fm.descent) / 2f

      footerPaint.textAlign = Paint.Align.RIGHT
      canvas.drawText("الأصناف: ${receipt.itemCount}", rightEdge, baseline, footerPaint)

      footerPaint.textAlign = Paint.Align.LEFT
      canvas.drawText("إجمالي الكمية: ${receipt.totalQty}", leftEdge, baseline, footerPaint)
    }

    canvas.restore()
  }
}

class Thermal58mmPrintDocumentAdapter(
  jobName: String,
  receipt: ThermalReceiptPayload,
) : ThermalPrintDocumentAdapter(jobName, receipt, 58)

internal fun buildBackupZipBytesFromResolver(
  rawJson: String,
  resolveSource: (String?) -> Triple<ByteArray, String, String>?,
): ByteArray? {
  return try {
    val root = JSONObject(rawJson)
    val invoices = root.optJSONArray("invoices")
    val baos = ByteArrayOutputStream()
    ZipOutputStream(baos).use { zos ->
      if (invoices != null) {
        for (i in 0 until invoices.length()) {
          val inv = invoices.optJSONObject(i) ?: continue
          val invId =
            inv.optString("id", "inv_${i + 1}")
              .replace(Regex("[^a-zA-Z0-9_-]"), "")
              .ifEmpty { "inv_${i + 1}" }

          val hdSrc = inv.optString("hdFileUrl", "").ifEmpty { inv.optString("hdDataUrl", "") }
          val hdCleanSrc = if (hdSrc.contains("?")) hdSrc.substringBefore('?').substringBefore('#') else hdSrc
          val hdDecoded = resolveSource(hdCleanSrc)
          if (hdDecoded != null) {
            val entryPath = "images/${invId}_hd.${hdDecoded.third}"
            zos.putNextEntry(ZipEntry(entryPath))
            zos.write(hdDecoded.first)
            zos.closeEntry()
            inv.put("hdZipEntry", entryPath)
            inv.put("hdZipMime", hdDecoded.second)
            inv.remove("hdDataUrl")
            inv.remove("hdFileUrl")
          }

          val thumbSrc = inv.optString("thumbFileUrl", "").ifEmpty { inv.optString("thumbDataUrl", "") }
          val thumbCleanSrc = if (thumbSrc.contains("?")) thumbSrc.substringBefore('?').substringBefore('#') else thumbSrc
          val thumbDecoded = resolveSource(thumbCleanSrc)
          if (thumbDecoded != null) {
            val entryPath = "images/${invId}_thumb.${thumbDecoded.third}"
            zos.putNextEntry(ZipEntry(entryPath))
            zos.write(thumbDecoded.first)
            zos.closeEntry()
            inv.put("thumbZipEntry", entryPath)
            inv.put("thumbZipMime", thumbDecoded.second)
            inv.remove("thumbDataUrl")
            inv.remove("thumbFileUrl")
          }
        }
      }
      val jsonBytes = root.toString(2).toByteArray(StandardCharsets.UTF_8)
      zos.putNextEntry(ZipEntry("backup.json"))
      zos.write(jsonBytes)
      zos.closeEntry()
    }
    baos.toByteArray()
  } catch (_: Exception) {
    null
  }
}

internal fun extractBackupJsonFromBytes(rawBytes: ByteArray): String? {
  if (rawBytes.isEmpty()) return null
  val isZip =
    rawBytes.size >= 4 &&
      rawBytes[0] == 0x50.toByte() &&
      rawBytes[1] == 0x4B.toByte() &&
      (rawBytes[2] == 0x03.toByte() || rawBytes[2] == 0x05.toByte())
  if (!isZip) {
    return rawBytes.toString(StandardCharsets.UTF_8)
  }

  return try {
    var backupJsonText: String? = null
    val imageEntries = HashMap<String, ByteArray>()
    var entryCount = 0
    var totalDecodedBytes = 0L
    val maxTotalBytes = 48L * 1024L * 1024L

    ZipInputStream(ByteArrayInputStream(rawBytes)).use { zis ->
      var entry = zis.nextEntry
      while (entry != null && entryCount < 400) {
        if (!entry.isDirectory) {
          entryCount++
          val name = entry.name.replace('\\', '/').trimStart('/')
          val buf = ByteArrayOutputStream()
          val tmp = ByteArray(8192)
          while (true) {
            val read = zis.read(tmp)
            if (read <= 0) break
            totalDecodedBytes += read
            if (totalDecodedBytes > maxTotalBytes) {
              return null
            }
            buf.write(tmp, 0, read)
          }
          val entryBytes = buf.toByteArray()
          if (name.equals("backup.json", ignoreCase = true) ||
            (backupJsonText == null && name.lowercase().endsWith(".json"))
          ) {
            backupJsonText = entryBytes.toString(StandardCharsets.UTF_8)
          } else if (name.startsWith("images/", ignoreCase = true)) {
            imageEntries[name] = entryBytes
          }
        }
        zis.closeEntry()
        entry = zis.nextEntry
      }
    }

    val rawJson = backupJsonText?.trim().orEmpty()
    if (rawJson.isEmpty()) return null
    val root = JSONObject(rawJson)
    val invoices = root.optJSONArray("invoices")
    if (invoices != null) {
      for (i in 0 until invoices.length()) {
        val inv = invoices.optJSONObject(i) ?: continue
        val hdEntry = inv.optString("hdZipEntry", "").trimStart('/')
        if (hdEntry.isNotEmpty()) {
          val bytes = imageEntries[hdEntry]
          if (bytes != null && bytes.isNotEmpty()) {
            val mime =
              inv.optString("hdZipMime", "").ifEmpty {
                if (hdEntry.lowercase().endsWith(".png")) "image/png" else "image/jpeg"
              }
            inv.put("hdDataUrl", "data:$mime;base64,${Base64.encodeToString(bytes, Base64.NO_WRAP)}")
          }
          inv.remove("hdZipEntry")
          inv.remove("hdZipMime")
        }

        val thumbEntry = inv.optString("thumbZipEntry", "").trimStart('/')
        if (thumbEntry.isNotEmpty()) {
          val bytes = imageEntries[thumbEntry]
          if (bytes != null && bytes.isNotEmpty()) {
            val mime =
              inv.optString("thumbZipMime", "").ifEmpty {
                if (thumbEntry.lowercase().endsWith(".png")) "image/png" else "image/jpeg"
              }
            inv.put("thumbDataUrl", "data:$mime;base64,${Base64.encodeToString(bytes, Base64.NO_WRAP)}")
          }
          inv.remove("thumbZipEntry")
          inv.remove("thumbZipMime")
        }
      }
    }
    root.toString()
  } catch (_: Exception) {
    null
  }
}
