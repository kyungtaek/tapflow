# iOS Simulator network inspection

[회사 CI Mac 설치 및 HTTPS 요청 확인 가이드 (한국어)](./README.ko.md)

The Bogota QA agent owns the signing key for `bogota-ca.pem`. The PEM in this directory contains the public certificate. A Simulator that trusts it can accept test-server certificates issued by that agent. Installing this certificate does not configure a traffic collector.

## Install on a disposable QA Simulator

1. Boot the intended Simulator and identify its UDID with `xcrun simctl list devices booted`.
2. Obtain the expected SHA-256 fingerprint from the agent operator. The recorded Bogota value is in `bogota-ca.sha256`. Check that it matches the value supplied by the operator.
3. Run the installer from this directory, replacing the UDID and digest.

```sh
./install-ca.sh <simulator-udid> bogota-ca.pem <operator-confirmed-sha256>
```

The installer verifies the certificate fingerprint, expiry and CA flag before invoking `simctl keychain add-root-cert` for that device. To validate trust, make a request from a test app to a test endpoint with a valid hostname and a leaf signed by this CA. Repeat from an unenrolled Simulator as a negative control.

## Provision another agent

Run `./create-ca.sh` as the account that will run the agent. It creates a one-year CA under `~/.tapflow/inspection-pki`, prints the public certificate fingerprint and refuses to replace an existing directory. Use the new agent's public `ca.pem` and its verified fingerprint with the installer. Keep `ca.key` in the agent's private directory. Back up this key separately in the operator's secret store if the same CA must survive host replacement. Possession of the public PEM alone allows client enrollment but cannot sign a leaf certificate.

## Retire or rotate the CA

Use a dedicated disposable Simulator for enrollment. At the end of its lifetime, remove that specific QA device through the normal Simulator management workflow. On the tested Xcode 27.2 runtime, simctl exposes adding a trusted root and resetting the whole keychain. Resetting the keychain also affects unrelated app credentials. Before rotation, inventory enrolled QA devices, retire or reprovision them, archive the previous key according to the operator's retention policy, then provision and enroll a fresh CA. Use the host's normal trust configuration for upstream server verification.


## Install the collector on the Simulator Mac

Install the collector only on a Mac that hosts the iOS agent and the Simulator. Testers use the tapflow web dashboard. The collector uses macOS system utilities, a Python 3.12+ interpreter with venv and pip, and mitmproxy 12.3.1 in a dedicated virtual environment. The installer leaves system network settings under operator control. Bogota's separate PID redirector trial and probe apps are development fixtures.

From this directory, run the following as the logged-in macOS user running the Simulator and tapflow iOS agent. Provision the CA under this same account first. Set `PYTHON` to the installed interpreter when it is not available as `python3`.

```sh
PYTHON=python3.12 ./setup-collector.sh --start
launchctl print "gui/$(id -u)/io.tapflow.network-inspection"
ls -l "$HOME/.tapflow/inspection-pki/agent.sock"
```

The launch agent runs the installed copy of `collector.py` under `~/.tapflow/inspection-runtime` at login. Its proxy listens on IPv4 loopback port 49181. The iOS agent uses the owner-only control socket above. Re-run the installer with `--start` to deploy collector updates. Running the installer without that option stages the runtime. Startup errors go to `~/.tapflow/inspection-runtime/collector.stderr.log`.

## Route approved QA domains

1. In macOS **System Settings → Network → active service → Details → Proxies**, record the original settings, including the automatic proxy configuration URL and enabled state. If IT manages the network service, ask the proxy owner to integrate the QA-domain rules into the existing PAC so its previous routes still apply.
2. Copy `qa-domains.pac` to your QA configuration. Replace the example hostname with the exact QA domain names for this agent. Serve it from an organization-controlled HTTP(S) endpoint reachable from that Mac, with content type `application/x-ns-proxy-autoconfig`. Only publish the PAC file.
3. On a QA host that previously used direct connections, select **Automatic proxy configuration**, enter that PAC URL and apply. The sample routes the approved domain through the local collector. If the listener is unavailable, the browser or app can fall back to DIRECT. Other domains use DIRECT.
4. Sign in to the tapflow dashboard as an Admin, enable network inspection in settings and start a manual iOS session. Install or launch the selected build. Open its Network panel, make a request to an approved QA hostname, then confirm its URL, HTTP status and response match the test server. Repeat with another app to confirm its requests stay out of that session.

The initial coverage is foreground HTTP(S) from the selected app process through the explicit proxy. Apps with certificate pinning, protocols outside HTTP, clients that ignore the configured proxy, and traffic owned by a shared system process require separate validation. Start a fresh connection when checking a new watch.

## Stop the service and restore routing

Turn off network inspection in tapflow Admin settings. Restore the recorded proxy settings on the active macOS network service. If the network owner has updated the PAC or service configuration in the meantime, have that owner remove just the QA routing rule. Confirm an ordinary HTTPS request works through the previous route before stopping the collector.

```sh
launchctl bootout "gui/$(id -u)/io.tapflow.network-inspection"
rm -f "$HOME/Library/LaunchAgents/io.tapflow.network-inspection.plist"
```

Enrolled Simulators retain trust across a collector stop. Retire dedicated QA Simulators as described above when ending the pilot. After an unclean shutdown, inspect `launchctl print` and `lsof -U` before clearing an orphaned control socket. Keep the CA key, exports, and local collector logs outside version control.

### Use the PAC served by tapflow on a dedicated QA host

A tapflow relay with this dashboard build serves `/tapflow-inspection.pac`. For a single-Mac install on port 4000 the URL is `http://127.0.0.1:4000/tapflow-inspection.pac`. This option routes fully qualified web destinations through the collector on the Simulator host and falls back to a direct connection. It leaves localhost and single-label hostnames direct. The web client reads the fixed PAC even while capture is disabled, so routing can persist after the Admin turns collection off. Use it on a dedicated QA host whose original upstream path is direct. For a shared host or an existing company PAC, use the scoped domain example above and preserve the original proxy decisions. The QA users' browser machines use their ordinary settings.

Only demo and comparison tests use the Mitmproxy Redirector system extension. The operational installer uses explicit proxy mode and does not activate a Network Extension. It does not require administrator rights, enrollment of the host system keychain, Homebrew, or the QA fixture apps. Install the collector once on each opted-in Simulator host. Enroll its own public CA on each designated QA Simulator. Install nothing on a relay that only serves the dashboard.
