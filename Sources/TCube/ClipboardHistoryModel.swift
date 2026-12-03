import AppKit
import Combine
import CubeCore
import UniformTypeIdentifiers

@MainActor
final class ClipboardHistoryModel: ObservableObject {
    @Published private(set) var entries: [ClipboardHistoryEntry] = []
    @Published private(set) var images: [ClipboardHistoryImage] = []
    @Published private(set) var isEnabled = false
    @Published var query = ""
    @Published var status = "应用启动后自动记录新复制的文本和图片；可随时暂停。"
    @Published private(set) var recordingNotice: String?
    private var history = ClipboardHistory()
    private var recorder: ClipboardHistoryRecorder?

    init(pasteboard: NSPasteboard = .general, schedulesPolling: Bool = true) {
        recorder = ClipboardHistoryRecorder(reader: PasteboardHistoryReader(pasteboard: pasteboard),
            schedule: schedulesPolling ? ClipboardHistoryRecorder.schedulePolling : nil,
            receivedImage: { [weak self] image in self?.receive(image) },
            receivedImageIssue: { [weak self] issue in self?.status = issue },
            receivedText: { [weak self] text in self?.receive(text) })
    }

    var visibleEntries: [ClipboardHistoryEntry] { history.filtered(query: query) }
    var totalUTF8Bytes: Int { history.totalUTF8Bytes }
    var totalImageBytes: Int { history.totalImageBytes }

    func mergedText(selectedIDs: Set<UUID>, trimLines: Bool, collapseBlankLines: Bool) -> String? {
        history.mergedText(selectedIDs: selectedIDs, query: query, trimLines: trimLines, collapseBlankLines: collapseBlankLines)
    }

    func enable() {
        guard !isEnabled else { return }
        recorder?.start()
        isEnabled = true
        status = "正在记录新复制的文本和图片，仅在本次运行的内存中保留。"
    }

    func pause() {
        recorder?.stop()
        isEnabled = false
        status = "已暂停记录；已有历史保留在本次运行的内存中。"
    }

    func poll() { recorder?.poll() }
    func markSelfWrite() { recorder?.markSelfWrite() }

    @discardableResult
    func updateText(id: UUID, text: String) -> Bool {
        guard history.updateText(id: id, text: text) else {
            status = "无法保存：记录可能已删除，或文字为空、含无效字符、超过单条 64 KiB／总计 2 MiB 上限。"
            return false
        }
        entries = history.entries
        status = "已保存修改；系统剪贴板保持原样。"
        return true
    }

    @discardableResult
    func togglePin(_ id: UUID) -> Bool {
        guard history.togglePin(id) else { return false }
        entries = history.entries
        let pinned = entries.first(where: { $0.id == id })?.isPinned == true
        if !pinned { recordingNotice = nil }
        status = pinned ? "已置顶该条文字（退出应用后仍会清除）。" : "已取消置顶。"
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
        recordingNotice = nil
        status = "文字历史已清空；图片历史保留。"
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
        recordingNotice = nil
        status = "剪贴板历史已清空。"
    }

    func shutdown() {
        pause()
        clear()
        query = ""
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
        status = "已记录新的文本，共 \(entries.count) 条。"
    }

    private func showPinCapacityNotice(for kind: String) {
        let message = "本次\(kind)未记录：置顶记录占用过多容量，请先取消部分置顶。"
        recordingNotice = message
        status = message
    }
}
