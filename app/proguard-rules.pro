# Keep WebView JavaScript Bridge methods intact under R8 minification
-keepattributes JavascriptInterface,Annotation
-keep class com.example.AndroidAppBridge {
    *;
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
