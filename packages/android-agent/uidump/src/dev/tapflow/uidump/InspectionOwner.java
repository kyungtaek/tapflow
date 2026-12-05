package dev.tapflow.uidump;

import java.io.BufferedReader;
import java.io.FileReader;
import java.io.IOException;
import java.util.Locale;

/** The client half of an established loopback connection owns the app UID; the server half belongs to shell. */
final class InspectionOwner {
  static int uid(int client, int listener) throws IOException {
    try (BufferedReader v4 = new BufferedReader(new FileReader("/proc/net/tcp"));
         BufferedReader v6 = new BufferedReader(new FileReader("/proc/net/tcp6"))) {
      return uid(v4, v6, client, listener);
    }
  }

  static int uid(BufferedReader v4, BufferedReader v6, int client, int listener) throws IOException {
    int result = -1;
    String source = String.format(Locale.ROOT, ":%04X", client);
    String destination = String.format(Locale.ROOT, ":%04X", listener);
    for (BufferedReader table : new BufferedReader[] {v4, v6}) {
      String address = table == v4 ? "0100007F" : "0000000000000000FFFF00000100007F";
      String local = address + source;
      String remote = address + destination;
      String line;
      while ((line = table.readLine()) != null) {
        String[] fields = line.trim().split("\\s+", 9);
        if (fields.length < 8 || !fields[1].equals(local) || !fields[2].equals(remote) || !fields[3].equals("01")) continue;
        if (result >= 0 || !fields[7].matches("[0-9]{1,10}")) return -1;
        try { result = Integer.parseInt(fields[7]); } catch (NumberFormatException invalid) { return -1; }
      }
    }
    return result;
  }
}
