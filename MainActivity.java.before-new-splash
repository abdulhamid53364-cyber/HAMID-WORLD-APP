package com.hamidworld.app;

import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebSettings;
import android.graphics.Color;
import android.widget.ImageView.ScaleType;

public class MainActivity extends Activity {

    WebView webView;
    FrameLayout layout;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        layout = new FrameLayout(this);
        layout.setBackgroundColor(Color.BLACK);

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.hamid_logo);
        logo.setScaleType(ScaleType.FIT_CENTER);

        FrameLayout.LayoutParams logoParams =
            new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            );

        logoParams.gravity = Gravity.CENTER;
        layout.addView(logo, logoParams);

        setContentView(layout);

        new Handler().postDelayed(() -> {
            webView = new WebView(this);
            webView.setWebViewClient(new WebViewClient());

            WebSettings settings = webView.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);

            webView.loadUrl("file:///android_asset/index.html");

            layout.removeAllViews();
            layout.addView(webView);
        }, 2500);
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
