package com.example

import android.content.Context
import android.content.pm.PackageManager
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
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
  }

  @Test
  fun `wrapper package id and monotonic version are preserved`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    assertEquals("com.aistudio.smartnotes80mm.qrxmzk", context.packageName)
    assertTrue(BuildConfig.VERSION_CODE >= 1100)
    assertTrue(BuildConfig.VERSION_NAME.isNotBlank())
  }

  @Test
  fun `wrapped offline web assets and file provider are configured`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val assets = context.assets.list("")?.toSet().orEmpty()
    assertTrue("index.html missing", assets.contains("index.html"))
    assertTrue("sw.js missing", assets.contains("sw.js"))
    assertTrue("manifest.webmanifest missing", assets.contains("manifest.webmanifest"))

    val providerInfo =
      context.packageManager.resolveContentProvider(
        "${context.packageName}.fileprovider",
        PackageManager.MATCH_DEFAULT_ONLY,
      )
    assertNotNull("FileProvider must be registered for ${context.packageName}", providerInfo)
  }
}
