package app.wallcloud;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** Shows the radar page and gives it assets, network data, location and system bar sizes. */
public final class MainActivity extends Activity {
    // Google reserves this host for app assets, so it can never be a real site.
    private static final String HOST = "appassets.androidplatform.net";
    private static final int LOCATION_REQUEST = 1;
    private static final String VIEW = "view";

    private WebView web;
    private volatile String insets = "0,0";
    private String view; // set by an icon shortcut
    private String geoOrigin;
    private GeolocationPermissions.Callback geoCallback;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (state == null) setView(getIntent().getStringExtra(VIEW));
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(11, 16, 21));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false); // alert sounds play without a tap
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        web.setWebViewClient(new PageClient());
        web.setWebChromeClient(new LocationClient());
        web.addJavascriptInterface(new Host(), "Host");
        web.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        web.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View v, WindowInsets w) {
                float density = getResources().getDisplayMetrics().density;
                insets = Math.round(w.getSystemWindowInsetTop() / density) + ","
                        + Math.round(w.getSystemWindowInsetBottom() / density);
                web.evaluateJavascript("window.setInsets && setInsets(" + insets + ")", null);
                return w;
            }
        });
        setContentView(web);
        web.loadUrl("https://" + HOST + "/");
    }

    /** A shortcut opened the app again while it was in memory. */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setView(intent.getStringExtra(VIEW));
        web.evaluateJavascript("window.openView && Host.hasView() && openView(Host.takeView())", null);
    }

    private synchronized void setView(String name) {
        view = name;
    }

    private synchronized String takeView() {
        String name = view;
        view = null;
        return name;
    }

    private synchronized boolean hasView() {
        return view != null;
    }

    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("onBack()", new android.webkit.ValueCallback<String>() {
            @Override
            public void onReceiveValue(String handled) {
                if (!"true".equals(handled)) moveTaskToBack(true);
            }
        });
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] names, int[] results) {
        if (request != LOCATION_REQUEST || geoCallback == null) return;
        boolean granted = false;
        for (int r : results) granted |= r == PackageManager.PERMISSION_GRANTED;
        geoCallback.invoke(geoOrigin, granted, false);
        geoCallback = null;
    }

    /** The page calls these functions. Later bar size changes arrive through setInsets(). */
    private final class Host {
        @JavascriptInterface
        public String insets() {
            return insets;
        }

        @JavascriptInterface
        public boolean hasView() {
            return MainActivity.this.hasView();
        }

        /** Gives the view that a shortcut asked for, one time only. */
        @JavascriptInterface
        public String takeView() {
            return MainActivity.this.takeView();
        }

        /** Alert sounds need an open app, so the page keeps the screen on while they are on. */
        @JavascriptInterface
        public void keepScreenOn(final boolean on) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    web.setKeepScreenOn(on);
                }
            });
        }
    }

    private final class PageClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (!HOST.equals(uri.getHost())) return null; // map tiles go directly to the network
            String path = uri.getPath();
            if (path.startsWith(Proxy.PREFIX)) return Proxy.fetch(uri, request.getRequestHeaders());
            if (path.equals(Proxy.PLACEFILE)) return Proxy.fetchPlacefile(uri);
            return Assets.open(getAssets(), path);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (HOST.equals(request.getUrl().getHost())) return false;
            startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
            return true;
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            recreate(); // Android stopped the page process to get memory
            return true;
        }
    }

    private final class LocationClient extends WebChromeClient {
        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
            if (checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
                callback.invoke(origin, true, false);
                return;
            }
            geoOrigin = origin;
            geoCallback = callback;
            requestPermissions(new String[] {
                Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION
            }, LOCATION_REQUEST);
        }
    }
}
