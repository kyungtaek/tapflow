---
title: Environment setup
description: "Check a Mac with tapflow doctor and install what is missing with tapflow setup: Xcode and a simulator runtime for iOS, a JDK, the Android SDK and AVDs for Android."
---

# Environment Setup

A Mac that runs devices for tapflow needs Xcode for iOS simulators and the Android SDK for Android emulators. `tapflow doctor` shows what is in place and what is missing, and `tapflow setup` installs most of what is missing. This page describes a Mac. On a Windows PC, `tapflow setup android` and `tapflow doctor android` work too ([Requirements → Windows](/operate/requirements#windows)), and setup writes the SDK settings to your user environment instead of a shell file.

## Check with tapflow doctor {#tapflow-doctor}

```sh
tapflow doctor
```

Without an argument it checks iOS on a Mac and Android on every machine, so on a Mac used only for iOS, the missing Android SDK fails the check. Pass a platform to check only that one.

```sh
tapflow doctor ios
tapflow doctor android
```

| Area | Checks |
|------|--------|
| Common | Node.js version, whether port 4000 is free |
| iOS | Xcode, `xcrun simctl`, an available simulator, the network filter (installed, and its version), the network hook and its symbols, Lean mode |
| Android | Android SDK, `adb`, `aapt` (build-tools), an AVD, Lean mode |

Each line is marked **✓** (ready), **⚠** (needs attention) or **✗** (failed). Only a **✗** makes the command exit with code `1`; warnings alone exit `0`.

- A missing simulator or AVD is a warning, and doctor does not need a device to be running.
- Without Xcode, or with Xcode not selected as the developer directory, the iOS section checks only Xcode, the network filter and the network hook.
- The Android SDK counts as found only when it has `cmdline-tools/latest`, which `tapflow setup android` installs.
- The port check always looks at 4000, whatever port your configuration sets. If a relay is already running on 4000, that line fails and the command exits with `1`. Run doctor with the relay stopped.

For automation, `--json` prints the result as JSON and exits the same way.

```sh
tapflow doctor --json
```

## Install with tapflow setup {#tapflow-setup}

<VideoPlayer src="/media/tapflow-setup.mp4" />

```sh
tapflow setup ios
tapflow setup android
```

Without an argument, `tapflow setup` sets up iOS on a Mac, and Android only when `adb` is already installed. When `adb` is not installed and setup runs in a terminal, it asks **Also set up Android? (adb not found)**.

Run in a terminal, setup asks before most installs and then runs them. Both its input and its output must be the terminal: piped or redirected (`tapflow setup | tee log`, or in CI), it runs nothing and prints the command for each missing step instead, and exits with `1` if any step is left. An environment with nothing missing exits with `0`. At the end it prints **SETUP COMPLETE**, or **SETUP INCOMPLETE** with the steps that are left.

### iOS {#ios}

1. **Homebrew**, if it is missing.
2. **Xcode**: setup cannot install it. It opens the App Store; install Xcode there, or from [Apple's developer site](https://developer.apple.com/xcode/), then press Enter to continue.
3. **Xcode activation**: when needed, it asks before selecting Xcode as the developer directory, and asks once before accepting the license and running the first-launch setup. Both need an administrator password.
4. **Simulator runtime**: downloaded when there is no simulator yet.
5. **Audio permission**: asks for the permission simulator audio needs, ahead of time ([Audio](/testing/audio#permission-one-time)).
6. **Network extension**: installs the system extension iOS network control needs, which macOS asks you to approve. Outside a terminal it is not installed; run `tapflow migrate net-filter` later. See [iOS network extension](/operate/network-extension).

### Android {#android}

1. **Homebrew**, if it is missing.
2. **JDK**: installs Temurin with Homebrew if no JDK is found.
3. **Android SDK**: builds an SDK at `~/Library/Android/sdk` with the command-line tools, platform-tools, the emulator, build-tools and the android-35 system image, and accepts the SDK licenses. This step does not ask first. The Android Studio app is not needed.
4. **AVDs**: if there is no AVD at all, asks and then creates up to four, one per form factor: `tapflow-compact`, `tapflow-phone`, `tapflow-large` and `tapflow-tablet`. If any AVD already exists, it creates none.

setup also writes two settings to `~/.zshrc` or `~/.bashrc`, whichever your shell uses: it sets `ANDROID_HOME` to the SDK, and adds the SDK's `platform-tools` and `emulator` directories to `PATH`. With another shell, add them yourself. The terminal you ran setup in does not pick them up, so open a new one (or run `exec $SHELL`), then run `tapflow doctor` to check.

## Devices start when a session opens {#booting-is-automatic}

setup prepares devices that can start; it does not start them. When a teammate opens a QA Session on a device, the agent starts it, so you do not need to start one yourself after setup.

## Enable HTTPS inspection on a QA simulator {#ios-network-inspection}

To see an app’s HTTP requests in a manual QA session, run the collector on the Mac that runs the iOS simulator. Use a tapflow checkout that includes `scripts/network-inspection` and run the commands from its root as the macOS user who runs the iOS agent. The collector needs Python 3.12 or later with `venv` and `pip`. Teammates only need their browsers.

1. Run `xcrun simctl list devices available`. Copy the UDID of a dedicated QA simulator, then boot it. Create a certificate authority (CA) once for the account running the agent on this Mac. If it already has a CA, skip the last command and use its previously confirmed fingerprint in step 2.

   ```sh
   UDID='<simulator-udid>'
   xcrun simctl bootstatus "$UDID" -b
   scripts/network-inspection/create-ca.sh
   ```

2. Use the confirmed SHA-256 fingerprint (printed by the creation script for a new CA) to install the public certificate in that simulator. Repeat the install for each simulator you intend to inspect. The signing key stays in `~/.tapflow/inspection-pki/ca.key` on the Mac. Keep the key, certificate and fingerprint out of the repository.

   ```sh
   scripts/network-inspection/install-ca.sh "$UDID" "$HOME/.tapflow/inspection-pki/ca.pem" '<sha256-fingerprint>'
   PYTHON=python3.12 scripts/network-inspection/setup-collector.sh --start
   ```

3. Set `TAPFLOW_INSPECTION_SOCKET` in the environment that starts the iOS agent, then restart it. On a single Mac, build the checkout with `pnpm install --frozen-lockfile` and `pnpm build`, then run:

   ```sh
   export TAPFLOW_INSPECTION_SOCKET="$HOME/.tapflow/inspection-pki/agent.sock"
   node packages/cli/bin/tapflow.js start --platform ios --device "$UDID"
   ```

4. In macOS **System Settings → Network → active service → Details → Proxies**, record the current settings. On a shared Mac, have the network operator route the QA API hostnames to `PROXY 127.0.0.1:49181` in the existing proxy auto-configuration (PAC) file. See `scripts/network-inspection/qa-domains.pac` for a hostname rule. On a dedicated Mac with direct internet access and a local relay on port 4000, **Automatic proxy configuration** can use `http://127.0.0.1:4000/tapflow-inspection.pac`. That PAC routes other fully qualified web destinations on the Mac through the collector too.
5. If teammates connect over the network, [serve the dashboard over HTTPS](/operate/https) and use `wss://` for any remote agent connection. Only a signed-in browser holding the session can inspect traffic. Plain WebSocket connections are accepted only on direct loopback. If a reverse proxy terminates TLS, list its address in `TAPFLOW_TRUSTED_PROXIES`, have it overwrite `X-Forwarded-Proto` with `https` and `X-Forwarded-For` with the client IP, and connect it to the relay over loopback or TLS. The default rathole tunnel carries plaintext between the VPS and Mac and cannot be used for inspection. The relay treats every connection from that address as proxied. An agent sharing the proxy host can use the same HTTPS endpoint. In **Settings → Default**, enable **Allow network inspection** as an Admin. [Open Network traffic in a QA session](/testing/qa-session#network-traffic) and trigger a fresh request. To try a sample, run `scripts/network-inspection/sample/build.sh` from the checkout and upload the ZIP it prints. The sample’s **Send HTTPS request** button fetches public JSON from `jsonplaceholder.typicode.com` through the collector. It can be tested before changing the Mac’s proxy settings.

Turning off **Allow network inspection** ends active captures. To retire the collector, restore the Mac’s previous proxy routing before stopping the service. The simulator continues to trust the CA until you remove that trust or retire the simulator.

## Inspect HTTP on an Android emulator {#android-network-inspection}

Use a dedicated emulator on the agent Mac. During a capture, Android’s system HTTP proxy sends proxy-aware connections through the Mac. Only connections owned by the selected package’s unique UID enter the panel. Other apps can still see different DNS or routing, and stopping capture can interrupt open connections. The gateway refuses emulators with an existing proxy, shared application UIDs, and images where the ADB shell cannot verify socket ownership.

1. Use the same Mac account that runs the Android agent. If this host has no inspection CA yet, run `scripts/network-inspection/create-ca.sh` once. Then install the worker and restart tapflow with its path in the Android agent’s environment:

   ```sh
   PYTHON=python3.12 scripts/network-inspection/setup-collector.sh --android
   export TAPFLOW_ANDROID_INSPECTION_COMMAND="$HOME/.tapflow/inspection-runtime/android-inspector"
   ```

2. Make the QA build trust the public CA for its test API domains, for example with a debug-only [Network Security Configuration](https://developer.android.com/privacy-and-security/security-config). Keep the private key on the Mac. Connections that bypass Android’s proxy do not appear. During capture, a proxied HTTPS request fails if the selected app rejects the inspection certificate, including on domains outside its QA trust settings. Stop capture and retry to use the server’s certificate on a new connection. The host reuses tapflow’s emulator and ADB. The worker runs during capture. Only the machine that builds the helper or sample APK needs a JDK and Android SDK build-tools.
3. Enable **Settings → Default → Allow network inspection**. Sign in, install the APK in a QA session, open **Network traffic**, and trigger a request after the panel reports it is listening. The same [relay transport requirements](#ios-network-inspection) apply on both platforms.

For a test APK, run `scripts/network-inspection/android-sample/build.sh` on a development machine with the Android SDK and JDK. Upload the APK it prints and tap **Send HTTPS request**. The sample trusts the local public CA for its public JSON test endpoint. You can build a second package with `build.sh "$HOME/.tapflow/inspection-pki/ca.pem" control` to check app isolation.

Closing capture restores the proxy. After an abrupt emulator or host crash, a stale proxy can keep the emulator offline. Before starting another capture, use the recovery command in `scripts/network-inspection/README.md` on the agent Mac.

### Use the iOS and Android samples on one relay

If the iOS setup above already serves App Center on port 4000, keep it running. After setting up the Android worker, open a second terminal on the same Mac. From the same checkout, connect the Android agent to that relay:

```sh
export TAPFLOW_ANDROID_INSPECTION_COMMAND="$HOME/.tapflow/inspection-runtime/android-inspector"
node packages/cli/bin/tapflow.js agent start --platform android --relay ws://127.0.0.1:4000
```

If the Android SDK is outside its default location, set `ANDROID_HOME` for both the relay and the Android agent. The relay uses the SDK build tools to identify uploaded APKs.

On the Mac, sign in at `http://127.0.0.1:4000/app-center` and upload the iOS sample ZIP and Android sample APK. Select **Probe** for iOS or **Inspection probe** for Android. Start QA, pick the device, and open **Network traffic**. Once the panel is listening, tap **Send HTTPS request** in the sample and select the request to see its status and response body.
