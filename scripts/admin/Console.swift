// Closed protocol on stdin. No caller-specified URL, headers, RPC, publish
// selection, keychain access or token export.
import CryptoKit
import Foundation

struct Console {
    let project: Project
    let token: String

    func rows(_ query: String, anonymous: Bool = false) async throws -> [Object] {
        let reply = try await project.request("/rest/v1/" + query, token: anonymous ? nil : token)
        guard let result = try reply.value() as? [Object] else { throw Failure("bad_response") }
        return result
    }

    func function(_ body: Object) async throws -> Object {
        let reply = try await project.request("/functions/v1/console-publish", token: token, body: body)
        if let error = reply.fields["error"] as? String, matches(error, "[a-z_]{1,50}") {
            let detail = reply.fields["detail"] as? String ?? ""
            throw Failure(error, matches(detail, "[a-z_]{1,50}") ? detail : nil)
        }
        guard let value = try reply.value() as? Object, value["ok"] as? Bool == true else {
            throw Failure("bad_response")
        }
        return value
    }

    func receipt(_ id: String) async throws -> Object? {
        let fields = "id,status,commit_sha,reason,items,drafts,updated_at"
        let records = try await rows("console_publishes?select=\(fields)&id=eq.\(id)")
        guard let record = records.first else { return nil }
        guard let drafts = record["drafts"] as? [Object], drafts.count == 1,
              drafts[0]["id"] as? String == id, drafts[0]["revision"] as? Int == 1 else {
            throw Failure("request_conflict")
        }
        return record
    }

    func upload(_ request: Object) async throws -> Object {
        guard let path = request["path"] as? String,
              matches(path, #"(?:covers/[A-Za-z0-9_-]{11}-|avatars/avatar-)[a-f0-9]{12}\.(?:webp|jpg)|posts/[a-z][a-z0-9-]{0,59}/[a-f0-9]{12}\.(?:webp|jpg|gif)"#),
              let encoded = request["bytes"] as? String, let bytes = Data(base64Encoded: encoded),
              !bytes.isEmpty, bytes.count <= 512000 else { throw Failure("invalid_image") }
        let digest = SHA256.hash(data: bytes).prefix(6).map { String(format: "%02x", $0) }.joined()
        let ext = (path as NSString).pathExtension
        guard path.hasSuffix("\(digest).\(ext)"),
              let type = ["jpg": "image/jpeg", "webp": "image/webp", "gif": "image/gif"][ext]
        else { throw Failure("invalid_image") }
        let object = "/storage/v1/object/console-uploads/" + path
        let result = try await project.request(object, token: token, upload: bytes, mime: type)
        if result.status == 409 || result.fields["statusCode"] as? String == "409" || result.fields["error"] as? String == "Duplicate" {
            let existing = try await project.request("/storage/v1/object/authenticated/console-uploads/" + path, token: token)
            guard existing.ok, existing.bytes == bytes else { throw Failure("image_conflict") }
        } else if !result.ok {
            throw Failure("upload_failed")
        }
        return ["uploaded": true]
    }

    func writeIdea(_ input: Object, id: String) async throws -> Any {
        guard let body = input["body"] as? String, let english = input["body_en"],
              english is NSNull || english is String,
              let revision = input["revision"], revision is NSNull || revision is Int else {
            throw Failure("invalid_idea")
        }
        let translation = input["translate"] as? Bool == true
        // Only a new idea is written whole. An unpublished row is the owner's draft in the console.
        guard translation || revision is NSNull else { throw Failure("draft_conflict") }
        let rpc = translation ? "translate_idea" : "write_idea"
        var args: Object = ["p_id": id, "p_body_en": english]
        if translation {
            let current = try await rows("ideas?select=revision,body,published_at&id=eq.\(id)").first
            guard current?["body"] as? String == body, current?["published_at"] is String,
                  let expected = revision as? Int, current?["revision"] as? Int == expected
            else { throw Failure("draft_conflict") }
        } else {
            args["p_body"] = body
            args["p_revision"] = revision
            args["p_publish"] = true
        }
        let result = try await project.request("/rest/v1/rpc/" + rpc, token: token, body: args)
        let _ = try result.value()
        return ["written": true]
    }

    // A direct invocation of this binary must not be able to stage a removal
    // or take either locale offline. The function checks the full file again.
    func activeFile(_ value: Any?) -> Bool {
        guard let file = value as? String, file.hasPrefix("---\n"),
              let end = file.range(of: "\n---\n") else { return false }
        return file[..<end.lowerBound].split(separator: "\n").contains {
            matches(String($0), #"draft:[ \t]*(?:false|False|FALSE)[ \t]*"#)
        }
    }

    func submit(_ input: Object, id: String) async throws -> Object {
        guard let kind = input["kind"] as? String,
              ["list100", "fact", "video", "profile", "article"].contains(kind),
              let key = input["key"] as? String, matches(key, "[A-Za-z0-9_-]{1,60}"),
              let data = input["data"] as? Object, data["hidden"] == nil,
              let base = input["base"], base is NSNull || base is Object, (base as? Object)?["hidden"] == nil else {
            throw Failure("invalid_item")
        }
        if kind == "article" {
            let hadEnglish = (base as? Object)?["en"] is String
            guard data["slug"] as? String == key, activeFile(data["zh"]),
                  activeFile(data["en"]) || (!hadEnglish && data["en"] is NSNull) else {
                throw Failure("invalid_article")
            }
        }
        if let existing = try await receipt(id), existing["status"] as? String != "failed" {
            return existing
        }
        // Insert-only. A retry is accepted by save_console_draft only for the
        // same data at revision one. Check the base and key here as well.
        let args: Object = ["p_id": id, "p_kind": kind, "p_key": key, "p_data": data,
                            "p_base": base, "p_revision": NSNull()]
        let save = try await project.request("/rest/v1/rpc/save_console_draft", token: token, body: args)
        guard let draft = try save.value() as? Object, draft["id"] as? String == id,
              draft["item_key"] as? String == key, draft["kind"] as? String == kind,
              draft["revision"] as? Int == 1, let savedBase = draft["base"], let saved = draft["data"],
              try encode(savedBase) == encode(base), try encode(saved) == encode(data)
        else { throw Failure("draft_conflict") }
        let selection: [Object] = [["id": id, "revision": 1]]
        _ = try await function(["action": "publish", "publishId": id, "drafts": selection])
        // The function already accepted the publish. Even a rejected token on
        // this last read means we must recover the receipt, never resubmit.
        guard let record = try? await receipt(id) else { throw Failure("outcome_unknown") }
        return record
    }

    func run(_ input: Object) async throws -> Any {
        let op = input["op"] as? String
        switch op {
        case "whoami": return ["state": "owner"]
        case "ideas":
            return try await rows("ideas?select=id,revision,published_at,updated_at&deleted_at=is.null&order=updated_at.desc&limit=100")
        case "status": return try await function(["action": "status"])
        case "article":
            guard let slug = input["slug"] as? String, matches(slug, "[a-z][a-z0-9-]{0,59}") else {
                throw Failure("invalid_slug")
            }
            return try await function(["action": "article", "slug": slug])
        case "upload": return try await upload(input)
        default: break
        }
        guard let id = input["id"] as? String, UUID(uuidString: id)?.uuidString.lowercased() == id else {
            throw Failure("invalid_id")
        }
        switch op {
        case "idea", "publicIdea":
            let fields = "id,body,body_en,revision,published_at,updated_at"
            let items = try await rows("ideas?select=\(fields)&id=eq.\(id)", anonymous: op == "publicIdea")
            return items.first as Any? ?? NSNull()
        case "writeIdea": return try await writeIdea(input, id: id)
        case "submit": return try await submit(input, id: id)
        case "checkDraft":
            guard let kind = input["kind"] as? String, matches(kind, "list100|video|fact|profile|article"),
                  let key = input["key"] as? String, matches(key, "[A-Za-z0-9_-]{1,60}"),
                  let data = input["data"] as? Object, let base = input["base"] else {
                throw Failure("invalid_item")
            }
            let active = try await rows("console_drafts?select=id,revision,data,base,updated_at&kind=eq.\(kind)&item_key=eq.\(key)&deleted_at=is.null")
            if let draft = active.first {
                guard draft["id"] as? String == id, draft["revision"] as? Int == 1,
                      let saved = draft["data"], let savedBase = draft["base"],
                      try encode(saved) == encode(data), try encode(savedBase) == encode(base)
                else {
                    // Which draft is in the way, for the message: only its field names are ever said.
                    return ["available": false, "updated": draft["updated_at"] ?? NSNull(), "data": draft["data"] ?? NSNull()]
                }
            }
            return ["available": true]
        case "draftState":
            let drafts = try await rows("console_drafts?select=kind,revision,data&id=eq.\(id)&deleted_at=is.null")
            return drafts.first as Any? ?? NSNull()
        case "receipt": return try await receipt(id) as Any? ?? NSNull()
        case "settle":
            guard let record = try await receipt(id),
                  ["publishing", "unknown"].contains(record["status"] as? String ?? "") else {
                throw Failure("not_pending")
            }
            _ = try await function(["action": "settle", "publishId": id])
            return try await receipt(id) as Any? ?? NSNull()
        default: throw Failure("invalid_operation")
        }
    }
}

@main
struct Admin {
    static func main() async {
        var output: Object
        // A failure at the session stage means the request itself was never sent.
        var stage = "session"
        do {
            guard let line = readLine(), let input = try decode(Data(line.utf8)) as? Object else {
                throw Failure("invalid_request")
            }
            switch try await locked({ try await authenticated(input) }) {
            case .done(let value):
                output = ["value": value]
            case .console(let project, let token):
                stage = "request"
                output = ["value": try await Console(project: project, token: token).run(input)]
            }
        } catch let failure as Failure {
            output = ["error": failure.code, "stage": stage]
            if let detail = failure.detail { output["detail"] = detail }
        } catch {
            output = ["error": "broker_error", "stage": stage]
        }
        guard var bytes = try? encode(output) else { exit(1) }
        bytes.append(10)
        FileHandle.standardOutput.write(bytes)
        if output["error"] != nil { exit(1) }
    }
}
