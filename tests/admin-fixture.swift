// Compiled into the local integration test only. No login keychain, production
// URL or browser launch is present in that executable.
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

// The real Vault code, on a keychain file the test made in its own folder. It is
// never in the search list, and the login keychain is never opened.
func keychainPath() throws -> String {
    let directory = try stateDirectory().standardizedFileURL.path
    guard let path = env["FIXTURE_KEYCHAIN"], URL(fileURLWithPath: path).standardizedFileURL.path.hasPrefix(directory + "/"),
          !path.contains("login.keychain") else { throw Failure("fixture") }
    return path
}
