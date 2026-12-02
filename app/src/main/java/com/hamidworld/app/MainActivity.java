package com.hamidworld.app;

import android.app.Activity;
import android.os.Bundle;
import android.graphics.Color;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.ProgressBar;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.JavascriptInterface;
import android.net.Uri;
import android.os.Handler;
import android.widget.Toast;
import com.google.firebase.FirebaseApp;

public class MainActivity extends Activity {

    WebView webView;
    FrameLayout layout;
    Handler handler = new Handler();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        FirebaseApp.initializeApp(this);

        getWindow().setStatusBarColor(Color.WHITE);
        getWindow().setNavigationBarColor(Color.WHITE);
        getWindow().getDecorView().setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR |
            View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
        );

        layout = new FrameLayout(this);
        layout.setBackgroundColor(Color.WHITE);

        LinearLayout splash = new LinearLayout(this);
        splash.setOrientation(LinearLayout.VERTICAL);
        splash.setGravity(Gravity.CENTER);
        splash.setBackgroundColor(Color.WHITE);

        TextView logo = new TextView(this);
        logo.setText("HW");
        logo.setTextSize(52);
        logo.setTextColor(Color.rgb(0, 120, 255));
        logo.setGravity(Gravity.CENTER);
        logo.setTypeface(null, 1);

        TextView title = new TextView(this);
        title.setText("HAMID WORLD");
        title.setTextSize(24);
        title.setTextColor(Color.BLACK);
        title.setGravity(Gravity.CENTER);
        title.setTypeface(null, 1);

        TextView loading = new TextView(this);
        loading.setText("Loading your world...");
        loading.setTextSize(14);
        loading.setTextColor(Color.GRAY);
        loading.setGravity(Gravity.CENTER);

        ProgressBar progress = new ProgressBar(this, null,
            android.R.attr.progressBarStyleHorizontal);
        progress.setIndeterminate(true);

        LinearLayout.LayoutParams progressParams =
            new LinearLayout.LayoutParams(220, 8);
        progressParams.setMargins(0, 25, 0, 0);

        splash.addView(logo);
        splash.addView(title);
        splash.addView(loading);
        splash.addView(progress, progressParams);

        layout.addView(splash);
        setContentView(layout);

        handler.postDelayed(() -> openWebsite(), 1800);
    }

    private void openWebsite() {
        webView = new WebView(this);
        webView.setBackgroundColor(Color.BLACK);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setSupportMultipleWindows(false);

        webView.addJavascriptInterface(new BrowserBridge(), "AndroidBrowser");

        webView.setWebViewClient(new WebViewClient());
        webView.setWebChromeClient(new WebChromeClient());

        layout.removeAllViews();
        layout.addView(webView);

        webView.loadUrl("file:///android_asset/index.html");
    }

    public class BrowserBridge {

        @JavascriptInterface
        public void openUrl(String address) {
            runOnUiThread(() -> {
                if (webView == null || address == null) return;

                Uri uri = Uri.parse(address);
                String scheme = uri.getScheme();

                if (scheme == null ||
                    !(scheme.equalsIgnoreCase("http") ||
                      scheme.equalsIgnoreCase("https"))) {
                    Toast.makeText(MainActivity.this,
                        "Only HTTP and HTTPS websites are supported",
                        Toast.LENGTH_SHORT).show();
                    return;
                }

                webView.loadUrl(uri.toString());
            });
        }

        @JavascriptInterface
        public void back() {
            runOnUiThread(() -> {
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                }
            });
        }

        @JavascriptInterface
        public void forward() {
            runOnUiThread(() -> {
                if (webView != null && webView.canGoForward()) {
                    webView.goForward();
                }
            });
        }

        @JavascriptInterface
        public void reload() {
            runOnUiThread(() -> {
                if (webView != null) webView.reload();
            });
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}
