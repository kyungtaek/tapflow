# iOS HAR sample

Build the simulator app with `scripts/network-inspection/sample/build.sh` and upload the resulting ZIP to App Center. Configure `Library/Caches/tapflow/network.har` as the **Network HAR file** for `io.tapflow.lab.Probe`.

Open **Network traffic** and tap **Send HTTPS request**. Probe requests public JSON and atomically replaces its HAR after each response. The sample keeps the last 250 requests from this launch and at most 4 KiB of each response body. Hold the **Requests** tab to test a long press. Shaking the simulator also displays a confirmation in the app.

See the [host configuration](../../docs/operate/environment-setup.md#ios-network-inspection) and [QA session guide](../../docs/testing/qa-session.md#network-traffic).
