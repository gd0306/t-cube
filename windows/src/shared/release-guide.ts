export type ReleaseGuideAction = 'openAISettings';

export interface ReleaseGuidePage {
    id: string;
    icon: string;
    accentHex: string;
    title: string;
    summary: string;
    tip: string;
    actionTitle?: string;
    action?: ReleaseGuideAction;
}

export interface ReleaseGuideEntry {
    version: string;
    badge: string;
    heading: string;
    pages: ReleaseGuidePage[];
}

export interface ReleaseGuideBridge {
    getReleaseGuide(): Promise<ReleaseGuideEntry | null>;
    showReleaseGuide(): Promise<boolean>;
    completeReleaseGuide(version: string): Promise<void>;
    triggerReleaseGuideAction(payload: { version: string; action: ReleaseGuideAction }): Promise<void>;
    onReleaseGuideOpened(callback: (entry: ReleaseGuideEntry) => void): () => void;
}
