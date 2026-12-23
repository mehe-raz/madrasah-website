package app.madrasah.twa;

import android.util.Base64;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Plays one camera on this network (RTSP over TCP, picture only) and hands out
 * whole H.264/H.265 pictures. The same as desktop/src/rtsp.js: change both.
 */
final class RtspCamera {
    interface Pictures {
        /** parameters: what the decoder must know first (SPS, PPS; H.265 also VPS). */
        void onPicture(boolean h264, boolean key, long timeUs, byte[] data, List<byte[]> parameters) throws IOException;
    }

    static final class WrongCode extends IOException {}

    private static final byte[] START = {0, 0, 0, 1};
    private static final int TIMEOUT_MS = 8000;
    private static final long KEEP_ALIVE_MS = 25_000;

    private final Socket socket = new Socket();
    private DataInputStream in;
    private int cseq;
    private String code;
    private String realm;
    private String nonce;
    private boolean qop;
    private String opaque;

    private static final class Answer {
        int status;
        String headers;
        String body;

        String header(String name) {
            Matcher m = Pattern.compile("(?im)^" + name + ":[ \\t]*(.*)$").matcher(headers);
            return m.find() ? m.group(1).trim() : "";
        }
    }

    void close() {
        try {
            socket.close();
        } catch (IOException e) {
            // Already closed.
        }
    }

    /** Blocks while the video runs; ends with an exception (also after close()). */
    void watch(String host, int port, int channel, boolean hd, String code, Pictures pictures) throws IOException {
        this.code = code;
        try {
            socket.connect(new InetSocketAddress(host, port), TIMEOUT_MS);
            socket.setSoTimeout(TIMEOUT_MS);
            socket.setTcpNoDelay(true);
            in = new DataInputStream(new BufferedInputStream(socket.getInputStream(), 64 * 1024));

            String address = "rtsp://" + host + ":" + port + "/cam/realmonitor?channel=" + (channel + 1) + "&subtype=" + (hd ? 0 : 1);
            Answer described = ask("DESCRIBE", address, "Accept: application/sdp\r\n");
            Matcher video = Pattern.compile("(?s)m=video.*?(?=\\r?\\nm=|$)").matcher(described.body);
            if (!video.find()) throw new IOException("no video");
            String about = video.group();
            Matcher codec = Pattern.compile("(?i)a=rtpmap:\\d+ (H26[45])/").matcher(about);
            Matcher control = Pattern.compile("a=control:(\\S+)").matcher(about);
            if (!codec.find() || !control.find()) throw new IOException("no video");
            List<byte[]> parameters = new ArrayList<>();
            Matcher sets = Pattern.compile("sprop-(?:parameter-sets|vps|sps|pps)=([^;\\s]+)").matcher(about);
            while (sets.find()) {
                for (String one : sets.group(1).split(",")) if (!one.isEmpty()) parameters.add(Base64.decode(one, Base64.DEFAULT));
            }

            String base = described.header("Content-Base");
            if (base.isEmpty()) base = address;
            String track = control.group(1);
            if (!track.toLowerCase(Locale.ROOT).startsWith("rtsp:")) track = base.replaceAll("/$", "") + "/" + track;
            Answer setup = ask("SETUP", track, "Transport: RTP/AVP/TCP;unicast;interleaved=0-1\r\n");
            String session = "Session: " + setup.header("Session").split(";")[0] + "\r\n";
            ask("PLAY", base, session + "Range: npt=0.000-\r\n");

            Depacketizer depacketizer = new Depacketizer("H264".equalsIgnoreCase(codec.group(1)), parameters, pictures);
            long asked = System.nanoTime();
            for (;;) {
                in.mark(1);
                int first = in.readUnsignedByte();
                if (first == '$') {
                    int part = in.readUnsignedByte();
                    byte[] packet = new byte[in.readUnsignedShort()];
                    in.readFully(packet);
                    if (part == 0) depacketizer.add(packet);
                } else {
                    in.reset();
                    readAnswer(); // to "still watching"
                }
                if ((System.nanoTime() - asked) / 1_000_000 > KEEP_ALIVE_MS) {
                    asked = System.nanoTime();
                    send("GET_PARAMETER", base, session);
                }
            }
        } finally {
            close();
        }
    }

    // ---- asking -------------------------------------------------------------------

    /** The code is tried once, never again: cameras lock after several wrong ones. */
    private Answer ask(String method, String uri, String headers) throws IOException {
        boolean loggedIn = nonce != null;
        send(method, uri, headers);
        Answer answer = readAnswer();
        if (answer.status == 401) {
            boolean expired = answer.headers.toLowerCase(Locale.ROOT).matches("(?s).*stale=\"?true.*");
            if (!readChallenge(answer) || (loggedIn && !expired)) throw new WrongCode();
            send(method, uri, headers);
            answer = readAnswer();
            if (answer.status == 401) throw new WrongCode();
        }
        if (answer.status != 200) throw new IOException("camera said " + answer.status);
        return answer;
    }

    private void send(String method, String uri, String headers) throws IOException {
        String login = nonce == null ? "" : "Authorization: " + digest(method, uri) + "\r\n";
        String text = method + " " + uri + " RTSP/1.0\r\nCSeq: " + (++cseq) + "\r\nUser-Agent: MadrasahERP\r\n" + headers + login + "\r\n";
        socket.getOutputStream().write(text.getBytes(StandardCharsets.UTF_8));
    }

    private Answer readAnswer() throws IOException {
        ByteArrayOutputStream head = new ByteArrayOutputStream();
        int end = 0; // how much of \r\n\r\n was seen
        while (end < 4) {
            int b = in.readUnsignedByte();
            if (head.size() == 0 && b == '$') { // a picture packet before the answer
                in.readUnsignedByte();
                in.readFully(new byte[in.readUnsignedShort()]);
                continue;
            }
            head.write(b);
            end = b == (end % 2 == 0 ? '\r' : '\n') ? end + 1 : b == '\r' ? 1 : 0;
            if (head.size() > 16_384) throw new IOException("not a camera");
        }
        Answer answer = new Answer();
        answer.headers = head.toString("UTF-8").replace("\r\n", "\n");
        Matcher status = Pattern.compile("^RTSP/\\d\\.\\d (\\d{3})").matcher(answer.headers);
        if (!status.find()) throw new IOException("not a camera");
        answer.status = Integer.parseInt(status.group(1));
        String length = answer.header("Content-Length");
        int size = length.matches("\\d{1,6}") ? Integer.parseInt(length) : 0;
        byte[] body = new byte[size];
        in.readFully(body);
        answer.body = new String(body, StandardCharsets.UTF_8);
        return answer;
    }

    /** False for "Basic": answering that would send the code readable. */
    private boolean readChallenge(Answer answer) {
        Matcher digest = Pattern.compile("(?im)^WWW-Authenticate:[ \\t]*(Digest\\s.*)$").matcher(answer.headers);
        if (!digest.find()) return false;
        String line = digest.group(1);
        realm = value(line, "realm");
        nonce = value(line, "nonce");
        qop = value(line, "qop").contains("auth");
        opaque = value(line, "opaque");
        return true;
    }

    private static String value(String line, String name) {
        Matcher m = Pattern.compile("(?i)\\b" + name + "=\"?([^\",]*)").matcher(line);
        return m.find() ? m.group(1) : "";
    }

    private String digest(String method, String uri) throws IOException {
        String ha1 = md5("admin:" + realm + ":" + code);
        String ha2 = md5(method + ":" + uri);
        String cnonce = Long.toHexString(System.nanoTime());
        String response = qop ? md5(ha1 + ":" + nonce + ":00000001:" + cnonce + ":auth:" + ha2) : md5(ha1 + ":" + nonce + ":" + ha2);
        return "Digest username=\"admin\", realm=\"" + realm + "\", nonce=\"" + nonce + "\", uri=\"" + uri + "\", response=\"" + response + "\""
                + (qop ? ", qop=auth, nc=00000001, cnonce=\"" + cnonce + "\"" : "")
                + (opaque.isEmpty() ? "" : ", opaque=\"" + opaque + "\"");
    }

    private static String md5(String text) throws IOException {
        try {
            StringBuilder hex = new StringBuilder();
            for (byte b : MessageDigest.getInstance("MD5").digest(text.getBytes(StandardCharsets.UTF_8))) {
                hex.append(String.format(Locale.ROOT, "%02x", b & 0xff));
            }
            return hex.toString();
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IOException(e);
        }
    }

    // ---- packets back into pictures ---------------------------------------------------

    private static final class Depacketizer {
        private final boolean h264;
        private final Pictures pictures;
        private List<byte[]> parameters;
        private List<byte[]> nals = new ArrayList<>();
        private ByteArrayOutputStream fragment;
        private long time;
        private long firstTime = -1;
        private int expected = -1;
        private boolean damaged; // a packet of this picture is missing
        private boolean needKey = true; // the others only say what changed since the one before

        Depacketizer(boolean h264, List<byte[]> parameters, Pictures pictures) {
            this.h264 = h264;
            this.parameters = parameters;
            this.pictures = pictures;
        }

        private int type(int first) {
            return h264 ? first & 0x1f : (first >> 1) & 0x3f;
        }

        private boolean isParameter(int type) {
            return h264 ? type == 7 || type == 8 : type >= 32 && type <= 34;
        }

        private boolean isKey(int type) {
            return h264 ? type == 5 : type >= 16 && type <= 21;
        }

        void add(byte[] p) throws IOException {
            if (p.length < 12 || (p[0] & 0xff) >> 6 != 2) return;
            int from = 12 + (p[0] & 0x0f) * 4;
            if ((p[0] & 0x10) != 0 && from + 4 <= p.length) from += 4 + short16(p, from + 2) * 4;
            int until = (p[0] & 0x20) != 0 ? p.length - (p[p.length - 1] & 0xff) : p.length;
            int sequence = short16(p, 2);
            long stamp = ((long) short16(p, 4) << 16) | short16(p, 6);
            if (stamp != time) {
                if (!nals.isEmpty()) finish();
                time = stamp;
            }
            if (expected >= 0 && sequence != expected) damaged = true;
            expected = (sequence + 1) & 0xffff;
            if (until - from < 3) return;

            int type = type(p[from]);
            int head = h264 ? 1 : 2;
            if (type == (h264 ? 24 : 48)) { // several small ones together
                for (int at = from + head; at + 2 <= until; ) {
                    int size = short16(p, at);
                    if (size == 0 || at + 2 + size > until) break;
                    nals.add(Arrays.copyOfRange(p, at + 2, at + 2 + size));
                    at += 2 + size;
                }
            } else if (type == (h264 ? 28 : 49)) { // a piece of a big one
                int info = p[from + head];
                int real = info & (h264 ? 0x1f : 0x3f);
                if ((info & 0x80) != 0) {
                    fragment = new ByteArrayOutputStream();
                    if (h264) {
                        fragment.write((p[from] & 0xe0) | real);
                    } else {
                        fragment.write((p[from] & 0x81) | (real << 1));
                        fragment.write(p[from + 1]);
                    }
                }
                if (fragment != null) {
                    fragment.write(p, from + head + 1, until - from - head - 1);
                    if ((info & 0x40) != 0) {
                        nals.add(fragment.toByteArray());
                        fragment = null;
                    }
                }
            } else {
                nals.add(Arrays.copyOfRange(p, from, until));
            }
            if ((p[1] & 0x80) != 0) finish(); // the marker: last packet of the picture
        }

        private void finish() throws IOException {
            if (damaged) {
                needKey = true;
            } else if (!nals.isEmpty()) {
                List<byte[]> own = new ArrayList<>();
                boolean key = false;
                for (byte[] nal : nals) {
                    if (isParameter(type(nal[0]))) own.add(nal);
                    if (isKey(type(nal[0]))) key = true;
                }
                if (!own.isEmpty()) parameters = own;
                if (own.size() == nals.size()) return; // they belong to the picture that follows
                if (key) needKey = false;
                if (!needKey) {
                    ByteArrayOutputStream all = new ByteArrayOutputStream();
                    if (key && own.isEmpty()) for (byte[] nal : parameters) put(all, nal);
                    for (byte[] nal : nals) put(all, nal);
                    if (firstTime < 0) firstTime = time;
                    // The camera counts 90 000 per second, in 32 bits.
                    long timeUs = ((time - firstTime) & 0xffffffffL) * 100 / 9;
                    pictures.onPicture(h264, key, timeUs, all.toByteArray(), parameters);
                }
            }
            nals = new ArrayList<>();
            fragment = null;
            damaged = false;
        }

        private static void put(ByteArrayOutputStream out, byte[] nal) {
            out.write(START, 0, START.length);
            out.write(nal, 0, nal.length);
        }

        private static int short16(byte[] b, int at) {
            return (b[at] & 0xff) << 8 | (b[at + 1] & 0xff);
        }
    }
}
