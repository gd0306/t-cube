export const FEATURE_CHANNELS = {
    clipboardQuickShown:'tcube:history-quick-shown',
    useClipboardHistoryText: 'tcube:history-text-use',
    editClipboardHistoryEntry:'tcube:history-edit',copyClipboardQuickEntry:'tcube:history-quick-copy',dismissClipboardQuick:'tcube:history-quick-dismiss',
    pasteClipboardQuickEntry:'tcube:history-quick-paste',
    togglePinClipboardEntry:'tcube:history-pin',saveClipboardHistoryImage:'tcube:history-image-save',
    getClipboardHistoryImage:'tcube:history-image',previewClipboardHistoryMerge:'tcube:history-merge-preview',useClipboardHistoryMerge:'tcube:history-merge-use',
    showClipboardHistory:'tcube:history-show',getClipboardHistory:'tcube:history-get',setClipboardHistoryEnabled:'tcube:history-enable',deleteClipboardHistoryEntry:'tcube:history-delete',clearClipboardHistory:'tcube:history-clear',useClipboardHistoryEntry:'tcube:history-use',clipboardHistoryChanged:'tcube:history-changed',showClipboardHistoryMode:'tcube:history-mode',
    showLibrary:'tcube:library-show', getLibrary:'tcube:library-get', saveSnippet:'tcube:library-save',
    deleteSnippet:'tcube:library-delete',moveSnippet:'tcube:library-move',useSnippetText:'tcube:library-use',captureClipboard:'tcube:clipboard-capture',
    exportContentLibrary:'tcube:library-export',importContentLibrary:'tcube:library-import',
    libraryCapture:'tcube:library-capture',libraryChanged:'tcube:library-changed',
    getMaintenanceState:'tcube:maintenance-state',exportBackup:'tcube:backup-export',previewImportBackup:'tcube:backup-preview',confirmImportBackup:'tcube:backup-confirm',createBackup:'tcube:backup-create',deleteBackup:'tcube:backup-delete',repairLauncher:'tcube:launcher-repair',revealBackups:'tcube:backup-reveal',
    getLifecycleState:'tcube:lifecycle-state',setLoginEnabled:'tcube:login-set',setAutomaticUpdates:'tcube:updates-set',checkForUpdates:'tcube:updates-check',installUpdate:'tcube:updates-install',openReleasePage:'tcube:releases-open',
    getPerformanceSettings:'tcube:performance-get',setPerformanceSettings:'tcube:performance-set'
} as const;
