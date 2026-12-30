import AppKit
import Combine
import CubeCore
import Foundation
import UniformTypeIdentifiers

@MainActor
final class SnippetLibraryModel: ObservableObject {
    @Published private(set) var library = SnippetLibrary()
    @Published var query = ""
    @Published var selectedGroup: String?
    @Published var favoritesOnly = false
    @Published var selectedID: UUID?
    @Published var pendingCapture: String?
    @Published var pendingAICapture: String?
    @Published var pendingDraft: TextSnippet?
    @Published var status = "选择内容，复制或粘贴到原来的输入框。"
    @Published var error: String?
    @Published private(set) var mutationsEnabled = true

    private let store: SnippetStore

    init(store: SnippetStore = SnippetStore(url: SnippetStore.defaultURL)) {
        self.store = store
        do {
            library = try store.load()
            selectedID = library.filtered(query: "").first?.id
        } catch {
            self.error = "无法读取内容库：\(error.localizedDescription)"
            status = "原文件已保留。请修复内容库文件后重新打开应用。"
            mutationsEnabled = false
        }
    }

    func reloadIfMatchingStore(_ url: URL) {
        guard url.standardizedFileURL == store.url.standardizedFileURL else { return }
        do {
            let restored = try store.load()
            library = restored
            query = ""
            selectedGroup = nil
            favoritesOnly = false
            selectedID = restored.filtered(query: "").first?.id
            error = nil
            mutationsEnabled = true
            status = "内容库已从导入或备份更新。"
        } catch {
            self.error = "无法读取恢复后的内容库：\(error.localizedDescription)"
            mutationsEnabled = false
        }
    }

    var items: [TextSnippet] { library.items }

    var visibleItems: [TextSnippet] {
        library.filtered(query: query, group: selectedGroup, favoritesOnly: favoritesOnly)
    }

    var groups: [String] {
        Array(Set(items.map(\.group).filter { !$0.isEmpty }))
            .sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    }

    var selectedSnippet: TextSnippet? {
        visibleItems.first { $0.id == selectedID } ?? visibleItems.first
    }

    @discardableResult
    func save(_ snippet: TextSnippet, stampUpdatedAt: Bool = false) -> Bool {
        var candidate = library
        var saved = snippet
        saved.title = saved.title.trimmingCharacters(in: .whitespacesAndNewlines)
        saved.group = saved.group.trimmingCharacters(in: .whitespacesAndNewlines)
        if stampUpdatedAt {
            saved.updatedAt = Date()
        }
        if let index = candidate.items.firstIndex(where: { $0.id == saved.id }) {
            candidate.items[index] = saved
        } else {
            candidate.items.append(saved)
        }
        guard persist(candidate, status: "已保存「\(saved.title)」。") else { return false }
        if !candidate.filtered(query: query).contains(where: { $0.id == saved.id }) { query = "" }
        if let selectedGroup, selectedGroup != saved.group { self.selectedGroup = nil }
        if favoritesOnly && !saved.isFavorite { favoritesOnly = false }
        selectedID = saved.id
        return true
    }

    @discardableResult
    func applyGroupUpdates(_ updates: [UUID: String]) -> Int {
        guard mutationsEnabled, !updates.isEmpty else { return 0 }
        var candidate = library
        let now = Date()
        var changed = 0
        for index in candidate.items.indices {
            let id = candidate.items[index].id
            guard let rawGroup = updates[id] else { continue }
            let trimmed = rawGroup.trimmingCharacters(in: .whitespacesAndNewlines)
            if candidate.items[index].group != trimmed {
                candidate.items[index].group = trimmed
                candidate.items[index].updatedAt = now
                changed += 1
            }
        }
        guard changed > 0 else { return 0 }
        guard persist(candidate, status: "已批量更新 \(changed) 条内容的分组。") else { return 0 }
        return changed
    }

    @discardableResult
    func delete(_ id: UUID) -> Bool {
        guard items.contains(where: { $0.id == id }) else { return false }
        var candidate = library
        candidate.items.removeAll { $0.id == id }
        guard persist(candidate, status: "已删除内容。") else { return false }
        if let selectedGroup, !groups.contains(selectedGroup) { self.selectedGroup = nil }
        if selectedID == id { selectedID = visibleItems.first?.id }
        return true
    }

    @discardableResult
    func toggleFavorite(_ id: UUID) -> Bool {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return false }
        var candidate = library
        candidate.items[index].isFavorite.toggle()
        return persist(candidate, status: candidate.items[index].isFavorite ? "已加入收藏。" : "已取消收藏。")
    }

    func canMove(_ id: UUID, by offset: Int) -> Bool {
        mutationsEnabled && movementIndices(id, by: offset) != nil
    }

    @discardableResult
    func move(_ id: UUID, by offset: Int) -> Bool {
        guard mutationsEnabled, let (source, destination) = movementIndices(id, by: offset) else { return false }
        var candidate = library
        candidate.items.swapAt(source, destination)
        return persist(candidate, status: "已调整内容顺序。收藏内容始终优先显示。")
    }

    func exportLibraryData() throws -> Data {
        try library.portableData()
    }

    func exportLibrary() {
        let panel = NSSavePanel()
        panel.title = "导出常用内容库"
        panel.allowedContentTypes = [.json]
        panel.nameFieldStringValue = "T-Cube-content-library.json"
        NSApp.activate(ignoringOtherApps: true)
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            guard url.standardizedFileURL != store.url.standardizedFileURL else {
                error = "请选择与当前内容库不同的导出路径。"
                return
            }
            let data = try exportLibraryData()
            try data.write(to: url, options: .atomic)
            error = nil
            status = "已导出 \(items.count) 条常用内容到 \(url.lastPathComponent)（兼容 macOS 与 Windows）。"
        } catch {
            self.error = "导出失败：\(error.localizedDescription)"
        }
    }

    @discardableResult
    func importLibrary(from data: Data, replace: Bool) -> Bool {
        guard mutationsEnabled else { return false }
        do {
            return try applyImport(SnippetLibrary.decodePortable(data), replace: replace)
        } catch {
            self.error = "导入失败：\(error.localizedDescription)"
            return false
        }
    }

    @discardableResult
    private func applyImport(_ incoming: SnippetLibrary, replace: Bool) throws -> Bool {
        if replace {
            guard persist(incoming, status: "已导入并替换为 \(incoming.items.count) 条常用内容。") else { return false }
        } else {
            let merged = try library.merging(incoming)
            guard persist(merged.library, status: "已合并导入：新增 \(merged.added) 条，跳过重复 \(merged.skipped) 条。") else { return false }
        }
        selectedID = visibleItems.first?.id
        return true
    }

    func chooseImportLibrary() {
        guard mutationsEnabled else { return }
        let picker = NSOpenPanel()
        picker.title = "导入常用内容库（JSON）"
        picker.allowedContentTypes = [.json]
        picker.allowsMultipleSelection = false
        NSApp.activate(ignoringOtherApps: true)
        guard picker.runModal() == .OK, let url = picker.url else { return }
        do {
            let handle = try FileHandle(forReadingFrom: url)
            defer { try? handle.close() }
            let data = try handle.read(upToCount: SnippetLibrary.portableFileLimit + 1) ?? Data()
            let preview = try SnippetLibrary.decodePortable(data)
            let alert = NSAlert()
            alert.messageText = "导入 \(preview.items.count) 条常用内容"
            alert.informativeText = "文件：\(url.lastPathComponent)\n选择「合并新增」将保留现有内容并仅添加新条目；选择「替换全部」将覆盖当前内容库。"
            alert.addButton(withTitle: "合并新增")
            alert.addButton(withTitle: "替换全部")
            alert.addButton(withTitle: "取消")
            NSApp.activate(ignoringOtherApps: true)
            let response = alert.runModal()
            if response == .alertFirstButtonReturn {
                try applyImport(preview, replace: false)
            } else if response == .alertSecondButtonReturn {
                try applyImport(preview, replace: true)
            }
        } catch {
            self.error = "无法读取内容库文件：\(error.localizedDescription)"
        }
    }

    private func movementIndices(_ id: UUID, by offset: Int) -> (Int, Int)? {
        guard offset == -1 || offset == 1 else { return nil }
        let visible = visibleItems
        guard let index = visible.firstIndex(where: { $0.id == id }),
              visible.indices.contains(index + offset),
              visible[index].isFavorite == visible[index + offset].isFavorite,
              let source = items.firstIndex(where: { $0.id == id }),
              let destination = items.firstIndex(where: { $0.id == visible[index + offset].id }) else { return nil }
        return (source, destination)
    }

    private func persist(_ candidate: SnippetLibrary, status: String) -> Bool {
        guard mutationsEnabled else { return false }
        do {
            try store.save(candidate)
            library = candidate
            error = nil
            self.status = status
            return true
        } catch {
            self.error = "保存失败：\(error.localizedDescription)"
            return false
        }
    }
}
