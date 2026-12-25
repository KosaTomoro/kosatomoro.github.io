import AppKit
import CryptoKit
import Foundation

typealias Object = [String: Any]

struct Failure: Error {
    let code: String
    let detail: String?
    init(_ code: String, _ detail: String? = nil) {
        self.code = code
        self.detail = detail
    }
}

func matches(_ text: String, _ pattern: String) -> Bool {
    text.range(of: "\\A(?:\(pattern))\\z", options: .regularExpression) != nil
}

func encode(_ value: Any) throws -> Data {
    try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
}

func decode(_ data: Data) throws -> Any {
    try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

private let http: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    config.urlCache = nil
    config.timeoutIntervalForResource = 155
    return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
}()

struct Reply {
    let status: Int
    let bytes: Data
    var ok: Bool { (200...299).contains(status) }
    var fields: Object { (try? decode(bytes) as? Object) ?? [:] }
    // Only an answer the auth server itself wrote ends a session. A firewall's or
    // proxy's page with the same status does not.
    var fromAuth: Bool {
        fields["error_code"] is String || fields["msg"] is String || fields["error"] as? String == "invalid_grant"
    }
    var refusesKey: Bool { status == 401 && (fields["message"] as? String)?.contains("API key") == true }

    // What a session check makes of this answer, when it is not a success.
    func authFailure(_ statuses: [Int]) -> Failure? {
        if refusesKey { return Failure("project_key_rejected") }
        if statuses.contains(status) { return Failure(fromAuth ? "login_required" : "service_unavailable") }
        return nil
    }

    func value() throws -> Any {
        guard ok else {
            if status == 401 { throw Failure("login_required") }
            if status == 429 { throw Failure("rate_limited") }
            if status >= 500 { throw Failure("service_unavailable") }
            if fields["code"] as? String == "40001" { throw Failure("draft_conflict") }
            if fields["code"] as? String == "42501" { throw Failure("not_owner") }
            throw Failure("request_refused", "http_\(status)")
        }
        return bytes.isEmpty ? NSNull() : try decode(bytes)
    }
}

private func send(_ request: URLRequest) async throws -> Reply {
    do {
        let (bytes, response) = try await http.data(for: request)
        guard let result = response as? HTTPURLResponse else { throw Failure("network") }
        return Reply(status: result.statusCode, bytes: bytes)
    } catch {
        // URLSession errors can carry a URL, headers or a copy of the request.
        throw Failure("network")
    }
}

#if !ADMIN_FIXTURE
func checkOrigin(_ origin: String) -> Bool {
    matches(origin, #"https://[a-z0-9]+\.supabase\.co"#)
}

func consolePage() -> URL {
    URL(string: siteOrigin + "/ideas/admin/index.html")!
}

@MainActor
func openBrowser(_ url: URL) throws {
    guard NSWorkspace.shared.open(url) else { throw Failure("browser_unavailable") }
}
#endif

struct Project {
    let origin: String
    let key: String

    init(origin: String, key: String) throws {
        guard checkOrigin(origin), matches(key, "sb_publishable_[a-zA-Z0-9_-]+") else {
            throw Failure("project_invalid")
        }
        self.origin = origin
        self.key = key
    }

    // Discover public configuration at login only. Pin it to the session so
    // subsequent changes to a page, checkout or environment cannot redirect it.
    static func discover() async throws -> Project {
        let reply = try await send(URLRequest(url: consolePage(), timeoutInterval: 20))
        guard reply.ok, let page = String(data: reply.bytes, encoding: .utf8),
              let range = page.range(of: #"<div\b[^>]*\sdata-ideas-editor\b[^>]*>"#, options: .regularExpression)
        else { throw Failure("project_unavailable") }
        let tag = String(page[range])
        func attribute(_ name: String) throws -> String {
            guard let start = tag.range(of: " \(name)=\""),
                  let end = tag[start.upperBound...].firstIndex(of: "\"") else { throw Failure("project_unavailable") }
            return String(tag[start.upperBound..<end])
        }
        return try Project(origin: attribute("data-url"), key: attribute("data-key"))
    }

    func request(_ path: String, token: String? = nil, body: Object? = nil,
                 upload: Data? = nil, mime: String = "application/json") async throws -> Reply {
        guard let url = URL(string: origin + path), path.first == "/" else { throw Failure("invalid_request") }
        let isFunction = path == "/functions/v1/console-publish"
        var request = URLRequest(url: url, timeoutInterval: isFunction ? 150 : 30)
        request.setValue(key, forHTTPHeaderField: "apikey")
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if isFunction { request.setValue(siteOrigin, forHTTPHeaderField: "Origin") }
        if body != nil || upload != nil {
            request.httpMethod = "POST"
            request.setValue(mime, forHTTPHeaderField: "Content-Type")
            if let upload {
                request.httpBody = upload
                request.setValue("false", forHTTPHeaderField: "x-upsert")
            } else if let body {
                request.httpBody = try encode(body)
            }
        }
        return try await send(request)
    }

    func exchange(_ grant: String, _ fields: Object) async throws -> Session {
        let reply = try await request("/auth/v1/token?grant_type=" + grant, body: fields)
        if grant == "pkce" {
            if [400, 401, 403, 422].contains(reply.status) { throw Failure("login_denied") }
        } else if let failure = reply.authFailure([400, 401, 403, 422]) {
            throw failure
        }
        guard let result = try reply.value() as? Object,
              let access = result["access_token"] as? String, !access.isEmpty,
              let refresh = result["refresh_token"] as? String, !refresh.isEmpty,
              let duration = result["expires_in"] as? TimeInterval, duration > 0 else {
            throw Failure("invalid_session")
        }
        // Deliberately discard any provider_token, provider_refresh_token and user info.
        return Session(origin: origin, key: key, access: access, refresh: refresh,
                       expires: Date().timeIntervalSince1970 + duration)
    }

    func authorize() async throws -> Session {
        func base64url(_ bytes: Data) -> String {
            bytes.base64EncodedString().replacingOccurrences(of: "+", with: "-")
                .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        }
        var random = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, 32, &random) == errSecSuccess else {
            throw Failure("login_failed")
        }
        let verifier = base64url(Data(random))
        let challenge = base64url(Data(SHA256.hash(data: Data(verifier.utf8))))
        var url = URLComponents(string: origin + "/auth/v1/authorize")!
        url.queryItems = [
            URLQueryItem(name: "provider", value: "github"),
            URLQueryItem(name: "redirect_to", value: callback),
            URLQueryItem(name: "code_challenge", value: challenge),
            URLQueryItem(name: "code_challenge_method", value: "s256")
        ]
        try await openBrowser(url.url!)
        // The Node parent bound the loopback port before starting this child.
        // Its second line carries the one-use code; the verifier stays here.
        guard let code = readLine(), matches(code, "[A-Za-z0-9_-]{16,256}") else {
            throw Failure("login_cancelled")
        }
        return try await exchange("pkce", ["auth_code": code, "code_verifier": verifier])
    }

    func verify(_ session: Session) async throws {
        let user = try await request("/auth/v1/user", token: session.access)
        if let failure = user.authFailure([401, 403, 404]) { throw failure }
        guard let person = try user.value() as? Object, person["id"] is String else { throw Failure("invalid_session") }
        let owner = try await request("/rest/v1/rpc/is_site_owner", token: session.access, body: [:])
        guard try owner.value() as? Bool == true else { throw Failure("not_owner") }
    }

    func revoke(_ session: Session) async throws {
        let response = try await request("/auth/v1/logout?scope=local", token: session.access, body: [:])
        if let failure = response.authFailure([401, 403, 404]) { throw failure }
        guard response.ok else { throw Failure("revocation_unconfirmed") }
    }
}

// What is left to do once the session is ready. Console work runs outside the
// lock: a publish can take minutes, and reading or checking must not wait for it.
enum Outcome {
    case done(Any)
    case console(Project, String)
}

func authenticated(_ input: Object) async throws -> Outcome {
    let vault = try Vault()
    let operation = input["op"] as? String
    let previous = try vault.read()
    // For install: would replacing this program strand a session?
    if operation == "held" { return .done(["state": previous == nil ? "none" : "held"]) }
    if operation == "login" {
        guard previous == nil else { throw Failure("already_signed_in") }
        let project = try await Project.discover()
        let fresh = try await project.authorize()
        do {
            try await project.verify(fresh)
            try vault.save(fresh, replacing: false)
        } catch {
            try? await project.revoke(fresh)
            throw error
        }
        return .done(["state": "signed_in"])
    }
    guard var session = previous else {
        if operation == "logout" { return .done(["state": "signed_out"]) }
        throw Failure("login_required")
    }
    let project = try Project(origin: session.origin, key: session.key)
    let logout = operation == "logout"
    if session.logoutPending == true && !logout { throw Failure("revocation_pending") }
    if logout && session.logoutPending != true {
        // Even if the network drops, no future invocation may use this
        // session for anything except finishing this sign-out.
        session.logoutPending = true
        try vault.save(session, replacing: true)
    }
    do {
        if session.expires <= Date().timeIntervalSince1970 + 180 {
            session = try await project.exchange("refresh_token", ["refresh_token": session.refresh])
            session.logoutPending = logout
            try vault.save(session, replacing: true)
        }
        if logout {
            try await project.revoke(session)
            try vault.remove()
            return .done(["state": "signed_out"])
        }
        try await project.verify(session)
    } catch let error as Failure where error.code == "login_required" {
        try vault.remove()
        if logout { throw Failure("revocation_unconfirmed", "local_session_removed") }
        throw error
    } catch let error as Failure where error.code == "project_key_rejected" && logout {
        // The pinned key no longer works, so this session can never be used or revoked from here.
        try vault.remove()
        throw Failure("revocation_unconfirmed", "local_session_removed")
    } catch let error as Failure where logout && !error.code.hasPrefix("keychain_") {
        throw Failure("revocation_pending", error.code)
    }
    return .console(project, session.access)
}
