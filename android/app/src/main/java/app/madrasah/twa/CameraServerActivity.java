package app.madrasah.twa;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.IOException;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * This phone as the institution's camera server (docs/CAMERA_GUIDE.md): others
 * watch from elsewhere through it, without Imou, while this screen is open.
 *
 * The page /camera-server of our own site does the talking (WebRTC); this screen
 * gives it the cameras of this Wi-Fi (client/src/lib/phoneCamera.ts), and shows no
 * other site. The Safety Codes never go to the page. Any page can open a
 * "madrasahserver:" link, so it starts only after a yes.
 */
public class CameraServerActivity extends Activity {
    private static final long DIM_AFTER_MS = 60_000;
    private static final long RETRY_MS = 15_000;

    private final Handler screen = new Handler(Looper.getMainLooper());
    private final ExecutorService work = Executors.newCachedThreadPool();
    private final Map<Integer, RtspCamera> open = new ConcurrentHashMap<>();
    /** Where a camera was last found. */
    private final Map<String, String> hosts = new ConcurrentHashMap<>();
    private final AtomicInteger lastId = new AtomicInteger();
    private final Runnable dim = () -> brightness(0.02f);
    private CodeStore codes;
    private WebView page;
    private String pass;
    private String address;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Uri link = getIntent().getData();
        String token = link == null ? null : link.getQueryParameter("token");
        String cameras = link == null ? null : link.getQueryParameter("cameras");
        if (token == null || cameras == null || !token.matches("[\\w.-]{1,8000}") || !cameras.matches("[\\w,-]{1,4000}")) {
            finish();
            return;
        }
        try {
            pass = new JSONObject().put("token", token).put("cameras", new JSONArray(Arrays.asList(cameras.split(",")))).toString();
        } catch (org.json.JSONException e) {
            finish();
            return;
        }
        codes = new CodeStore(this);
        address = getString(R.string.site_url) + "/camera-server";
        new AlertDialog.Builder(this)
                .setMessage(R.string.server_ask)
                .setPositiveButton(R.string.server_yes, (d, w) -> start())
                .setNegativeButton(R.string.server_no, (d, w) -> finish())
                .setOnCancelListener(d -> finish())
                .show();
    }

    private void start() {
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        page = new WebView(this);
        page.setFitsSystemWindows(true);
        page.setBackgroundColor(Color.WHITE);
        page.getSettings().setJavaScriptEnabled(true);
        page.getSettings().setDomStorageEnabled(true);
        page.addJavascriptInterface(new Phone(), "madrasahPhone");
        page.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true; // this page and no other
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (!request.isForMainFrame()) return;
                view.loadData(Base64.encodeToString(getString(R.string.server_no_internet).getBytes(java.nio.charset.StandardCharsets.UTF_8), Base64.NO_WRAP), "text/plain; charset=utf-8", "base64");
                screen.postDelayed(() -> {
                    if (!isDestroyed()) page.loadUrl(address);
                }, RETRY_MS);
            }
        });
        setContentView(page);
        page.loadUrl(address);
        screen.postDelayed(dim, DIM_AFTER_MS);
    }

    /** Dark after a minute, to spare the phone; a touch brings it back. */
    @Override
    public void onUserInteraction() {
        super.onUserInteraction();
        if (page == null) return;
        screen.removeCallbacks(dim);
        brightness(WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE);
        screen.postDelayed(dim, DIM_AFTER_MS);
    }

    private void brightness(float value) {
        WindowManager.LayoutParams look = getWindow().getAttributes();
        look.screenBrightness = value;
        getWindow().setAttributes(look);
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        screen.removeCallbacksAndMessages(null);
        for (Integer id : open.keySet()) close(id);
        work.shutdown();
        if (page != null) page.destroy();
    }

    private void tell(String script) {
        screen.post(() -> {
            if (!isDestroyed()) page.evaluateJavascript(script, null);
        });
    }

    private void answer(int call, String json) {
        tell("madrasahPhoneAnswer(" + call + "," + json + ")");
    }

    private void close(int id) {
        RtspCamera camera = open.remove(id);
        if (camera != null) work.execute(camera::close); // closing talks to the network
    }

    /** What the page may ask for. Runs on the page's own thread. */
    private final class Phone {
        @JavascriptInterface
        public String pass() {
            return pass;
        }

        @JavascriptInterface
        public void find(int call, String deviceId) {
            work.execute(() -> {
                String host = CameraFinder.find(deviceId);
                if (host == null) hosts.remove(deviceId);
                else hosts.put(deviceId, host);
                boolean ready = host != null && codes.code(deviceId) != null && !codes.refused(deviceId);
                answer(call, "{here:" + (host != null) + ",ready:" + ready + "}");
            });
        }

        @JavascriptInterface
        public void open(int call, String deviceId, String channel, boolean hd) {
            String host = hosts.get(deviceId);
            String code = codes.code(deviceId);
            if (host == null || code == null || codes.refused(deviceId) || !channel.matches("\\d{1,3}")) {
                answer(call, "{error:'NO_ANSWER'}");
                return;
            }
            int id = lastId.incrementAndGet();
            RtspCamera camera = new RtspCamera();
            open.put(id, camera);
            work.execute(() -> watch(call, id, camera, deviceId, host, Integer.parseInt(channel), hd, code));
        }

        @JavascriptInterface
        public void close(int id) {
            CameraServerActivity.this.close(id);
        }
    }

    private void watch(int call, int id, RtspCamera camera, String deviceId, String host, int channel, boolean hd, String code) {
        boolean[] playing = {false};
        try {
            camera.watch(host, CameraFinder.PORT, channel, hd, code, (h264, key, timeUs, data, parameters) -> {
                if (!playing[0]) {
                    playing[0] = true;
                    answer(call, "{id:" + id + ",codec:'" + codecName(h264, parameters) + "'}");
                }
                // The page counts as the camera does, 90 000 per second.
                tell("madrasahPhonePicture(" + id + "," + key + "," + timeUs * 9 / 100 + ",'" + Base64.encodeToString(data, Base64.NO_WRAP) + "')");
            });
        } catch (IOException e) {
            boolean wrongCode = e instanceof RtspCamera.WrongCode;
            if (wrongCode) codes.setRefused(deviceId, true); // not tried again by itself: the camera locks after several wrong ones
            if (playing[0]) tell("madrasahPhoneEnded(" + id + ")");
            else answer(call, wrongCode ? "{error:'WRONG_CODE'}" : "{error:'NO_VIDEO'}");
        } finally {
            open.remove(id);
        }
    }

    /** What WebCodecs calls this video; as in desktop/src/rtsp.js. */
    static String codecName(boolean h264, List<byte[]> parameters) {
        if (!h264) return "hev1.1.6.L153.B0";
        for (byte[] p : parameters) {
            if (p.length > 3 && (p[0] & 0x1f) == 7) return String.format(Locale.ROOT, "avc1.%02x%02x%02x", p[1], p[2], p[3]);
        }
        return "avc1.640028";
    }
}
