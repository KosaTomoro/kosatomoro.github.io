// Compiled into the local integration test only. No macOS keychain API,
// production URL or browser launch is present in that executable.
import Foundation

private let env = ProcessInfo.processInfo.environment
private let origin = env["FIXTURE_ORIGIN"] ?? ""

func checkOrigin(_ value: String) -> Bool {
    value == origin && matches(value, #"http://127\.0\.0\.1:[0-9]{1,5}"#)
}

func consolePage() -> URL {
    precondition(checkOrigin(origin))
    return URL(string: origin + "/ideas/admin/index.html")!
}

func openBrowser(_ url: URL) async throws {
    guard checkOrigin(origin) else { throw Failure("fixture") }
    let (_, result) = try await URLSession.shared.data(from: url)
    guard (result as? HTTPURLResponse)?.statusCode == 200 else { throw Failure("fixture") }
}

func stateDirectory() throws -> URL {
    guard let directory = env["FIXTURE_DIRECTORY"] else { throw Failure("fixture") }
    return URL(fileURLWithPath: directory)
}

struct Vault {
    let file: URL
    init() throws {
        file = try stateDirectory().appendingPathComponent("fixture.json")
    }

    func read() throws -> Session? {
        if env["FIXTURE_LOCKED"] != nil { throw Failure("keychain_locked_or_denied") }
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        return try JSONDecoder().decode(Session.self, from: Data(contentsOf: file))
    }

    func save(_ session: Session, replacing: Bool) throws {
        guard replacing == FileManager.default.fileExists(atPath: file.path) else { throw Failure("fixture") }
        try JSONEncoder().encode(session).write(to: file, options: .atomic)
    }

    func remove() throws {
        try FileManager.default.removeItem(at: file)
    }
}
