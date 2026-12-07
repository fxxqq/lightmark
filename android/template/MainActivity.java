package __PACKAGE__;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * 通用 WebView 壳：把内置的前端资源以 https://app.local/ 作为源站提供，
 * 保证 localStorage / IndexedDB 等按站点隔离的存储可以稳定持久化。
 */
@SuppressLint("SetJavaScriptEnabled")
public class MainActivity extends Activity {

    private static final String HOST = "app.local";
    private static final String START_PAGE = "__START_PAGE__";
    private static final String THEME_COLOR = "__THEME_COLOR__";
    private static final int REQ_PICK_FILE = 1001;
    private static final int REQ_SAVE_FILE = 1002;

    private WebView webView;
    private ValueCallback<Uri[]> pendingFileCallback;
    private byte[] pendingSaveData;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        int themeColor;
        try {
            themeColor = Color.parseColor(THEME_COLOR);
        } catch (Exception e) {
            themeColor = Color.WHITE;
        }

        Window window = getWindow();
        window.setStatusBarColor(themeColor);
        window.setNavigationBarColor(themeColor);
        window.setBackgroundDrawable(new ColorDrawable(themeColor));
        int uiFlags = window.getDecorView().getSystemUiVisibility();
        if (Color.luminance(themeColor) > 0.5f) {
            uiFlags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        } else {
            uiFlags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        }
        window.getDecorView().setSystemUiVisibility(uiFlags);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(themeColor);

        webView = new WebView(this);
        webView.setBackgroundColor(themeColor);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setUseWideViewPort(false);
        settings.setLoadWithOverviewMode(false);
        settings.setTextZoom(100);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            settings.setSafeBrowsingEnabled(false);
        }

        webView.addJavascriptInterface(new NativeBridge(), "AndroidBridge");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null || !"https".equals(uri.getScheme()) || !HOST.equals(uri.getHost())) {
                    return null;
                }
                String path = uri.getPath();
                if (path == null || path.isEmpty() || "/".equals(path)) {
                    path = "/" + START_PAGE;
                }
                // 内置资源不需要 Service Worker，避免旧缓存导致应用更新后仍是旧页面
                if ("/sw.js".equals(path)) {
                    return emptyResponse(404);
                }
                String assetPath = path.startsWith("/") ? path.substring(1) : path;
                if (assetPath.contains("..")) {
                    return emptyResponse(404);
                }
                try {
                    InputStream stream = getAssets().open(assetPath);
                    Map<String, String> headers = new HashMap<String, String>();
                    headers.put("Cache-Control", "no-cache");
                    return new WebResourceResponse(
                            mimeType(assetPath),
                            isText(assetPath) ? "utf-8" : null,
                            200,
                            "OK",
                            headers,
                            stream);
                } catch (IOException e) {
                    return emptyResponse(404);
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && HOST.equals(uri.getHost())) {
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                view.evaluateJavascript(DOWNLOAD_SHIM, null);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (pendingFileCallback != null) {
                    pendingFileCallback.onReceiveValue(null);
                }
                pendingFileCallback = callback;
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                try {
                    startActivityForResult(Intent.createChooser(intent, "选择文件"), REQ_PICK_FILE);
                } catch (Exception e) {
                    pendingFileCallback = null;
                    return false;
                }
                return true;
            }
        });

        webView.loadUrl("https://" + HOST + "/" + START_PAGE);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_PICK_FILE) {
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                result = new Uri[]{data.getData()};
            }
            if (pendingFileCallback != null) {
                pendingFileCallback.onReceiveValue(result);
                pendingFileCallback = null;
            }
        } else if (requestCode == REQ_SAVE_FILE) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null
                    && pendingSaveData != null) {
                OutputStream out = null;
                try {
                    out = getContentResolver().openOutputStream(data.getData(), "w");
                    if (out != null) {
                        out.write(pendingSaveData);
                        out.flush();
                    }
                    toast("已保存到所选位置");
                } catch (IOException e) {
                    toast("保存失败");
                } finally {
                    if (out != null) {
                        try {
                            out.close();
                        } catch (IOException ignored) {
                        }
                    }
                    pendingSaveData = null;
                }
            } else {
                pendingSaveData = null;
            }
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
        }
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    private static WebResourceResponse emptyResponse(int status) {
        return new WebResourceResponse("text/plain", "utf-8", status, "Not Found",
                null, new ByteArrayInputStream(new byte[0]));
    }

    private static boolean isText(String path) {
        String p = path.toLowerCase();
        return p.endsWith(".html") || p.endsWith(".htm") || p.endsWith(".css")
                || p.endsWith(".js") || p.endsWith(".json") || p.endsWith(".svg")
                || p.endsWith(".webmanifest") || p.endsWith(".txt") || p.endsWith(".xml")
                || p.endsWith(".csv") || p.endsWith(".ics");
    }

    private static String mimeType(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".webmanifest")) return "application/manifest+json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".gif")) return "image/gif";
        if (p.endsWith(".ico")) return "image/x-icon";
        if (p.endsWith(".woff")) return "font/woff";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".ttf")) return "font/ttf";
        if (p.endsWith(".txt")) return "text/plain";
        if (p.endsWith(".xml")) return "text/xml";
        return "application/octet-stream";
    }

    private void toast(final String message) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show();
            }
        });
    }

    /** 网页里的 Blob 下载在 WebView 中不可用，改为通过系统保存对话框落盘。 */
    private class NativeBridge {
        @JavascriptInterface
        public void saveText(String fileName, String base64Data, String mime) {
            try {
                final byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                final String name = (fileName == null || fileName.length() == 0)
                        ? "download.txt" : fileName;
                String type = (mime == null || mime.length() == 0)
                        ? "application/octet-stream" : mime;
                final String finalMime = type;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        pendingSaveData = bytes;
                        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                        intent.addCategory(Intent.CATEGORY_OPENABLE);
                        intent.setType(finalMime);
                        intent.putExtra(Intent.EXTRA_TITLE, name);
                        try {
                            startActivityForResult(intent, REQ_SAVE_FILE);
                        } catch (Exception e) {
                            pendingSaveData = null;
                            toast("当前设备不支持保存文件");
                        }
                    }
                });
            } catch (Exception e) {
                toast("导出失败");
            }
        }

        @JavascriptInterface
        public void toast(String message) {
            MainActivity.this.toast(message);
        }
    }

    private static final String DOWNLOAD_SHIM =
            "(function(){" +
            "if(window.__ANDROID_SHIM__)return;window.__ANDROID_SHIM__=1;" +
            "document.addEventListener('click',function(e){" +
            "var t=e.target;" +
            "var a=t&&t.closest?t.closest('a[download]'):null;" +
            "if(!a)return;" +
            "var href=a.getAttribute('href')||'';" +
            "if(href.indexOf('blob:')!==0)return;" +
            "e.preventDefault();e.stopPropagation();" +
            "var name=a.getAttribute('download')||'download.txt';" +
            "var mime=/\\.json$/i.test(name)?'application/json':" +
            "(/\\.csv$/i.test(name)?'text/csv':" +
            "(/\\.ics$/i.test(name)?'text/calendar':'text/plain'));" +
            "fetch(href).then(function(r){return r.text();}).then(function(text){" +
            "var b64=btoa(unescape(encodeURIComponent(text)));" +
            "AndroidBridge.saveText(name,b64,mime);" +
            "}).catch(function(){AndroidBridge.toast('导出失败');});" +
            "},true);" +
            "})();";
}