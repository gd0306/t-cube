export type DistributionChannel = 'community' | 'official';
export type ExtensionPlatform = 'macos' | 'windows';
export type ExtensionFeature = 'collectibles' | 'mascots';

export const HOST_API_VERSION = 1;
export const EXTENSION_API_VERSION = 1;

export interface AppIdentity {
    readonly distribution: DistributionChannel;
    readonly platform: ExtensionPlatform;
    readonly appName: string;
    readonly appId: string;
    readonly executableName: string;
    readonly shortcutName: string;
    readonly dataDirName: string;
    readonly loginItemName: string;
    readonly officialUpdatesEnabled: boolean;
    readonly requiredFeatures: readonly ExtensionFeature[];
}

export const COMMUNITY_APP_IDENTITY: Readonly<AppIdentity> = Object.freeze({
    distribution: 'community',
    platform: 'windows',
    appName: 'T-Cube Community',
    appId: 'local.tcube.launcher.windows.community',
    executableName: 'T-Cube-Community',
    shortcutName: 'T-Cube Community',
    dataDirName: 'T-Cube-Community',
    loginItemName: 'electron.app.T-Cube-Community',
    officialUpdatesEnabled: false,
    requiredFeatures: [],
});

export const OFFICIAL_APP_IDENTITY: Readonly<AppIdentity> = Object.freeze({
    distribution: 'official',
    platform: 'windows',
    appName: 'T-Cube',
    appId: 'local.tcube.launcher.windows',
    executableName: 'T-Cube',
    shortcutName: 'T-Cube',
    dataDirName: 'T-Cube',
    loginItemName: 'electron.app.T-Cube',
    officialUpdatesEnabled: true,
    requiredFeatures: ['collectibles', 'mascots'] as readonly ExtensionFeature[],
});

declare const __TCUBE_DISTRIBUTION__: string | undefined;

export function resolveDistributionChannel(explicit?: string): DistributionChannel {
    const raw =
        explicit ??
        (typeof __TCUBE_DISTRIBUTION__ !== 'undefined' ? __TCUBE_DISTRIBUTION__ : undefined) ??
        (typeof process !== 'undefined' ? process.env.TCUBE_DISTRIBUTION : undefined) ??
        'community';
    if (raw === 'official') return 'official';
    if (raw === 'community') return 'community';
    throw new Error(`Unsupported distribution channel: ${String(raw)}`);
}

export function resolveAppIdentity(explicit?: string): Readonly<AppIdentity> {
    return resolveDistributionChannel(explicit) === 'official'
        ? OFFICIAL_APP_IDENTITY
        : COMMUNITY_APP_IDENTITY;
}

export function resolveUserDataDirectory(
    platform: string,
    appData: string,
    override?: string,
    identity: Readonly<AppIdentity> = resolveAppIdentity(),
): string {
    if (override) return override;
    const folder = platform === 'darwin' ? `${identity.dataDirName}-Windows-Preview` : identity.dataDirName;
    const sep = appData.includes('\\') && !appData.includes('/') ? '\\' : '/';
    const trimmed = appData.replace(/[\\/]+$/, '');
    return `${trimmed}${sep}${folder}`;
}

export interface ExtensionManifest {
    hostApiVersion: number;
    extensionApiVersion: number;
    distribution: DistributionChannel;
    platform: ExtensionPlatform;
    features: ExtensionFeature[];
}

export function requiredFeaturesFor(
    distribution: DistributionChannel,
    platform: ExtensionPlatform,
): ExtensionFeature[] {
    if (distribution === 'community') return [];
    return platform === 'macos' ? ['collectibles'] : ['collectibles', 'mascots'];
}

export function validateExtensionManifest(
    manifest: ExtensionManifest,
    loadedFeatures: readonly ExtensionFeature[],
): void {
    if (manifest.hostApiVersion !== HOST_API_VERSION) {
        throw new Error(
            `Incompatible hostApiVersion: expected ${HOST_API_VERSION}, got ${manifest.hostApiVersion}`,
        );
    }
    if (manifest.extensionApiVersion !== EXTENSION_API_VERSION) {
        throw new Error(
            `Incompatible extensionApiVersion: expected ${EXTENSION_API_VERSION}, got ${manifest.extensionApiVersion}`,
        );
    }

    const declared = new Set(manifest.features);
    const loaded = new Set(loadedFeatures);

    if (manifest.distribution === 'community') {
        if (declared.size > 0 || loaded.size > 0) {
            throw new Error('Community distribution must not declare or load private features');
        }
        return;
    }

    const required = requiredFeaturesFor(manifest.distribution, manifest.platform);
    for (const feature of required) {
        if (!declared.has(feature) || !loaded.has(feature)) {
            throw new Error(`Official ${manifest.platform} build is missing required feature: ${feature}`);
        }
    }
    for (const feature of declared) {
        if (!loaded.has(feature)) {
            throw new Error(`Official build is missing required feature: ${feature}`);
        }
    }
    for (const feature of loaded) {
        if (!declared.has(feature)) {
            throw new Error(`Loaded feature is not declared in manifest: ${feature}`);
        }
    }
}

export type ExtensionWindowRole =
    | 'widget'
    | 'settings'
    | 'expanded'
    | 'library'
    | 'clipboard-quick'
    | 'cube-ai'
    | 'voice'
    | 'release-guide';

export interface ExtensionIpcHandler {
    readonly channel: string;
    readonly allowedRoles: readonly ExtensionWindowRole[];
    readonly validate?: (payload: unknown) => unknown;
    handle(payload: unknown): unknown | Promise<unknown>;
}

export interface ExtensionSettingsSection {
    id: string;
    title: string;
    rendererModule?: string;
}

const VALID_EXTENSION_RENDERER_MODULE = /^[a-z0-9][a-z0-9._-]{0,47}\.js$/;

export function isSafeExtensionRendererModule(moduleName: string): boolean {
    return VALID_EXTENSION_RENDERER_MODULE.test(moduleName) && !moduleName.includes('..');
}

export interface HostExtensionModule {
    readonly id: string;
    readonly feature: ExtensionFeature;
    readonly apiVersion: number;
    readonly settingsSections: readonly ExtensionSettingsSection[];
    readonly ipcChannels: readonly string[];
    readonly ipcHandlers?: readonly ExtensionIpcHandler[];
    isRenderLayerActive(): boolean;
    onLaunch?(): void;
    onVisibilityChanged?(visible: boolean): void;
    onPowerSavingChanged?(enabled: boolean): void;
    onPause(): void;
    onDispose(): void;
}

const VALID_EXTENSION_IPC_CHANNEL = /^ext:(collectibles|mascots):[a-z0-9][a-z0-9:._-]{0,47}$/;

export function isAllowedExtensionIpcChannel(channel: string): boolean {
    return VALID_EXTENSION_IPC_CHANNEL.test(channel);
}

export function isValidExtensionChannelForFeature(feature: ExtensionFeature, channel: string): boolean {
    return VALID_EXTENSION_IPC_CHANNEL.test(channel) && channel.startsWith(`ext:${feature}:`);
}

export class ExtensionHostRegistry {
    private readonly modules: HostExtensionModule[] = [];
    private readonly registeredChannels = new Set<string>();
    private readonly registeredHandlers = new Map<string, ExtensionIpcHandler>();

    constructor(
        public readonly identity: Readonly<AppIdentity> = resolveAppIdentity(),
        public readonly platform: ExtensionPlatform = identity.platform,
    ) {}

    register(mod: HostExtensionModule): void {
        if (this.identity.distribution === 'community') {
            throw new Error(`Community distribution cannot register private module: ${mod.id}`);
        }
        if (mod.apiVersion !== EXTENSION_API_VERSION) {
            throw new Error(
                `Incompatible extensionApiVersion for ${mod.id}: expected ${EXTENSION_API_VERSION}, got ${mod.apiVersion}`,
            );
        }
        for (const section of mod.settingsSections) {
            if (section.rendererModule !== undefined && !isSafeExtensionRendererModule(section.rendererModule)) {
                throw new Error(
                    `Invalid extension rendererModule '${section.rendererModule}' for section '${section.id}'`,
                );
            }
        }
        const declaredChannels = new Set<string>();
        for (const channel of mod.ipcChannels) {
            if (!isValidExtensionChannelForFeature(mod.feature, channel)) {
                throw new Error(
                    `Invalid extension IPC channel '${channel}' for feature '${mod.feature}' (expected prefix 'ext:${mod.feature}:')`,
                );
            }
            if (declaredChannels.has(channel) || this.registeredChannels.has(channel)) {
                throw new Error(`Duplicate extension IPC channel: ${channel}`);
            }
            declaredChannels.add(channel);
        }
        const newHandlers: ExtensionIpcHandler[] = [];
        for (const handler of mod.ipcHandlers ?? []) {
            if (!declaredChannels.has(handler.channel)) {
                throw new Error(
                    `Extension IPC handler '${handler.channel}' is not declared in module '${mod.id}' ipcChannels`,
                );
            }
            if (!handler.allowedRoles.length) {
                throw new Error(`Extension IPC handler '${handler.channel}' must declare at least one allowed role`);
            }
            if (this.registeredHandlers.has(handler.channel) || newHandlers.some(h => h.channel === handler.channel)) {
                throw new Error(`Duplicate extension IPC handler: ${handler.channel}`);
            }
            newHandlers.push(handler);
        }
        for (const channel of declaredChannels) this.registeredChannels.add(channel);
        for (const handler of newHandlers) this.registeredHandlers.set(handler.channel, handler);
        this.modules.push(mod);
    }

    loadedFeatures(): ExtensionFeature[] {
        return [...new Set(this.modules.map(m => m.feature))];
    }

    settingsSections(): ExtensionSettingsSection[] {
        return this.modules.flatMap(m => [...m.settingsSections]);
    }

    whitelistedIpcChannels(): string[] {
        return this.modules.flatMap(m => [...m.ipcChannels]);
    }

    ipcHandlers(): ExtensionIpcHandler[] {
        return [...this.registeredHandlers.values()];
    }

    hasActiveRenderLayer(): boolean {
        return this.modules.some(m => m.isRenderLayerActive());
    }

    validateManifest(manifest: ExtensionManifest): void {
        if (manifest.distribution !== this.identity.distribution) {
            throw new Error(
                `Manifest distribution mismatch: host is '${this.identity.distribution}', manifest is '${manifest.distribution}'`,
            );
        }
        if (manifest.platform !== this.platform) {
            throw new Error(
                `Manifest platform mismatch: host is '${this.platform}', manifest is '${manifest.platform}'`,
            );
        }
        validateExtensionManifest(manifest, this.loadedFeatures());
    }

    broadcastLaunch(): void {
        for (const mod of this.modules) mod.onLaunch?.();
    }

    broadcastVisibilityChanged(visible: boolean): void {
        for (const mod of this.modules) mod.onVisibilityChanged?.(visible);
        if (!visible) this.pauseAll();
    }

    broadcastPowerSavingChanged(enabled: boolean): void {
        for (const mod of this.modules) mod.onPowerSavingChanged?.(enabled);
        if (enabled) this.pauseAll();
    }

    pauseAll(): void {
        for (const mod of this.modules) mod.onPause();
    }

    disposeAll(): void {
        for (const mod of this.modules) mod.onDispose();
        this.modules.length = 0;
        this.registeredChannels.clear();
        this.registeredHandlers.clear();
    }
}
