import Foundation

public enum AICredentialsError: Error, Equatable, LocalizedError, Sendable {
    case unsupportedVersion(Int)

    public var errorDescription: String? {
        switch self {
        case .unsupportedVersion(let version):
            "凭据文件版本 \(version) 暂不受支持，请更新 T-Cube。"
        }
    }
}

/// Stores per-profile API keys in an isolated local file with 0600 permissions.
/// Never included in `ConfigurationArchive` backups or exports.
public struct AICredentialsStore: Sendable {
    private struct Document: Codable, Equatable {
        static let currentVersion = 1
        var version: Int = currentVersion
        var keys: [String: String] = [:]
    }

    public let url: URL

    public init(url: URL = AICredentialsStore.defaultURL) {
        self.url = url
    }

    public static var defaultURL: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("T-Cube", isDirectory: true)
            .appendingPathComponent("ai-credentials.json")
    }

    public func validateReadable() throws {
        _ = try loadDocument()
    }

    public func apiKey(for profileID: UUID) throws -> String? {
        let document = try loadDocument()
        let value = document.keys[profileID.uuidString]?.trimmingCharacters(in: .whitespacesAndNewlines)
        return (value?.isEmpty == false) ? value : nil
    }

    public func hasKey(for profileID: UUID) throws -> Bool {
        try apiKey(for: profileID) != nil
    }

    public func maskedKey(for profileID: UUID) throws -> String? {
        guard let key = try apiKey(for: profileID) else { return nil }
        return Self.mask(key)
    }

    public static func mask(_ key: String) -> String {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count > 4 else { return "••••" }
        return "••••" + trimmed.suffix(4)
    }

    public func setAPIKey(_ key: String, for profileID: UUID) throws {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            try removeAPIKey(for: profileID)
            return
        }
        var document = try loadDocument()
        document.keys[profileID.uuidString] = trimmed
        try saveDocument(document)
    }

    public func removeAPIKey(for profileID: UUID) throws {
        var document = try loadDocument()
        guard document.keys.removeValue(forKey: profileID.uuidString) != nil else { return }
        try saveDocument(document)
    }

    private func loadDocument() throws -> Document {
        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return Document()
        }
        let document = try JSONDecoder().decode(Document.self, from: data)
        guard document.version == Document.currentVersion else {
            throw AICredentialsError.unsupportedVersion(document.version)
        }
        return document
    }

    private func saveDocument(_ document: Document) throws {
        let directory = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(document)
        let tempURL = directory.appendingPathComponent(".ai-credentials-\(UUID().uuidString).tmp")
        guard FileManager.default.createFile(
            atPath: tempURL.path,
            contents: data,
            attributes: [.posixPermissions: 0o600]
        ) else {
            throw CocoaError(.fileWriteNoPermission, userInfo: [NSLocalizedDescriptionKey: "无法创建受保护的本地凭据文件。"])
        }
        do {
            _ = try FileManager.default.replaceItemAt(url, withItemAt: tempURL)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        } catch {
            try? FileManager.default.removeItem(at: tempURL)
            throw error
        }
    }
}
