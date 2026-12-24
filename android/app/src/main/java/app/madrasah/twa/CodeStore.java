package app.madrasah.twa;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** The cameras' Safety Codes, on this phone only, encrypted with a key the phone never gives out. */
final class CodeStore {
    private static final String KEY = "camera-codes";
    private final SharedPreferences saved;

    CodeStore(Context context) {
        saved = context.getSharedPreferences("cameras", Context.MODE_PRIVATE);
    }

    /** The camera refused the saved code: kept, but not sent again by itself. */
    boolean refused(String deviceId) {
        return saved.getBoolean("refused-" + deviceId, false);
    }

    void setRefused(String deviceId, boolean refused) {
        saved.edit().putBoolean("refused-" + deviceId, refused).apply();
    }

    /** Null when it is not known (or can no longer be read). */
    String code(String deviceId) {
        String text = saved.getString("code-" + deviceId, null);
        if (text == null) return null;
        try {
            byte[] all = Base64.decode(text, Base64.NO_WRAP);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, all, 0, 12));
            return new String(cipher.doFinal(all, 12, all.length - 12), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }

    void saveCode(String deviceId, String code) {
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            byte[] secret = cipher.doFinal(code.getBytes(StandardCharsets.UTF_8));
            byte[] all = new byte[12 + secret.length];
            System.arraycopy(cipher.getIV(), 0, all, 0, 12);
            System.arraycopy(secret, 0, all, 12, secret.length);
            saved.edit().putString("code-" + deviceId, Base64.encodeToString(all, Base64.NO_WRAP)).remove("refused-" + deviceId).apply();
        } catch (Exception e) {
            // Not saved: the code is asked again next time. Never written readable.
        }
    }

    private static SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey existing = (SecretKey) store.getKey(KEY, null);
        if (existing != null) return existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build());
        return generator.generateKey();
    }
}
