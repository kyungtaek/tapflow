import Network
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
        window.rootViewController = ProbeViewController()
        self.window = window
        window.makeKeyAndVisible()
    }
}

final class ProbeViewController: UIViewController {
    private let send = UIButton(configuration: .filled())
    private let status = UILabel()
    private let body = UITextView()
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

        let stack = UIStackView(arrangedSubviews: [heading, host, send, status, body])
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

        // Each tap opens a connection that a newly opened inspector can attribute to this app.
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpShouldSetCookies = false
        config.timeoutIntervalForResource = 15
        config.proxyConfigurations = [ProxyConfiguration(httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: 49181))]
        let session = URLSession(configuration: config)
        var request = URLRequest(url: url)
        // The inspector can preview a bounded gzip response.
        request.setValue("gzip", forHTTPHeaderField: "Accept-Encoding")
        session.dataTask(with: request) { data, response, error in
            let code = (response as? HTTPURLResponse)?.statusCode
            let result = data.flatMap { String(data: $0, encoding: .utf8) }
            DispatchQueue.main.async {
                self.send.isEnabled = true
                self.status.text = "GET " + path + "  ·  " + (code.map { "HTTP " + String($0) } ?? "Failed")
                self.body.text = error?.localizedDescription ?? result
            }
        }.resume()
        session.finishTasksAndInvalidate()
    }
}
