package com.vaultbox.mobile;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public class MainActivity extends Activity {
  private WebView web;
  private VaultBridge bridge;

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    // Block screenshots / screen recording and hide vault content from the recents preview.
    getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);

    web = new WebView(this);
    web.setBackgroundColor(Color.parseColor("#0f0f13"));
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setDatabaseEnabled(true);
    s.setAllowFileAccess(true);
    s.setAllowContentAccess(false);
    s.setAllowFileAccessFromFileURLs(false);
    s.setAllowUniversalAccessFromFileURLs(false);
    s.setMediaPlaybackRequiresUserGesture(true);
    s.setSupportZoom(false);
    s.setBuiltInZoomControls(false);
    s.setTextZoom(100);
    s.setCacheMode(WebSettings.LOAD_NO_CACHE);

    bridge = new VaultBridge(this, web);
    web.addJavascriptInterface(bridge, "VaultBoxAndroid");
    web.setWebViewClient(
        new WebViewClient() {
          @Override
          public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            String u = request.getUrl() == null ? "" : request.getUrl().toString();
            // Only the bundled single-file app may be shown; block any other navigation.
            return !u.startsWith("file:///android_asset/");
          }

          @Override
          public void onPageFinished(WebView view, String url) {
            bridge.onPageLoaded();
          }
        });
    web.setWebChromeClient(new WebChromeClient());
    setContentView(web);

    if (savedInstanceState == null) {
      web.loadUrl("file:///android_asset/index.html");
    } else {
      web.restoreState(savedInstanceState);
    }
  }

  @Override
  protected void onSaveInstanceState(Bundle outState) {
    super.onSaveInstanceState(outState);
    if (web != null) web.saveState(outState);
  }

  @Override
  protected void onPause() {
    super.onPause();
    // Intentionally do not call web.onPause(): JS timers (auto-lock, clipboard
    // clear) and the 60 s background lock must keep working while backgrounded.
    if (bridge != null) bridge.onBackground();
  }

  @Override
  protected void onResume() {
    super.onResume();
    if (bridge != null) bridge.onForeground();
  }

  @Override
  protected void onDestroy() {
    if (bridge != null) bridge.shutdown();
    if (web != null) {
      try {
        web.removeJavascriptInterface("VaultBoxAndroid");
        web.destroy();
      } catch (Exception ignored) {
      }
    }
    super.onDestroy();
  }
}
