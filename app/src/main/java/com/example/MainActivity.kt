package com.example

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.os.Bundle
import android.print.PrintAttributes
import android.print.PrintManager
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.core.view.WindowCompat
import com.example.ui.theme.MyApplicationTheme
import java.io.IOException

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
  var showExitConfirmation by remember { mutableStateOf(false) }

  BackHandler(enabled = true) {
    val wv = webViewRef
    if (wv == null) {
      showExitConfirmation = true
      return@BackHandler
    }
    wv.evaluateJavascript("(function(){return window.handleAndroidBack ? window.handleAndroidBack() : false;})()") { result ->
      if (result != "true") {
        showExitConfirmation = true
      }
    }
  }

  if (showExitConfirmation) {
    AlertDialog(
      onDismissRequest = { showExitConfirmation = false },
      title = { Text("تأكيد الخروج") },
      text = { Text("هل تريد الخروج من التطبيق؟") },
      confirmButton = {
        TextButton(onClick = onExitRequested) { Text("خروج") }
      },
      dismissButton = {
        TextButton(onClick = { showExitConfirmation = false }) { Text("إلغاء") }
      },
    )
  }

  DisposableEffect(Unit) {
    onDispose {
      webViewRef?.apply {
        removeJavascriptInterface("AndroidBridge")
        destroy()
      }
      webViewRef = null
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

          settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            cacheMode = WebSettings.LOAD_DEFAULT
            mediaPlaybackRequiresUserGesture = true
          }

          addJavascriptInterface(AndroidAppBridge(ctx, this), "AndroidBridge")

          webChromeClient = WebChromeClient()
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
) {
  @JavascriptInterface
  fun isWrappedAndroidApp(): Boolean = true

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
  fun printReceipt(): Boolean {
    return try {
      webView.post {
        val printManager = context.getSystemService(Context.PRINT_SERVICE) as? PrintManager
          ?: return@post
        val jobName = "SmartNotes80mm_Receipt"
        val printAdapter = webView.createPrintDocumentAdapter(jobName)
        printManager.print(jobName, printAdapter, PrintAttributes.Builder().build())
      }
      true
    } catch (_: Exception) {
      false
    }
  }
}
