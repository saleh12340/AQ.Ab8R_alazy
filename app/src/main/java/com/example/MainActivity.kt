package com.example

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Canvas
import android.graphics.Color as AndroidColor
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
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
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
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
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

private const val LOCAL_APP_HOST = "appassets.androidplatform.net"
private const val LOCAL_APP_URL = "https://$LOCAL_APP_HOST/index.html"
private const val WRAPPER_PREFS_NAME = "wrapper_upgrade_prefs"
private const val KEY_LAST_VERSION_CODE = "last_launched_version_code"
private const val UNIFIED_DEBUG_SHA1_HEX = "c8538acc65a72bc415a637df6907fcb131354466"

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
  val lifecycleOwner = LocalLifecycleOwner.current
  var webViewRef by remember { mutableStateOf<WebView?>(null) }
  var isPageReady by remember { mutableStateOf(false) }
  var hasPageError by remember { mutableStateOf(false) }
  var showExitConfirmDialog by remember { mutableStateOf(false) }
  var reloadGeneration by remember { mutableIntStateOf(0) }
  val ioExecutor = remember { Executors.newSingleThreadExecutor() }
  val prefs = remember { context.getSharedPreferences(WRAPPER_PREFS_NAME, Context.MODE_PRIVATE) }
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
        .background(SlateBackground)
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
            val assetLoader =
              WebViewAssetLoader.Builder()
                .setDomain(LOCAL_APP_HOST)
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
                val targetUri =
                  if (rawPath.isEmpty()) Uri.parse(LOCAL_APP_URL) else url

                val response = assetLoader.shouldInterceptRequest(targetUri) ?: return null
                if (rawPath.lowercase().endsWith(".webmanifest")) {
                  response.mimeType = "application/manifest+json"
                }
                val mergedHeaders =
                  (response.responseHeaders?.toMutableMap() ?: mutableMapOf()).apply {
                    put("Cache-Control", "no-store, no-cache, must-revalidate")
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
                hasPageError = true
                isPageReady = false
                return true
              }

              override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                if (!hasPageError) {
                  isPageReady = true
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
      enter = fadeIn(),
      exit = fadeOut(),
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
) {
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
