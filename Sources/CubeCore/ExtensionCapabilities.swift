import Foundation
import os

public enum DistributionChannel: String, Codable, Sendable, Equatable {
    case community
    case official
}

public enum ExtensionPlatform: String, Codable, Sendable, Equatable {
    case macos
    case windows
}

public enum ExtensionFeature: String, Codable, Sendable, Equatable, Hashable, CaseIterable {
    case collectibles
    case mascots
}

/// Canonical distribution identity shared across macOS host, stores, and build tooling.
public struct AppDistribution: Sendable, Equatable {
    public let channel: DistributionChannel
    public let appName: String
    public let bundleIdentifier: String
    public let dataDirectoryName: String
    public let installedBundlePath: String
    public let executableName: String
    public let officialUpdatesEnabled: Bool
    public let requiredFeatures: Set<ExtensionFeature>

    public init(
        channel: DistributionChannel,
        appName: String,
        bundleIdentifier: String,
        dataDirectoryName: String,
        installedBundlePath: String,
        executableName: String,
        officialUpdatesEnabled: Bool,
        requiredFeatures: Set<ExtensionFeature>
    ) {
        self.channel = channel
        self.appName = appName
        self.bundleIdentifier = bundleIdentifier
        self.dataDirectoryName = dataDirectoryName
        self.installedBundlePath = installedBundlePath
        self.executableName = executableName
        self.officialUpdatesEnabled = officialUpdatesEnabled
        self.requiredFeatures = requiredFeatures
    }

    public static let community = AppDistribution(
        channel: .community,
        appName: "T-Cube Community",
        bundleIdentifier: "local.tcube.launcher.community",
        dataDirectoryName: "T-Cube-Community",
        installedBundlePath: "/Applications/T-Cube Community.app",
        executableName: "TCube",
        officialUpdatesEnabled: false,
        requiredFeatures: []
    )

    public static let official = AppDistribution(
        channel: .official,
        appName: "T-Cube",
        bundleIdentifier: "local.tcube.launcher",
        dataDirectoryName: "T-Cube",
        installedBundlePath: "/Applications/T-Cube.app",
        executableName: "TCube",
        officialUpdatesEnabled: true,
        requiredFeatures: [.collectibles, .mascots]
    )

    private static let state = OSAllocatedUnfairLock<AppDistribution>(initialState: .community)

    public static var current: AppDistribution {
        state.withLock { $0 }
    }

    public static func configure(_ distribution: AppDistribution) {
        state.withLock { $0 = distribution }
    }

    public static func withCurrent<T>(_ distribution: AppDistribution, _ body: () throws -> T) rethrows -> T {
        let previous = state.withLock { current in
            let old = current
            current = distribution
            return old
        }
        defer { state.withLock { $0 = previous } }
        return try body()
    }

    public func dataDirectory(under applicationSupportDirectory: URL? = nil) -> URL {
        if let applicationSupportDirectory {
            return applicationSupportDirectory.appendingPathComponent(dataDirectoryName, isDirectory: true)
        }
        if let override = ProcessInfo.processInfo.environment["TCUBE_DATA_DIR"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !override.isEmpty {
            return URL(fileURLWithPath: override, isDirectory: true)
        }
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent(dataDirectoryName, isDirectory: true)
    }

    public func dataFile(_ fileName: String, under applicationSupportDirectory: URL? = nil) -> URL {
        dataDirectory(under: applicationSupportDirectory).appendingPathComponent(fileName)
    }
}

/// Build-time assembly manifest verified before launching or packaging an official build.
public struct ExtensionManifest: Codable, Sendable, Equatable {
    public let hostApiVersion: Int
    public let extensionApiVersion: Int
    public let distribution: DistributionChannel
    public let platform: ExtensionPlatform
    public let features: [ExtensionFeature]

    public init(
        hostApiVersion: Int,
        extensionApiVersion: Int,
        distribution: DistributionChannel,
        platform: ExtensionPlatform,
        features: [ExtensionFeature]
    ) {
        self.hostApiVersion = hostApiVersion
        self.extensionApiVersion = extensionApiVersion
        self.distribution = distribution
        self.platform = platform
        self.features = features
    }
}

public enum ExtensionContractError: Error, LocalizedError, Equatable, Sendable {
    case incompatibleHostAPIVersion(expected: Int, actual: Int)
    case incompatibleExtensionAPIVersion(expected: Int, actual: Int)
    case distributionMismatch(expected: DistributionChannel, actual: DistributionChannel)
    case platformMismatch(expected: ExtensionPlatform, actual: ExtensionPlatform)
    case unexpectedCommunityFeatures([ExtensionFeature])
    case missingRequiredFeatures([ExtensionFeature])
    case undeclaredLoadedFeatures([ExtensionFeature])

    public var errorDescription: String? {
        switch self {
        case let .incompatibleHostAPIVersion(expected, actual):
            "Host API version mismatch: expected \(expected), got \(actual)."
        case let .incompatibleExtensionAPIVersion(expected, actual):
            "Extension API version mismatch: expected \(expected), got \(actual)."
        case let .distributionMismatch(expected, actual):
            "Distribution channel mismatch: host expects \(expected.rawValue), manifest declares \(actual.rawValue)."
        case let .platformMismatch(expected, actual):
            "Platform mismatch: host expects \(expected.rawValue), manifest declares \(actual.rawValue)."
        case let .unexpectedCommunityFeatures(features):
            "Community distribution must not declare private features: \(features.map(\.rawValue).joined(separator: ", "))."
        case let .missingRequiredFeatures(features):
            "Official build is missing required features: \(features.map(\.rawValue).joined(separator: ", "))."
        case let .undeclaredLoadedFeatures(features):
            "Loaded features are not declared in manifest: \(features.map(\.rawValue).joined(separator: ", "))."
        }
    }
}

public enum ExtensionCapabilities {
    public static let hostAPIVersion = 1
    public static let extensionAPIVersion = 1

    public static func requiredFeatures(for distribution: DistributionChannel, platform: ExtensionPlatform) -> Set<ExtensionFeature> {
        switch (distribution, platform) {
        case (.community, _):
            []
        case (.official, .macos):
            [.collectibles, .mascots]
        case (.official, .windows):
            [.collectibles, .mascots]
        }
    }

    public static func validate(manifest: ExtensionManifest, loadedFeatures: Set<ExtensionFeature>) throws {
        guard manifest.hostApiVersion == hostAPIVersion else {
            throw ExtensionContractError.incompatibleHostAPIVersion(expected: hostAPIVersion, actual: manifest.hostApiVersion)
        }
        guard manifest.extensionApiVersion == extensionAPIVersion else {
            throw ExtensionContractError.incompatibleExtensionAPIVersion(expected: extensionAPIVersion, actual: manifest.extensionApiVersion)
        }

        let declared = Set(manifest.features)
        if manifest.distribution == .community {
            if !declared.isEmpty {
                throw ExtensionContractError.unexpectedCommunityFeatures(manifest.features)
            }
            if !loadedFeatures.isEmpty {
                throw ExtensionContractError.undeclaredLoadedFeatures(Array(loadedFeatures))
            }
            return
        }

        let required = requiredFeatures(for: manifest.distribution, platform: manifest.platform)
        let missingDeclared = required.subtracting(declared)
        let missingLoaded = declared.union(required).subtracting(loadedFeatures)
        let missing = missingDeclared.union(missingLoaded)
        if !missing.isEmpty {
            throw ExtensionContractError.missingRequiredFeatures(missing.sorted { $0.rawValue < $1.rawValue })
        }

        let undeclared = loadedFeatures.subtracting(declared)
        if !undeclared.isEmpty {
            throw ExtensionContractError.undeclaredLoadedFeatures(undeclared.sorted { $0.rawValue < $1.rawValue })
        }
    }
}
