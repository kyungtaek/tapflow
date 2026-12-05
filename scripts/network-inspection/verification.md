# Simulator inspector pilot verification

Verified on macOS 27.0.1, Xcode 27.2 and iOS Simulator 27.2 on 2026-12-05.

| Check | Observed result |
| --- | --- |
| System PAC and TCP socket ownership | Two Simulators running the same app, another app on the selected Simulator, and a host client issued five marked requests each to the same URL. The selected app matched 5/5. None of the other 15 matched. |
| Simulator CA trust | The enrolled Simulator completed five HTTPS requests to a local signed test endpoint. The unenrolled Simulator reported URL error -1202. |
| Installed tapflow in Chrome | A real session holder subscribed to the installed app and read all five selected HTTP and five selected HTTPS transactions. Five HTTP requests from the other Simulator reached the origin. None appeared in the panel or HAR. The test origin used a test signing authority explicitly trusted as an upstream by the test collector. |
| Filters, export, clear and revocation | Combined filters matched all ten rows, an unmatched filter showed zero, and HAR retained the ten selected rows. Clear emptied the panel in the pilot build. Admin OFF stopped the live subscription. The JSON response token was redacted. |
| Operating collector | The separately installed launch agent on loopback delivered all five marked HTTP transactions in a further run. A second real app sent five JSON POSTs and received gzip-compressed JSON. The installed collector returned 5/5 request and response previews with the fixture token redacted on both sides. The relay served the pilot PAC with the PAC MIME type. |
| Sample app after the security review | On a separate simulator and relay, the collector confirmed the installed app before the panel opened. Launching the app and tapping its request button produced two HTTPS 200 responses. After Clear, the filter stayed active and a third HTTPS 200 appeared without restarting capture. |

The first check used an explicit host proxy and did not require a macOS Network Extension. An attempt to start mitmproxy PID capture reached the macOS user-approval gate. No PID-capture accuracy measurement is available from this run.

The app fixture used foreground URLSession GET requests. The 1,000-row cap is tested in the dashboard suite. Proxy-ignoring clients, certificate pinning, shared WebKit and background networking processes, HTTP/3, and sustained high concurrency were outside the demonstrated coverage. Reused connections established before a watch may need to be reopened. Validate the networking stacks used by each team's actual app before announcing coverage.
