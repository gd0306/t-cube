import Combine
import CubeCore
import Foundation
import SwiftUI

@MainActor
final class ControlHoldSettings: ObservableObject {
    @Published private(set) var isEnabled: Bool
    @Published private(set) var durationSeconds: TimeInterval
    private let defaults: UserDefaults
    var onChange: (() -> Void)?

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        isEnabled = defaults.object(forKey: "TCube.controlHold.enabled") as? Bool ?? true
        let stored = defaults.object(forKey: "TCube.controlHold.duration") as? Double ?? ControlHoldGesture.duration
        durationSeconds = ControlHoldGesture.supportedDurations.contains(stored) ? stored : ControlHoldGesture.duration
    }

    func setEnabled(_ enabled: Bool) {
        isEnabled = enabled
        defaults.set(enabled, forKey: "TCube.controlHold.enabled")
        onChange?()
    }

    func setDuration(_ seconds: TimeInterval) {
        let clamped = ControlHoldGesture.supportedDurations.contains(seconds) ? seconds : ControlHoldGesture.duration
        durationSeconds = clamped
        defaults.set(clamped, forKey: "TCube.controlHold.duration")
        onChange?()
    }
}

struct ControlHoldSettingsSection: View {
    @ObservedObject var settings: ControlHoldSettings
    var body: some View {
        Section {
            Toggle("立方体外长按 Ctrl 唤起剪贴板历史", isOn: Binding(
                get: { settings.isEnabled }, set: settings.setEnabled))
            Picker("长按触发时长", selection: Binding(
                get: { settings.durationSeconds }, set: settings.setDuration)) {
                Text("0.5 秒").tag(0.5 as TimeInterval)
                Text("1.0 秒（默认）").tag(1.0 as TimeInterval)
                Text("1.5 秒").tag(1.5 as TimeInterval)
            }
            .pickerStyle(.segmented)
            .disabled(!settings.isEnabled)
        } header: {
            Text("剪贴板快捷手势")
        } footer: {
            Text("在远程桌面、虚拟机或特定快捷键冲突场景下可关闭或调长触发时间。常用内容快捷键为 ⌘⇧Space。")
        }
    }
}

@MainActor
final class DesktopAutoHideSettings: ObservableObject {
    @Published private(set) var edgeCollapseEnabled: Bool
    @Published private(set) var hideInFullscreen: Bool
    private let defaults: UserDefaults
    var onChange: (() -> Void)?

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        edgeCollapseEnabled = defaults.object(forKey: "TCube.edgeCollapse") as? Bool ?? false
        hideInFullscreen = defaults.object(forKey: "TCube.hideInFullscreen") as? Bool ?? false
    }

    func setEdgeCollapse(_ enabled: Bool) {
        edgeCollapseEnabled = enabled
        defaults.set(enabled, forKey: "TCube.edgeCollapse")
        onChange?()
    }

    func setHideInFullscreen(_ enabled: Bool) {
        hideInFullscreen = enabled
        defaults.set(enabled, forKey: "TCube.hideInFullscreen")
        onChange?()
    }
}

struct DesktopAutoHideSettingsView: View {
    @ObservedObject var settings: DesktopAutoHideSettings
    var body: some View {
        Section("自动收起") {
            Toggle("贴近屏幕左右边缘时收起", isOn: Binding(
                get: { settings.edgeCollapseEnabled }, set: settings.setEdgeCollapse))
            Toggle("全屏应用中自动隐藏", isOn: Binding(
                get: { settings.hideInFullscreen }, set: settings.setHideInFullscreen))
            Text("移出约 0.8 秒后收为窄条，靠近即可展开。全屏隐藏仅影响所在屏幕；手动隐藏后需手动显示。")
                .font(InterfaceTypography.detail).foregroundStyle(.secondary)
        }
    }
}
