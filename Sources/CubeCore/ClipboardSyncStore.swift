import Foundation

public enum ClipboardSyncStoreError: Error, Equatable, LocalizedError, Sendable {
    case unsupportedVersion(Int)
    case invalidDeviceID
    case invalidDeviceName

    public var errorDescription: String? {
        switch self {
        case .unsupportedVersion(let version):
            return "跨设备同步配置文件版本 \(version) 暂不受支持，请更新 T-Cube。"
        case .invalidDeviceID:
            return "本机同步设备标识无效。"
        case .invalidDeviceName:
            return "设备名称不能为空且长度不能超过 \(ClipboardSyncSettings.maxDeviceNameLength) 个字符。"
        }
    }
}

public struct ClipboardSyncSettings: Codable, Equatable, Sendable {
    public static let currentVersion = 1
    public static let maxDeviceNameLength = 32

    public var version: Int
    public var enabled: Bool
    public var deviceId: String
    public var deviceName: String
    public var autoApplyToClipboard: Bool
    public var skipSensitiveText: Bool
    public var customServerURL: String

    public init(
        version: Int = ClipboardSyncSettings.currentVersion,
        enabled: Bool = false,
        deviceId: String = UUID().uuidString.lowercased(),
        deviceName: String = ClipboardSyncSettings.defaultDeviceName(),
        autoApplyToClipboard: Bool = true,
        skipSensitiveText: Bool = true,
        customServerURL: String = ""
    ) {
        self.version = version
        self.enabled = enabled
        self.deviceId = deviceId
        self.deviceName = deviceName
        self.autoApplyToClipboard = autoApplyToClipboard
        self.skipSensitiveText = skipSensitiveText
        self.customServerURL = customServerURL
    }

    public static func defaultDeviceName() -> String {
        normalizeDeviceName(ProcessInfo.processInfo.hostName, fallback: "Mac")
    }

    public static func normalizeDeviceName(_ raw: String, fallback: String = "Mac") -> String {
        var cleaned = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if cleaned.lowercased().hasSuffix(".local") {
            cleaned = String(cleaned.dropLast(".local".count))
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if cleaned.isEmpty {
            cleaned = fallback
        }
        if cleaned.count > maxDeviceNameLength {
            cleaned = String(cleaned.prefix(maxDeviceNameLength))
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return cleaned.isEmpty ? fallback : cleaned
    }

    public var effectiveRelayURLString: String {
        let trimmed = customServerURL.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? ClipboardSyncCrypto.defaultRelayURLString : trimmed
    }

    public func resolvedRelayURL() throws -> URL {
        let trimmed = customServerURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            return ClipboardSyncCrypto.defaultRelayURL
        }
        return try ClipboardSyncCrypto.validateRelayURL(trimmed)
    }

    public func validate() throws {
        guard version == Self.currentVersion else {
            throw ClipboardSyncStoreError.unsupportedVersion(version)
        }
        guard !deviceId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw ClipboardSyncStoreError.invalidDeviceID
        }
        let trimmedName = deviceName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty, trimmedName.count <= Self.maxDeviceNameLength else {
            throw ClipboardSyncStoreError.invalidDeviceName
        }
        let trimmedURL = customServerURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedURL.isEmpty {
            _ = try ClipboardSyncCrypto.validateRelayURL(trimmedURL)
        }
    }
}

/// Isolated settings file for cross-device clipboard sync. Never included in `ConfigurationArchive`.
public struct ClipboardSyncSettingsStore: Sendable {
    public let url: URL

    public init(url: URL = ClipboardSyncSettingsStore.defaultURL) {
        self.url = url
    }

    public static var defaultURL: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("T-Cube", isDirectory: true)
            .appendingPathComponent("clipboard-sync-settings.json")
    }

    public func load() throws -> ClipboardSyncSettings {
        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return ClipboardSyncSettings()
        }
        let settings = try JSONDecoder().decode(ClipboardSyncSettings.self, from: data)
        try settings.validate()
        return settings
    }

    public func save(_ settings: ClipboardSyncSettings) throws {
        try settings.validate()
        // Refuse to overwrite damaged or future-version settings silently.
        _ = try load()
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        let data = try encoder.encode(settings)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }
}

/// Stores the cross-device clipboard sync key in an isolated local file with 0600 permissions.
/// Never included in `ConfigurationArchive` backups or exports.
public struct ClipboardSyncSecretStore: Sendable {
    private struct Document: Codable, Equatable {
        static let currentVersion = 1
        var version: Int = currentVersion
        var syncKey: String?
    }

    public let url: URL

    public init(url: URL = ClipboardSyncSecretStore.defaultURL) {
        self.url = url
    }

    public static var defaultURL: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("T-Cube", isDirectory: true)
            .appendingPathComponent("clipboard-sync-secret.json")
    }

    public func validateReadable() throws {
        _ = try loadDocument()
    }

    public func syncKey() throws -> String? {
        let document = try loadDocument()
        guard let raw = document.syncKey else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    public func hasSyncKey() throws -> Bool {
        try syncKey() != nil
    }

    public func maskedSyncKey() throws -> String? {
        guard let key = try syncKey() else { return nil }
        return Self.mask(key)
    }

    public static func mask(_ key: String) -> String {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count > 4 else { return "••••" }
        return "••••" + trimmed.suffix(4)
    }

    public func setSyncKey(_ key: String) throws {
        let validated = try ClipboardSyncCrypto.validateSyncKey(key)
        var document = try loadDocument()
        document.syncKey = validated
        try saveDocument(document)
    }

    public func clearSyncKey() throws {
        var document = try loadDocument()
        guard document.syncKey != nil else { return }
        document.syncKey = nil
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
            throw ClipboardSyncStoreError.unsupportedVersion(document.version)
        }
        return document
    }

    private func saveDocument(_ document: Document) throws {
        let directory = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(document)
        let tempURL = directory.appendingPathComponent(".clipboard-sync-secret-\(UUID().uuidString).tmp")
        guard FileManager.default.createFile(
            atPath: tempURL.path,
            contents: data,
            attributes: [.posixPermissions: 0o600]
        ) else {
            throw CocoaError(.fileWriteNoPermission, userInfo: [NSLocalizedDescriptionKey: "无法创建受保护的本地同步密钥文件。"])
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
