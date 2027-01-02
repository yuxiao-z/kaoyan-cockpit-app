package com.shiep28.kaoyancockpit;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;

public class MainActivity extends Activity {
    private static final String VIRTUAL_HOST = "kaoyan.local";
    private static final String VIRTUAL_ORIGIN = "https://kaoyan.local";
    private static final String START_URL = VIRTUAL_ORIGIN + "/index.html";
    private static final String DEFAULT_MANIFEST_URL = "https://yuxiao-z.github.io/kaoyan-cockpit-app/ota-manifest.json";
    private static final String ALLOWED_OTA_PREFIX = "https://yuxiao-z.github.io/kaoyan-cockpit-app/";
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final int SAVE_EXPORT_REQUEST = 1002;
    private static final int MAX_OTA_FILES = 100;
    private static final long MAX_OTA_FILE_BYTES = 10L * 1024L * 1024L;
    private static final Pattern SAFE_PATH = Pattern.compile("^[A-Za-z0-9._/-]+$");
    private static final Pattern SHA256_HEX = Pattern.compile("^[0-9a-f]{64}$");

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private String pendingExportContent;
    private final ExecutorService otaExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean otaRunning = new AtomicBoolean(false);
    private File otaLiveDir;
    private File otaStagingDir;
    private File otaPrevDir;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestWindowFeature(Window.FEATURE_NO_TITLE);

        otaLiveDir = new File(getFilesDir(), "ota_live");
        otaStagingDir = new File(getFilesDir(), "ota_staging");
        otaPrevDir = new File(getFilesDir(), "ota_prev");

        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.addJavascriptInterface(new AndroidBridge(), "KaoyanAndroid");
        webView.setWebViewClient(new LocalWebViewClient());
        webView.setWebChromeClient(new LocalWebChromeClient());

        setContentView(webView);
        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(START_URL);
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (filePathCallback != null) {
                Uri[] results = null;
                try {
                    results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
                } catch (Exception ignored) {}
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
            return;
        }
        if (requestCode == SAVE_EXPORT_REQUEST) {
            final String content = pendingExportContent != null ? pendingExportContent : "";
            pendingExportContent = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                Uri uri = data.getData();
                try (OutputStream os = getContentResolver().openOutputStream(uri)) {
                    if (os != null) {
                        os.write(content.getBytes(StandardCharsets.UTF_8));
                        os.flush();
                        notifyExportDone(true, "");
                    } else {
                        notifyExportDone(false, "无法打开目标文件");
                    }
                } catch (Exception e) {
                    notifyExportDone(false, e.getMessage() != null ? e.getMessage() : "写入失败");
                }
            } else {
                notifyExportDone(false, "cancelled");
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    private void notifyExportDone(final boolean ok, final String errMsg) {
        final String js = "(function(){try{if(window.__kaoyanExportDone)window.__kaoyanExportDone("
                + (ok ? "true" : "false") + "," + JSONObject.quote(errMsg == null ? "" : errMsg)
                + ");}catch(e){}})()";
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript(
                "(function(){try{return (window.__kaoyanHandleBack&&window.__kaoyanHandleBack())?'1':'0';}catch(e){return '0';}})()",
                value -> {
                    if ("\"1\"".equals(value) || "1".equals(value)) {
                        return;
                    }
                    if (webView.canGoBack()) {
                        webView.goBack();
                    } else {
                        MainActivity.super.onBackPressed();
                    }
                }
        );
    }

    @Override
    protected void onDestroy() {
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
            filePathCallback = null;
        }
        otaExecutor.shutdownNow();
        super.onDestroy();
    }

    private class LocalWebViewClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null || !"https".equalsIgnoreCase(uri.getScheme()) || !VIRTUAL_HOST.equalsIgnoreCase(uri.getHost())) {
                return null;
            }
            String relPath = sanitizeRelPath(uri.getPath());
            if (relPath == null) {
                return makeErrorResponse(404, "Not Found");
            }
            try {
                InputStream is = openVirtualFile(relPath);
                if (is == null) {
                    return makeErrorResponse(404, "Not Found");
                }
                String mime = guessMimeType(relPath);
                String encoding = isTextMime(mime) ? "UTF-8" : null;
                Map<String, String> headers = new HashMap<>();
                headers.put("Cache-Control", "no-store, no-cache, must-revalidate");
                headers.put("Access-Control-Allow-Origin", VIRTUAL_ORIGIN);
                return new WebResourceResponse(mime, encoding, 200, "OK", headers, is);
            } catch (Exception e) {
                return makeErrorResponse(500, "Read Error");
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null) return false;
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if ("https".equalsIgnoreCase(scheme) && VIRTUAL_HOST.equalsIgnoreCase(host)) {
                return false;
            }
            if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                openExternal(uri.toString());
                return true;
            }
            return false;
        }
    }

    private class LocalWebChromeClient extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(null);
            }
            filePathCallback = callback;
            try {
                Intent intent = params.createIntent();
                startActivityForResult(intent, FILE_CHOOSER_REQUEST);
                return true;
            } catch (Exception e) {
                filePathCallback = null;
                return false;
            }
        }
    }

    private InputStream openVirtualFile(String relPath) {
        try {
            if (otaLiveDir.isDirectory()) {
                File baseCanon = otaLiveDir.getCanonicalFile();
                File candidate = new File(baseCanon, relPath).getCanonicalFile();
                if (candidate.getPath().startsWith(baseCanon.getPath() + File.separator) && candidate.isFile()) {
                    return new BufferedInputStream(new FileInputStream(candidate));
                }
            }
        } catch (Exception ignored) {}
        try {
            return new BufferedInputStream(getAssets().open(relPath));
        } catch (Exception e) {
            return null;
        }
    }

    private WebResourceResponse makeErrorResponse(int code, String reason) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse(
                "text/plain",
                "UTF-8",
                code,
                reason,
                headers,
                new ByteArrayInputStream(reason.getBytes(StandardCharsets.UTF_8))
        );
    }

    private static String sanitizeRelPath(String rawPath) {
        String p = rawPath == null ? "" : rawPath;
        while (p.startsWith("/")) p = p.substring(1);
        if (p.isEmpty()) p = "index.html";
        if (p.endsWith("/")) p = p + "index.html";
        if (p.contains("..") || p.contains("\\") || p.contains("\0") || p.contains("//")) {
            return null;
        }
        return SAFE_PATH.matcher(p).matches() ? p : null;
    }

    private static String guessMimeType(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".webmanifest")) return "application/manifest+json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".pdf")) return "application/pdf";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".md")) return "text/markdown";
        if (lower.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    private static boolean isTextMime(String mime) {
        return mime.startsWith("text/")
                || "application/javascript".equals(mime)
                || "application/json".equals(mime)
                || "application/manifest+json".equals(mime)
                || "image/svg+xml".equals(mime);
    }

    private void openExternal(String url) {
        if (url == null) return;
        String lower = url.toLowerCase(Locale.ROOT);
        if (!lower.startsWith("http://") && !lower.startsWith("https://")) return;
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception ignored) {}
    }

    private void emitOtaEvent(JSONObject payload) {
        final String js = "(function(){try{if(window.__kaoyanOtaEvent)window.__kaoyanOtaEvent("
                + JSONObject.quote(payload.toString()) + ");}catch(e){}})()";
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    private JSONObject readJsonFromAsset(String name) {
        try (InputStream is = getAssets().open(name)) {
            String txt = readStreamUtf8(is, 2L * 1024L * 1024L);
            return new JSONObject(txt);
        } catch (Exception e) {
            return null;
        }
    }

    private JSONObject readJsonFromFile(File f) {
        if (f == null || !f.isFile()) return null;
        try (InputStream is = new FileInputStream(f)) {
            String txt = readStreamUtf8(is, 2L * 1024L * 1024L);
            return new JSONObject(txt);
        } catch (Exception e) {
            return null;
        }
    }

    private static String readStreamUtf8(InputStream is, long maxBytes) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        long total = 0;
        int n;
        while ((n = is.read(buf)) != -1) {
            total += n;
            if (total > maxBytes) throw new Exception("响应体积超出上限");
            bos.write(buf, 0, n);
        }
        return new String(bos.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String computeSha256(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream is = new BufferedInputStream(new FileInputStream(f))) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = is.read(buf)) != -1) {
                md.update(buf, 0, n);
            }
        }
        return toHexLower(md.digest());
    }

    private static String toHexLower(byte[] bytes) {
        char[] hex = "0123456789abcdef".toCharArray();
        char[] out = new char[bytes.length * 2];
        for (int i = 0; i < bytes.length; i++) {
            int v = bytes[i] & 0xFF;
            out[i * 2] = hex[v >>> 4];
            out[i * 2 + 1] = hex[v & 0x0F];
        }
        return new String(out);
    }

    private static void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File c : children) deleteRecursive(c);
            }
        }
        target.delete();
    }

    private static void copyFile(File src, File dst) throws Exception {
        File parent = dst.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            throw new Exception("创建目录失败");
        }
        try (InputStream in = new BufferedInputStream(new FileInputStream(src));
             OutputStream out = new FileOutputStream(dst)) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            out.flush();
        }
    }

    private static String fetchRemoteString(String urlStr, long maxBytes) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setConnectTimeout(8000);
        conn.setReadTimeout(15000);
        conn.setUseCaches(false);
        conn.setRequestProperty("Cache-Control", "no-cache");
        try {
            int code = conn.getResponseCode();
            if (code != 200) throw new Exception("HTTP " + code);
            try (InputStream is = conn.getInputStream()) {
                return readStreamUtf8(is, maxBytes);
            }
        } finally {
            conn.disconnect();
        }
    }

    private static String downloadAndVerify(String urlStr, File dst, String expectedSha) throws Exception {
        File parent = dst.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            throw new Exception("创建暂存目录失败");
        }
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(25000);
        conn.setUseCaches(false);
        conn.setRequestProperty("Cache-Control", "no-cache");
        try {
            int code = conn.getResponseCode();
            if (code != 200) throw new Exception("下载失败 HTTP " + code);
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            long total = 0;
            try (InputStream is = new BufferedInputStream(conn.getInputStream());
                 OutputStream os = new FileOutputStream(dst)) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = is.read(buf)) != -1) {
                    total += n;
                    if (total > MAX_OTA_FILE_BYTES) throw new Exception("单文件超过 10MB 上限");
                    md.update(buf, 0, n);
                    os.write(buf, 0, n);
                }
                os.flush();
            }
            String actualSha = toHexLower(md.digest());
            if (!actualSha.equalsIgnoreCase(expectedSha)) {
                dst.delete();
                throw new Exception("文件 SHA-256 校验不匹配");
            }
            return actualSha;
        } finally {
            conn.disconnect();
        }
    }

    private static String encodeRelPathUrl(String relPath) throws Exception {
        String[] parts = relPath.split("/");
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < parts.length; i++) {
            if (i > 0) sb.append('/');
            sb.append(URLEncoder.encode(parts[i], "UTF-8").replace("+", "%20"));
        }
        return sb.toString();
    }

    private static String deriveBaseUrl(String manifestUrl) {
        String clean = manifestUrl;
        int q = clean.indexOf('?');
        if (q >= 0) clean = clean.substring(0, q);
        int slash = clean.lastIndexOf('/');
        return slash >= 0 ? clean.substring(0, slash + 1) : ALLOWED_OTA_PREFIX;
    }

    private JSONObject getActiveManifest() {
        JSONObject live = readJsonFromFile(new File(otaLiveDir, "ota-manifest.json"));
        if (live != null && live.optJSONObject("files") != null) return live;
        return readJsonFromAsset("ota-manifest.json");
    }

    private JSONObject getFileMap(JSONObject manifest) {
        return manifest != null ? manifest.optJSONObject("files") : null;
    }

    private String getAppVersionName() {
        try {
            PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            return pi.versionName != null ? pi.versionName : "3.2.0";
        } catch (Exception e) {
            return "3.2.0";
        }
    }

    @SuppressWarnings("deprecation")
    private long getAppVersionCode() {
        try {
            PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            if (Build.VERSION.SDK_INT >= 28) {
                return pi.getLongVersionCode();
            }
            return pi.versionCode;
        } catch (Exception e) {
            return 1;
        }
    }

    private class AndroidBridge {
        @JavascriptInterface
        public String getAppInfo() {
            JSONObject out = new JSONObject();
            try {
                JSONObject live = readJsonFromFile(new File(otaLiveDir, "ota-manifest.json"));
                out.put("appVersion", getAppVersionName());
                out.put("versionCode", getAppVersionCode());
                out.put("hasOta", live != null);
                out.put("otaVersion", live != null ? live.optString("version", "") : "");
                out.put("otaBuild", live != null ? live.optLong("build", 0) : 0);
                out.put("manifestUrl", DEFAULT_MANIFEST_URL);
            } catch (Exception ignored) {}
            return out.toString();
        }

        @JavascriptInterface
        public void checkOtaOnly(final String manifestUrl) {
            if (manifestUrl == null || !manifestUrl.startsWith(ALLOWED_OTA_PREFIX)) return;
            otaExecutor.execute(() -> {
                try {
                    String sep = manifestUrl.contains("?") ? "&" : "?";
                    String raw = fetchRemoteString(manifestUrl + sep + "t=" + System.currentTimeMillis(), 1024L * 1024L);
                    JSONObject remote = new JSONObject(raw);
                    JSONObject remoteFiles = getFileMap(remote);
                    if (remoteFiles == null) return;
                    JSONObject activeFiles = getFileMap(getActiveManifest());
                    int changedCount = 0;
                    long changedBytes = 0;
                    Iterator<String> it = remoteFiles.keys();
                    while (it.hasNext()) {
                        String key = it.next();
                        JSONObject meta = remoteFiles.optJSONObject(key);
                        if (meta == null) continue;
                        String rSha = meta.optString("sha256", "").toLowerCase(Locale.ROOT);
                        JSONObject aMeta = activeFiles != null ? activeFiles.optJSONObject(key) : null;
                        String aSha = aMeta != null ? aMeta.optString("sha256", "").toLowerCase(Locale.ROOT) : "";
                        if (!rSha.equals(aSha)) {
                            changedCount++;
                            changedBytes += Math.max(0L, meta.optLong("size", 0L));
                        }
                    }
                    JSONObject ev = new JSONObject();
                    if (changedCount > 0) {
                        ev.put("state", "available");
                        ev.put("version", remote.optString("version", ""));
                        ev.put("build", remote.optLong("build", 0));
                        ev.put("changedCount", changedCount);
                        ev.put("changedBytes", changedBytes);
                    } else {
                        ev.put("state", "up_to_date");
                        ev.put("version", remote.optString("version", getAppVersionName()));
                        ev.put("build", remote.optLong("build", getAppVersionCode()));
                    }
                    emitOtaEvent(ev);
                } catch (Exception ignored) {
                    // Silent check fails quietly when offline
                }
            });
        }

        @JavascriptInterface
        public void checkAndApplyOta(final String manifestUrl) {
            if (manifestUrl == null || !manifestUrl.startsWith(ALLOWED_OTA_PREFIX)) {
                try {
                    emitOtaEvent(new JSONObject().put("state", "error").put("message", "无效的更新源地址"));
                } catch (Exception ignored) {}
                return;
            }
            if (!otaRunning.compareAndSet(false, true)) {
                return;
            }
            otaExecutor.execute(() -> {
                try {
                    emitOtaEvent(new JSONObject().put("state", "checking"));
                    String sep = manifestUrl.contains("?") ? "&" : "?";
                    String raw = fetchRemoteString(manifestUrl + sep + "t=" + System.currentTimeMillis(), 1024L * 1024L);
                    JSONObject remote = new JSONObject(raw);
                    JSONObject remoteFiles = getFileMap(remote);
                    if (remoteFiles == null || remoteFiles.length() == 0) {
                        throw new Exception("更新清单为空");
                    }
                    if (remoteFiles.length() > MAX_OTA_FILES) {
                        throw new Exception("更新文件数量超过上限");
                    }

                    JSONObject bundledFiles = getFileMap(readJsonFromAsset("ota-manifest.json"));
                    JSONObject activeFiles = getFileMap(getActiveManifest());
                    int needUpdate = 0;
                    Iterator<String> countIt = remoteFiles.keys();
                    while (countIt.hasNext()) {
                        String rel = countIt.next();
                        JSONObject meta = remoteFiles.optJSONObject(rel);
                        if (meta == null) continue;
                        String rSha = meta.optString("sha256", "").toLowerCase(Locale.ROOT);
                        JSONObject aMeta = activeFiles != null ? activeFiles.optJSONObject(rel) : null;
                        String aSha = aMeta != null ? aMeta.optString("sha256", "").toLowerCase(Locale.ROOT) : "";
                        if (!rSha.equals(aSha)) needUpdate++;
                    }
                    if (needUpdate == 0) {
                        JSONObject ok = new JSONObject();
                        ok.put("state", "up_to_date");
                        ok.put("version", remote.optString("version", getAppVersionName()));
                        ok.put("build", remote.optLong("build", getAppVersionCode()));
                        emitOtaEvent(ok);
                        return;
                    }

                    deleteRecursive(otaStagingDir);
                    if (!otaStagingDir.mkdirs()) {
                        throw new Exception("无法创建热更新暂存目录");
                    }

                    String baseUrl = deriveBaseUrl(manifestUrl);
                    int updatedCount = 0;
                    int downloadTotal = 0;
                    Iterator<String> preIt = remoteFiles.keys();
                    while (preIt.hasNext()) {
                        String rel = preIt.next();
                        if (sanitizeRelPath(rel) == null) throw new Exception("非法路径：" + rel);
                        JSONObject meta = remoteFiles.optJSONObject(rel);
                        if (meta == null) continue;
                        String rSha = meta.optString("sha256", "").toLowerCase(Locale.ROOT);
                        if (!SHA256_HEX.matcher(rSha).matches()) throw new Exception("非法校验码：" + rel);
                        long sz = meta.optLong("size", 0L);
                        if (sz < 0 || sz > MAX_OTA_FILE_BYTES) throw new Exception("文件体积超限：" + rel);
                        JSONObject bMeta = bundledFiles != null ? bundledFiles.optJSONObject(rel) : null;
                        String bSha = bMeta != null ? bMeta.optString("sha256", "").toLowerCase(Locale.ROOT) : "";
                        if (rSha.equals(bSha)) continue;
                        File prevLive = new File(otaLiveDir, rel);
                        if (prevLive.isFile() && computeSha256(prevLive).equalsIgnoreCase(rSha)) continue;
                        downloadTotal++;
                    }

                    int doneCount = 0;
                    long downloadedBytes = 0;
                    Iterator<String> it = remoteFiles.keys();
                    while (it.hasNext()) {
                        String rel = it.next();
                        JSONObject meta = remoteFiles.optJSONObject(rel);
                        if (meta == null) continue;
                        String rSha = meta.optString("sha256", "").toLowerCase(Locale.ROOT);
                        JSONObject bMeta = bundledFiles != null ? bundledFiles.optJSONObject(rel) : null;
                        String bSha = bMeta != null ? bMeta.optString("sha256", "").toLowerCase(Locale.ROOT) : "";
                        if (rSha.equals(bSha)) {
                            continue;
                        }
                        File dst = new File(otaStagingDir, rel);
                        File prevLive = new File(otaLiveDir, rel);
                        if (prevLive.isFile() && computeSha256(prevLive).equalsIgnoreCase(rSha)) {
                            copyFile(prevLive, dst);
                            continue;
                        }
                        JSONObject prog = new JSONObject();
                        prog.put("state", "downloading");
                        prog.put("done", doneCount);
                        prog.put("total", downloadTotal);
                        prog.put("file", rel);
                        emitOtaEvent(prog);

                        String fileUrl = baseUrl + encodeRelPathUrl(rel) + "?v=" + rSha.substring(0, 8);
                        downloadAndVerify(fileUrl, dst, rSha);
                        doneCount++;
                        updatedCount++;
                        downloadedBytes += dst.length();
                    }

                    File manifestDst = new File(otaStagingDir, "ota-manifest.json");
                    try (OutputStream os = new FileOutputStream(manifestDst)) {
                        os.write(raw.getBytes(StandardCharsets.UTF_8));
                        os.flush();
                    }

                    deleteRecursive(otaPrevDir);
                    boolean hadLive = otaLiveDir.exists();
                    if (hadLive && !otaLiveDir.renameTo(otaPrevDir)) {
                        throw new Exception("切换旧热更新目录失败");
                    }
                    if (!otaStagingDir.renameTo(otaLiveDir)) {
                        if (hadLive && otaPrevDir.exists()) otaPrevDir.renameTo(otaLiveDir);
                        throw new Exception("应用新热更新目录失败");
                    }
                    deleteRecursive(otaPrevDir);

                    JSONObject applied = new JSONObject();
                    applied.put("state", "applied");
                    applied.put("version", remote.optString("version", ""));
                    applied.put("build", remote.optLong("build", 0));
                    applied.put("updatedCount", updatedCount);
                    applied.put("downloadedBytes", downloadedBytes);
                    emitOtaEvent(applied);
                } catch (Exception e) {
                    deleteRecursive(otaStagingDir);
                    try {
                        emitOtaEvent(new JSONObject()
                                .put("state", "error")
                                .put("message", e.getMessage() != null ? e.getMessage() : "热更新失败"));
                    } catch (Exception ignored) {}
                } finally {
                    otaRunning.set(false);
                }
            });
        }

        @JavascriptInterface
        public void resetOta() {
            otaExecutor.execute(() -> {
                deleteRecursive(otaLiveDir);
                deleteRecursive(otaStagingDir);
                deleteRecursive(otaPrevDir);
                reloadApp();
            });
        }

        @JavascriptInterface
        public void reloadApp() {
            runOnUiThread(() -> {
                if (webView != null) {
                    webView.clearCache(true);
                    webView.loadUrl(START_URL);
                }
            });
        }

        @JavascriptInterface
        public void openExternalUrl(final String url) {
            runOnUiThread(() -> openExternal(url));
        }

        @JavascriptInterface
        public void saveExportFile(final String filename, final String content) {
            final String safeName = (filename == null || filename.trim().isEmpty())
                    ? "28kaoyan-backup.json"
                    : filename.replaceAll("[^A-Za-z0-9._-]", "_");
            runOnUiThread(() -> {
                try {
                    pendingExportContent = content != null ? content : "";
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("application/json");
                    intent.putExtra(Intent.EXTRA_TITLE, safeName);
                    startActivityForResult(intent, SAVE_EXPORT_REQUEST);
                } catch (Exception e) {
                    pendingExportContent = null;
                    notifyExportDone(false, e.getMessage() != null ? e.getMessage() : "无法启动保存对话框");
                }
            });
        }
    }
}
