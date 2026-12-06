package com.example

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.MediaStore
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
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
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
  fun printReceipt(): Boolean = printReceiptWithSize(null, 60)

  @JavascriptInterface
  fun printReceiptWithSize(title: String?, heightMm: Int): Boolean {
    return try {
      webView.post {
        val printManager = context.getSystemService(Context.PRINT_SERVICE) as? PrintManager
          ?: return@post
        val safeTitle = title?.trim().orEmpty().ifEmpty { "إيصال_نواقص_العزي" }
        val sanitizedJobName = safeTitle.replace(Regex("[\\\\/:*?\"<>|]"), "_").take(40)
        val clampedMm = heightMm.coerceIn(24, 1200)
        // 58mm thermal paper width = 2283 mils (58 / 25.4 * 1000)
        val widthMils = 2283
        val heightMils = ((clampedMm / 25.4f) * 1000f).toInt().coerceAtLeast(945)
        val receiptMediaSize =
          PrintAttributes.MediaSize(
            "THERMAL_RECEIPT_58MM",
            "إيصال حراري 58mm",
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
