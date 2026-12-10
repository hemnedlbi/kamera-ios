// Checks the Google Play upload key before Gradle signs the AAB (run by build-android.yml).
//   java CheckUploadKey.java <keystore file> <output dir>
// Reads the secrets from STORE_PW_SECRET, KEY_PW_SECRET and KEY_ALIAS_SECRET.
// Forgives the usual paste mistakes (spaces or line breaks at the ends, the two password
// secrets swapped, an alias that doesn't match the file's only key) and writes the values
// that really open the key to <output dir>/store_pw, key_pw and alias.
// It never prints a password — only which secret worked, or harmless facts about the ones that didn't.

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.UnrecoverableKeyException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public class CheckUploadKey {

    public static void main(String[] args) throws Exception {
        File file = new File(args[0]);
        Path out = Path.of(args[1]);
        String storeSecret = env("STORE_PW_SECRET");
        String keySecret = env("KEY_PW_SECRET");
        String aliasSecret = env("KEY_ALIAS_SECRET");

        // 1. the keystore password: try the secrets as pasted, then trimmed, then the other secret
        Map<String, String> storeTries = new LinkedHashMap<>();
        add(storeTries, "KAMERA_KEYSTORE_PASSWORD", storeSecret);
        add(storeTries, "KAMERA_KEYSTORE_PASSWORD (spaces/line breaks at the ends removed)", trim(storeSecret));
        add(storeTries, "KAMERA_KEY_PASSWORD", keySecret);
        add(storeTries, "KAMERA_KEY_PASSWORD (spaces/line breaks at the ends removed)", trim(keySecret));

        KeyStore ks = null;
        String storePw = null;
        String firstError = null;
        for (Map.Entry<String, String> t : storeTries.entrySet()) {
            try {
                ks = KeyStore.getInstance(file, t.getValue().toCharArray());
                storePw = t.getValue();
                System.out.println("upload key file (" + ks.getType() + ") opens with " + t.getKey());
                break;
            } catch (Exception e) {
                boolean wrongPassword = e instanceof IOException
                        && (e.getCause() instanceof UnrecoverableKeyException || String.valueOf(e.getMessage()).contains("password"));
                if (!wrongPassword) {
                    fail("The upload key file could not be read (" + e.getMessage() + "). Check KAMERA_KEYSTORE_B64.");
                }
                if (firstError == null) firstError = e.getMessage();
            }
        }
        if (ks == null) {
            System.out.println("KAMERA_KEYSTORE_PASSWORD: " + describe(storeSecret));
            System.out.println("KAMERA_KEY_PASSWORD:      " + describe(keySecret));
            System.out.println(storeSecret.equals(keySecret) ? "the two password secrets are identical" : "the two password secrets are different");
            fail("The upload key file decodes fine, but neither KAMERA_KEYSTORE_PASSWORD nor KAMERA_KEY_PASSWORD opens it ("
                    + (storeTries.isEmpty() ? "both are empty" : firstError) + "). "
                    + "Put only the password from the 'TCK upload key' file into both secrets "
                    + "(repo Settings > Secrets and variables > Actions), then re-run this workflow.");
        }

        // 2. the key alias: PKCS12 stores it in lower case; fall back to the file's only key
        List<String> keys = new ArrayList<>();
        for (String a : Collections.list(ks.aliases())) if (ks.isKeyEntry(a)) keys.add(a);
        String alias = null;
        for (String a : keys) if (a.equalsIgnoreCase(trim(aliasSecret))) alias = a;
        if (alias == null) {
            if (keys.size() == 1) {
                alias = keys.get(0);
                System.out.println("KAMERA_KEY_ALIAS does not match the key in the file; using the file's only key instead");
            } else {
                fail("KAMERA_KEY_ALIAS does not match any of the " + keys.size() + " keys in the upload key file.");
            }
        }

        // 3. the key password: usually the same as the keystore password
        Map<String, String> keyTries = new LinkedHashMap<>();
        add(keyTries, "KAMERA_KEY_PASSWORD", keySecret);
        add(keyTries, "KAMERA_KEY_PASSWORD (spaces/line breaks at the ends removed)", trim(keySecret));
        add(keyTries, "the keystore password", storePw);
        for (Map.Entry<String, String> t : storeTries.entrySet()) add(keyTries, t.getKey(), t.getValue());
        String keyPw = null;
        for (Map.Entry<String, String> t : keyTries.entrySet()) {
            try {
                if (ks.getKey(alias, t.getValue().toCharArray()) != null) {
                    keyPw = t.getValue();
                    System.out.println("the key inside opens with " + t.getKey());
                    break;
                }
            } catch (UnrecoverableKeyException e) {
                // wrong password, try the next one
            }
        }
        if (keyPw == null) {
            System.out.println("KAMERA_KEY_PASSWORD: " + describe(keySecret));
            fail("The upload key file opens, but the key inside opens with neither password secret. "
                    + "Put the key's password into KAMERA_KEY_PASSWORD, then re-run this workflow.");
        }

        // 4. is this the upload key Google Play knows? (the certificate fingerprint is public, safe to print)
        String sha1 = HexFormat.ofDelimiter(":").withUpperCase()
                .formatHex(MessageDigest.getInstance("SHA-1").digest(ks.getCertificate(alias).getEncoded()));
        System.out.println("upload certificate SHA-1: " + sha1);
        String expected = trim(env("EXPECTED_UPLOAD_CERT_SHA1"));
        if (!expected.isEmpty() && !expected.equalsIgnoreCase(sha1)) {
            fail("This key opens, but it is not the upload key Google Play knows (Play expects SHA-1 " + expected
                    + "). Put the right key into KAMERA_KEYSTORE_B64, or after an upload key reset update EXPECTED_UPLOAD_CERT_SHA1 in build-android.yml.");
        }

        Files.writeString(out.resolve("store_pw"), storePw);
        Files.writeString(out.resolve("key_pw"), keyPw);
        Files.writeString(out.resolve("alias"), alias);
        System.out.println("upload key OK");
    }

    static String env(String name) {
        String v = System.getenv(name);
        return v == null ? "" : v;
    }

    static String trim(String v) {
        return v.replace("\uFEFF", "").strip();
    }

    // skips empty values and values already in the list
    static void add(Map<String, String> tries, String name, String value) {
        if (!value.isEmpty() && !tries.containsValue(value)) tries.put(name, value);
    }

    // harmless facts about a secret, never its value
    static String describe(String v) {
        if (v.isEmpty()) return "empty (the secret is missing)";
        List<String> f = new ArrayList<>();
        f.add(v.codePointCount(0, v.length()) + " characters");
        if (v.length() > 200 && trim(v).matches("[A-Za-z0-9+/=\\s]+")) {
            f.add("looks like the key FILE's base64 text (the KAMERA_KEYSTORE_B64 value), not the password");
        }
        if (v.contains("\n") || v.contains("\r")) f.add("has a line break");
        if (Character.isWhitespace(v.charAt(0)) || v.charAt(0) == '\uFEFF') f.add("starts with a space");
        if (Character.isWhitespace(v.charAt(v.length() - 1))) f.add("ends with a space or line break");
        if (trim(v).contains(" ")) f.add("has a space inside");
        if (v.contains(":")) f.add("contains ':' (was a label such as 'password:' pasted too?)");
        if (v.chars().anyMatch(c -> c > 127 && c != '\uFEFF')) f.add("has non-English letters (keyboard language?)");
        return String.join(", ", f);
    }

    static void fail(String message) {
        System.out.println("::error title=Google Play upload key::" + message);
        System.exit(1);
    }
}
