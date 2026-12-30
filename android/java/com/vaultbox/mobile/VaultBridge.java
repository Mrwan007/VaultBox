package com.vaultbox.mobile;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.Set;

/**
 * Native bridge exposed to the bundled WebView app as `window.VaultBoxAndroid`.
 * Only app-private vault file storage, clipboard, LAN HTTP and UDP discovery are
 * provided; the vault itself is encrypted/decrypted in JavaScript.
 */
public class VaultBridge {
  private static final int DISCOVERY_PORT = 17896;
  private static final String DISCOVERY_MAGIC = "VAULTBOX_DISCOVER_V1";
  private static final long BACKGROUND_LOCK_DELAY_MS = 60_000L;
  private static final int MAX_VAULT_BYTES = 32 * 1024 * 1024;

  private final Activity activity;
  private final WebView web;
  private final Handler main = new Handler(Looper.getMainLooper());
  private final Runnable lockRunnable =
      new Runnable() {
        @Override
        public void run() {
          try {
            web.evaluateJavascript(
                "window.__vaultboxForceLock && window.__vaultboxForceLock()", null);
          } catch (Exception ignored) {
          }
        }
      };

  public VaultBridge(Activity activity, WebView web) {
    this.activity = activity;
    this.web = web;
  }

  public void onPageLoaded() {
    main.removeCallbacks(lockRunnable);
  }

  public void onBackground() {
    main.removeCallbacks(lockRunnable);
    main.postDelayed(lockRunnable, BACKGROUND_LOCK_DELAY_MS);
  }

  public void onForeground() {
    main.removeCallbacks(lockRunnable);
  }

  public void shutdown() {
    main.removeCallbacks(lockRunnable);
    main.removeCallbacksAndMessages(null);
  }

  private File vaultFile() {
    return new File(activity.getFilesDir(), "vault.vbx");
  }

  @JavascriptInterface
  public String readVault() {
    File f = vaultFile();
    if (!f.exists()) return null;
    try (FileInputStream in = new FileInputStream(f);
        ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      byte[] buf = new byte[16384];
      int n;
      while ((n = in.read(buf)) > 0) {
        out.write(buf, 0, n);
        if (out.size() > MAX_VAULT_BYTES) return null;
      }
      return out.toString("UTF-8");
    } catch (Exception e) {
      return null;
    }
  }

  @JavascriptInterface
  public boolean writeVault(String json) {
    if (json == null) return false;
    File target = vaultFile();
    File dir = target.getParentFile();
    if (dir != null && !dir.exists()) dir.mkdirs();
    File tmp = new File(dir, ".vault.vbx." + System.nanoTime() + ".tmp");
    byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
    try (FileOutputStream out = new FileOutputStream(tmp)) {
      out.write(bytes);
      out.flush();
      try {
        out.getFD().sync();
      } catch (Exception ignored) {
      }
    } catch (Exception e) {
      try {
        tmp.delete();
      } catch (Exception ignored) {
      }
      return false;
    }
    // Atomic rename over the target (rename(2) replaces an existing file on Android).
    if (tmp.renameTo(target)) return true;
    try (FileOutputStream out = new FileOutputStream(target)) {
      out.write(bytes);
      out.flush();
      return true;
    } catch (Exception e) {
      return false;
    } finally {
      try {
        tmp.delete();
      } catch (Exception ignored) {
      }
    }
  }

  @JavascriptInterface
  public void copyText(final String text, final int seconds) {
    if (text == null) return;
    main.post(
        new Runnable() {
          @Override
          public void run() {
            try {
              final ClipboardManager cm =
                  (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
              if (cm == null) return;
              cm.setPrimaryClip(ClipData.newPlainText("VaultBox", text));
              if (seconds > 0) {
                main.postDelayed(
                    new Runnable() {
                      @Override
                      public void run() {
                        try {
                          if (!cm.hasPrimaryClip()) return;
                          ClipData clip = cm.getPrimaryClip();
                          if (clip == null || clip.getItemCount() == 0) return;
                          CharSequence cur = clip.getItemAt(0).coerceToText(activity);
                          if (cur != null && cur.toString().equals(text)) {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                              cm.clearPrimaryClip();
                            } else {
                              cm.setPrimaryClip(ClipData.newPlainText("", ""));
                            }
                          }
                        } catch (Exception ignored) {
                        }
                      }
                    },
                    seconds * 1000L);
              }
            } catch (Exception ignored) {
            }
          }
        });
  }

  @JavascriptInterface
  public String getInfo() {
    try {
      JSONObject o = new JSONObject();
      String name = (Build.MANUFACTURER + " " + Build.MODEL).trim();
      o.put("deviceName", name);
      o.put("sdk", Build.VERSION.SDK_INT);
      return o.toString();
    } catch (Exception e) {
      return "{}";
    }
  }

  @JavascriptInterface
  public String httpRequest(String url, String method, String headersJson, String body) {
    HttpURLConnection conn = null;
    try {
      URL u = new URL(url);
      conn = (HttpURLConnection) u.openConnection();
      String m = method == null ? "GET" : method;
      conn.setRequestMethod(m);
      conn.setConnectTimeout(6000);
      conn.setReadTimeout(40000);
      conn.setUseCaches(false);
      conn.setInstanceFollowRedirects(false);
      conn.setRequestProperty("Accept", "application/json");
      if (headersJson != null && !headersJson.isEmpty()) {
        JSONObject h = new JSONObject(headersJson);
        java.util.Iterator<String> it = h.keys();
        while (it.hasNext()) {
          String k = it.next();
          conn.setRequestProperty(k, h.optString(k));
        }
      }
      if (body != null && !"GET".equalsIgnoreCase(m)) {
        conn.setDoOutput(true);
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        conn.setFixedLengthStreamingMode(bytes.length);
        try (OutputStream os = conn.getOutputStream()) {
          os.write(bytes);
        }
      }
      int status = conn.getResponseCode();
      InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
      String text = is == null ? "" : readAll(is);
      JSONObject res = new JSONObject();
      res.put("status", status);
      res.put("body", text);
      return res.toString();
    } catch (Exception e) {
      try {
        JSONObject res = new JSONObject();
        res.put("status", 0);
        String msg = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
        res.put("error", msg);
        return res.toString();
      } catch (Exception e2) {
        return "{\"status\":0,\"error\":\"network error\"}";
      }
    } finally {
      if (conn != null) conn.disconnect();
    }
  }

  private static String readAll(InputStream in) throws Exception {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    byte[] buf = new byte[8192];
    int n;
    try {
      while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
    } finally {
      in.close();
    }
    return out.toString("UTF-8");
  }

  @JavascriptInterface
  public String discover() {
    DatagramSocket sock = null;
    JSONArray results = new JSONArray();
    try {
      sock = new DatagramSocket();
      sock.setBroadcast(true);
      sock.setSoTimeout(350);
      byte[] probe = DISCOVERY_MAGIC.getBytes(StandardCharsets.UTF_8);
      Set<String> targets = new HashSet<>();
      targets.add("255.255.255.255");
      try {
        Enumeration<NetworkInterface> nis = NetworkInterface.getNetworkInterfaces();
        while (nis != null && nis.hasMoreElements()) {
          NetworkInterface ni = nis.nextElement();
          if (!ni.isUp() || ni.isLoopback()) continue;
          for (InterfaceAddress ia : ni.getInterfaceAddresses()) {
            InetAddress b = ia.getBroadcast();
            if (b != null) targets.add(b.getHostAddress());
          }
        }
      } catch (Exception ignored) {
      }
      for (String t : targets) {
        try {
          DatagramPacket p =
              new DatagramPacket(probe, probe.length, InetAddress.getByName(t), DISCOVERY_PORT);
          sock.send(p);
        } catch (Exception ignored) {
        }
      }
      long deadline = System.currentTimeMillis() + 1900;
      Set<String> seen = new HashSet<>();
      byte[] buf = new byte[2048];
      while (System.currentTimeMillis() < deadline) {
        try {
          DatagramPacket resp = new DatagramPacket(buf, buf.length);
          sock.receive(resp);
          String txt = new String(resp.getData(), 0, resp.getLength(), StandardCharsets.UTF_8);
          JSONObject j = new JSONObject(txt);
          if (!"vaultbox".equals(j.optString("app"))) continue;
          int port = j.optInt("port", 0);
          String host = resp.getAddress().getHostAddress();
          if (port <= 0 || host == null) continue;
          String key = host + ":" + port;
          if (!seen.add(key)) continue;
          JSONObject item = new JSONObject();
          item.put("host", host);
          item.put("port", port);
          item.put("name", j.optString("name", "电脑"));
          results.put(item);
        } catch (SocketTimeoutException te) {
          // keep listening until the deadline
        } catch (Exception ignored) {
        }
      }
    } catch (Exception ignored) {
    } finally {
      if (sock != null) sock.close();
    }
    return results.toString();
  }
}
