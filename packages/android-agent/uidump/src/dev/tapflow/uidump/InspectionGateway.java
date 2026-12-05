package dev.tapflow.uidump;

import java.io.BufferedReader;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;

/** Per-emulator proxy gateway. Only the adb controller knows the host lease's authentication token. */
public final class InspectionGateway {
  private static final int MAX_CONNECTIONS = 64;
  private final InetAddress loopback = InetAddress.getByName("127.0.0.1");
  private final ServerSocket server = new ServerSocket();
  private final Set<Socket> streams = new HashSet<>();
  private final InspectionRoute route;
  private final int uid;
  private final int user;
  private final String pkg;
  private final int reversePort;
  private final String token;
  private boolean stopped;
  private boolean restoreFailed;

  private InspectionGateway(String[] args, String token, InspectionRoute route) throws IOException {
    pkg = args[0];
    uid = Integer.parseInt(args[1]);
    user = Integer.parseInt(args[2]);
    reversePort = Integer.parseInt(args[3]);
    if (!pkg.matches("[a-zA-Z0-9_]+(\\.[a-zA-Z0-9_]+)+") || uid < 0 || user != uid / 100000
        || reversePort < 1 || reversePort > 65535) throw new IllegalArgumentException();
    this.token = token;
    this.route = route;
    server.bind(new InetSocketAddress(loopback, 0), MAX_CONNECTIONS);
  }

  private void run(BufferedReader control) throws Exception {
    if (!route.isSelectedPackage(pkg, uid, user)) throw new IOException("Package identity unavailable");
    // Merely opening proc succeeds on some images with filtered rows. Prove the accepted tuple on this kernel.
    try (Socket client = new Socket(loopback, server.getLocalPort()); Socket peer = server.accept()) {
      if (peer.getPort() != client.getLocalPort() || InspectionOwner.uid(peer.getPort(), server.getLocalPort()) != 2000) throw new IOException("Socket ownership unavailable");
    }
    Runtime.getRuntime().addShutdownHook(new Thread(this::stop));
    Thread monitor = new Thread(() -> {
      try { while (control.read() != -1) { /* EOF releases the route. */ } }
      catch (IOException ignored) { }
      stop();
    });
    monitor.setDaemon(true);
    monitor.start();
    synchronized (this) {
      if (stopped) return;
      route.install(server.getLocalPort());
      System.out.println("READY " + server.getLocalPort());
      System.out.flush();
    }
    while (true) {
      Socket client = server.accept();
      Socket host = new Socket();
      synchronized (this) {
        if (stopped || streams.size() >= MAX_CONNECTIONS * 2) {
          close(client); close(host);
          if (stopped) return;
          continue;
        }
        streams.add(client);
        streams.add(host);
      }
      Thread worker = new Thread(() -> tunnel(client, host));
      worker.setDaemon(true);
      worker.start();
    }
  }

  private void tunnel(Socket client, Socket host) {
    try {
      boolean inspect = false;
      try {
        inspect = loopback.equals(client.getInetAddress()) && InspectionOwner.uid(client.getPort(), client.getLocalPort()) == uid
            && route.isSelectedPackage(pkg, uid, user);
      } catch (Exception unavailable) { /* The undecidable connection receives ordinary proxy service. */ }
      host.connect(new InetSocketAddress(loopback, reversePort), 3000);
      host.getOutputStream().write((token + (inspect ? " inspect\n" : " pass\n")).getBytes(StandardCharsets.US_ASCII));
      Thread reply = new Thread(() -> pump(host, client));
      reply.setDaemon(true);
      reply.start();
      pump(client, host);
      reply.join();
    } catch (IOException | InterruptedException ignored) {
    } finally {
      close(client); close(host);
      synchronized (this) { streams.remove(client); streams.remove(host); }
    }
  }

  private static void pump(Socket source, Socket destination) {
    try {
      byte[] bytes = new byte[16384];
      InputStream in = source.getInputStream();
      int count;
      while ((count = in.read(bytes)) != -1) destination.getOutputStream().write(bytes, 0, count);
      destination.shutdownOutput();
    } catch (IOException disconnected) { close(source); close(destination); }
  }

  private static void close(Closeable value) {
    try { value.close(); } catch (IOException ignored) { }
  }

  private synchronized void stop() {
    if (stopped) return;
    stopped = true;
    try { route.restore(); }
    catch (Exception failed) { restoreFailed = true; System.err.println("Tapflow could not restore the Android proxy. Run InspectionGateway --recover."); }
    finally {
      close(server);
      for (Socket socket : streams) close(socket);
    }
  }

  public static void main(String[] args) throws Exception {
    try (InspectionRoute route = new InspectionRoute()) {
      if (args.length == 1 && "--recover".equals(args[0])) { route.recover(); return; }
      if (args.length != 4) throw new IllegalArgumentException("Expected package, uid, user, reverse port");
      BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.US_ASCII));
      String token = in.readLine();
      if (token == null || !token.matches("[A-Za-z0-9_-]{32,128}")) throw new IOException("Invalid lease token");
      InspectionGateway gateway = new InspectionGateway(args, token, route);
      try { gateway.run(in); }
      catch (IOException error) { synchronized (gateway) { if (!gateway.stopped) throw error; } }
      finally {
        gateway.stop();
        if (gateway.restoreFailed) System.exit(74);
      }
    }
  }
}
