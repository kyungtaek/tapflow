import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = ProbeScene.self
        return configuration
    }
}

final class ProbeScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        let probe = ProbeViewController()
        probe.tabBarItem = UITabBarItem(title: "Requests", image: UIImage(systemName: "network"), tag: 0)
        let tabs = ProbeTabs()
        tabs.viewControllers = [probe]
        window.rootViewController = tabs
        self.window = window
        window.makeKeyAndVisible()
    }
}

final class ProbeTabs: UITabBarController, UIGestureRecognizerDelegate {
    override var canBecomeFirstResponder: Bool { true }

    override func viewDidLoad() {
        super.viewDidLoad()
        let hold = UILongPressGestureRecognizer(target: self, action: #selector(held))
        hold.cancelsTouchesInView = false
        hold.delegate = self
        tabBar.addGestureRecognizer(hold)
    }

    // The floating tab bar starts its selection gesture before a long press reaches its minimum duration.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool { true }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        becomeFirstResponder()
    }

    override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
        if motion == .motionShake {
            (selectedViewController as? ProbeViewController)?.showGesture("Shake received")
        } else {
            super.motionEnded(motion, with: event)
        }
    }

    @objc private func held(_ gesture: UILongPressGestureRecognizer) {
        if gesture.state == .began {
            (selectedViewController as? ProbeViewController)?.showGesture("Tab long press received")
        }
    }
}

final class ProbeViewController: UIViewController {
    private let send = UIButton(configuration: .filled())
    private let status = UILabel()
    private let body = UITextView()
    private let gestureResult = UILabel()
    private var entries = [[String: Any]]()

    func showGesture(_ description: String) {
        gestureResult.text = description
    }
    private var requestCount = 0

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let heading = UILabel()
        heading.font = .preferredFont(forTextStyle: .largeTitle)
        heading.text = "Network Probe"
        heading.adjustsFontSizeToFitWidth = true
        let host = UILabel()
        host.font = .preferredFont(forTextStyle: .subheadline)
        host.textColor = .secondaryLabel
        host.text = "jsonplaceholder.typicode.com"

        send.configuration?.title = "Send HTTPS request"
        send.addTarget(self, action: #selector(request), for: .touchUpInside)
        status.font = .preferredFont(forTextStyle: .headline)
        status.numberOfLines = 0
        body.font = .monospacedSystemFont(ofSize: 15, weight: .regular)
        body.isEditable = false
        body.backgroundColor = .secondarySystemBackground
        body.layer.cornerRadius = 10
        body.textContainerInset = UIEdgeInsets(top: 12, left: 8, bottom: 12, right: 8)

        gestureResult.text = "Shake the device or hold the Requests tab"
        gestureResult.numberOfLines = 0
        let stack = UIStackView(arrangedSubviews: [heading, host, send, status, gestureResult, body])
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: safe.topAnchor, constant: 20),
            stack.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -20),
            stack.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -20),
            send.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
        ])
        request()
    }

    @objc private func request() {
        requestCount += 1
        let path = "/todos/\((requestCount - 1) % 3 + 1)"
        let url = URL(string: "https://jsonplaceholder.typicode.com" + path)!
        send.isEnabled = false
        status.text = "GET " + path
        body.text = "Waiting for response…"

        let start = Date()
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpShouldSetCookies = false
        config.timeoutIntervalForResource = 15
        let session = URLSession(configuration: config)
        var request = URLRequest(url: url)
        request.setValue("gzip", forHTTPHeaderField: "Accept-Encoding")
        session.dataTask(with: request) { data, response, error in
            let code = (response as? HTTPURLResponse)?.statusCode
            let result = data.flatMap { String(data: $0, encoding: .utf8) }
            DispatchQueue.main.async {
                self.send.isEnabled = true
                self.status.text = "GET " + path + "  ·  " + (code.map { "HTTP " + String($0) } ?? "Failed")
                self.body.text = error?.localizedDescription ?? result
                do {
                    try self.saveHAR(url: url, start: start, response: response as? HTTPURLResponse,
                                     data: data ?? Data(), error: error)
                } catch {
                    self.status.text = "Cannot write HAR: " + error.localizedDescription
                }
            }
        }.resume()
        session.finishTasksAndInvalidate()
    }

    private func saveHAR(url: URL, start: Date, response: HTTPURLResponse?, data: Data, error: Error?) throws {
        let elapsed = max(0, Date().timeIntervalSince(start) * 1000)
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let request: [String: Any] = [
            "method": "GET", "url": url.absoluteString, "httpVersion": "",
            "headers": [["name": "Accept-Encoding", "value": "gzip"]],
            "cookies": [], "queryString": [], "headersSize": -1, "bodySize": 0
        ]
        let headers = (response?.allHeaderFields ?? [:]).map { ["name": String(describing: $0.key), "value": String(describing: $0.value)] }
        let reply: [String: Any] = [
            "status": response?.statusCode ?? 0, "statusText": "", "httpVersion": "",
            "headers": headers, "cookies": [], "redirectURL": "", "headersSize": -1,
            "bodySize": data.count, "content": ["size": data.count,
                "mimeType": response?.mimeType ?? "application/octet-stream",
                "text": String(decoding: data.prefix(4096), as: UTF8.self)]
        ]
        var entry: [String: Any] = ["startedDateTime": format.string(from: start), "time": elapsed,
            "request": request, "response": reply, "cache": [:],
            "timings": ["send": 0, "wait": elapsed, "receive": 0]]
        if let error { entry["_error"] = error.localizedDescription }
        entries.append(entry)
        if entries.count > 250 { entries.removeFirst() }
        let log: [String: Any] = ["version": "1.2", "creator": ["name": "Probe", "version": "1"], "entries": entries]
        let directory = try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask,
                                                     appropriateFor: nil, create: true).appendingPathComponent("tapflow")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try JSONSerialization.data(withJSONObject: ["log": log]).write(
            to: directory.appendingPathComponent("network.har"), options: .atomic)
    }
}
