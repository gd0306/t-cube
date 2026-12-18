import Foundation

/// Starter-ticket grant record stored inside `collectibles.json` (Anchor 1).
public struct StarterGrantRecord: Codable, Equatable, Sendable {
    public var issued: Bool
    public var grantId: String?
    public var issuedAt: Date?

    public init(issued: Bool = false, grantId: String? = nil, issuedAt: Date? = nil) {
        self.issued = issued
        self.grantId = grantId
        self.issuedAt = issuedAt
    }

    private enum CodingKeys: String, CodingKey {
        case issued
        case grantId
        case issuedAt
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(issued, forKey: .issued)
        try container.encode(grantId, forKey: .grantId)
        try container.encode(issuedAt, forKey: .issuedAt)
    }
}

/// Ownership metadata for a single collectible theme.
public struct CollectibleOwnership: Codable, Equatable, Sendable {
    public var firstObtainedAt: Date
    public var count: Int
    /// Reserved for future limited-edition numbered releases (e.g. SP #01/50).
    public var serialNumber: Int?
    public var editionLimit: Int?

    public init(
        firstObtainedAt: Date,
        count: Int,
        serialNumber: Int? = nil,
        editionLimit: Int? = nil
    ) {
        self.firstObtainedAt = firstObtainedAt
        self.count = count
        self.serialNumber = serialNumber
        self.editionLimit = editionLimit
    }
}

/// Aggregate gacha counters reserved for current and future pools.
public struct CollectibleStats: Codable, Equatable, Sendable {
    public var totalDraws: Int
    public var pityCounter: Int

    public init(totalDraws: Int = 0, pityCounter: Int = 0) {
        self.totalDraws = totalDraws
        self.pityCounter = pityCounter
    }
}

/// Individual gacha draw history entry.
public struct CollectibleDrawRecord: Codable, Equatable, Sendable {
    public static let starterSource = "starter"

    public var id: String
    public var themeId: CollectibleThemeID
    public var rarity: CollectibleRarity
    public var source: String
    public var drawnAt: Date

    public init(
        id: String = UUID().uuidString.lowercased(),
        themeId: CollectibleThemeID,
        rarity: CollectibleRarity,
        source: String = CollectibleDrawRecord.starterSource,
        drawnAt: Date
    ) {
        self.id = id
        self.themeId = themeId
        self.rarity = rarity
        self.source = source
        self.drawnAt = drawnAt
    }
}

/// Persistent v1 state stored in `~/Library/Application Support/T-Cube/collectibles.json`.
public struct CollectibleState: Codable, Equatable, Sendable {
    public static let currentVersion = 1

    public var version: Int
    public var starterGrant: StarterGrantRecord
    public var drawTickets: Int
    // The starter bundle includes its first draw. Reset balances contain tickets only.
    public var resetFreeDrawPending = false

    public var hasResetFreeDraw: Bool {
        resetFreeDrawPending && stats.totalDraws == 0
    }

    public func ticketCost(for count: Int) -> Int {
        count > 0 && hasResetFreeDraw ? count - 1 : count
    }
    public var equippedThemeId: CollectibleThemeID?
    public var owned: [String: CollectibleOwnership]
    public var stats: CollectibleStats
    public var history: [CollectibleDrawRecord]
    public var appliedGrantIds: [String]
    public var hasUnseenGrantBadge: Bool

    public init(
        version: Int = CollectibleState.currentVersion,
        starterGrant: StarterGrantRecord = StarterGrantRecord(),
        drawTickets: Int = 0,
        equippedThemeId: CollectibleThemeID? = nil,
        owned: [String: CollectibleOwnership] = [:],
        stats: CollectibleStats = CollectibleStats(),
        history: [CollectibleDrawRecord] = [],
        appliedGrantIds: [String] = [],
        hasUnseenGrantBadge: Bool = false
    ) {
        self.version = version
        self.starterGrant = starterGrant
        self.drawTickets = drawTickets
        self.equippedThemeId = equippedThemeId
        self.owned = owned
        self.stats = stats
        self.history = history
        self.appliedGrantIds = appliedGrantIds
        self.hasUnseenGrantBadge = hasUnseenGrantBadge
    }

    private enum CodingKeys: String, CodingKey {
        case version
        case starterGrant
        case drawTickets
        case resetFreeDrawPending
        case equippedThemeId
        case owned
        case stats
        case history
        case appliedGrantIds
        case hasUnseenGrantBadge
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.version = try container.decode(Int.self, forKey: .version)
        self.starterGrant = try container.decode(StarterGrantRecord.self, forKey: .starterGrant)
        self.drawTickets = try container.decode(Int.self, forKey: .drawTickets)
        self.equippedThemeId = try container.decodeIfPresent(CollectibleThemeID.self, forKey: .equippedThemeId)
        self.owned = try container.decode([String: CollectibleOwnership].self, forKey: .owned)
        self.stats = try container.decode(CollectibleStats.self, forKey: .stats)
        self.history = try container.decode([CollectibleDrawRecord].self, forKey: .history)
        self.appliedGrantIds = try container.decodeIfPresent([String].self, forKey: .appliedGrantIds) ?? []
        // Legacy saves lack grant types. Honor an advertised free draw on an untouched remote balance.
        self.resetFreeDrawPending = try container.decodeIfPresent(Bool.self, forKey: .resetFreeDrawPending)
            ?? (stats.totalDraws == 0 && drawTickets > 0 && !appliedGrantIds.isEmpty)
        self.hasUnseenGrantBadge = try container.decodeIfPresent(Bool.self, forKey: .hasUnseenGrantBadge) ?? false
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(version, forKey: .version)
        try container.encode(starterGrant, forKey: .starterGrant)
        try container.encode(drawTickets, forKey: .drawTickets)
        try container.encode(resetFreeDrawPending, forKey: .resetFreeDrawPending)
        // Always emit `"equippedThemeId": null` when unequipped to match the shared JSON schema.
        try container.encode(equippedThemeId, forKey: .equippedThemeId)
        try container.encode(owned, forKey: .owned)
        try container.encode(stats, forKey: .stats)
        try container.encode(history, forKey: .history)
        try container.encode(appliedGrantIds, forKey: .appliedGrantIds)
        try container.encode(hasUnseenGrantBadge, forKey: .hasUnseenGrantBadge)
    }

    /// Returns whether the given theme is owned with a positive count.
    public func isOwned(_ themeID: CollectibleThemeID) -> Bool {
        (owned[themeID.rawValue]?.count ?? 0) > 0
    }

    /// Number of distinct catalog themes currently owned.
    public var ownedCount: Int {
        CollectibleThemeID.allCases.filter { isOwned($0) }.count
    }

    /// Equipped theme validated against `owned`; resolves to `nil` if unowned.
    public var effectiveEquippedThemeID: CollectibleThemeID? {
        guard let equippedThemeId, isOwned(equippedThemeId) else {
            return nil
        }
        return equippedThemeId
    }
}

/// System-level anti-reinstall starter-grant anchor (Anchor 2).
public struct StarterGrantAnchor: Codable, Equatable, Sendable {
    public var issued: Bool
    public var grantId: String
    public var issuedAt: Date

    public init(issued: Bool = true, grantId: String, issuedAt: Date = Date()) {
        self.issued = issued
        self.grantId = grantId
        self.issuedAt = issuedAt
    }
}

/// Abstracts system-level persistence for Anchor 2 so tests can inject in-memory ledgers.
public protocol CollectibleEntitlementLedger: Sendable {
    func readStarterGrant() throws -> StarterGrantAnchor?
    func recordStarterGrant(_ anchor: StarterGrantAnchor) throws
}

/// Default macOS Anchor 2 ledger backed by an isolated `UserDefaults` preferences plist.
/// Avoids Keychain so ad-hoc signed builds never trigger system password prompts.
public struct UserDefaultsEntitlementLedger: CollectibleEntitlementLedger {
    public static let defaultSuiteName = "local.tcube.launcher.collectibles"

    private enum Keys {
        static let issued = "starterGrantIssued"
        static let grantId = "starterGrantId"
        static let issuedAt = "starterGrantAt"
    }

    public let suiteName: String

    public init(suiteName: String = UserDefaultsEntitlementLedger.defaultSuiteName) {
        self.suiteName = suiteName
    }

    public func readStarterGrant() throws -> StarterGrantAnchor? {
        let defaults = try openDefaults()
        guard defaults.bool(forKey: Keys.issued) else {
            return nil
        }
        let grantId = defaults.string(forKey: Keys.grantId) ?? ""
        let issuedAt: Date
        if let rawDate = defaults.string(forKey: Keys.issuedAt),
           let parsed = CollectibleDateCodec.parseISO8601(rawDate) {
            issuedAt = parsed
        } else {
            issuedAt = Date(timeIntervalSince1970: 0)
        }
        return StarterGrantAnchor(issued: true, grantId: grantId, issuedAt: issuedAt)
    }

    public func recordStarterGrant(_ anchor: StarterGrantAnchor) throws {
        let defaults = try openDefaults()
        defaults.set(anchor.issued, forKey: Keys.issued)
        defaults.set(anchor.grantId, forKey: Keys.grantId)
        defaults.set(CollectibleDateCodec.formatISO8601(anchor.issuedAt), forKey: Keys.issuedAt)

        guard defaults.bool(forKey: Keys.issued) == anchor.issued else {
            throw CollectibleStoreError.ledgerUnavailable("无法确认系统防重标记已写入。")
        }
        if anchor.issued, defaults.string(forKey: Keys.grantId) != anchor.grantId {
            throw CollectibleStoreError.ledgerUnavailable("无法确认系统防重凭证 ID 已写入。")
        }
    }

    private func openDefaults() throws -> UserDefaults {
        let trimmed = suiteName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let defaults = UserDefaults(suiteName: trimmed) else {
            throw CollectibleStoreError.ledgerUnavailable("无法访问系统防重标记存储。")
        }
        return defaults
    }
}

public enum CollectibleStoreError: Error, Equatable, LocalizedError, Sendable {
    case unsupportedVersion(Int)
    case corruptFile
    case noTicketsAvailable
    case themeNotOwned(CollectibleThemeID)
    case ledgerUnavailable(String)
    case readOnlyProtected

    public var errorDescription: String? {
        switch self {
        case .unsupportedVersion(let version):
            "收藏存档版本 \(version) 暂不受支持，请更新 T-Cube。"
        case .corruptFile:
            "收藏存档文件已损坏，已进入只读保护模式。"
        case .noTicketsAvailable:
            "当前没有可用的星穹祈愿次数。"
        case .themeNotOwned(let themeID):
            "尚未拥有「\(CollectibleCatalog.spec(for: themeID).displayName)」，无法佩戴。"
        case .ledgerUnavailable(let reason):
            "系统防重凭证不可用：\(reason)"
        case .readOnlyProtected:
            "收藏存档处于只读保护模式，请先检查或移走损坏文件后再重新读取。"
        }
    }
}

private enum CollectibleDateCodec {
    static func parseISO8601(_ raw: String) -> Date? {
        let withFractional = ISO8601DateFormatter()
        withFractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let parsed = withFractional.date(from: raw) {
            return parsed
        }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: raw)
    }

    static func formatISO8601(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.string(from: date)
    }

    static func makeDecoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            let raw = try container.decode(String.self)
            guard let date = parseISO8601(raw) else {
                throw DecodingError.dataCorruptedError(
                    in: container,
                    debugDescription: "Invalid ISO8601 date string: \(raw)"
                )
            }
            return date
        }
        return decoder
    }

    static func makeEncoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        encoder.dateEncodingStrategy = .iso8601
        return encoder
    }
}

/// Manages `collectibles.json` and reconciles the dual-anchor starter-grant ledger.
public final class CollectibleStore: @unchecked Sendable {
    private struct VersionEnvelope: Decodable {
        let version: Int
    }

    public static var defaultURL: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("T-Cube", isDirectory: true)
            .appendingPathComponent("collectibles.json")
    }

    public let url: URL
    private let ledger: any CollectibleEntitlementLedger
    private let now: @Sendable () -> Date
    private let lock = NSLock()
    private var isReadOnlyProtected = false
    private var cachedState: CollectibleState?

    public init(
        url: URL = CollectibleStore.defaultURL,
        ledger: any CollectibleEntitlementLedger = UserDefaultsEntitlementLedger(),
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.url = url
        self.ledger = ledger
        self.now = now
    }

    private func currentTimestamp() -> Date {
        Date(timeIntervalSince1970: floor(now().timeIntervalSince1970))
    }

    public var isReadOnly: Bool {
        lock.lock()
        defer { lock.unlock() }
        return isReadOnlyProtected
    }

    public func loadOrBootstrap() -> Result<CollectibleState, Error> {
        lock.lock()
        defer { lock.unlock() }
        return loadOrBootstrapLocked()
    }

    public func reload() -> Result<CollectibleState, Error> {
        lock.lock()
        defer { lock.unlock() }
        cachedState = nil
        isReadOnlyProtected = false
        return loadOrBootstrapLocked()
    }

    public func draw() throws -> (state: CollectibleState, record: CollectibleDrawRecord) {
        var generator = SystemRandomNumberGenerator()
        return try draw(using: &generator)
    }

    public func draw(using generator: inout some RandomNumberGenerator) throws -> (state: CollectibleState, record: CollectibleDrawRecord) {
        let result = try draw(count: 1, using: &generator)
        return (state: result.state, record: result.records[0])
    }

    public func draw(count: Int) throws -> (state: CollectibleState, records: [CollectibleDrawRecord]) {
        var generator = SystemRandomNumberGenerator()
        return try draw(count: count, using: &generator)
    }

    public func draw(
        count: Int,
        using generator: inout some RandomNumberGenerator
    ) throws -> (state: CollectibleState, records: [CollectibleDrawRecord]) {
        lock.lock()
        defer { lock.unlock() }

        let current = try requireWritableStateLocked()
        guard count >= 1, current.drawTickets >= current.ticketCost(for: count) else {
            throw CollectibleStoreError.noTicketsAvailable
        }

        let timestamp = currentTimestamp()
        var next = current
        next.drawTickets -= current.ticketCost(for: count)
        next.resetFreeDrawPending = false
        next.stats.totalDraws += count

        var records: [CollectibleDrawRecord] = []
        records.reserveCapacity(count)

        for _ in 0..<count {
            let spec = CollectibleCatalog.draw(using: &generator)
            if var existing = next.owned[spec.id.rawValue] {
                existing.count += 1
                next.owned[spec.id.rawValue] = existing
            } else {
                next.owned[spec.id.rawValue] = CollectibleOwnership(
                    firstObtainedAt: timestamp,
                    count: 1
                )
            }

            let record = CollectibleDrawRecord(
                id: UUID().uuidString.lowercased(),
                themeId: spec.id,
                rarity: spec.rarity,
                source: CollectibleDrawRecord.starterSource,
                drawnAt: timestamp
            )
            next.history.append(record)
            records.append(record)
        }

        try writeStateLocked(next)
        cachedState = next
        return (state: next, records: records)
    }

    public func equip(_ themeID: CollectibleThemeID?) throws -> CollectibleState {
        lock.lock()
        defer { lock.unlock() }

        let current = try requireWritableStateLocked()
        if let themeID {
            guard current.isOwned(themeID) else {
                throw CollectibleStoreError.themeNotOwned(themeID)
            }
        }

        var next = current
        next.equippedThemeId = themeID
        try writeStateLocked(next)
        cachedState = next
        return next
    }

    /// Atomically applies remotely issued grants with strict `grantId` deduplication.
    /// Writes to disk before returning so callers only send `/v1/client/ack` after durable persistence.
    public func applyRemoteGrants(_ grants: [RemoteCollectibleGrant]) throws -> RemoteGrantApplyResult {
        lock.lock()
        defer { lock.unlock() }

        let current = try requireWritableStateLocked()
        var seen = Set(current.appliedGrantIds)
        var next = current
        var newlyApplied: [String] = []
        var addedTickets = 0
        var didResetCollection = false

        for grant in grants {
            let trimmedID = grant.grantId.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmedID.isEmpty, !seen.contains(trimmedID) else {
                continue
            }

            switch grant.type {
            case "draw_tickets":
                guard (1...1000).contains(grant.amount) else {
                    continue
                }
                seen.insert(trimmedID)
                next.drawTickets += grant.amount
                next.hasUnseenGrantBadge = true
                next.appliedGrantIds.append(trimmedID)
                newlyApplied.append(trimmedID)
                addedTickets += grant.amount

            case "reset_collection":
                next.resetFreeDrawPending = true
                seen.insert(trimmedID)
                next.owned = [:]
                next.history = []
                next.stats = CollectibleStats(totalDraws: 0, pityCounter: 0)
                next.equippedThemeId = nil
                if grant.clearTickets == true {
                    next.drawTickets = 0
                    next.hasUnseenGrantBadge = false
                }
                next.appliedGrantIds.append(trimmedID)
                newlyApplied.append(trimmedID)
                didResetCollection = true

            default:
                continue
            }
        }

        if !newlyApplied.isEmpty {
            try writeStateLocked(next)
            cachedState = next
        }

        return RemoteGrantApplyResult(
            state: next,
            newlyAppliedGrantIds: newlyApplied,
            addedTickets: addedTickets,
            didResetCollection: didResetCollection
        )
    }

    /// Clears the red-dot indicator after the user opens the Astral Awakening sheet.
    public func clearUnseenGrantBadge() throws -> CollectibleState {
        lock.lock()
        defer { lock.unlock() }

        let current = try requireWritableStateLocked()
        guard current.hasUnseenGrantBadge else {
            return current
        }
        var next = current
        next.hasUnseenGrantBadge = false
        try writeStateLocked(next)
        cachedState = next
        return next
    }

    private func requireWritableStateLocked() throws -> CollectibleState {
        if isReadOnlyProtected {
            throw CollectibleStoreError.readOnlyProtected
        }
        if let cachedState {
            return cachedState
        }
        switch loadOrBootstrapLocked() {
        case .success(let state):
            return state
        case .failure(let error):
            if isReadOnlyProtected {
                throw CollectibleStoreError.readOnlyProtected
            }
            throw error
        }
    }

    private func loadOrBootstrapLocked() -> Result<CollectibleState, Error> {
        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return bootstrapWhenFileMissingLocked()
        } catch {
            isReadOnlyProtected = true
            cachedState = nil
            return .failure(error)
        }

        let state: CollectibleState
        do {
            state = try decodeAndValidateState(from: data)
        } catch {
            // Preserve damaged or future-version files untouched in strict read-only mode.
            isReadOnlyProtected = true
            cachedState = nil
            return .failure(error)
        }

        return reconcileExistingFileLocked(state)
    }

    private func bootstrapWhenFileMissingLocked() -> Result<CollectibleState, Error> {
        let existingAnchor: StarterGrantAnchor?
        do {
            existingAnchor = try ledger.readStarterGrant()
        } catch {
            cachedState = nil
            return .failure(error)
        }

        if let anchor = existingAnchor, anchor.issued {
            // Reinstall or deleted Application Support directory: never re-grant starter ticket.
            let reconciled = CollectibleState(
                version: CollectibleState.currentVersion,
                starterGrant: StarterGrantRecord(
                    issued: true,
                    grantId: anchor.grantId,
                    issuedAt: anchor.issuedAt
                ),
                drawTickets: 0
            )
            do {
                try writeStateLocked(reconciled)
                isReadOnlyProtected = false
                cachedState = reconciled
                return .success(reconciled)
            } catch {
                cachedState = nil
                return .failure(error)
            }
        }

        // True first launch: write Anchor 2 before writing collectibles.json so crashes fail closed.
        let timestamp = currentTimestamp()
        let grantId = UUID().uuidString.lowercased()
        let anchor = StarterGrantAnchor(issued: true, grantId: grantId, issuedAt: timestamp)
        do {
            try ledger.recordStarterGrant(anchor)
        } catch {
            cachedState = nil
            return .failure(error)
        }

        let initial = CollectibleState(
            version: CollectibleState.currentVersion,
            starterGrant: StarterGrantRecord(
                issued: true,
                grantId: grantId,
                issuedAt: timestamp
            ),
            drawTickets: 3
        )
        do {
            try writeStateLocked(initial)
            isReadOnlyProtected = false
            cachedState = initial
            return .success(initial)
        } catch {
            cachedState = nil
            return .failure(error)
        }
    }

    private func reconcileExistingFileLocked(_ state: CollectibleState) -> Result<CollectibleState, Error> {
        if state.starterGrant.issued {
            // Anchor 1 already granted starter ticket; backfill Anchor 2 silently if missing.
            if let existingAnchor = try? ledger.readStarterGrant(), existingAnchor.issued {
                isReadOnlyProtected = false
                cachedState = state
                return .success(state)
            }
            let grantId = state.starterGrant.grantId?.trimmingCharacters(in: .whitespacesAndNewlines)
            let resolvedGrantId = (grantId?.isEmpty == false) ? grantId! : UUID().uuidString.lowercased()
            let anchor = StarterGrantAnchor(
                issued: true,
                grantId: resolvedGrantId,
                issuedAt: state.starterGrant.issuedAt ?? currentTimestamp()
            )
            try? ledger.recordStarterGrant(anchor)
            isReadOnlyProtected = false
            cachedState = state
            return .success(state)
        }

        // File exists with `starterGrant.issued == false`: reconcile against Anchor 2.
        let existingAnchor: StarterGrantAnchor?
        do {
            existingAnchor = try ledger.readStarterGrant()
        } catch {
            cachedState = nil
            return .failure(error)
        }

        var updated = state
        if let anchor = existingAnchor, anchor.issued {
            updated.starterGrant = StarterGrantRecord(
                issued: true,
                grantId: anchor.grantId,
                issuedAt: anchor.issuedAt
            )
        } else {
            let timestamp = currentTimestamp()
            let grantId = UUID().uuidString.lowercased()
            let anchor = StarterGrantAnchor(issued: true, grantId: grantId, issuedAt: timestamp)
            do {
                try ledger.recordStarterGrant(anchor)
            } catch {
                cachedState = nil
                return .failure(error)
            }
            updated.starterGrant = StarterGrantRecord(
                issued: true,
                grantId: grantId,
                issuedAt: timestamp
            )
            updated.drawTickets += 3
        }

        do {
            try writeStateLocked(updated)
            isReadOnlyProtected = false
            cachedState = updated
            return .success(updated)
        } catch {
            cachedState = nil
            return .failure(error)
        }
    }

    private func decodeAndValidateState(from data: Data) throws -> CollectibleState {
        let decoder = CollectibleDateCodec.makeDecoder()
        let envelope: VersionEnvelope
        do {
            envelope = try decoder.decode(VersionEnvelope.self, from: data)
        } catch {
            throw CollectibleStoreError.corruptFile
        }

        guard envelope.version == CollectibleState.currentVersion else {
            throw CollectibleStoreError.unsupportedVersion(envelope.version)
        }

        let state: CollectibleState
        do {
            state = try decoder.decode(CollectibleState.self, from: data)
        } catch {
            throw CollectibleStoreError.corruptFile
        }

        guard state.drawTickets >= 0,
              state.stats.totalDraws >= 0,
              state.stats.pityCounter >= 0,
              state.appliedGrantIds.allSatisfy({ !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }),
              state.owned.values.allSatisfy({ ownership in
                  ownership.count >= 0
                      && (ownership.serialNumber.map { $0 >= 1 } ?? true)
                      && (ownership.editionLimit.map { $0 >= 1 } ?? true)
                      && (ownership.serialNumber == nil || ownership.editionLimit == nil
                          || ownership.serialNumber! <= ownership.editionLimit!)
              }) else {
            throw CollectibleStoreError.corruptFile
        }

        return state
    }

    private func writeStateLocked(_ state: CollectibleState) throws {
        let directory = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let data = try CollectibleDateCodec.makeEncoder().encode(state)
        try data.write(to: url, options: .atomic)
    }
}
