package app.madrasah.twa;

import java.io.IOException;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Finds an Imou camera on this Wi-Fi without a password: every address is asked
 * "who is there?" the way the camera maker does, and the camera says its serial
 * number. The same rules as desktop/src/localCameras.js. Slow: never call it on
 * the screen's own thread.
 */
final class CameraFinder {
    static final int PORT = 554;
    private static final int KNOCK_MS = 1200;
    private static final int ASK_PORT = 37810;
    private static final int ASK_FOR_MS = 3500;
    private static final int ASK_AGAIN_MS = 700;
    private static final Pattern SERIAL_ANSWER = Pattern.compile("\"SerialNo\"\\s*:\\s*\"([^\"]*)\"");
    private static final Pattern REALM = Pattern.compile("Digest\\s.*?realm=\"([^\"]*)\"", Pattern.CASE_INSENSITIVE);
    private static final Pattern SERIAL = Pattern.compile("login to [0-9A-Z]{15}$", Pattern.CASE_INSENSITIVE);

    private CameraFinder() {}

    /** The camera's address here, or null. */
    static String find(String deviceId) {
        List<String> hosts = neighbours();
        String found = askSerial(deviceId, hosts, ASK_PORT);
        return found != null ? found : pick(search(hosts), deviceId);
    }

    /** The camera with this serial number, or null. At the RTSP login newer cameras say a made-up name. */
    static String askSerial(String deviceId, List<String> hosts, int port) {
        byte[] text = "{ \"method\" : \"DHDiscover.search\", \"params\" : { \"mac\" : \"\", \"uni\" : 1 } }\n".getBytes(StandardCharsets.US_ASCII);
        ByteBuffer question = ByteBuffer.allocate(32 + text.length).order(ByteOrder.LITTLE_ENDIAN);
        question.putInt(0, 0x20).putInt(16, text.length).putInt(24, text.length);
        question.position(4);
        question.put(new byte[] {'D', 'H', 'I', 'P'});
        question.position(32);
        question.put(text);
        try (DatagramSocket socket = new DatagramSocket()) {
            long start = System.nanoTime();
            long lastAsked = -ASK_AGAIN_MS;
            byte[] space = new byte[8192];
            for (long now = 0; now < ASK_FOR_MS; now = (System.nanoTime() - start) / 1_000_000) {
                if (now - lastAsked >= ASK_AGAIN_MS) {
                    lastAsked = now;
                    for (String host : hosts) {
                        try {
                            socket.send(new DatagramPacket(question.array(), question.capacity(), InetAddress.getByName(host), port));
                        } catch (IOException e) {
                            // Nobody at this address.
                        }
                    }
                }
                DatagramPacket answer = new DatagramPacket(space, space.length);
                socket.setSoTimeout(200);
                try {
                    socket.receive(answer);
                } catch (SocketTimeoutException e) {
                    continue;
                }
                Matcher serial = SERIAL_ANSWER.matcher(new String(space, 0, answer.getLength(), StandardCharsets.ISO_8859_1));
                if (serial.find() && serial.group(1).equalsIgnoreCase(deviceId)) return answer.getAddress().getHostAddress();
            }
        } catch (IOException e) {
            // No network.
        }
        return null;
    }

    /** For cameras that did not answer askSerial(): the one that says this serial number; or the only camera there, if it does not say a serial number. */
    static String pick(Map<String, String> cameras, String deviceId) {
        for (Map.Entry<String, String> camera : cameras.entrySet()) {
            if (camera.getValue().toUpperCase(Locale.ROOT).contains(deviceId.toUpperCase(Locale.ROOT))) return camera.getKey();
        }
        if (cameras.size() != 1) return null;
        Map.Entry<String, String> only = cameras.entrySet().iterator().next();
        return SERIAL.matcher(only.getValue()).find() ? null : only.getKey();
    }

    private static Map<String, String> search(List<String> hosts) {
        Map<String, String> found = new LinkedHashMap<>();
        ExecutorService pool = Executors.newFixedThreadPool(64);
        try {
            Map<String, Future<String>> asked = new LinkedHashMap<>();
            for (String host : hosts) asked.put(host, pool.submit(() -> realmOf(host)));
            for (Map.Entry<String, Future<String>> one : asked.entrySet()) {
                String realm = one.getValue().get();
                if (realm != null) found.put(one.getKey(), realm);
            }
        } catch (Exception e) {
            // What was found so far.
        } finally {
            pool.shutdownNow();
        }
        return found;
    }

    /** Null: no camera there. Only a camera that uses the safe login (Digest) counts. */
    private static String realmOf(String host) {
        try (Socket socket = new Socket()) {
            socket.connect(new InetSocketAddress(host, PORT), KNOCK_MS);
            socket.setSoTimeout(2500);
            String ask = "DESCRIBE rtsp://" + host + ":" + PORT + "/cam/realmonitor?channel=1&subtype=1 RTSP/1.0\r\n"
                    + "CSeq: 1\r\nAccept: application/sdp\r\n\r\n";
            socket.getOutputStream().write(ask.getBytes(StandardCharsets.US_ASCII));
            InputStream in = socket.getInputStream();
            StringBuilder answer = new StringBuilder();
            byte[] part = new byte[2048];
            while (answer.length() < 8192 && answer.indexOf("\r\n\r\n") < 0) {
                int n = in.read(part);
                if (n < 0) break;
                answer.append(new String(part, 0, n, StandardCharsets.ISO_8859_1));
            }
            Matcher realm = REALM.matcher(answer);
            return answer.indexOf("RTSP/1.0 401") == 0 && realm.find() ? realm.group(1) : null;
        } catch (IOException e) {
            return null;
        }
    }

    /** Home networks only: every address whose last number differs from this phone's. */
    static List<String> neighbours() {
        List<String> own = ownAddresses();
        List<String> hosts = new ArrayList<>();
        for (String address : own) {
            String start = address.substring(0, address.lastIndexOf('.') + 1);
            for (int n = 1; n < 255; n++) {
                if (!own.contains(start + n) && !hosts.contains(start + n)) hosts.add(start + n);
            }
        }
        return hosts;
    }

    /** This phone's addresses on Wi-Fi, its own hotspot or a cable. */
    static List<String> ownAddresses() {
        List<String> own = new ArrayList<>();
        try {
            for (NetworkInterface network : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                // Not the SIM's own network (rmnet, ccmni): nothing of ours is ever there.
                if (!network.isUp() || network.isLoopback() || network.getName().matches("(rmnet|ccmni|pdp|tun).*")) continue;
                for (InetAddress address : Collections.list(network.getInetAddresses())) {
                    if (address instanceof Inet4Address && address.isSiteLocalAddress()) own.add(address.getHostAddress());
                }
            }
        } catch (IOException e) {
            // No network.
        }
        return own;
    }
}
