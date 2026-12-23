package app.madrasah.twa;

import android.media.MediaCodec;
import android.media.MediaFormat;
import android.view.Surface;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.List;

/** Draws the camera's pictures on a surface with the phone's own decoder. Used by one thread. */
final class CameraScreen implements RtspCamera.Pictures {
    interface Listener {
        /** The first picture is there, or its size changed. */
        void onSize(int width, int height);
    }

    private final Surface surface;
    private final Listener listener;
    private MediaCodec decoder;

    CameraScreen(Surface surface, Listener listener) {
        this.surface = surface;
        this.listener = listener;
    }

    @Override
    public void onPicture(boolean h264, boolean key, long timeUs, byte[] data, List<byte[]> parameters) throws IOException {
        try {
            if (decoder == null) start(h264, parameters);
            int input = -1;
            for (int i = 0; i < 100 && input < 0; i++) {
                draw();
                input = decoder.dequeueInputBuffer(10_000);
            }
            if (input < 0) throw new IOException("the decoder does not answer");
            ByteBuffer buffer = decoder.getInputBuffer(input);
            if (buffer == null || buffer.capacity() < data.length) throw new IOException("picture too big");
            buffer.put(data);
            decoder.queueInputBuffer(input, 0, data.length, timeUs, key ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0);
            draw();
        } catch (IllegalStateException | IllegalArgumentException e) {
            throw new IOException(e); // this phone cannot show this video
        }
    }

    private void start(boolean h264, List<byte[]> parameters) throws IOException {
        // The real size is in the video itself; this is only what to be ready for.
        String mime = h264 ? MediaFormat.MIMETYPE_VIDEO_AVC : MediaFormat.MIMETYPE_VIDEO_HEVC;
        MediaFormat format = MediaFormat.createVideoFormat(mime, 1920, 1080);
        format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 2 * 1024 * 1024);
        ByteArrayOutputStream together = new ByteArrayOutputStream();
        for (int i = 0; i < parameters.size(); i++) {
            byte[] one = parameters.get(i);
            if (h264) together.reset();
            together.write(new byte[] {0, 0, 0, 1});
            together.write(one);
            if (h264 && i < 2) format.setByteBuffer("csd-" + i, ByteBuffer.wrap(together.toByteArray()));
        }
        if (!h264 && together.size() > 0) format.setByteBuffer("csd-0", ByteBuffer.wrap(together.toByteArray()));
        decoder = MediaCodec.createDecoderByType(mime);
        decoder.configure(format, surface, null, 0);
        decoder.start();
    }

    private void draw() {
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        for (;;) {
            int output = decoder.dequeueOutputBuffer(info, 0);
            if (output >= 0) {
                decoder.releaseOutputBuffer(output, true);
            } else if (output == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                MediaFormat f = decoder.getOutputFormat();
                boolean cropped = f.containsKey("crop-right");
                listener.onSize(
                        cropped ? f.getInteger("crop-right") - f.getInteger("crop-left") + 1 : f.getInteger(MediaFormat.KEY_WIDTH),
                        cropped ? f.getInteger("crop-bottom") - f.getInteger("crop-top") + 1 : f.getInteger(MediaFormat.KEY_HEIGHT));
            } else if (output == MediaCodec.INFO_TRY_AGAIN_LATER) {
                return;
            }
        }
    }

    void release() {
        if (decoder != null) decoder.release();
        decoder = null;
    }
}
