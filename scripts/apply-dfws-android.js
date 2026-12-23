#!/usr/bin/env node
/*
 * Intègre l'application au écosystème DFWS / DFWApps Store :
 *   - DFWSLauncherPlugin (lancement d'apps DFWS, deep links dfws_sync, haptique, export natif de fichiers)
 *   - MainActivity (enregistrement du plugin + réception du deep link dfws-dfwjwbackup://open)
 *   - AndroidManifest (permission VIBRATE, intent-filter dfws-dfwjwbackup, <queries> DFWS)
 *   - android/app/build.gradle (versionCode / versionName depuis RUN_NUM ou GITHUB_RUN_NUMBER)
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const ANDROID_MAIN = path.join(ROOT, "android", "app", "src", "main");
const PACKAGE_ID = "be.dualsfwshield.dfwjwbackup";
const PACKAGE_DIR = path.join(ANDROID_MAIN, "java", ...PACKAGE_ID.split("."));
const MANIFEST_PATH = path.join(ANDROID_MAIN, "AndroidManifest.xml");
const GRADLE_PATH = path.join(ROOT, "android", "app", "build.gradle");
const SCHEME = "dfws-dfwjwbackup";
const DEFAULT_FILENAME = "dfwjwbackup-export.jwlibrary";

if (!fs.existsSync(ANDROID_MAIN)) {
  console.error("[DFWJWBackup] android/app/src/main not found. Run npx cap add android first.");
  process.exit(1);
}

fs.mkdirSync(PACKAGE_DIR, { recursive: true });

// 1. DFWSLauncherPlugin.java
fs.writeFileSync(
  path.join(PACKAGE_DIR, "DFWSLauncherPlugin.java"),
  `package ${PACKAGE_ID};

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "DFWSLauncher")
public class DFWSLauncherPlugin extends Plugin {

    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        if (url == null) return null;
        String scheme = url.getScheme();
        if (scheme == null) return null;
        if (scheme.equals("http") || scheme.equals("https")) {
            String host = url.getHost();
            if (host != null && !host.equals("localhost") && !host.equals("127.0.0.1")) {
                try {
                    Intent i = new Intent(Intent.ACTION_VIEW, url);
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    getContext().startActivity(i);
                    return true;
                } catch (Throwable ignored) {}
            }
        }
        return null;
    }

    @PluginMethod
    public void isInstalled(PluginCall call) {
        JSArray ids = call.getArray("packageIds");
        String single = call.getString("packageId");
        PackageManager pm = getContext().getPackageManager();
        String found = null;
        if (ids != null) {
            for (int i = 0; i < ids.length(); i++) {
                String p = ids.optString(i, null);
                if (p != null && isPkgInstalled(pm, p)) { found = p; break; }
            }
        } else if (single != null && isPkgInstalled(pm, single)) {
            found = single;
        }
        JSObject ret = new JSObject();
        ret.put("installed", found != null);
        ret.put("packageId", found);
        call.resolve(ret);
    }

    @PluginMethod
    public void openApp(PluginCall call) {
        JSArray ids = call.getArray("packageIds");
        String scheme = call.getString("scheme", "");
        String syncToken = call.getString("syncToken", "");
        String fallbackUrl = call.getString("url", "");
        PackageManager pm = getContext().getPackageManager();

        String installedPkg = null;
        if (ids != null) {
            for (int i = 0; i < ids.length(); i++) {
                String p = ids.optString(i, null);
                if (p != null && isPkgInstalled(pm, p)) { installedPkg = p; break; }
            }
        }

        if (installedPkg != null) {
            if (scheme != null && !scheme.isEmpty() && syncToken != null && !syncToken.isEmpty()) {
                try {
                    Uri deepUri = Uri.parse(scheme + "://open?dfws_sync=" + Uri.encode(syncToken));
                    Intent deepIntent = new Intent(Intent.ACTION_VIEW, deepUri);
                    deepIntent.setPackage(installedPkg);
                    deepIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    if (deepIntent.resolveActivity(pm) != null) {
                        getContext().startActivity(deepIntent);
                        JSObject ret = new JSObject();
                        ret.put("opened", true);
                        ret.put("mode", "deep-link");
                        ret.put("packageId", installedPkg);
                        call.resolve(ret);
                        return;
                    }
                } catch (Throwable ignored) {}
            }
            Intent launchIntent = pm.getLaunchIntentForPackage(installedPkg);
            if (launchIntent != null) {
                launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(launchIntent);
                JSObject ret = new JSObject();
                ret.put("opened", true);
                ret.put("mode", "native");
                ret.put("packageId", installedPkg);
                call.resolve(ret);
                return;
            }
        }

        if (fallbackUrl != null && !fallbackUrl.isEmpty()) {
            try {
                Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(fallbackUrl));
                browserIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(browserIntent);
                JSObject ret = new JSObject();
                ret.put("opened", true);
                ret.put("mode", "browser");
                call.resolve(ret);
                return;
            } catch (Throwable err) {
                call.reject("Unable to open URL", err.getMessage());
                return;
            }
        }
        call.reject("App not installed and no fallback URL");
    }

    private OutputStream pendingOut = null;
    private File pendingFile = null;
    private String pendingName = null;
    private String pendingMime = null;
    private long pendingBytes = 0;

    private String sanitizeName(String rawName) {
        String name = new File(rawName != null && !rawName.trim().isEmpty() ? rawName : "${DEFAULT_FILENAME}").getName()
            .replace('/', '_')
            .replace('\\\\', '_')
            .trim();
        return name.isEmpty() ? "${DEFAULT_FILENAME}" : name;
    }

    private void cleanupPending() {
        try {
            if (pendingOut != null) pendingOut.close();
        } catch (Throwable ignored) {
        }
        pendingOut = null;
        if (pendingFile != null && pendingFile.exists()) {
            pendingFile.delete();
        }
        pendingFile = null;
        pendingName = null;
        pendingMime = null;
        pendingBytes = 0;
    }

    private byte[] decodeBase64(String data) {
        String clean = data != null ? data : "";
        int comma = clean.indexOf(',');
        if (clean.startsWith("data:") && comma != -1) {
            clean = clean.substring(comma + 1);
        }
        clean = clean.replace("\\n", "").replace("\\r", "").replace(" ", "");
        return Base64.decode(clean, Base64.DEFAULT);
    }

    private void copyToStream(File src, OutputStream out) throws IOException {
        try (FileInputStream in = new FileInputStream(src)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
            }
        }
        out.flush();
    }

    private void copyToFile(File src, File dst) throws IOException {
        try (FileOutputStream out = new FileOutputStream(dst)) {
            copyToStream(src, out);
        }
    }

    // Publie un fichier temporaire : d'abord dans Téléchargements/DFWJWBackup via MediaStore
    // (Android 10+), sinon via le partage natif FileProvider.
    private void publishFile(File file, String safeName, String mimeType, PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/DFWJWBackup");
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);

                ContentResolver resolver = getContext().getContentResolver();
                Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri != null) {
                    try (OutputStream out = resolver.openOutputStream(uri)) {
                        if (out == null) {
                            throw new IOException("Unable to open MediaStore output stream");
                        }
                        copyToStream(file, out);
                    }
                    ContentValues done = new ContentValues();
                    done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    resolver.update(uri, done, null, null);

                    JSObject ret = new JSObject();
                    ret.put("saved", true);
                    ret.put("mode", "downloads");
                    ret.put("filename", safeName);
                    ret.put("uri", uri.toString());
                    call.resolve(ret);
                    return;
                }
            } catch (Throwable ignored) {
            }
        }

        try {
            File outDir = new File(getContext().getCacheDir(), "exports");
            if (!outDir.exists()) {
                outDir.mkdirs();
            }
            File outFile = new File(outDir, safeName);
            copyToFile(file, outFile);
            Uri shareUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                outFile
            );
            Intent shareIntent = new Intent(Intent.ACTION_SEND);
            shareIntent.setType(mimeType);
            shareIntent.putExtra(Intent.EXTRA_STREAM, shareUri);
            shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            Intent chooser = Intent.createChooser(shareIntent, safeName);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(chooser);

            JSObject ret = new JSObject();
            ret.put("saved", true);
            ret.put("mode", "share");
            ret.put("filename", safeName);
            call.resolve(ret);
        } catch (Throwable err) {
            call.reject("Unable to save or share file", err.getMessage());
        }
    }

    // Début d'un export en morceaux : les gros fichiers (sauvegardes avec médias) sont
    // envoyés par blocs via saveFileChunk puis finalisés par saveFileEnd, pour ne jamais
    // dépasser la taille maximale d'un message du pont JS/natif.
    @PluginMethod
    public void saveFileBegin(PluginCall call) {
        cleanupPending();
        try {
            pendingName = sanitizeName(call.getString("filename", "${DEFAULT_FILENAME}"));
            pendingMime = call.getString("mimeType", "application/octet-stream");
            File outDir = new File(getContext().getCacheDir(), "exports");
            if (!outDir.exists()) {
                outDir.mkdirs();
            }
            pendingFile = new File(outDir, "pending-" + System.currentTimeMillis() + ".bin");
            pendingOut = new FileOutputStream(pendingFile);
            pendingBytes = 0;
            JSObject ret = new JSObject();
            ret.put("started", true);
            call.resolve(ret);
        } catch (Throwable err) {
            cleanupPending();
            call.reject("Unable to start export", err.getMessage());
        }
    }

    @PluginMethod
    public void saveFileChunk(PluginCall call) {
        if (pendingOut == null) {
            call.reject("No export in progress");
            return;
        }
        try {
            byte[] bytes = decodeBase64(call.getString("data", ""));
            pendingOut.write(bytes);
            pendingBytes += bytes.length;
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("bytes", pendingBytes);
            call.resolve(ret);
        } catch (Throwable err) {
            call.reject("Unable to write export chunk", err.getMessage());
        }
    }

    @PluginMethod
    public void saveFileEnd(PluginCall call) {
        if (pendingOut == null || pendingFile == null) {
            call.reject("No export in progress");
            return;
        }
        String name = pendingName;
        String mime = pendingMime;
        File file = pendingFile;
        try {
            pendingOut.flush();
            pendingOut.close();
        } catch (Throwable ignored) {
        }
        pendingOut = null;
        pendingFile = null;
        pendingName = null;
        pendingMime = null;
        pendingBytes = 0;
        try {
            publishFile(file, name, mime, call);
        } finally {
            if (file != null && file.exists()) {
                file.delete();
            }
        }
    }

    // Export en un seul appel (petits fichiers / anciens clients).
    @PluginMethod
    public void saveFile(PluginCall call) {
        String safeName = sanitizeName(call.getString("filename", "${DEFAULT_FILENAME}"));
        String mimeType = call.getString("mimeType", "application/octet-stream");
        String data = call.getString("data", "");
        if (data == null) {
            call.reject("Missing file data");
            return;
        }
        File tmp = null;
        try {
            byte[] bytes = decodeBase64(data);
            File outDir = new File(getContext().getCacheDir(), "exports");
            if (!outDir.exists()) {
                outDir.mkdirs();
            }
            tmp = new File(outDir, "single-" + System.currentTimeMillis() + ".bin");
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write(bytes);
                fos.flush();
            }
            publishFile(tmp, safeName, mimeType, call);
        } catch (Throwable err) {
            call.reject("Failed to encode file data", err.getMessage());
        } finally {
            if (tmp != null && tmp.exists()) {
                tmp.delete();
            }
        }
    }

    @PluginMethod
    public void haptic(PluginCall call) {
        String style = call.getString("style", "tick");
        JSArray patternArr = call.getArray("pattern");
        try {
            Vibrator vibrator = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) getContext().getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) {
                    vibrator = vm.getDefaultVibrator();
                }
            } else {
                vibrator = (Vibrator) getContext().getSystemService(Context.VIBRATOR_SERVICE);
            }

            if (vibrator != null && vibrator.hasVibrator()) {
                boolean isWaveform = "warning".equals(style) || "success".equals(style) || (patternArr != null && patternArr.length() > 1);
                if (!isWaveform && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    int effectId = VibrationEffect.EFFECT_TICK;
                    if ("click".equals(style)) effectId = VibrationEffect.EFFECT_CLICK;
                    else if ("heavy_click".equals(style)) effectId = VibrationEffect.EFFECT_HEAVY_CLICK;
                    else if ("double_click".equals(style)) effectId = VibrationEffect.EFFECT_DOUBLE_CLICK;
                    vibrator.vibrate(VibrationEffect.createPredefined(effectId));
                } else {
                    int len = patternArr != null ? patternArr.length() : 0;
                    long[] timings;
                    if (len > 0) {
                        timings = new long[len + 1];
                        timings[0] = 0L;
                        for (int i = 0; i < len; i++) {
                            timings[i + 1] = Math.max(4L, patternArr.optLong(i, 12L));
                        }
                    } else {
                        timings = new long[] { 0L, 12L };
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        int[] amps = new int[timings.length];
                        amps[0] = 0;
                        for (int i = 1; i < amps.length; i++) {
                            amps[i] = (i % 2 == 1) ? 200 : 0;
                        }
                        vibrator.vibrate(VibrationEffect.createWaveform(timings, amps, -1));
                    } else {
                        vibrator.vibrate(timings, -1);
                    }
                }
            }
        } catch (Throwable ignored) {}

        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    private boolean isPkgInstalled(PackageManager pm, String p) {
        try {
            pm.getPackageInfo(p, 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }
}
`,
  "utf8"
);

// 2. MainActivity.java
fs.writeFileSync(
  path.join(PACKAGE_DIR, "MainActivity.java"),
  `package ${PACKAGE_ID};

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(DFWSLauncherPlugin.class);
        super.onCreate(savedInstanceState);
        handleSyncIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleSyncIntent(intent);
    }

    private void handleSyncIntent(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data == null) return;
        String token = data.getQueryParameter("dfws_sync");
        if (token != null && !token.isEmpty() && getBridge() != null && getBridge().getWebView() != null) {
            String quoted = JSONObject.quote(token);
            getBridge().getWebView().post(() ->
                getBridge().eval("window.DFWS && window.DFWS.applySyncToken && window.DFWS.applySyncToken(" + quoted + ");", null)
            );
        }
    }
}
`,
  "utf8"
);

// 3. AndroidManifest.xml : deep-link, permission VIBRATE & requêtes écosystème DFWS
if (fs.existsSync(MANIFEST_PATH)) {
  let manifest = fs.readFileSync(MANIFEST_PATH, "utf8");
  if (!manifest.includes("android.permission.VIBRATE")) {
    manifest = manifest.replace(
      "<application",
      '    <uses-permission android:name="android.permission.VIBRATE" />\n\n    <application'
    );
  }
  if (!manifest.includes('android:scheme="' + SCHEME + '"')) {
    const deepFilter = `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="${SCHEME}" android:host="open" />
            </intent-filter>`;
    manifest = manifest.replace("</activity>", deepFilter + "\n        </activity>");
  }
  if (!manifest.includes("<queries>")) {
    const pkgs = [
      "be.dualsfwshield.dfwstore",
      "be.beerdex.app.online",
      "be.beerdex.app.offline",
      "co.median.android.yeenpjz",
      "com.dualsfwshield.dfwatch",
      "com.dfwmeteo.app",
      "org.dfwol.app",
      "be.dualsfwshield.dfwmeteo",
      "be.dualsfwshield.dfwshare",
      "be.dualsfwshield.dfwmaps",
      "be.dualsfwshield.dfwvoid",
      "be.dualsfwshield.dfwupdown",
      "be.dualsfwshield.dfwcode",
      "be.dualsfwshield.dfwblur",
      "be.dualsfwshield.dfwchess",
      "be.dualsfwshield.dfwbureacracy",
      "be.dualsfwshield.dfwdev",
      "be.dualsfwshield.dfwtower",
      "be.dualsfwshield.dfwsubtemp",
      "be.dualsfwshield.dfwspotify",
      "be.dualsfwshield.dfwprofiler",
      "be.dualsfwshield.dfwpersona",
      "be.dualsfwshield.dfwdrive",
      "be.dualsfwshield.dfwconv",
      "be.dualsfwshield.dfwlabel",
      "be.dualsfwshield.dfwjwbackup"
    ]
      .map((id) => `        <package android:name="${id}" />`)
      .join("\n");
    manifest = manifest.replace(
      "</manifest>",
      `\n    <queries>\n${pkgs}\n        <intent><action android:name="android.intent.action.VIEW" /><category android:name="android.intent.category.BROWSABLE" /><data android:scheme="https" /></intent>\n    </queries>\n</manifest>`
    );
  }
  fs.writeFileSync(MANIFEST_PATH, manifest, "utf8");
}

// 4. build.gradle : versionCode & versionName alignés sur le numéro de build
if (fs.existsSync(GRADLE_PATH)) {
  let gradle = fs.readFileSync(GRADLE_PATH, "utf8");
  const runNum = Number(process.env.RUN_NUM || process.env.GITHUB_RUN_NUMBER || "1");
  const versionCode = 100 + runNum;
  const versionName = "1.0." + runNum;
  gradle = gradle.replace(/versionCode\s+\d+/, "versionCode " + versionCode);
  gradle = gradle.replace(/versionName\s+"[^"]+"/, 'versionName "' + versionName + '"');
  fs.writeFileSync(GRADLE_PATH, gradle, "utf8");
}

console.log("[DFWJWBackup] Android launcher, deep-link (" + SCHEME + ") & versionCode updated.");
