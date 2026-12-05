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

## Android emulator

Two sample APKs with distinct package UIDs ran on an Android 15 AOSP ARM64 emulator (API 35) with SELinux enforcing. The ADB shell ran as UID 2000. Each APK trusted the host's public inspection CA for the sample API domain.

| Check | Observed result |
| --- | --- |
| Attribution | A native app opened a loopback TCP socket. The UID on the client tuple matched both the package manager’s UID and the app’s own UID. |
| Browser session | In Chrome, tapping the selected app’s button sent two HTTPS GETs, to `/todos/1` and `/todos/2`. The other APK also showed HTTP 200 for `/todos/1`. The panel and exported HAR contained only the two selected requests, both with status 200 and the expected JSON response. |
| Filters and Clear | Combining domain, URL, status and keyword filters showed one of the two requests. Changing the status to 404 showed zero. HAR retained both requests. Clear emptied the list. |
| Stop | The emulator’s global proxy settings matched their pre-capture values after Stop. The temporary ADB reverse mapping was gone. |

This run used the platform HTTPS client with fresh connections. Other emulator images and networking libraries need their own verification.

## Both samples on one relay

On 2026-12-06, one signed-in Chrome session opened both samples from App Center on port 4000. The iOS simulator and Android emulator each sent an HTTPS GET to `/todos/1`. Each session’s Network traffic panel showed HTTP 200 and a JSON response with `id` equal to `1`.
