import Foundation
import Testing
@testable import CubeCore

struct P2CoreUpgradesTests {
    @Test func expandedSystemSettingsCatalogAllValidateWithUniqueDestinations() throws {
        #expect(SystemSettingsTarget.allCases.count == 13)
        let urls = Set(SystemSettingsTarget.allCases.map(\.url))
        #expect(urls.count == SystemSettingsTarget.allCases.count)
        for target in SystemSettingsTarget.allCases {
            try target.item.validate()
            #expect(!target.title.isEmpty)
            #expect(!target.symbol.isEmpty)
        }
    }

    @Test func archiveStoreAutoPrunesToTenBackupsAndRejectsDeletingOutsideFiles() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let configURL = root.appendingPathComponent("configuration.json")
        let libraryURL = root.appendingPathComponent("content-library.json")
        let backupsURL = root.appendingPathComponent("Backups", isDirectory: true)
        try ConfigurationStore(url: configURL).save(CubeConfiguration())
        let store = ConfigurationArchiveStore(configurationURL: configURL, contentLibraryURL: libraryURL, backupsURL: backupsURL)

        for _ in 0..<12 {
            try store.makeBackup()
            Thread.sleep(forTimeInterval: 0.005)
        }
        let retained = try store.backups()
        #expect(retained.count == ConfigurationArchiveStore.defaultBackupRetentionLimit)

        // Deleting an actual backup succeeds
        let victim = try #require(retained.last)
        try store.deleteBackup(at: victim)
        #expect(try store.backups().count == ConfigurationArchiveStore.defaultBackupRetentionLimit - 1)

        // Deleting a live file outside Backups is strictly refused
        #expect(throws: (any Error).self) {
            try store.deleteBackup(at: configURL)
        }
        #expect(FileManager.default.fileExists(atPath: configURL.path))
    }
}
