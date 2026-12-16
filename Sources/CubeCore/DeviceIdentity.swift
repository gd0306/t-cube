import CryptoKit
import Foundation
#if canImport(IOKit)
import IOKit
#endif

/// Platform discriminator embedded in every T-Cube device identity code (`TC-M-...` / `TC-W-...`).
public enum DeviceIdentityPlatform: String, Codable, Equatable, Sendable {
    case macos = "M"
    case windows = "W"

    var checksumWeight: Int {
        switch self {
        case .macos: 1
        case .windows: 2
        }
    }
}

/// Remote entitlement grant returned by `/v1/client/claim`.
public struct RemoteCollectibleGrant: Codable, Equatable, Sendable {
    public let grantId: String
    public let type: String
    public let amount: Int
    public let clearTickets: Bool?
    public let reason: String?
    public let createdAt: String?

    enum CodingKeys: String, CodingKey {
        case grantId
        case type
        case amount
        case clearTickets
        case reason
        case createdAt
    }

    public init(
        grantId: String,
        type: String,
        amount: Int = 0,
        clearTickets: Bool? = nil,
        reason: String? = nil,
        createdAt: String? = nil
    ) {
        self.grantId = grantId
        self.type = type
        self.amount = amount
        self.clearTickets = clearTickets
        self.reason = reason
        self.createdAt = createdAt
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        grantId = try container.decode(String.self, forKey: .grantId)
        type = try container.decode(String.self, forKey: .type)
        amount = try container.decodeIfPresent(Int.self, forKey: .amount) ?? 0
        clearTickets = try container.decodeIfPresent(Bool.self, forKey: .clearTickets)
        reason = try container.decodeIfPresent(String.self, forKey: .reason)
        createdAt = try container.decodeIfPresent(String.self, forKey: .createdAt)
    }
}

/// Result of applying remote grants atomically to `CollectibleStore`.
public struct RemoteGrantApplyResult: Equatable, Sendable {
    public let state: CollectibleState
    public let newlyAppliedGrantIds: [String]
    public let addedTickets: Int
    public let didResetCollection: Bool

    public init(
        state: CollectibleState,
        newlyAppliedGrantIds: [String],
        addedTickets: Int,
        didResetCollection: Bool = false
    ) {
        self.state = state
        self.newlyAppliedGrantIds = newlyAppliedGrantIds
        self.addedTickets = addedTickets
        self.didResetCollection = didResetCollection
    }
}

/// Deterministic hardware-bound device identity generator and validator.
///
/// Format: `TC-{M|W}-XXXX-XXXX-XXXX-C` (22 characters total), using Crockford Base32
/// (`0-9`, `A-Z` excluding `I`, `L`, `O`, `U`) with a weighted mod-32 check character.
/// The raw hardware UUID is hashed one-way with SHA-256 and never transmitted or stored verbatim.
public enum DeviceIdentity {
    public static let crockfordAlphabet: [Character] = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ")
    public static let fallbackHardwareUUIDKey = "FallbackHardwareUUID"

    private static let crockfordIndex: [Character: Int] = {
        var map: [Character: Int] = [:]
        map.reserveCapacity(crockfordAlphabet.count)
        for (idx, ch) in crockfordAlphabet.enumerated() {
            map[ch] = idx
        }
        return map
    }()

    /// Derives a deterministic `TC-{M|W}-XXXX-XXXX-XXXX-C` code from a raw hardware identifier.
    /// Produces bit-for-bit identical output across macOS (Swift), Windows (TypeScript), and server (Python).
    public static func derive(platform: DeviceIdentityPlatform, rawHardwareID: String) -> String? {
        let normalized = rawHardwareID.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !normalized.isEmpty else { return nil }

        let material = "tcube:device-id:v1:\(platform.rawValue):\(normalized)"
        let digest = Array(SHA256.hash(data: Data(material.utf8)))
        var top64: UInt64 = 0
        for index in 0..<8 {
            top64 = (top64 << 8) | UInt64(digest[index])
        }
        let bits60 = top64 >> 4

        var payloadChars: [Character] = []
        payloadChars.reserveCapacity(12)
        var payloadValues: [Int] = []
        payloadValues.reserveCapacity(12)

        for shift in stride(from: 55, through: 0, by: -5) {
            let value = Int((bits60 >> UInt64(shift)) & 0x1F)
            payloadValues.append(value)
            payloadChars.append(crockfordAlphabet[value])
        }

        let checkChar = computeCheckChar(platform: platform, payloadValues: payloadValues)
        let p1 = String(payloadChars[0..<4])
        let p2 = String(payloadChars[4..<8])
        let p3 = String(payloadChars[8..<12])
        return "TC-\(platform.rawValue)-\(p1)-\(p2)-\(p3)-\(checkChar)"
    }

    /// Normalizes (trim + uppercase) and validates format and check character.
    public static func normalizeAndValidate(_ raw: String) -> (deviceID: String, platform: DeviceIdentityPlatform)? {
        let candidate = raw.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        let parts = candidate.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 6,
              parts[0] == "TC",
              let platform = DeviceIdentityPlatform(rawValue: String(parts[1])),
              parts[2].count == 4,
              parts[3].count == 4,
              parts[4].count == 4,
              parts[5].count == 1 else {
            return nil
        }

        let payloadString = "\(parts[2])\(parts[3])\(parts[4])"
        var payloadValues: [Int] = []
        payloadValues.reserveCapacity(12)
        for ch in payloadString {
            guard let value = crockfordIndex[ch] else { return nil }
            payloadValues.append(value)
        }

        guard let checkChar = parts[5].first,
              crockfordIndex[checkChar] != nil,
              computeCheckChar(platform: platform, payloadValues: payloadValues) == checkChar else {
            return nil
        }

        return (deviceID: candidate, platform: platform)
    }

    /// Reads the macOS hardware `IOPlatformUUID` via IOKit without requiring elevated permissions.
    public static func readMacOSPlatformUUID() -> String? {
        #if canImport(IOKit)
        let service = IOServiceGetMatchingService(
            kIOMainPortDefault,
            IOServiceMatching("IOPlatformExpertDevice")
        )
        guard service != 0 else { return nil }
        defer { IOObjectRelease(service) }

        guard let unmanaged = IORegistryEntryCreateCFProperty(
            service,
            "IOPlatformUUID" as CFString,
            kCFAllocatorDefault,
            0
        ) else {
            return nil
        }
        let value = unmanaged.takeRetainedValue()
        guard let uuid = value as? String else { return nil }
        let trimmed = uuid.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
        #else
        return nil
        #endif
    }

    /// Resolves the current Mac's deterministic device identity code.
    /// Falls back to a persisted UUID in `UserDefaults` only if IOKit `IOPlatformUUID` is unavailable.
    public static func resolveCurrentMacOS(
        hardwareIDProvider: () -> String? = readMacOSPlatformUUID,
        fallbackSuiteName: String = UserDefaultsEntitlementLedger.defaultSuiteName
    ) -> String {
        if let rawHardwareID = hardwareIDProvider(),
           let derived = derive(platform: .macos, rawHardwareID: rawHardwareID) {
            return derived
        }

        if let defaults = UserDefaults(suiteName: fallbackSuiteName) {
            if let persisted = defaults.string(forKey: fallbackHardwareUUIDKey),
               let derived = derive(platform: .macos, rawHardwareID: persisted) {
                return derived
            }
            let generated = UUID().uuidString.uppercased()
            defaults.set(generated, forKey: fallbackHardwareUUIDKey)
            if let derived = derive(platform: .macos, rawHardwareID: generated) {
                return derived
            }
        }

        return derive(platform: .macos, rawHardwareID: UUID().uuidString.uppercased())
            ?? "TC-M-0000-0000-0000-1"
    }

    private static func computeCheckChar(
        platform: DeviceIdentityPlatform,
        payloadValues: [Int]
    ) -> Character {
        var acc = platform.checksumWeight * 1
        for (idx, value) in payloadValues.enumerated() {
            acc += value * (idx + 2)
        }
        return crockfordAlphabet[acc % 32]
    }
}
