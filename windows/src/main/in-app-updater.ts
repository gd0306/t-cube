import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, win32 as win32Path } from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWriteJSON } from '../core/atomic-json';
import {
    MAX_MANIFEST_BYTES,
    OFFICIAL_WEBSITE_URL,
    PINNED_UPDATE_PUBLIC_KEY_B64,
    UPDATE_DOWNLOAD_BASE_URL,
    UPDATE_MANIFEST_URL,
    isNewerReleaseVersion,
    verifyFileDigest,
    verifySignedUpdateManifest,
    type SignedUpdateManifest,
} from '../core/update-manifest';
import type { LifecycleBridge, LifecycleState } from '../shared/maintenance';

const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60_000;
const STARTUP_CHECK_DELAY_MS = 15_000;

interface UpdaterPreferences {
    version: 1;
    enabled: boolean;
    lastNotifiedVersion: string | null;
}

export interface InAppUpdaterOptions {
    platform: string;
    packaged: boolean;
    version: string;
    userDataDir: string;
    executablePath: string;
    manifestUrl?: string;
    allowedDownloadBaseUrl?: string;
    publicKeyB64?: string;
    getLogin(): boolean;
    setLogin(enabled: boolean): void | Promise<void>;
    getLoginStatus?(): string;
    confirmDownload(manifest: SignedUpdateManifest): Promise<boolean>;
    confirmInstall(manifest: SignedUpdateManifest): Promise<boolean>;
    openUrl(url: string): Promise<void>;
    quitApp(): void;
    fetchImpl?: typeof fetch;
    launchInstaller?: (installerPath: string, executablePath: string, pid: number) => Promise<void>;
    onDispose?: () => void;
    schedule?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
    cancel?: (timer: ReturnType<typeof setTimeout>) => void;
}

function validateEndpointUrl(raw: string): URL {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') return parsed;
    if (
        parsed.protocol === 'http:' &&
        (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
    ) {
        return parsed;
    }
    throw new Error(`不允许的更新清单地址：${raw}`);
}

function escapePowerShellSingleQuoted(value: string): string {
    return value.replace(/'/g, "''");
}

export interface WindowsUpdateScriptOptions {
    installerPath: string;
    executablePath: string;
    pid: number;
    logPath: string;
    vbsPath?: string;
}

/**
 * Builds a UTF-8 PowerShell script that waits for the running Electron app (and any child processes
 * sharing its executable path) to exit, runs the NSIS silent installer targeting the exact install
 * directory (`/S /D=<dir>`), relaunches T-Cube, and logs diagnostics to `update.log`.
 */
export function buildWindowsUpdateScript(options: WindowsUpdateScriptOptions): string {
    const installDir = win32Path.dirname(options.executablePath).replace(/[\\/]+$/, '');
    const installerLit = escapePowerShellSingleQuoted(options.installerPath);
    const appExeLit = escapePowerShellSingleQuoted(options.executablePath);
    const installDirLit = escapePowerShellSingleQuoted(installDir);
    const logLit = escapePowerShellSingleQuoted(options.logPath);
    const vbsLit = escapePowerShellSingleQuoted(options.vbsPath ?? '');
    const lines = [
        '$ErrorActionPreference = \'Continue\'',
        `$TargetPid = ${Math.trunc(options.pid)}`,
        `$InstallerPath = '${installerLit}'`,
        `$AppExe = '${appExeLit}'`,
        `$InstallDir = '${installDirLit}'`,
        `$LogPath = '${logLit}'`,
        `$VbsPath = '${vbsLit}'`,
        '',
        'function Write-Log([string]$Message) {',
        '    try {',
        '        $dir = Split-Path -Parent $LogPath',
        '        if ($dir -and -not (Test-Path -LiteralPath $dir)) {',
        '            New-Item -ItemType Directory -Path $dir -Force | Out-Null',
        '        }',
        '        $ts = Get-Date -Format \'yyyy-MM-dd HH:mm:ss.fff\'',
        '        Add-Content -LiteralPath $LogPath -Value "[$ts] $Message" -Encoding UTF8',
        '    } catch {}',
        '}',
        '',
        'try {',
        '    Write-Log "Updater started. targetPid=$TargetPid installer=$InstallerPath installDir=$InstallDir"',
        '',
        '    # 1. Wait up to 30s for the main Electron process to exit cleanly.',
        '    $deadline = (Get-Date).AddSeconds(30)',
        '    while ((Get-Date) -lt $deadline) {',
        '        $mainProc = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue',
        '        if (-not $mainProc) { break }',
        '        Start-Sleep -Milliseconds 250',
        '    }',
        '',
        '    # 2. Wait up to 10s for any child T-Cube.exe processes from the same install path to exit.',
        '    $exeNorm = $AppExe.ToLowerInvariant()',
        '    $childDeadline = (Get-Date).AddSeconds(10)',
        '    while ((Get-Date) -lt $childDeadline) {',
        '        $lingering = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {',
        '            try { $_.Path -and $_.Path.ToLowerInvariant() -eq $exeNorm } catch { $false }',
        '        })',
        '        if ($lingering.Count -eq 0) { break }',
        '        Start-Sleep -Milliseconds 250',
        '    }',
        '    $stillRunning = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {',
        '        try { $_.Path -and $_.Path.ToLowerInvariant() -eq $exeNorm } catch { $false }',
        '    })',
        '    if ($stillRunning.Count -gt 0) {',
        '        Write-Log "Stopping $($stillRunning.Count) lingering T-Cube process(es) before install."',
        '        foreach ($p in $stillRunning) {',
        '            try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {}',
        '        }',
        '        Start-Sleep -Milliseconds 600',
        '    }',
        '',
        '    if (-not (Test-Path -LiteralPath $InstallerPath)) {',
        '        Write-Log "Installer file missing: $InstallerPath"',
        '        if (Test-Path -LiteralPath $AppExe) {',
        '            Start-Process -FilePath $AppExe -WorkingDirectory $InstallDir',
        '        }',
        '        exit 1',
        '    }',
        '',
        '    # 3. Run NSIS silent installer. Per NSIS specification, /D=<dir> MUST be last and unquoted.',
        '    $installArgs = "/S /D=$InstallDir"',
        '    Write-Log "Running installer: $InstallerPath $installArgs"',
        '    $inst = Start-Process -FilePath $InstallerPath -ArgumentList $installArgs -PassThru -Wait -WindowStyle Hidden',
        '    $exitCode = if ($null -ne $inst) { $inst.ExitCode } else { -1 }',
        '    Write-Log "Installer exited with code $exitCode"',
        '',
        '    Start-Sleep -Milliseconds 500',
        '    if (Test-Path -LiteralPath $AppExe) {',
        '        Write-Log "Relaunching $AppExe"',
        '        Start-Process -FilePath $AppExe -WorkingDirectory $InstallDir',
        '    } else {',
        '        Write-Log "App executable not found after install: $AppExe"',
        '    }',
        '',
        '    if ($exitCode -eq 0) {',
        '        try { Remove-Item -LiteralPath $InstallerPath -Force -ErrorAction SilentlyContinue } catch {}',
        '    }',
        '} catch {',
        '    Write-Log "Updater exception: $($_.Exception.Message)"',
        '    try {',
        '        if (Test-Path -LiteralPath $AppExe) {',
        '            Start-Process -FilePath $AppExe -WorkingDirectory $InstallDir',
        '        }',
        '    } catch {}',
        '} finally {',
        '    if ($VbsPath) {',
        '        try { Remove-Item -LiteralPath $VbsPath -Force -ErrorAction SilentlyContinue } catch {}',
        '    }',
        '    try { Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue } catch {}',
        '}',
    ];
    return `${lines.join('\r\n')}\r\n`;
}

/**
 * Tiny GUI-subsystem VBScript wrapper so `wscript.exe` starts PowerShell with `SW_HIDE` (0)
 * and zero console window flash on Windows 10/11.
 */
export function buildWindowsHiddenVbsLauncher(): string {
    return [
        'Option Explicit',
        'Dim shell, ps1, cmd',
        'If WScript.Arguments.Count < 1 Then WScript.Quit 1',
        'ps1 = WScript.Arguments(0)',
        'Set shell = CreateObject("WScript.Shell")',
        'cmd = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & ps1 & """"',
        'shell.Run cmd, 0, False',
        '',
    ].join('\r\n');
}

function spawnDetachedHidden(command: string, args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
        });
        child.once('error', reject);
        child.once('spawn', () => {
            child.unref();
            resolve();
        });
    });
}

export async function launchWindowsSilentInstaller(
    installerPath: string,
    executablePath: string,
    pid: number,
): Promise<void> {
    const token = randomUUID();
    const ps1Path = join(tmpdir(), `tcube-apply-update-${token}.ps1`);
    const vbsPath = join(tmpdir(), `tcube-apply-update-${token}.vbs`);
    const logPath = join(dirname(dirname(installerPath)), 'update.log');

    const ps1Content = buildWindowsUpdateScript({
        installerPath,
        executablePath,
        pid,
        logPath,
        vbsPath,
    });
    // UTF-8 BOM ensures Windows PowerShell 5.1 decodes Chinese/Unicode paths cleanly.
    await writeFile(ps1Path, `\uFEFF${ps1Content}`, 'utf8');
    // UTF-16LE BOM ensures Windows Script Host (`wscript.exe`) handles Unicode cleanly.
    const vbsBuf = Buffer.concat([
        Buffer.from([0xFF, 0xFE]),
        Buffer.from(buildWindowsHiddenVbsLauncher(), 'utf16le'),
    ]);
    await writeFile(vbsPath, vbsBuf);

    try {
        // wscript.exe is a Windows GUI-subsystem binary: launches PowerShell with SW_HIDE and zero console window.
        await spawnDetachedHidden('wscript.exe', ['//B', '//Nologo', vbsPath, ps1Path]);
    } catch {
        await rm(vbsPath, { force: true }).catch(() => undefined);
        // Fallback directly to hidden PowerShell if WSH is disabled by local policy.
        await spawnDetachedHidden('powershell.exe', [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-WindowStyle',
            'Hidden',
            '-File',
            ps1Path,
        ]);
    }
}

export class SignedInAppUpdaterController implements LifecycleBridge {
    private readonly supported: boolean;
    private readonly manifestUrl: string;
    private readonly allowedBaseUrl: string;
    private readonly publicKeyB64: string;
    private readonly prefsPath: string;
    private readonly updatesDir: string;
    private readonly fetchImpl: typeof fetch;
    private readonly launchInstaller: (installerPath: string, executablePath: string, pid: number) => Promise<void>;
    private readonly scheduleTimer: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
    private readonly cancelTimer: (timer: ReturnType<typeof setTimeout>) => void;

    private prefs: UpdaterPreferences = { version: 1, enabled: true, lastNotifiedVersion: null };
    private loaded: Promise<void> | undefined;
    private disposed = false;
    private paused = false;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private checking = false;
    private downloading = false;
    private downloadProgress: number | null = null;
    private latestManifest: SignedUpdateManifest | null = null;
    private readyInstallerPath: string | null = null;
    private status = '开启自动检查后，发现新版本可在应用内高速下载并一键重启升级。';
    private activeAbort: AbortController | null = null;

    constructor(private readonly options: InAppUpdaterOptions) {
        this.supported = options.platform === 'win32' && options.packaged;
        const envManifest = process.env.TCUBE_UPDATE_MANIFEST_URL?.trim();
        this.manifestUrl = options.manifestUrl ?? envManifest ?? UPDATE_MANIFEST_URL;
        const resolvedUrl = validateEndpointUrl(this.manifestUrl);
        this.allowedBaseUrl = options.allowedDownloadBaseUrl ?? (
            options.manifestUrl || envManifest
                ? new URL('./', resolvedUrl).toString()
                : UPDATE_DOWNLOAD_BASE_URL
        );
        this.publicKeyB64 = options.publicKeyB64 ?? PINNED_UPDATE_PUBLIC_KEY_B64;
        this.prefsPath = join(options.userDataDir, 'in-app-updater.json');
        this.updatesDir = join(options.userDataDir, 'updates');
        this.fetchImpl = options.fetchImpl ?? fetch;
        this.launchInstaller = options.launchInstaller ?? launchWindowsSilentInstaller;
        this.scheduleTimer = options.schedule ?? ((cb, delay) => {
            const t = setTimeout(cb, delay);
            t.unref();
            return t;
        });
        this.cancelTimer = options.cancel ?? clearTimeout;
    }

    private load(): Promise<void> {
        this.loaded ??= (async () => {
            try {
                const raw = await readFile(this.prefsPath, 'utf8');
                const parsed = JSON.parse(raw) as Partial<UpdaterPreferences>;
                if (parsed && parsed.version === 1 && typeof parsed.enabled === 'boolean') {
                    this.prefs = {
                        version: 1,
                        enabled: parsed.enabled,
                        lastNotifiedVersion: typeof parsed.lastNotifiedVersion === 'string' ? parsed.lastNotifiedVersion : null,
                    };
                }
            } catch {
                // Use default enabled=true when preferences file does not exist yet.
            }
        })();
        return this.loaded;
    }

    private async savePrefs(): Promise<void> {
        try {
            await atomicWriteJSON(this.prefsPath, this.prefs);
        } catch {
            // Keep runtime state even if preference disk write fails.
        }
    }

    private clearTimer(): void {
        if (this.timer !== null) {
            this.cancelTimer(this.timer);
            this.timer = null;
        }
    }

    private schedule(delayMs: number): void {
        this.clearTimer();
        if (!this.supported || this.disposed || this.paused || !this.prefs.enabled) return;
        this.timer = this.scheduleTimer(() => {
            this.timer = null;
            void this.runCheck(false).finally(() => this.schedule(AUTO_CHECK_INTERVAL_MS));
        }, delayMs);
    }

    async start(): Promise<void> {
        await this.load();
        if (!this.supported || !this.prefs.enabled) return;
        this.schedule(STARTUP_CHECK_DELAY_MS);
    }

    pause(): void {
        this.paused = true;
        this.clearTimer();
    }

    async resume(): Promise<void> {
        this.paused = false;
        await this.load();
        if (this.supported && this.prefs.enabled) {
            this.schedule(AUTO_CHECK_INTERVAL_MS);
        }
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.clearTimer();
        this.activeAbort?.abort();
        this.activeAbort = null;
        this.options.onDispose?.();
    }

    async getLifecycleState(): Promise<LifecycleState> {
        await this.load();
        const ready = Boolean(this.latestManifest && this.readyInstallerPath);
        return {
            loginEnabled: this.supported ? this.options.getLogin() : false,
            loginSupported: this.supported,
            automaticUpdates: this.supported && this.prefs.enabled,
            updatesEnabled: this.supported,
            updateMode: 'in-app',
            checksSupported: this.supported,
            latestVersion: this.latestManifest?.version,
            isChecking: this.checking,
            isDownloading: this.downloading,
            downloadProgress: this.downloadProgress,
            canDownload: Boolean(this.supported && this.latestManifest && !ready && !this.downloading),
            updateReady: ready,
            status: this.supported
                ? [this.options.getLoginStatus?.(), this.status].filter(Boolean).join(' ')
                : '应用内更新仅支持 Windows 安装版，可前往官网下载最新安装包。',
            version: this.options.version,
            releaseURL: OFFICIAL_WEBSITE_URL,
        };
    }

    async setLoginEnabled(enabled: boolean): Promise<LifecycleState> {
        if (typeof enabled !== 'boolean') throw new Error('Invalid login preference');
        if (!this.supported) throw new Error('登录启动仅支持 Windows 安装版。');
        await this.options.setLogin(enabled);
        return this.getLifecycleState();
    }

    async setAutomaticUpdates(enabled: boolean): Promise<LifecycleState> {
        if (typeof enabled !== 'boolean') throw new Error('Invalid update preference');
        if (!this.supported) throw new Error('应用内更新仅支持 Windows 安装版。');
        await this.load();
        this.prefs.enabled = enabled;
        await this.savePrefs();
        if (enabled) {
            this.status = '已开启自动检查，每 6 小时检查一次签名更新清单。';
            this.schedule(AUTO_CHECK_INTERVAL_MS);
        } else {
            this.clearTimer();
            this.status = '自动检查已关闭，仍可随时手动检查并应用内更新。';
        }
        return this.getLifecycleState();
    }

    async checkForUpdates(): Promise<LifecycleState> {
        await this.load();
        if (!this.supported) return this.getLifecycleState();
        if (this.latestManifest && !this.readyInstallerPath && !this.downloading && !this.checking) {
            await this.downloadAndVerify(this.latestManifest);
            return this.getLifecycleState();
        }
        await this.runCheck(true);
        return this.getLifecycleState();
    }

    async installUpdate(): Promise<LifecycleState> {
        if (!this.supported || !this.latestManifest || !this.readyInstallerPath || this.downloading) {
            return this.getLifecycleState();
        }
        const manifest = this.latestManifest;
        const installerPath = this.readyInstallerPath;
        const confirmed = await this.options.confirmInstall(manifest);
        if (!confirmed) return this.getLifecycleState();

        try {
            this.status = `正在二次校验 v${manifest.version} 安装包…`;
            await verifyFileDigest(installerPath, manifest.windows.size, manifest.windows.sha256);
            this.status = `正在启动静默安装并重启到 v${manifest.version}…`;
            await this.launchInstaller(installerPath, this.options.executablePath, process.pid);
            this.options.quitApp();
        } catch (error) {
            this.readyInstallerPath = null;
            this.status = `准备安装失败：${error instanceof Error ? error.message : String(error)}`;
        }
        return this.getLifecycleState();
    }

    openReleasePage(): Promise<void> {
        return this.options.openUrl(OFFICIAL_WEBSITE_URL);
    }

    private async fetchManifest(signal: AbortSignal): Promise<SignedUpdateManifest> {
        const expectedHost = new URL(this.manifestUrl).host.toLowerCase();
        const response = await this.fetchImpl(this.manifestUrl, {
            signal,
            redirect: 'error',
            credentials: 'omit',
            headers: {
                Accept: 'application/json',
                'User-Agent': `T-Cube-Updater/${this.options.version}`,
            },
        });
        if (!response.ok || response.redirected) {
            throw new Error(`更新服务暂时不可用（HTTP ${response.status}）。`);
        }
        if (response.url && new URL(response.url).host.toLowerCase() !== expectedHost) {
            throw new Error('更新清单来源域名不匹配。');
        }
        const buf = new Uint8Array(await response.arrayBuffer());
        if (buf.byteLength > MAX_MANIFEST_BYTES) {
            throw new Error('更新清单体积超出安全上限。');
        }
        return verifySignedUpdateManifest(buf, this.publicKeyB64, this.allowedBaseUrl);
    }

    private cachedInstallerPath(manifest: SignedUpdateManifest): string {
        return join(this.updatesDir, manifest.version, manifest.windows.name);
    }

    private async runCheck(userInitiated: boolean): Promise<void> {
        if (this.checking || this.downloading || this.disposed) return;
        this.checking = true;
        this.status = '正在检查新版本…';
        const controller = new AbortController();
        this.activeAbort = controller;
        const timeout = setTimeout(() => controller.abort(), 15_000);
        timeout.unref?.();

        try {
            const manifest = await this.fetchManifest(controller.signal);
            if (this.disposed || controller.signal.aborted) return;

            if (isNewerReleaseVersion(manifest.version, this.options.version)) {
                this.latestManifest = manifest;
                const cachedPath = this.cachedInstallerPath(manifest);
                try {
                    await verifyFileDigest(cachedPath, manifest.windows.size, manifest.windows.sha256);
                    this.readyInstallerPath = cachedPath;
                    this.downloadProgress = 100;
                    this.status = `新版本 v${manifest.version} 已下载并校验通过，点击「重启并安装更新」完成升级。`;
                } catch {
                    this.readyInstallerPath = null;
                    this.downloadProgress = null;
                    this.status = `发现新版本 v${manifest.version}（Ed25519 签名验证通过），点击按钮即可下载更新。`;
                }

                const shouldPrompt = userInitiated || this.prefs.lastNotifiedVersion !== manifest.version;
                if (shouldPrompt) {
                    if (!userInitiated) {
                        this.prefs.lastNotifiedVersion = manifest.version;
                        await this.savePrefs();
                    }
                    if (this.readyInstallerPath) {
                        const installNow = await this.options.confirmInstall(manifest);
                        if (installNow && !this.disposed) {
                            await this.launchInstaller(this.readyInstallerPath, this.options.executablePath, process.pid);
                            this.options.quitApp();
                        }
                    } else {
                        const downloadNow = await this.options.confirmDownload(manifest);
                        if (downloadNow && !this.disposed) {
                            this.checking = false;
                            await this.downloadAndVerify(manifest);
                        }
                    }
                }
            } else {
                this.latestManifest = null;
                this.readyInstallerPath = null;
                this.downloadProgress = null;
                this.status = `当前已是最新版本（v${this.options.version}）。`;
            }
        } catch (error) {
            if (!this.disposed) {
                this.status = `检查更新失败：${error instanceof Error ? error.message : String(error)}`;
            }
        } finally {
            clearTimeout(timeout);
            this.checking = false;
            if (this.activeAbort === controller) this.activeAbort = null;
        }
    }

    private async downloadAndVerify(manifest: SignedUpdateManifest): Promise<void> {
        if (this.downloading || this.disposed) return;
        const asset = manifest.windows;
        const destPath = this.cachedInstallerPath(manifest);
        const partPath = `${destPath}.part`;

        this.downloading = true;
        this.downloadProgress = 0;
        this.status = `正在从高速镜像下载 v${manifest.version}（0%）…`;

        const controller = new AbortController();
        this.activeAbort = controller;
        const expectedHost = new URL(asset.url).host.toLowerCase();

        try {
            await mkdir(dirname(destPath), { recursive: true });
            await rm(partPath, { force: true });

            const response = await this.fetchImpl(asset.url, {
                signal: controller.signal,
                redirect: 'error',
                credentials: 'omit',
                headers: { 'User-Agent': `T-Cube-Updater/${this.options.version}` },
            });
            if (!response.ok || response.redirected || !response.body) {
                throw new Error(`下载安装包失败（HTTP ${response.status}）。`);
            }
            if (response.url && new URL(response.url).host.toLowerCase() !== expectedHost) {
                throw new Error('安装包下载域名不匹配。');
            }

            const reader = response.body.getReader();
            const out = createWriteStream(partPath);
            let received = 0;

            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    received += value.byteLength;
                    if (received > asset.size) {
                        throw new Error('下载文件超出清单声明大小，已中止。');
                    }
                    await new Promise<void>((resolve, reject) => {
                        if (!out.write(value)) {
                            out.once('drain', resolve);
                            out.once('error', reject);
                        } else {
                            resolve();
                        }
                    });
                    const pct = Math.min(99, Math.floor((received / asset.size) * 100));
                    if (pct !== this.downloadProgress) {
                        this.downloadProgress = pct;
                        this.status = `正在下载 v${manifest.version}（${pct}%）…`;
                    }
                }
                await new Promise<void>((resolve, reject) => {
                    out.end(() => resolve());
                    out.on('error', reject);
                });
            } catch (error) {
                out.destroy();
                await rm(partPath, { force: true });
                throw error;
            }

            this.status = `正在校验 v${manifest.version} 安装包 SHA-256…`;
            await verifyFileDigest(partPath, asset.size, asset.sha256);
            await rm(destPath, { force: true });
            await rename(partPath, destPath);

            this.readyInstallerPath = destPath;
            this.downloadProgress = 100;
            this.status = `新版本 v${manifest.version} 已下载并校验通过，点击「重启并安装更新」完成升级。`;

            const installNow = await this.options.confirmInstall(manifest);
            if (installNow && !this.disposed) {
                await this.launchInstaller(destPath, this.options.executablePath, process.pid);
                this.options.quitApp();
            }
        } catch (error) {
            await rm(partPath, { force: true }).catch(() => undefined);
            this.downloadProgress = null;
            this.readyInstallerPath = null;
            if (!this.disposed) {
                this.status = `下载更新失败：${error instanceof Error ? error.message : String(error)}`;
            }
        } finally {
            this.downloading = false;
            if (this.activeAbort === controller) this.activeAbort = null;
        }
    }
}
