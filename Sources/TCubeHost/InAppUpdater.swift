import AppKit
import CubeCore
import Foundation

enum InAppUpdatePhase: Equatable {
    case idle
    case checking
    case upToDate
    case available(SignedUpdateManifest)
    case downloading(manifest: SignedUpdateManifest, receivedBytes: Int64, totalBytes: Int64)
    case verifying(SignedUpdateManifest)
    case readyToInstall(manifest: SignedUpdateManifest, installerURL: URL)
    case installing(SignedUpdateManifest)
    case failed(String)

    var manifest: SignedUpdateManifest? {
        switch self {
        case .available(let m),
             .downloading(let m, _, _),
             .verifying(let m),
             .readyToInstall(let m, _),
             .installing(let m):
            m
        case .idle, .checking, .upToDate, .failed:
            nil
        }
    }
}

/// Self-contained macOS in-app updater backed by Tencent COS and Ed25519 manifest signatures.
@MainActor
final class InAppUpdater: ObservableObject {
    static let automaticCheckInterval: TimeInterval = 6 * 60 * 60
    static let startupCheckDelay: TimeInterval = 15

    private enum DefaultsKeys {
        static let automaticChecks = "TCubeInAppUpdateAutomaticChecksV1"
        static let lastNotifiedVersion = "TCubeInAppUpdateLastNotifiedVersionV1"
    }

    @Published private(set) var phase: InAppUpdatePhase = .idle
    @Published private(set) var automaticChecksEnabled: Bool
    @Published private(set) var lastCheckedAt: Date?
    @Published private(set) var statusText: String = "开启自动检查后，发现新版本可在应用内一键下载并重启更新。"

    let currentVersion: ReleaseVersion
    private let manifestURL: URL
    private let allowedDownloadBaseURL: String
    private let publicKeyBase64: String
    private let defaults: UserDefaults
    private let session: URLSession
    private let cacheDirectory: URL
    private let targetAppURL: URL
    private let isInstalledApp: Bool
    private let onRequestOpenSettings: (() -> Void)?
    private let terminateApp: () -> Void

    private var timer: Timer?
    private var startupTask: Task<Void, Never>?
    private var activeTask: Task<Void, Never>?
    private var started = false
    private var stopped = false

    private final class StrictHostDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
        let allowedHost: String
        init(allowedHost: String) { self.allowedHost = allowedHost }
        func urlSession(
            _ session: URLSession,
            task: URLSessionTask,
            willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest,
            completionHandler: @escaping (URLRequest?) -> Void
        ) {
            guard let host = request.url?.host?.lowercased(), host == allowedHost else {
                completionHandler(nil)
                return
            }
            completionHandler(request)
        }
    }

    init(
        currentVersion: String = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0",
        manifestURL: URL? = nil,
        allowedDownloadBaseURL: String? = nil,
        publicKeyBase64: String = SignedUpdateManifest.pinnedPublicKeyBase64,
        defaults: UserDefaults = .standard,
        session: URLSession? = nil,
        cacheDirectory: URL? = nil,
        targetAppURL: URL = Bundle.main.bundleURL,
        isInstalledApp: Bool? = nil,
        onRequestOpenSettings: (() -> Void)? = nil,
        terminateApp: @escaping () -> Void = { NSApp.terminate(nil) }
    ) {
        let envManifest = ProcessInfo.processInfo.environment["TCUBE_UPDATE_MANIFEST_URL"]?.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedManifest = manifestURL ?? envManifest.flatMap(URL.init(string:)) ?? SignedUpdateManifest.manifestURL
        let resolvedBase = allowedDownloadBaseURL ?? {
            if manifestURL != nil || envManifest != nil {
                return resolvedManifest.deletingLastPathComponent().absoluteString
            }
            return SignedUpdateManifest.downloadBaseURLString
        }()

        self.currentVersion = ReleaseVersion(currentVersion) ?? ReleaseVersion("0.0.0")!
        self.manifestURL = resolvedManifest
        self.allowedDownloadBaseURL = resolvedBase
        self.publicKeyBase64 = publicKeyBase64
        self.defaults = defaults
        self.targetAppURL = targetAppURL
        self.isInstalledApp = isInstalledApp ?? LoginItemStartupPolicy.isInstalledApplication(
            bundleURL: targetAppURL,
            bundleIdentifier: Bundle.main.bundleIdentifier,
            executableURL: Bundle.main.executableURL
        )
        self.onRequestOpenSettings = onRequestOpenSettings
        self.terminateApp = terminateApp

        if defaults.object(forKey: DefaultsKeys.automaticChecks) == nil {
            self.automaticChecksEnabled = true
        } else {
            self.automaticChecksEnabled = defaults.bool(forKey: DefaultsKeys.automaticChecks)
        }

        if let cacheDirectory {
            self.cacheDirectory = cacheDirectory
        } else {
            let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
                ?? URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            self.cacheDirectory = caches
                .appendingPathComponent(AppDistribution.current.bundleIdentifier, isDirectory: true)
                .appendingPathComponent("updates", isDirectory: true)
        }

        if let session {
            self.session = session
        } else {
            let config = URLSessionConfiguration.ephemeral
            config.httpCookieAcceptPolicy = .never
            config.httpCookieStorage = nil
            config.urlCredentialStorage = nil
            config.httpShouldSetCookies = false
            config.requestCachePolicy = .reloadIgnoringLocalCacheData
            config.timeoutIntervalForRequest = 30
            config.timeoutIntervalForResource = 600
            let host = resolvedManifest.host?.lowercased() ?? "download.gd306.cn"
            self.session = URLSession(configuration: config, delegate: StrictHostDelegate(allowedHost: host), delegateQueue: nil)
        }
    }

    var isBusy: Bool {
        switch phase {
        case .checking, .downloading, .verifying, .installing: true
        case .idle, .upToDate, .available, .readyToInstall, .failed: false
        }
    }

    var canInstallInPlace: Bool {
        targetAppURL.pathExtension == "app" &&
            FileManager.default.isWritableFile(atPath: targetAppURL.deletingLastPathComponent().path)
    }

    func start() {
        guard !started, !stopped else { return }
        started = true
        guard isInstalledApp, automaticChecksEnabled else { return }
        scheduleAutomaticChecks(initialDelay: Self.startupCheckDelay)
    }

    func stop() {
        stopped = true
        timer?.invalidate()
        timer = nil
        startupTask?.cancel()
        startupTask = nil
        activeTask?.cancel()
        activeTask = nil
    }

    func setAutomaticChecksEnabled(_ enabled: Bool) {
        automaticChecksEnabled = enabled
        defaults.set(enabled, forKey: DefaultsKeys.automaticChecks)
        timer?.invalidate()
        timer = nil
        startupTask?.cancel()
        startupTask = nil
        if enabled {
            statusText = "已开启自动检查，每 6 小时检查一次新版本。"
            if started && isInstalledApp {
                scheduleAutomaticChecks(initialDelay: Self.automaticCheckInterval)
            }
        } else {
            statusText = "自动检查已关闭，仍可随时手动检查并应用内更新。"
        }
    }

    private func scheduleAutomaticChecks(initialDelay: TimeInterval) {
        timer?.invalidate()
        startupTask?.cancel()
        startupTask = Task { @MainActor [weak self] in
            do {
                try await Task.sleep(for: .seconds(initialDelay))
            } catch {
                return
            }
            guard let self, !self.stopped, self.automaticChecksEnabled else { return }
            await self.checkForUpdates(userInitiated: false)
            guard !self.stopped, self.automaticChecksEnabled else { return }
            self.timer = Timer.scheduledTimer(withTimeInterval: Self.automaticCheckInterval, repeats: true) { [weak self] _ in
                Task { @MainActor [weak self] in
                    await self?.checkForUpdates(userInitiated: false)
                }
            }
            self.timer?.tolerance = 120
        }
    }

    @discardableResult
    func checkForUpdates(userInitiated: Bool) async -> SignedUpdateManifest? {
        guard !stopped else { return nil }
        if case .downloading = phase { return phase.manifest }
        if case .verifying = phase { return phase.manifest }
        if case .installing = phase { return phase.manifest }

        phase = .checking
        statusText = "正在检查新版本…"

        do {
            let manifest = try await fetchAndVerifyManifest()
            guard !stopped else { return nil }
            lastCheckedAt = Date()

            if manifest.version > currentVersion {
                let cachedURL = cachedInstallerURL(for: manifest)
                if FileManager.default.fileExists(atPath: cachedURL.path),
                   (try? SignedUpdateManifest.verifyFileDigest(
                       at: cachedURL,
                       expectedSize: manifest.macos.size,
                       expectedSHA256: manifest.macos.sha256
                   )) != nil {
                    phase = .readyToInstall(manifest: manifest, installerURL: cachedURL)
                    statusText = "新版本 v\(manifest.version) 已校验就绪，点击「重启并安装」即可完成升级。"
                } else {
                    phase = .available(manifest)
                    statusText = "发现新版本 v\(manifest.version)（已通过 Ed25519 签名验证），可直接在应用内下载更新。"
                }
                if userInitiated {
                    presentUpdateAvailablePrompt(manifest: manifest)
                } else {
                    let lastNotified = defaults.string(forKey: DefaultsKeys.lastNotifiedVersion)
                    if lastNotified != manifest.version.description {
                        defaults.set(manifest.version.description, forKey: DefaultsKeys.lastNotifiedVersion)
                        presentUpdateAvailablePrompt(manifest: manifest)
                    }
                }
                return manifest
            } else {
                phase = .upToDate
                statusText = "当前已是最新版本（v\(currentVersion)）。"
                if userInitiated {
                    presentInfoAlert(title: "已是最新版本", message: "当前 T-Cube v\(currentVersion) 已是最新稳定版本。")
                }
                return nil
            }
        } catch {
            guard !stopped else { return nil }
            let message = error.localizedDescription
            phase = .failed(message)
            statusText = "检查更新失败：\(message)"
            if userInitiated {
                presentInfoAlert(title: "检查更新失败", message: "\(message)\n\n你也可以前往官网下载页面获取最新版本。")
            }
            return nil
        }
    }

    func startDownload() {
        guard let manifest = phase.manifest else { return }
        if case .readyToInstall = phase { return }
        if case .downloading = phase { return }
        if case .verifying = phase { return }

        activeTask?.cancel()
        activeTask = Task { @MainActor [weak self] in
            await self?.downloadAndVerify(manifest: manifest)
        }
    }

    func cancelDownload() {
        guard case .downloading(let manifest, _, _) = phase else { return }
        activeTask?.cancel()
        activeTask = nil
        phase = .available(manifest)
        statusText = "已取消下载，可随时重新点击更新。"
    }

    func installReadyUpdate() {
        guard case .readyToInstall(let manifest, let installerURL) = phase else { return }
        guard canInstallInPlace else {
            statusText = "当前应用不在可写入目录，已为你打开安装包，请手动将 T-Cube 拖入应用程序目录。"
            NSWorkspace.shared.open(installerURL)
            return
        }

        phase = .installing(manifest)
        statusText = "正在校验安装包并准备重启升级…"

        let appTarget = targetAppURL
        let expectedVersion = manifest.version.description
        let expectedSize = manifest.macos.size
        let expectedSHA256 = manifest.macos.sha256

        activeTask?.cancel()
        activeTask = Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                try await Task.detached(priority: .userInitiated) {
                    try Self.stageAndLaunchUpdater(
                        dmgURL: installerURL,
                        targetAppURL: appTarget,
                        expectedVersion: expectedVersion,
                        expectedSize: expectedSize,
                        expectedSHA256: expectedSHA256,
                        parentPID: ProcessInfo.processInfo.processIdentifier
                    )
                }.value
                self.statusText = "更新已就绪，正在重启到 v\(manifest.version)…"
                self.terminateApp()
            } catch {
                self.phase = .readyToInstall(manifest: manifest, installerURL: installerURL)
                self.statusText = "准备安装失败：\(error.localizedDescription)"
                self.presentInfoAlert(
                    title: "安装更新失败",
                    message: "\(error.localizedDescription)\n\n已保留原应用不变，你可以重试或前往官网下载安装。"
                )
            }
        }
    }

    func openDownloadPage() {
        NSWorkspace.shared.open(SignedUpdateManifest.officialWebsiteURL)
    }

    // MARK: - Networking & Verification

    private func fetchAndVerifyManifest() async throws -> SignedUpdateManifest {
        var request = URLRequest(url: manifestURL)
        request.timeoutInterval = 15
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("T-Cube-Updater/\(currentVersion)", forHTTPHeaderField: "User-Agent")

        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw SignedUpdateError.networkUnavailable("无法连接更新服务器：\(error.localizedDescription)")
        }
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            throw SignedUpdateError.networkUnavailable("更新服务暂时不可用（HTTP \(code)）。")
        }
        return try SignedUpdateManifest.decodeAndVerify(
            data,
            publicKeyBase64: publicKeyBase64,
            allowedDownloadBaseURL: allowedDownloadBaseURL
        )
    }

    private func cachedInstallerURL(for manifest: SignedUpdateManifest) -> URL {
        cacheDirectory
            .appendingPathComponent(manifest.version.description, isDirectory: true)
            .appendingPathComponent(manifest.macos.name)
    }

    private func downloadAndVerify(manifest: SignedUpdateManifest) async {
        let asset = manifest.macos
        let destURL = cachedInstallerURL(for: manifest)
        let partURL = destURL.appendingPathExtension("part")

        do {
            try FileManager.default.createDirectory(at: destURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            if FileManager.default.fileExists(atPath: destURL.path),
               (try? SignedUpdateManifest.verifyFileDigest(at: destURL, expectedSize: asset.size, expectedSHA256: asset.sha256)) != nil {
                phase = .readyToInstall(manifest: manifest, installerURL: destURL)
                statusText = "新版本 v\(manifest.version) 已校验就绪，点击「重启并安装」即可完成升级。"
                presentReadyToInstallPrompt(manifest: manifest)
                return
            }
            try? FileManager.default.removeItem(at: partURL)
            FileManager.default.createFile(atPath: partURL.path, contents: nil)
            let handle = try FileHandle(forWritingTo: partURL)

            phase = .downloading(manifest: manifest, receivedBytes: 0, totalBytes: asset.size)
            statusText = "正在从高速镜像下载 v\(manifest.version)…"

            var request = URLRequest(url: asset.url)
            request.setValue("T-Cube-Updater/\(currentVersion)", forHTTPHeaderField: "User-Agent")
            let (bytes, response) = try await session.bytes(for: request)
            defer { bytes.task.cancel() }

            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                try? handle.close()
                try? FileManager.default.removeItem(at: partURL)
                throw SignedUpdateError.networkUnavailable("下载安装包失败（HTTP \((response as? HTTPURLResponse)?.statusCode ?? 0)）。")
            }

            var received: Int64 = 0
            var buffer = Data()
            buffer.reserveCapacity(256 * 1024)
            var lastReport = Date.distantPast

            do {
                for try await byte in bytes {
                    try Task.checkCancellation()
                    buffer.append(byte)
                    if buffer.count >= 256 * 1024 {
                        try handle.write(contentsOf: buffer)
                        received += Int64(buffer.count)
                        buffer.removeAll(keepingCapacity: true)
                        if received > asset.size {
                            throw SignedUpdateError.digestMismatch
                        }
                        let now = Date()
                        if now.timeIntervalSince(lastReport) >= 0.12 {
                            lastReport = now
                            phase = .downloading(manifest: manifest, receivedBytes: received, totalBytes: asset.size)
                        }
                    }
                }
                if !buffer.isEmpty {
                    try handle.write(contentsOf: buffer)
                    received += Int64(buffer.count)
                }
                try handle.close()
            } catch {
                try? handle.close()
                try? FileManager.default.removeItem(at: partURL)
                throw error
            }

            phase = .verifying(manifest)
            statusText = "正在校验安装包完整性（SHA-256）…"
            try await Task.detached(priority: .userInitiated) {
                try SignedUpdateManifest.verifyFileDigest(at: partURL, expectedSize: asset.size, expectedSHA256: asset.sha256)
            }.value

            try? FileManager.default.removeItem(at: destURL)
            try FileManager.default.moveItem(at: partURL, to: destURL)
            phase = .readyToInstall(manifest: manifest, installerURL: destURL)
            statusText = "新版本 v\(manifest.version) 已下载并校验通过，点击「重启并安装」完成升级。"
            presentReadyToInstallPrompt(manifest: manifest)
        } catch is CancellationError {
            try? FileManager.default.removeItem(at: partURL)
            phase = .available(manifest)
            statusText = "已取消下载，可随时重新开始。"
        } catch {
            try? FileManager.default.removeItem(at: partURL)
            phase = .available(manifest)
            statusText = "下载更新失败：\(error.localizedDescription)"
        }
    }

    // MARK: - Staging & Atomic Replacement Helper

    nonisolated static func stageAndLaunchUpdater(
        dmgURL: URL,
        targetAppURL: URL,
        expectedVersion: String,
        expectedSize: Int64,
        expectedSHA256: String,
        parentPID: Int32
    ) throws {
        try SignedUpdateManifest.verifyFileDigest(at: dmgURL, expectedSize: expectedSize, expectedSHA256: expectedSHA256)

        let mountPoint = FileManager.default.temporaryDirectory
            .appendingPathComponent("tcube-update-mount-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: mountPoint, withIntermediateDirectories: true)

        try runProcess("/usr/bin/hdiutil", arguments: [
            "attach", dmgURL.path,
            "-nobrowse", "-readonly",
            "-mountpoint", mountPoint.path
        ])
        defer {
            _ = try? runProcess("/usr/bin/hdiutil", arguments: ["detach", mountPoint.path, "-force"])
            try? FileManager.default.removeItem(at: mountPoint)
        }

        let sourceApp = mountPoint.appendingPathComponent("T-Cube.app", isDirectory: true)
        guard FileManager.default.fileExists(atPath: sourceApp.path) else {
            throw SignedUpdateError.installFailed("安装包中未找到 T-Cube.app。")
        }

        let plistURL = sourceApp.appendingPathComponent("Contents/Info.plist")
        let expectedBundleID = AppDistribution.current.bundleIdentifier
        guard let plistData = try? Data(contentsOf: plistURL),
              let plist = try? PropertyListSerialization.propertyList(from: plistData, format: nil) as? [String: Any],
              (plist["CFBundleIdentifier"] as? String) == expectedBundleID,
              (plist["CFBundleShortVersionString"] as? String) == expectedVersion else {
            throw SignedUpdateError.installFailed("安装包内的应用标识或版本号与签名清单不匹配。")
        }

        let parentDir = targetAppURL.deletingLastPathComponent()
        let token = UUID().uuidString
        let stagedApp = parentDir.appendingPathComponent(".T-Cube-update-\(token).app", isDirectory: true)
        let backupApp = parentDir.appendingPathComponent(".T-Cube-backup-\(token).app", isDirectory: true)
        try? FileManager.default.removeItem(at: stagedApp)

        try runProcess("/usr/bin/ditto", arguments: [sourceApp.path, stagedApp.path])
        _ = try? runProcess("/usr/bin/xattr", arguments: ["-dr", "com.apple.quarantine", stagedApp.path])

        let scriptURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("tcube-apply-update-\(token).sh")
        let script = """
        #!/bin/bash
        set -euo pipefail
        PID="$1"
        TARGET="$2"
        STAGED="$3"
        BACKUP="$4"
        DMG="$5"
        for _ in $(seq 1 200); do
            if ! kill -0 "$PID" 2>/dev/null; then
                break
            fi
            sleep 0.1
        done
        if kill -0 "$PID" 2>/dev/null; then
            rm -rf "$STAGED"
            exit 1
        fi
        rm -rf "$BACKUP"
        if [[ -e "$TARGET" ]]; then
            mv "$TARGET" "$BACKUP"
        fi
        if ! mv "$STAGED" "$TARGET"; then
            if [[ -e "$BACKUP" && ! -e "$TARGET" ]]; then
                mv "$BACKUP" "$TARGET" || true
            fi
            exit 1
        fi
        /usr/bin/xattr -dr com.apple.quarantine "$TARGET" 2>/dev/null || true
        /usr/bin/open -n "$TARGET"
        rm -rf "$BACKUP" "$DMG" "$0" 2>/dev/null || true
        """
        try script.write(to: scriptURL, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: scriptURL.path)

        let launcher = Process()
        launcher.executableURL = URL(fileURLWithPath: "/usr/bin/nohup")
        launcher.arguments = [
            "/bin/bash", scriptURL.path,
            String(parentPID), targetAppURL.path, stagedApp.path, backupApp.path, dmgURL.path
        ]
        launcher.standardInput = FileHandle.nullDevice
        launcher.standardOutput = FileHandle.nullDevice
        launcher.standardError = FileHandle.nullDevice
        try launcher.run()
    }

    nonisolated private static func runProcess(_ path: String, arguments: [String]) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: path)
        process.arguments = arguments
        let errPipe = Pipe()
        process.standardError = errPipe
        process.standardOutput = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            let errText = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            throw SignedUpdateError.installFailed(errText.isEmpty ? "执行 \(path) 失败（退出码 \(process.terminationStatus)）。" : errText)
        }
    }

    // MARK: - Prompts

    private func presentUpdateAvailablePrompt(manifest: SignedUpdateManifest) {
        let alert = NSAlert()
        alert.messageText = "发现 T-Cube 新版本 v\(manifest.version)"
        if case .readyToInstall = phase {
            alert.informativeText = "新版本已下载并完成 Ed25519 签名与 SHA-256 校验，重启应用即可完成升级（保留全部本地配置与收藏）。"
            alert.addButton(withTitle: "立即重启并更新")
            alert.addButton(withTitle: "稍后")
            NSApp.activate(ignoringOtherApps: true)
            if alert.runModal() == .alertFirstButtonReturn {
                installReadyUpdate()
            }
        } else {
            let sizeMB = String(format: "%.1f MB", Double(manifest.macos.size) / 1_048_576.0)
            alert.informativeText = "当前版本 v\(currentVersion)，新版本安装包约 \(sizeMB)。点击「立即更新」将在应用内高速下载并校验签名，完成后一键重启升级。"
            alert.addButton(withTitle: "立即更新")
            alert.addButton(withTitle: "稍后")
            NSApp.activate(ignoringOtherApps: true)
            if alert.runModal() == .alertFirstButtonReturn {
                onRequestOpenSettings?()
                startDownload()
            }
        }
    }

    private func presentReadyToInstallPrompt(manifest: SignedUpdateManifest) {
        let alert = NSAlert()
        alert.messageText = "T-Cube v\(manifest.version) 已准备就绪"
        alert.informativeText = "安装包已通过 Ed25519 签名与 SHA-256 完整性校验。点击「立即重启并更新」将自动替换应用并重新启动，本地配置与收藏数据会完整保留。"
        alert.addButton(withTitle: "立即重启并更新")
        alert.addButton(withTitle: "稍后重启")
        NSApp.activate(ignoringOtherApps: true)
        if alert.runModal() == .alertFirstButtonReturn {
            installReadyUpdate()
        }
    }

    private func presentInfoAlert(title: String, message: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.addButton(withTitle: "好")
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
    }
}
