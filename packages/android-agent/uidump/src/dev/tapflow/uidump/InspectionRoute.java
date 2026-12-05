package dev.tapflow.uidump;

import java.io.BufferedReader;
import java.io.Closeable;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.RandomAccessFile;
import java.lang.reflect.Method;
import java.nio.channels.FileLock;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;

/** One shell-owned routing lease per emulator. Its recovery journal contains proxy settings only. */
final class InspectionRoute implements Closeable {
  private static final String BASE = "/data/local/tmp/tapflow-inspection-route";
  private static final File JOURNAL = new File(BASE + ".state");
  private static final String LEGACY = "http_proxy", HOST = "global_http_proxy_host", PORT = "global_http_proxy_port",
      EXCLUSIONS = "global_http_proxy_exclusion_list", PAC = "global_proxy_pac_url";
  private static final String[] KEYS = {LEGACY, HOST, PORT, EXCLUSIONS, PAC};
  private final RandomAccessFile file;
  private final FileLock lock;
  private final Object connectivity;
  private final Class<?> service = Class.forName("android.net.IConnectivityManager");
  private final Class<?> proxy = Class.forName("android.net.ProxyInfo");
  private final Class<?> network = Class.forName("android.net.Network");
  private final Object packages;
  private final Method packagesForUid;
  private final Method currentUser;
  private boolean ownsJournal;

  InspectionRoute() throws Exception {
    connectivity = binder("connectivity", service);
    Class<?> pm = Class.forName("android.content.pm.IPackageManager");
    packages = binder("package", pm);
    packagesForUid = pm.getMethod("getPackagesForUid", int.class);
    currentUser = Class.forName("android.app.ActivityManager").getMethod("getCurrentUser");
    file = new RandomAccessFile(BASE + ".lock", "rw");
    lock = file.getChannel().tryLock();
    if (lock == null) { file.close(); throw new IOException("Another inspection lease is active"); }
  }

  private static Object binder(String name, Class<?> type) throws Exception {
    Object handle = Class.forName("android.os.ServiceManager").getMethod("getService", String.class).invoke(null, name);
    Object value = Class.forName(type.getName() + "$Stub").getMethod("asInterface", Class.forName("android.os.IBinder")).invoke(null, handle);
    if (value == null) throw new IOException("Android service unavailable");
    return value;
  }

  boolean isSelectedPackage(String pkg, int uid, int user) throws Exception {
    if (((Integer) currentUser.invoke(null)) != user || user != uid / 100000) return false;
    String[] names = (String[]) packagesForUid.invoke(packages, uid);
    return names != null && names.length == 1 && pkg.equals(names[0]);
  }

  private Object effective(Object which) throws Exception {
    return service.getMethod("getProxyForNetwork", network).invoke(connectivity, which);
  }

  private boolean ours(Object active, int port) throws Exception {
    return active != null && "127.0.0.1".equals(proxy.getMethod("getHost").invoke(active))
        && ((Integer) proxy.getMethod("getPort").invoke(active)) == port
        && "".equals(proxy.getMethod("getPacFileUrl").invoke(active).toString())
        && hasNoExclusions((String[]) proxy.getMethod("getExclusionList").invoke(active));
  }

  static boolean hasNoExclusions(String[] entries) {
    // Android 11 splits an empty setting into one empty entry; newer releases return an empty array.
    return entries != null && (entries.length == 0 || (entries.length == 1 && "".equals(entries[0])));
  }

  private Object global() throws Exception {
    return service.getMethod("getGlobalProxy").invoke(connectivity);
  }

  private void awaitProxy(int port, boolean enabled) throws Exception {
    long start = System.nanoTime();
    do {
      Object active = global();
      if (enabled ? ours(active, port) : active == null) return;
      Thread.sleep(40);
    } while (System.nanoTime() - start < 2_000_000_000L);
    throw new IOException("Android did not apply the proxy settings");
  }

  void install(int port) throws Exception {
    if (JOURNAL.exists()) throw new IOException("Recover the previous inspection lease first");
    Map<String, String> before = settings();
    if (!inactive(before) || effective(null) != null) throw new IOException("An existing Android proxy is configured");
    Object[] networks = (Object[]) service.getMethod("getAllNetworks").invoke(connectivity);
    if (networks.length == 0) throw new IOException("No active emulator network");
    for (Object active : networks) {
      if (effective(active) != null) throw new IOException("An existing Android network proxy is configured");
    }
    File pending = new File(BASE + ".tmp");
    try (FileOutputStream raw = new FileOutputStream(pending); DataOutputStream out = new DataOutputStream(raw)) {
      out.writeInt(port);
      for (String key : KEYS) {
        String value = before.get(key);
        out.writeBoolean(value != null);
        if (value != null) out.writeUTF(value);
      }
      out.flush();
      raw.getFD().sync();
    }
    if (!pending.renameTo(JOURNAL)) throw new IOException("Could not save inspection recovery journal");
    ownsJournal = true;
    // The Binder setter is restricted to the network stack. Android observes this shell-writable setting
    // and applies the change to its live proxy tracker and modern global settings.
    command("put", "global", LEGACY, "127.0.0.1:" + port);
    awaitProxy(port, true);
    if (!ours(effective(null), port) || !storedRoute(settings(), port)) throw new IOException("Android did not activate the proxy");
  }

  private static boolean empty(String value) { return value == null || value.isEmpty(); }

  private static boolean inactive(Map<String, String> values) {
    return (empty(values.get(LEGACY)) || ":0".equals(values.get(LEGACY)))
        && empty(values.get(HOST)) && (empty(values.get(PORT)) || "0".equals(values.get(PORT)))
        && empty(values.get(EXCLUSIONS)) && empty(values.get(PAC));
  }

  private static boolean storedRoute(Map<String, String> actual, int port) {
    return "127.0.0.1".equals(actual.get(HOST)) && Integer.toString(port).equals(actual.get(PORT))
        && empty(actual.get(EXCLUSIONS)) && empty(actual.get(PAC)) && ("127.0.0.1:" + port).equals(actual.get(LEGACY));
  }

  void restore() throws Exception {
    if (ownsJournal) recover();
  }

  void recover() throws Exception {
    if (!JOURNAL.exists()) return;
    Map<String, String> before = new HashMap<>();
    int port;
    boolean clearing;
    try (DataInputStream in = new DataInputStream(new FileInputStream(JOURNAL))) {
      port = in.readInt();
      for (String key : KEYS) if (in.readBoolean()) before.put(key, in.readUTF());
      int phase = in.read();
      clearing = phase == 1;
      if (port <= 0 || port > 65535 || !inactive(before) || (phase != -1 && (!clearing || in.read() != -1))) {
        throw new IOException("Invalid proxy journal");
      }
    }
    Object global = global();
    Map<String, String> now = settings();
    String leased = "127.0.0.1:" + port;
    if (leased.equals(now.get(LEGACY))) {
      // A controller may have died while ConnectivityService was still applying the setting.
      if (global != null && !ours(global, port)) throw new IOException("Android proxy changed during inspection");
      if (!storedRoute(now, port)) {
        Map<String, String> pending = new HashMap<>(now);
        pending.remove(LEGACY);
        if (!inactive(pending)) throw new IOException("Android proxy settings changed during inspection");
      }
      if (!clearing) {
        try (RandomAccessFile state = new RandomAccessFile(JOURNAL, "rw")) {
          state.seek(state.length());
          state.writeByte(1);
          state.getFD().sync();
        }
        clearing = true;
      }
      command("put", "global", LEGACY, ":0");
      awaitProxy(port, false);
      now = settings();
    }
    // A user or device policy may have replaced our proxy. Leave their new configuration intact.
    if (clearing && global() == null && inactive(now)
        && (":0".equals(now.get(LEGACY)) || Objects.equals(before.get(LEGACY), now.get(LEGACY)))) {
      for (String key : KEYS) {
        if (Objects.equals(now.get(key), before.get(key))) continue;
        if (before.containsKey(key)) command("put", "global", key, before.get(key));
        else command("delete", "global", key);
      }
      if (!before.equals(settings())) throw new IOException("Android did not restore the saved settings");
    } else if (ours(global(), port)) {
      throw new IOException("Android proxy settings changed during inspection");
    }
    if (!JOURNAL.delete()) throw new IOException("Could not release inspection recovery journal");
    ownsJournal = false;
  }

  private static Map<String, String> settings() throws Exception {
    return command("list", "global");
  }

  private static Map<String, String> command(String... args) throws Exception {
    String[] command = new String[4 + args.length];
    command[0] = "/system/bin/timeout"; command[1] = "3"; command[2] = "/system/bin/cmd"; command[3] = "settings";
    System.arraycopy(args, 0, command, 4, args.length);
    Process child = new ProcessBuilder(command).redirectErrorStream(true).start();
    Map<String, String> values = new HashMap<>();
    boolean settingsReadable = false;
    try (BufferedReader output = new BufferedReader(new InputStreamReader(child.getInputStream(), StandardCharsets.UTF_8))) {
      String line;
      while ((line = output.readLine()) != null) {
        int equals = line.indexOf('=');
        if (equals < 1) continue;
        settingsReadable = true;
        String key = line.substring(0, equals);
        if (Arrays.asList(KEYS).contains(key)) values.put(key, line.substring(equals + 1));
      }
      if (child.waitFor() != 0 || ("list".equals(args[0]) && !settingsReadable)) throw new IOException("Android settings unavailable");
      return values;
    } finally { child.destroy(); }
  }

  @Override public void close() throws IOException {
    try { lock.release(); } finally { file.close(); }
  }
}
