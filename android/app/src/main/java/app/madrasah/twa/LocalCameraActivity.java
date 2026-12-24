package app.madrasah.twa;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Watches a camera on the same Wi-Fi directly: no internet, no Imou data limit
 * (docs/CAMERA_GUIDE.md). A web page cannot do this, so the site's camera page
 * opens this screen (client/src/lib/localCamera.ts). When the camera is not on
 * this network it goes back to the site, which plays it through Imou.
 *
 * Any page can open a "madrasahcamera:" link, so nothing in it is trusted: it only
 * says which camera, and the answers go to our own site (R.string.site_url).
 */
public class LocalCameraActivity extends Activity {
    /** The app's main screen, as in AndroidManifest.xml. */
    private static final String SITE_SCREEN = "com.google.androidbrowserhelper.trusted.LauncherActivity";

    private final Handler screen = new Handler(Looper.getMainLooper());
    private final ExecutorService work = Executors.newCachedThreadPool();
    /** One at a time: the next video waits until the last one has let go of the screen. */
    private final ExecutorService video = Executors.newSingleThreadExecutor();
    private CodeStore codes;
    /** The running video, or null. Only the newest one may change the screen. */
    private RtspCamera camera;
    private boolean surfaceReady;
    private int videoWidth = 16;
    private int videoHeight = 9;

    private int cameraId;
    private String deviceId;
    private int channel;
    private boolean hd;
    private String token;
    private String host;

    private FrameLayout all;
    private SurfaceView picture;
    private TextView message;
    private LinearLayout codeForm;
    private EditText codeInput;
    private Button retryCode;
    private LinearLayout controls;
    /** Says that this is the free way: directly, without Imou. */
    private TextView freeBadge;
    private Button quality;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Uri link = getIntent().getData();
        try {
            cameraId = Integer.parseInt(link.getQueryParameter("id"));
            deviceId = link.getQueryParameter("deviceId");
            channel = Integer.parseInt(link.getQueryParameter("channel"));
            token = link.getQueryParameter("token");
            hd = !"sd".equals(link.getQueryParameter("quality"));
            if (!deviceId.matches("[\\w-]{1,64}") || !token.matches("[\\w.-]{1,2000}")) throw new IllegalArgumentException();
        } catch (RuntimeException e) {
            finish();
            return;
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        codes = new CodeStore(this);
        buildScreen();
        search();
    }

    // ---- finding and playing ----------------------------------------------------

    private void search() {
        show(getString(R.string.camera_searching));
        work.execute(() -> {
            String found = CameraFinder.find(deviceId);
            screen.post(() -> {
                if (isFinishing() || isDestroyed()) return;
                host = found;
                if (found == null) {
                    watchThroughImou("NOT_FOUND");
                    return;
                }
                play();
            });
        });
    }

    private void play() {
        stopVideo();
        String code = codes.code(deviceId);
        if (code == null) {
            askCode(null);
            return;
        }
        if (codes.refused(deviceId)) {
            askCode(getString(R.string.camera_wrong_code));
            return;
        }
        codeForm.setVisibility(View.GONE);
        show(getString(R.string.camera_loading));
        if (!surfaceReady) return; // surfaceCreated comes back here
        RtspCamera mine = new RtspCamera();
        camera = mine;
        CameraScreen drawing = new CameraScreen(picture.getHolder().getSurface(), (width, height) -> screen.post(() -> {
            if (camera != mine) return;
            videoWidth = width;
            videoHeight = height;
            fitPicture();
            show(null);
            controls.setVisibility(View.VISIBLE);
            freeBadge.setVisibility(View.VISIBLE);
        }));
        video.execute(() -> {
            IOException problem = null;
            try {
                mine.watch(host, CameraFinder.PORT, channel, hd, code, drawing);
            } catch (IOException e) {
                problem = e;
            } finally {
                drawing.release();
            }
            boolean wrongCode = problem instanceof RtspCamera.WrongCode;
            screen.post(() -> {
                if (camera == mine) failed(wrongCode);
            });
        });
    }

    private void failed(boolean wrongCode) {
        stopVideo();
        controls.setVisibility(View.GONE);
        freeBadge.setVisibility(View.GONE);
        if (wrongCode) {
            codes.setRefused(deviceId, true); // not tried again by itself: the camera locks after several wrong ones
            askCode(getString(R.string.camera_wrong_code));
        } else {
            watchThroughImou("NO_VIDEO");
        }
    }

    /** Back to the site, which plays this camera over the internet and says why. */
    private void watchThroughImou(String why) {
        Uri page = Uri.parse(getString(R.string.site_url) + "/cameras").buildUpon()
                .appendQueryParameter("watch", String.valueOf(cameraId))
                .appendQueryParameter("why", why)
                .appendQueryParameter("app", getPackageName())
                .build();
        startActivity(new Intent(Intent.ACTION_VIEW, page).setClassName(this, SITE_SCREEN));
        finish();
    }

    private void turn(String direction) {
        work.execute(() -> {
            String problem = null;
            try {
                HttpURLConnection request = (HttpURLConnection) new URL(getString(R.string.site_url)
                        + "/api/camera-stream/" + cameraId + "/turn?token=" + token).openConnection();
                request.setConnectTimeout(10_000);
                request.setReadTimeout(20_000);
                request.setRequestMethod("POST");
                request.setRequestProperty("Content-Type", "application/json");
                request.setDoOutput(true);
                request.getOutputStream().write(("{\"direction\":\"" + direction + "\"}").getBytes(StandardCharsets.UTF_8));
                int status = request.getResponseCode();
                if (status == 401) problem = getString(R.string.camera_turn_expired);
                else if (status != 200) problem = getString(R.string.camera_turn_failed);
                request.disconnect();
            } catch (IOException e) {
                problem = getString(R.string.camera_turn_no_internet);
            }
            String text = problem;
            screen.post(() -> show(text));
        });
    }

    private void stopVideo() {
        RtspCamera old = camera;
        camera = null;
        if (old != null) work.execute(old::close); // closing talks to the network
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        stopVideo();
        work.shutdown();
        video.shutdown();
    }

    // ---- the screen ---------------------------------------------------------------

    private void show(String text) {
        message.setText(text);
        message.setVisibility(text == null ? View.GONE : View.VISIBLE);
    }

    private void askCode(String problem) {
        show(problem == null ? getString(R.string.camera_code_ask) : problem);
        codeInput.setText("");
        retryCode.setVisibility(problem == null ? View.GONE : View.VISIBLE);
        codeForm.setVisibility(View.VISIBLE);
        codeInput.requestFocus();
    }

    private void buildScreen() {
        all = new FrameLayout(this);
        all.setBackgroundColor(Color.BLACK);
        all.setFitsSystemWindows(true);

        picture = new SurfaceView(this);
        picture.getHolder().addCallback(new SurfaceHolder.Callback() {
            @Override
            public void surfaceCreated(SurfaceHolder holder) {
                surfaceReady = true;
                if (host != null && codeForm.getVisibility() != View.VISIBLE) play();
            }

            @Override
            public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {}

            @Override
            public void surfaceDestroyed(SurfaceHolder holder) { // the screen was left
                surfaceReady = false;
                stopVideo();
            }
        });
        all.addView(picture, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER));
        all.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
            if (r - l != or - ol || b - t != ob - ot) screen.post(this::fitPicture);
        });

        LinearLayout middle = column();
        message = new TextView(this);
        message.setTextColor(Color.WHITE);
        message.setTextSize(16);
        message.setGravity(Gravity.CENTER);
        message.setPadding(dp(16), dp(8), dp(16), dp(8));
        message.setBackgroundColor(0x99000000);
        middle.addView(message);
        codeForm = column();
        codeInput = new EditText(this);
        codeInput.setHint(R.string.camera_code_hint);
        codeInput.setTextColor(Color.WHITE);
        codeInput.setHintTextColor(0xFFB4B4B4);
        codeInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        codeInput.setMinWidth(dp(240));
        codeForm.addView(codeInput);
        codeForm.addView(button(getString(R.string.camera_watch), v -> {
            String code = codeInput.getText().toString().trim();
            if (code.isEmpty()) return;
            codes.saveCode(deviceId, code);
            play();
        }));
        retryCode = button(getString(R.string.camera_retry_code), v -> {
            codes.setRefused(deviceId, false);
            play();
        });
        codeForm.addView(retryCode);
        codeForm.addView(button(getString(R.string.camera_through_imou), v -> watchThroughImou("")));
        codeForm.setVisibility(View.GONE);
        middle.addView(codeForm);
        all.addView(middle, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));

        controls = new LinearLayout(this);
        controls.setGravity(Gravity.CENTER);
        controls.addView(arrow("◀", R.string.camera_left, "left"));
        controls.addView(arrow("▲", R.string.camera_up, "up"));
        controls.addView(arrow("▼", R.string.camera_down, "down"));
        controls.addView(arrow("▶", R.string.camera_right, "right"));
        quality = button(hd ? "HD" : "SD", v -> {
            hd = !hd;
            quality.setText(hd ? "HD" : "SD");
            play();
        });
        quality.setMinWidth(0);
        controls.addView(quality);
        controls.setVisibility(View.GONE);
        all.addView(controls, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM));

        freeBadge = new TextView(this);
        freeBadge.setText(R.string.camera_free);
        freeBadge.setTextColor(Color.WHITE);
        freeBadge.setTextSize(13);
        freeBadge.setPadding(dp(12), dp(6), dp(12), dp(6));
        GradientDrawable green = new GradientDrawable();
        green.setColor(0xE6047857);
        green.setCornerRadius(dp(10));
        freeBadge.setBackground(green);
        freeBadge.setVisibility(View.GONE);
        FrameLayout.LayoutParams corner = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP | Gravity.START);
        corner.setMargins(dp(8), dp(8), dp(130), 0); // the close button is on the right
        all.addView(freeBadge, corner);

        all.addView(button(getString(R.string.camera_close), v -> finish()),
                new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP | Gravity.END));
        setContentView(all);
    }

    /** As big as fits, in the camera's own shape. */
    private void fitPicture() {
        if (all.getWidth() == 0 || all.getHeight() == 0) return;
        int width = Math.min(all.getWidth(), all.getHeight() * videoWidth / videoHeight);
        ViewGroup.LayoutParams size = picture.getLayoutParams();
        size.width = width;
        size.height = width * videoHeight / videoWidth;
        picture.setLayoutParams(size);
    }

    private LinearLayout column() {
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER);
        return column;
    }

    private Button button(String text, View.OnClickListener onClick) {
        Button button = new Button(this);
        button.setText(text);
        button.setAllCaps(false);
        button.setOnClickListener(onClick);
        return button;
    }

    private Button arrow(String sign, int label, String direction) {
        Button button = button(sign, v -> turn(direction));
        button.setContentDescription(getString(label));
        button.setMinWidth(0);
        button.setMinimumWidth(dp(56));
        return button;
    }

    private int dp(int size) {
        return Math.round(size * getResources().getDisplayMetrics().density);
    }
}
