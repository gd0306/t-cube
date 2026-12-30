import AppKit
import CubeCore

@MainActor
enum LauncherTargetPicker {
    static func chooseKind(replacing: Bool, current: LauncherItem.Kind?) -> LauncherItem.Kind? {
        let alert = NSAlert()
        alert.messageText = replacing ? "重新选择入口目标" : "添加入口"
        alert.informativeText = "选择入口类型。"
        let popup = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 300, height: 28))
        popup.addItems(withTitles: LauncherItem.Kind.allCases.map(\.title))
        if let current, let index = LauncherItem.Kind.allCases.firstIndex(of: current) { popup.selectItem(at: index) }
        popup.setAccessibilityLabel("入口类型")
        alert.accessoryView = popup
        alert.addButton(withTitle: "继续")
        alert.addButton(withTitle: "取消")
        NSApp.activate(ignoringOtherApps: true)
        guard alert.runModal() == .alertFirstButtonReturn else { return nil }
        return LauncherItem.Kind.allCases[popup.indexOfSelectedItem]
    }

    static func website(current: LauncherItem?) -> LauncherItem? {
        let alert = NSAlert()
        alert.messageText = "网页入口"
        alert.informativeText = "输入名称与完整的 HTTP 或 HTTPS 网址。"
        let title = NSTextField(string: current?.kind == .website ? current!.name : "")
        title.placeholderString = "名称，例如：项目文档"
        title.setAccessibilityLabel("网页名称")
        let address = NSTextField(string: current?.kind == .website ? current!.url.absoluteString : "")
        address.placeholderString = "https://example.com"
        address.setAccessibilityLabel("网页网址")
        let stack = NSStackView(views: [NSTextField(labelWithString: "名称"), title,
                                         NSTextField(labelWithString: "网址"), address])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 6
        stack.frame = NSRect(x: 0, y: 0, width: 340, height: 110)
        for field in [title, address] { field.widthAnchor.constraint(equalToConstant: 340).isActive = true }
        alert.accessoryView = stack
        alert.addButton(withTitle: "保存入口")
        alert.addButton(withTitle: "取消")
        alert.window.initialFirstResponder = title
        while alert.runModal() == .alertFirstButtonReturn {
            do {
                let normalized = WebsiteTarget.normalizedAddress(address.stringValue)
                return try WebsiteTarget.item(title: title.stringValue, address: normalized)
            }
            catch { alert.informativeText = error.localizedDescription }
        }
        return nil
    }

    static func action(current: LauncherItem?, customActions: [AICustomTextAction] = []) -> LauncherItem? {
        let alert = NSAlert()
        alert.messageText = "内置功能与 AI 快捷指令"
        alert.informativeText = "选择要放入立方体的 T-Cube 功能或 AI 快捷指令。"
        let popup = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 320, height: 28))
        let menu = NSMenu()
        var candidates: [LauncherItem] = []

        func appendItem(_ title: String, item: LauncherItem) {
            let menuItem = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            menuItem.representedObject = candidates.count
            candidates.append(item)
            menu.addItem(menuItem)
        }

        for target in BuiltInActionTarget.allCases {
            appendItem(target.title, item: target.item)
        }
        menu.addItem(.separator())
        for target in AIActionTarget.builtInCases {
            appendItem("AI · \(target.defaultTitle)", item: target.item())
        }
        if !customActions.isEmpty {
            menu.addItem(.separator())
            for custom in customActions {
                let target = AIActionTarget.custom(custom.id)
                appendItem("自定义 AI · \(custom.title)", item: target.item(title: custom.title))
            }
        }
        popup.menu = menu

        if let current {
            let currentAI = AIActionTarget.match(current.url)
            if let match = menu.items.first(where: { item in
                guard let idx = item.representedObject as? Int, candidates.indices.contains(idx) else { return false }
                if let currentAI {
                    return AIActionTarget.match(candidates[idx].url) == currentAI
                }
                return candidates[idx].url == current.url
            }) {
                popup.select(match)
            }
        }

        popup.setAccessibilityLabel("内置功能与 AI 指令")
        alert.accessoryView = popup
        alert.addButton(withTitle: "保存入口")
        alert.addButton(withTitle: "取消")
        NSApp.activate(ignoringOtherApps: true)
        guard alert.runModal() == .alertFirstButtonReturn else { return nil }
        guard let idx = popup.selectedItem?.representedObject as? Int,
              candidates.indices.contains(idx) else { return nil }
        return candidates[idx]
    }

    static func rename(current: LauncherItem) -> String? {
        let alert = NSAlert()
        alert.messageText = "重命名入口"
        alert.informativeText = "修改此入口在 T-Cube 中的显示名称，不会改动原始文件。"
        let field = NSTextField(string: current.name)
        field.placeholderString = "输入显示名称"
        field.setAccessibilityLabel("入口名称")
        field.frame = NSRect(x: 0, y: 0, width: 320, height: 24)
        alert.accessoryView = field
        alert.addButton(withTitle: "保存名称")
        alert.addButton(withTitle: "取消")
        alert.window.initialFirstResponder = field
        NSApp.activate(ignoringOtherApps: true)
        while alert.runModal() == .alertFirstButtonReturn {
            let trimmed = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { return trimmed }
            alert.informativeText = "名称不能为空。"
        }
        return nil
    }

    static func settings(current: LauncherItem?) -> LauncherItem? {
        let alert = NSAlert()
        alert.messageText = "系统设置入口"
        alert.informativeText = "选择要打开的系统设置页面。"
        let popup = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 300, height: 28))
        popup.addItems(withTitles: SystemSettingsTarget.allCases.map(\.title))
        if let current, let index = SystemSettingsTarget.allCases.firstIndex(where: { $0.url == current.url }) {
            popup.selectItem(at: index)
        }
        popup.setAccessibilityLabel("系统设置页面")
        alert.accessoryView = popup
        alert.addButton(withTitle: "保存入口")
        alert.addButton(withTitle: "取消")
        guard alert.runModal() == .alertFirstButtonReturn else { return nil }
        return SystemSettingsTarget.allCases[popup.indexOfSelectedItem].item
    }
}
