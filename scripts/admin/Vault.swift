// Only the binary that made the login-keychain item can read or delete it
// without a prompt: macOS knows an ad hoc signed program by its code hash, so
// every new build is a different program to the keychain (see install.mjs).
// The lock covers reading, rotating and saving the session, so two processes
// never rotate at once. Publishing runs outside it.
import Foundation
import Security

struct Session: Codable {
    let origin: String
    let key: String
    let access: String
    let refresh: String
    let expires: TimeInterval
    var logoutPending: Bool?
}

func locked<T>(_ operation: () async throws -> T) async throws -> T {
    let directory = try stateDirectory()
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                            attributes: [.posixPermissions: 0o700])
    let path = directory.appendingPathComponent("session.lock").path
    let fd = open(path, O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard fd >= 0 else { throw Failure("lock_unavailable") }
    defer { close(fd) }
    // flock is per open file description. Exiting, including a crash, unlocks it.
    let deadline = ProcessInfo.processInfo.systemUptime + 45
    while flock(fd, LOCK_EX | LOCK_NB) != 0 {
        guard errno == EWOULDBLOCK, ProcessInfo.processInfo.systemUptime < deadline else {
            throw Failure("session_busy")
        }
        try await Task.sleep(nanoseconds: 100_000_000)
    }
    return try await operation()
}

#if !ADMIN_FIXTURE
func stateDirectory() throws -> URL {
    try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                appropriateFor: nil, create: false)
        .appendingPathComponent("space.kosatomoro.admin")
}

func keychainPath() throws -> String {
    FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Keychains/login.keychain-db").path
}
#endif

// The file-based login keychain supports an ACL for this locally signed tool
// without an Apple developer team or a shared keychain access group.
struct Vault {
    private let login: SecKeychain
    private let attributes: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "space.kosatomoro.admin",
        kSecAttrAccount as String: "console-owner-v1"
    ]

    init() throws {
        var keychain: SecKeychain?
        let path = try keychainPath()
        guard SecKeychainSetUserInteractionAllowed(false) == errSecSuccess,
              SecKeychainOpen(path, &keychain) == errSecSuccess, let keychain else {
            throw Failure("keychain_unavailable")
        }
        login = keychain
    }

    private var query: [String: Any] {
        var match = attributes
        match[kSecMatchSearchList as String] = [login]
        return match
    }

    private func check(_ result: OSStatus) throws {
        if result == errSecSuccess { return }
        var status = SecKeychainStatus()
        if SecKeychainGetStatus(login, &status) == errSecSuccess, status & SecKeychainStatus(kSecUnlockStateStatus) == 0 {
            throw Failure("keychain_locked")
        }
        // An item another build made: its name can be seen, its secret cannot be read or deleted.
        if result == errSecAuthFailed || result == errSecInvalidOwnerEdit || result == errSecDuplicateItem {
            throw Failure("session_other_build")
        }
        throw Failure("keychain_denied", "status_\(-result)")
    }

    func read() throws -> Session? {
        var match = query
        match[kSecReturnData as String] = true
        match[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let result = SecItemCopyMatching(match as CFDictionary, &item)
        if result == errSecItemNotFound { return nil }
        try check(result)
        guard let data = item as? Data else { throw Failure("keychain_unavailable") }
        return try JSONDecoder().decode(Session.self, from: data)
    }

    func save(_ session: Session, replacing: Bool) throws {
        let data = try JSONEncoder().encode(session)
        if replacing {
            // Never delete then re-add. The next process sees one complete pair.
            try check(SecItemUpdate(query as CFDictionary, [kSecValueData: data] as CFDictionary))
            return
        }
        var trusted: SecTrustedApplication?
        var acl: SecAccess?
        try check(SecTrustedApplicationCreateFromPath(nil, &trusted))
        guard let trusted else { throw Failure("keychain_unavailable") }
        try check(SecAccessCreate("Kosa Tomoro Admin" as CFString, [trusted] as CFArray, &acl))
        guard let acl else { throw Failure("keychain_unavailable") }
        var item = attributes
        item[kSecUseKeychain as String] = login
        item[kSecAttrAccess as String] = acl
        item[kSecValueData as String] = data
        try check(SecItemAdd(item as CFDictionary, nil))
    }

    func remove() throws {
        let result = SecItemDelete(query as CFDictionary)
        if result != errSecItemNotFound { try check(result) }
    }
}
