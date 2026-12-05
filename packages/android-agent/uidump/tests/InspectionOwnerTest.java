package dev.tapflow.uidump;

import java.io.BufferedReader;
import java.io.StringReader;

public final class InspectionOwnerTest {
  private static final String V4 = "0100007F";
  private static final String V6 = "0000000000000000FFFF00000100007F";
  private static String row(String source, String destination, String state, String uid) {
    return "  0: " + source + " " + destination + " " + state + " 0000:0000 00:0000 00000000 " + uid + " 0 123 1\n";
  }
  private static void check(int expected, String v4, String v6) throws Exception {
    int result = InspectionOwner.uid(new BufferedReader(new StringReader(v4)),
        new BufferedReader(new StringReader(v6)), 0xabcd, 0xef01);
    if (expected != result) throw new AssertionError("expected " + expected + ", got " + result);
  }
  public static void main(String[] args) throws Exception {
    if (!InspectionRoute.hasNoExclusions(new String[0])
        || !InspectionRoute.hasNoExclusions("".split(","))
        || InspectionRoute.hasNoExclusions(new String[] {"localhost"})
        || InspectionRoute.hasNoExclusions(new String[] {"", "example.org"})) {
      throw new AssertionError("Unexpected direct proxy exclusion match");
    }
    String client = row(V4 + ":ABCD", V4 + ":EF01", "01", "10123");
    String server = row(V4 + ":EF01", V4 + ":ABCD", "01", "2000");
    String mapped = row(V6 + ":ABCD", V6 + ":EF01", "01", "10124");
    check(10123, server + client, "");
    check(10124, server, mapped);
    check(-1, client, mapped);
    check(-1, client + client, "");
    check(-1, server, "");
    check(-1, client.replace(":EF01", ":EF02"), "");
    check(-1, client.replace("0100007F", "0200007F"), "");
    check(-1, client.replace(" 01 ", " 06 "), "");
    check(-1, client.replace("10123", "no-uid"), "");
    check(-1, "", mapped.replace("FFFF0000", "00000000"));
  }
}
