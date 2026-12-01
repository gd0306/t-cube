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

    @Test func archiveStorePruningPreservesManualExportsInBackupsFolder() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let configURL = root.appendingPathComponent("configuration.json")
        let libraryURL = root.appendingPathComponent("content-library.json")
        let backupsURL = root.appendingPathComponent("Backups", isDirectory: true)
        try ConfigurationStore(url: configURL).save(CubeConfiguration())
        try FileManager.default.createDirectory(at: backupsURL, withIntermediateDirectories: true)

        let store = ConfigurationArchiveStore(configurationURL: configURL, contentLibraryURL: libraryURL, backupsURL: backupsURL)
        let manualOlderName = backupsURL.appendingPathComponent("2020-manual-export.json")
        let manualDefaultName = backupsURL.appendingPathComponent("T-Cube-backup.json")
        try store.export(to: manualOlderName)
        try store.export(to: manualDefaultName)

        for _ in 0..<12 {
            try store.makeBackup()
            Thread.sleep(forTimeInterval: 0.005)
        }

        let all = try store.backups()
        let managed = all.filter { ConfigurationArchiveStore.isManagedBackupFilename($0.lastPathComponent) }
        #expect(managed.count == ConfigurationArchiveStore.defaultBackupRetentionLimit)
        #expect(FileManager.default.fileExists(atPath: manualOlderName.path))
        #expect(FileManager.default.fileExists(atPath: manualDefaultName.path))
        #expect(all.count == ConfigurationArchiveStore.defaultBackupRetentionLimit + 2)
    }
}
