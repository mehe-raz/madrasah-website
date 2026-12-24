package app.madrasah.twa;

import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Makes this phone the "Cloud Server" of a machine on the same network: what the
 * machine says to the phone goes on to our own site, and the answer back. Cheap
 * machines only know plain HTTP and a bare IP address, which the site refuses
 * (docs/MACHINE_SHOP_TEST.md). Only the fixed /iclock/ paths are passed on.
 */
final class MachineRelay implements Closeable {
    static final int PORT = 8081;
    /** Tells the site that the machine did not call by itself. */
    private static final String PHONE = "via=phone";
    private static final int LARGEST = 2 * 1024 * 1024;
    private static final Pattern FIRST_LINE = Pattern.compile("(GET|POST) (/iclock/[^\\s#]*) HTTP/1\\.[01]");
    private static final Pattern SERIAL = Pattern.compile("[?&]SN=([A-Za-z0-9_-]{1,32})", Pattern.CASE_INSENSITIVE);

    interface Listener {
        /** status: the site's answer, 0 when the site could not be reached. punches: the machine's lines, or null. */
        void said(String serial, String path, int status, String punches);
    }

    private final String site;
    private final Listener listener;
    private final ServerSocket door;
    private final ExecutorService work = Executors.newCachedThreadPool();

    MachineRelay(String site, int port, Listener listener) throws IOException {
        this.site = site;
        this.listener = listener;
        door = new ServerSocket();
        door.setReuseAddress(true);
        door.bind(new InetSocketAddress(port));
        work.execute(() -> {
            while (!door.isClosed()) {
                try {
                    Socket caller = door.accept();
                    work.execute(() -> serve(caller));
                } catch (IOException | java.util.concurrent.RejectedExecutionException e) {
                    // Closed, or one caller gave up.
                }
            }
        });
    }

    int port() {
        return door.getLocalPort();
    }

    @Override
    public void close() throws IOException {
        door.close();
        work.shutdown();
    }

    private void serve(Socket caller) {
        try (Socket socket = caller) {
            socket.setSoTimeout(15_000);
            InputStream in = socket.getInputStream();
            OutputStream out = socket.getOutputStream();
            String head = head(in);
            Matcher first = FIRST_LINE.matcher(head);
            if (!first.lookingAt()) {
                answer(out, 404, "text/plain", null, new byte[0]);
                return;
            }
            Matcher length = Pattern.compile("(?im)^Content-Length:\\s*(\\d{1,9})").matcher(head);
            int size = length.find() ? Integer.parseInt(length.group(1)) : 0;
            if (size > LARGEST) {
                answer(out, 413, "text/plain", null, new byte[0]);
                return;
            }
            if (Pattern.compile("(?im)^Expect:\\s*100").matcher(head).find()) out.write("HTTP/1.1 100 Continue\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
            byte[] body = new byte[size];
            for (int at = 0; at < size; ) {
                int n = in.read(body, at, size - at);
                if (n < 0) return;
                at += n;
            }
            pass(out, first.group(1), first.group(2), body);
        } catch (IOException | RuntimeException e) {
            // The machine hung up or said something odd; it tries again by itself.
        }
    }

    private void pass(OutputStream out, String method, String path, byte[] body) throws IOException {
        Matcher sn = SERIAL.matcher(path);
        String serial = sn.find() ? sn.group(1) : "";
        String punches = method.equals("POST") && path.toUpperCase(java.util.Locale.ROOT).contains("TABLE=ATTLOG") ? new String(body, StandardCharsets.UTF_8) : null;
        HttpURLConnection request = null;
        int status = 0;
        byte[] answer = "ERROR".getBytes(StandardCharsets.US_ASCII);
        String date = null;
        try {
            request = (HttpURLConnection) new URL(site + path + (path.indexOf('?') < 0 ? "?" : "&") + PHONE).openConnection();
            request.setConnectTimeout(10_000);
            request.setReadTimeout(40_000); // the free server may be asleep
            request.setInstanceFollowRedirects(false);
            request.setRequestMethod(method);
            if (method.equals("POST")) {
                request.setRequestProperty("Content-Type", "text/plain");
                request.setDoOutput(true);
                request.setFixedLengthStreamingMode(body.length);
                request.getOutputStream().write(body);
            }
            int got = request.getResponseCode();
            answer = all(got < 400 ? request.getInputStream() : request.getErrorStream());
            date = request.getHeaderField("Date");
            status = got;
        } catch (IOException e) {
            status = 0;
        } finally {
            if (request != null) request.disconnect();
        }
        listener.said(serial, path, status, punches);
        // Never a good answer for punches that were not saved: the machine would forget them.
        answer(out, status == 0 ? 503 : status, "text/plain", date, answer);
    }

    /** Sends punches read straight from the machine, the way the machine itself would. Returns the site's answer, 0 = not reached. */
    static int sendPunch(String site, String serial, String pin, String time) {
        try {
            HttpURLConnection request = (HttpURLConnection) new URL(site + "/iclock/cdata?SN=" + serial + "&table=ATTLOG&Stamp=0&" + PHONE).openConnection();
            request.setConnectTimeout(10_000);
            request.setReadTimeout(40_000);
            request.setRequestMethod("POST");
            request.setRequestProperty("Content-Type", "text/plain");
            request.setDoOutput(true);
            request.getOutputStream().write((pin + "\t" + time + "\t0\t1\t0\t0\n").getBytes(StandardCharsets.UTF_8));
            int status = request.getResponseCode();
            request.disconnect();
            return status;
        } catch (IOException e) {
            return 0;
        }
    }

    private static void answer(OutputStream out, int status, String type, String date, byte[] body) throws IOException {
        String head = "HTTP/1.1 " + status + (status < 400 ? " OK" : " Error") + "\r\nContent-Type: " + type + "\r\n"
                + (date == null ? "" : "Date: " + date + "\r\n") // machines set their clock by it
                + "Content-Length: " + body.length + "\r\nConnection: close\r\n\r\n";
        ByteArrayOutputStream whole = new ByteArrayOutputStream();
        whole.write(head.getBytes(StandardCharsets.US_ASCII));
        whole.write(body);
        out.write(whole.toByteArray());
        out.flush();
    }

    private static String head(InputStream in) throws IOException {
        StringBuilder head = new StringBuilder();
        while (head.length() < 16_384) {
            int c = in.read();
            if (c < 0) throw new IOException("closed");
            head.append((char) c);
            if (c == '\n' && (head.toString().endsWith("\r\n\r\n") || head.toString().endsWith("\n\n"))) return head.toString();
        }
        throw new IOException("too long");
    }

    private static byte[] all(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        if (in == null) return new byte[0];
        byte[] part = new byte[8192];
        for (int n; (n = in.read(part)) > 0 && out.size() < LARGEST; ) out.write(part, 0, n);
        return out.toByteArray();
    }
}
