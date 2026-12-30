import AppKit
import Combine
import CubeCore
import UniformTypeIdentifiers

@MainActor
final class ClipboardHistoryModel: ObservableObject {
    @Published private(set) var entries: [ClipboardHistoryEntry] = []
    @Published private(set) var images: [ClipboardHistoryImage] = []
    @Published private(set) var isEnabled = false
    @Published private(set) var archiveEnabled = false
    @Published var query = ""
    @Published var selectedCategory: String? = nil
    @Published var status = "应用启动后自动记录新复制的文本和图片；可随时暂停。"
    @Published private(set) var recordingNotice: String?
    var onArchiveCleared: (() -> Void)?
    var onArchiveEntryRecorded: ((UUID) -> Void)?
    var onLocalTextCaptured: ((String) -> Void)?
    var onRecordingStateChanged: ((Bool) -> Void)?
    private let pasteboard: NSPasteboard
    private var history = ClipboardHistory()
    private var recorder: ClipboardHistoryRecorder?
    private var archiveStore: ClipboardArchiveStore?
    private var archive = ClipboardArchive()

    init(pasteboard: NSPasteboard = .general, schedulesPolling: Bool = true, now: @escaping @MainActor () -> Date = Date.init) {
        self.pasteboard = pasteboard
        recorder = ClipboardHistoryRecorder(reader: PasteboardHistoryReader(pasteboard: pasteboard),
            schedule: schedulesPolling ? ClipboardHistoryRecorder.schedulePolling : nil,
            now: now,
            receivedImage: { [weak self] image in self?.receive(image) },
            receivedImageIssue: { [weak self] issue in self?.status = issue },
            receivedText: { [weak self] text in self?.receive(text) })
    }

    var visibleEntries: [ClipboardHistoryEntry] { history.filtered(query: query, category: selectedCategory) }
    var availableCategories: [String] {
        let present = Set(entries.compactMap(\.category))
        return ClipboardCategory.defaults.filter { present.contains($0) }
    }
    var hasUncategorizedEntries: Bool { entries.contains { $0.category == nil && $0.sourceDeviceName == nil } }
    var totalUTF8Bytes: Int { history.totalUTF8Bytes }
    var totalImageBytes: Int { history.totalImageBytes }

    func attachArchive(store: ClipboardArchiveStore, enabled: Bool) {
        archiveStore = store
        archiveEnabled = enabled
        guard enabled else { return }
        loadAndRestoreArchive()
    }

    func setArchiveEnabled(_ enabled: Bool, clearExisting: Bool) {
        archiveEnabled = enabled
        if enabled {
            loadAndRestoreArchive()
            // Persist current non-sensitive session entries into archive as well
            for entry in history.entries.reversed() {
                archive.record(
                    id: entry.id,
                    text: entry.text,
                    at: entry.capturedAt,
                    isPinned: entry.isPinned,
                    category: entry.category,
                    categorySource: entry.categorySource,
                    sourceDeviceName: entry.sourceDeviceName
                )
            }
            persistArchive()
        } else if clearExisting {
            clearArchiveOnly()
        }
    }

    func clearArchiveOnly() {
        onArchiveCleared?()
        archive.clear()
        try? archiveStore?.removeFile()
    }

    private func loadAndRestoreArchive() {
        guard let archiveStore else { return }
        do {
            archive = try archiveStore.load(pruningAt: Date())
            if history.entries.isEmpty && !archive.entries.isEmpty {
                history.restoreArchived(archive.entries)
                entries = history.entries
            }
        } catch {
            status = "无法读取本地 7 天剪贴板归档：\(error.localizedDescription)"
        }
    }

    private func persistArchive() {
        guard archiveEnabled, let archiveStore else { return }
        archive.pruneExpired(now: Date())
        try? archiveStore.save(archive)
    }

    func mergedText(selectedIDs: Set<UUID>, trimLines: Bool, collapseBlankLines: Bool) -> String? {
        history.mergedText(selectedIDs: selectedIDs, query: query, trimLines: trimLines, collapseBlankLines: collapseBlankLines)
    }

    func enable() {
        guard !isEnabled else { return }
        recorder?.start()
        isEnabled = true
        status = archiveEnabled
            ? "正在记录新复制的文本和图片（非敏感文本将本地保留 7 天）。"
            : "正在记录新复制的文本和图片，仅在本次运行的内存中保留。"
        onRecordingStateChanged?(true)
    }

    func pause() {
        let wasEnabled = isEnabled
        recorder?.stop()
        isEnabled = false
        status = archiveEnabled
            ? "已暂停记录；已有 7 天本地归档保持不变。"
            : "已暂停记录；已有历史保留在本次运行的内存中。"
        if wasEnabled {
            onRecordingStateChanged?(false)
        }
    }

    func poll() { recorder?.poll() }
    func markSelfWrite(text: String? = nil) { recorder?.markSelfWrite(text: text) }

    @discardableResult
    func copyTextWithoutRecording(_ text: String) -> Bool {
        let written = Self.writePrivateText(text, to: pasteboard)
        recorder?.markSelfWrite(text: text)
        return written
    }

    static func writePrivateText(_ text: String, to pasteboard: NSPasteboard) -> Bool {
        let item = NSPasteboardItem()
        guard !text.isEmpty, item.setString(text, forType: .string),
              item.setData(Data(), forType: ClipboardHistoryRecorder.concealedType) else { return false }
        pasteboard.clearContents()
        return pasteboard.writeObjects([item])
    }

    @discardableResult
    func updateText(id: UUID, text: String) -> Bool {
        guard history.updateText(id: id, text: text) else {
            status = "无法保存：记录可能已删除，或文字为空、含无效字符、超过单条 64 KiB／总计 2 MiB 上限。"
            return false
        }
        entries = history.entries
        reconcileSelectedCategory()
        if archiveEnabled {
            _ = archive.updateText(id: id, text: text)
            persistArchive()
        }
        status = "已保存修改；系统剪贴板保持原样。"
        return true
    }

    @discardableResult
    func setCategory(_ category: String?, source: ClipboardCategorySource?, for id: UUID) -> Bool {
        guard history.setCategory(category, source: source, for: id) else { return false }
        entries = history.entries
        reconcileSelectedCategory()
        if archiveEnabled {
            _ = archive.setCategory(category, source: source, for: id)
            persistArchive()
        }
        return true
    }

    /// Commit a response together so filters and the on-disk archive never see a partial batch.
    func applyAICategories(_ assignments: [UUID: String], originalTexts: [UUID: String]) -> Int {
        var applied = 0
        var archiveChanged = false
        for (id, category) in assignments {
            guard let current = history.entries.first(where: { $0.id == id }),
                  current.category == nil, current.sourceDeviceName == nil,
                  current.text == originalTexts[id],
                  history.setCategory(category, source: .ai, for: id) else { continue }
            applied += 1
            if archiveEnabled, archive.setCategory(category, source: .ai, for: id) {
                archiveChanged = true
            }
        }
        guard applied > 0 else { return 0 }
        if archiveChanged { persistArchive() }
        entries = history.entries
        reconcileSelectedCategory()
        return applied
    }

    private func reconcileSelectedCategory() {
        guard let selected = selectedCategory else { return }
        if availableCategories.isEmpty {
            selectedCategory = nil
            return
        }
        if selected.isEmpty {
            if !hasUncategorizedEntries { selectedCategory = nil }
        } else if !availableCategories.contains(selected) {
            selectedCategory = nil
        }
    }

    @discardableResult
    func togglePin(_ id: UUID) -> Bool {
        guard history.togglePin(id) else { return false }
        entries = history.entries
        let pinned = entries.first(where: { $0.id == id })?.isPinned == true
        if archiveEnabled {
            _ = archive.setPinned(pinned, for: id)
            persistArchive()
        }
        if !pinned { recordingNotice = nil }
        status = pinned
            ? (archiveEnabled ? "已置顶该条文字。" : "已置顶该条文字（退出应用后仍会清除）。")
            : "已取消置顶。"
        return true
    }

    @discardableResult
    func toggleImagePin(_ id: UUID) -> Bool {
        guard history.toggleImagePin(id) else { return false }
        images = history.images
        let pinned = images.first(where: { $0.id == id })?.isPinned == true
        if !pinned { recordingNotice = nil }
        status = pinned ? "已置顶该张图片（退出应用后仍会清除）。" : "已取消置顶。"
        return true
    }

    func saveImageToDisk(_ image: ClipboardHistoryImage) {
        let panel = NSSavePanel()
        panel.title = "另存为 PNG 图片"
        panel.allowedContentTypes = [.png]
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyyMMdd-HHmmss"
        panel.nameFieldStringValue = "T-Cube-\(formatter.string(from: image.capturedAt)).png"
        NSApp.activate(ignoringOtherApps: true)
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            try image.pngData.write(to: url, options: .atomic)
            status = "图片已保存到：\(url.lastPathComponent)"
        } catch {
            status = "保存图片失败：\(error.localizedDescription)"
        }
    }

    @discardableResult
    func delete(_ id: UUID) -> Bool {
        guard history.delete(id) else { return false }
        entries = history.entries
        reconcileSelectedCategory()
        if archiveEnabled {
            _ = archive.delete(id)
            persistArchive()
        }
        recordingNotice = nil
        status = "已删除这条历史。"
        return true
    }

    @discardableResult
    func deleteImage(_ id: UUID) -> Bool {
        guard history.deleteImage(id) else { return false }
        images = history.images
        recordingNotice = nil
        status = "已删除这张图片。"
        return true
    }

    func clearText() {
        recorder?.clearTextCapture()
        history.clearText()
        entries = []
        selectedCategory = nil
        if archiveEnabled {
            onArchiveCleared?()
            archive.clear()
            persistArchive()
        }
        recordingNotice = nil
        status = archiveEnabled ? "文字历史及本地 7 天归档已清空；图片历史保留。" : "文字历史已清空；图片历史保留。"
    }

    func clearImages() {
        recorder?.clearImageCapture()
        history.clearImages()
        images = []
        recordingNotice = nil
        status = "图片历史已清空；文字历史保留。"
    }

    func clear() {
        // Consume any change made before Clear so the next tick cannot re-add it.
        recorder?.markSelfWrite()
        history.clear()
        entries = []
        images = []
        if archiveEnabled {
            onArchiveCleared?()
            archive.clear()
            persistArchive()
        }
        recordingNotice = nil
        status = archiveEnabled ? "剪贴板历史及本地 7 天归档已清空。" : "剪贴板历史已清空。"
    }

    func shutdown() {
        pause()
        // On app termination, clear in-memory session only; preserve opt-in 7-day archive on disk.
        recorder?.markSelfWrite()
        history.clear()
        entries = []
        images = []
        recordingNotice = nil
        query = ""
        selectedCategory = nil
    }

    func recordTextForTesting(_ text: String) {
        receive(text)
    }

    @discardableResult
    func receiveRemoteText(
        _ text: String,
        sourceDeviceName: String,
        at date: Date = Date(),
        writeToPasteboard: Bool
    ) -> Bool {
        guard ClipboardHistory.accepts(text) else { return false }
        if writeToPasteboard {
            pasteboard.clearContents()
            _ = pasteboard.setString(text, forType: .string)
            recorder?.markSelfWrite(text: text)
        }
        guard isEnabled else { return false }
        guard history.record(text, at: date, sourceDeviceName: sourceDeviceName) else {
            if history.recordingBlockedByPins { showPinCapacityNotice(for: "文字") }
            return false
        }
        recordingNotice = nil
        entries = history.entries
        syncArchiveIfEnabled(for: text)
        let resolvedName = ClipboardHistory.normalizedSourceDeviceName(sourceDeviceName) ?? "其他设备"
        status = "已接收来自「\(resolvedName)」的文本，共 \(entries.count) 条。"
        return true
    }

    private func receive(_ image: ClipboardHistoryImagePayload) {
        guard history.recordImage(pngData: image.pngData, thumbnailPNG: image.thumbnailPNG,
            width: image.width, height: image.height) else {
            if history.recordingBlockedByPins { showPinCapacityNotice(for: "图片") }
            return
        }
        recordingNotice = nil
        images = history.images
        status = "已记录新的图片，共 \(images.count) 张。"
    }

    private func receive(_ text: String) {
        guard history.record(text) else {
            if history.recordingBlockedByPins { showPinCapacityNotice(for: "文字") }
            return
        }
        recordingNotice = nil
        entries = history.entries
        syncArchiveIfEnabled(for: text)
        status = "已记录新的文本，共 \(entries.count) 条。"
        if isEnabled {
            onLocalTextCaptured?(text)
        }
    }

    private func syncArchiveIfEnabled(for text: String) {
        guard archiveEnabled,
              let recorded = entries.first(where: { $0.text.utf8.elementsEqual(text.utf8) }) else {
            return
        }
        if archive.record(
            id: recorded.id,
            text: recorded.text,
            at: recorded.capturedAt,
            isPinned: recorded.isPinned,
            category: recorded.category,
            categorySource: recorded.categorySource,
            sourceDeviceName: recorded.sourceDeviceName
        ) {
            persistArchive()
            if recorded.sourceDeviceName == nil && recorded.category == nil { onArchiveEntryRecorded?(recorded.id) }
        }
    }

    private func showPinCapacityNotice(for kind: String) {
        let message = "本次\(kind)未记录：置顶记录占用过多容量，请先取消部分置顶。"
        recordingNotice = message
        status = message
    }
}
