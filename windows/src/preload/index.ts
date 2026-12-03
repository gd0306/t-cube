import { FEATURE_CHANNELS as F } from '../shared/feature-channels';
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DesktopBridge } from '../shared/contracts';
import { CHANNELS } from '../main/ipc';

function subscribe<T>(channel: string, callback: (value: T) => void): () => void {
    const listener = (_event: Electron.IpcRendererEvent, value: T) => callback(value);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
}
const bridge: DesktopBridge = {
    onClipboardQuickShown:callback=>subscribe(F.clipboardQuickShown,callback),
    pasteClipboardQuickEntry:id=>ipcRenderer.invoke(F.pasteClipboardQuickEntry,id),
    useClipboardHistoryText:request=>ipcRenderer.invoke(F.useClipboardHistoryText,request),
    editClipboardHistoryEntry:request=>ipcRenderer.invoke(F.editClipboardHistoryEntry,request),copyClipboardQuickEntry:(id,action,preview)=>ipcRenderer.invoke(F.copyClipboardQuickEntry,action===undefined?id:{id,action,...(preview?{sourceText:preview.sourceText,...(preview.text===undefined?{}:{editedText:preview.text})}:{})}),dismissClipboardQuick:()=>ipcRenderer.invoke(F.dismissClipboardQuick),
    togglePinClipboardEntry:id=>ipcRenderer.invoke(F.togglePinClipboardEntry,id),saveClipboardHistoryImage:id=>ipcRenderer.invoke(F.saveClipboardHistoryImage,id),
    getClipboardHistoryImage:id=>ipcRenderer.invoke(F.getClipboardHistoryImage,id),previewClipboardHistoryMerge:request=>ipcRenderer.invoke(F.previewClipboardHistoryMerge,request),useClipboardHistoryMerge:request=>ipcRenderer.invoke(F.useClipboardHistoryMerge,request),
    showClipboardHistory:()=>ipcRenderer.invoke(F.showClipboardHistory),getClipboardHistory:()=>ipcRenderer.invoke(F.getClipboardHistory),setClipboardHistoryEnabled:enabled=>ipcRenderer.invoke(F.setClipboardHistoryEnabled,enabled),deleteClipboardHistoryEntry:id=>ipcRenderer.invoke(F.deleteClipboardHistoryEntry,id),clearClipboardHistory:()=>ipcRenderer.invoke(F.clearClipboardHistory),useClipboardHistoryEntry:request=>ipcRenderer.invoke(F.useClipboardHistoryEntry,request),
    onClipboardHistoryChanged:callback=>subscribe(F.clipboardHistoryChanged,callback),onShowClipboardHistory:callback=>subscribe(F.showClipboardHistoryMode,callback),
    showLibrary: text => ipcRenderer.invoke(F.showLibrary,text), getLibrary:()=>ipcRenderer.invoke(F.getLibrary),
    saveSnippet:snippet=>ipcRenderer.invoke(F.saveSnippet,snippet),deleteSnippet:id=>ipcRenderer.invoke(F.deleteSnippet,id),moveSnippet:request=>ipcRenderer.invoke(F.moveSnippet,request),
    useSnippetText:request=>ipcRenderer.invoke(F.useSnippetText,request),captureClipboard:()=>ipcRenderer.invoke(F.captureClipboard),
    exportContentLibrary:()=>ipcRenderer.invoke(F.exportContentLibrary),importContentLibrary:mode=>ipcRenderer.invoke(F.importContentLibrary,mode),
    onLibraryCapture:callback=>subscribe(F.libraryCapture,callback),onLibraryChanged:callback=>subscribe(F.libraryChanged,callback),
    getMaintenanceState:()=>ipcRenderer.invoke(F.getMaintenanceState),exportBackup:()=>ipcRenderer.invoke(F.exportBackup),previewImportBackup:id=>ipcRenderer.invoke(F.previewImportBackup,id),confirmImportBackup:token=>ipcRenderer.invoke(F.confirmImportBackup,token),createBackup:()=>ipcRenderer.invoke(F.createBackup),deleteBackup:id=>ipcRenderer.invoke(F.deleteBackup,id),repairLauncher:request=>ipcRenderer.invoke(F.repairLauncher,request),revealBackups:()=>ipcRenderer.invoke(F.revealBackups),
    getLifecycleState:()=>ipcRenderer.invoke(F.getLifecycleState),setLoginEnabled:enabled=>ipcRenderer.invoke(F.setLoginEnabled,enabled),setAutomaticUpdates:enabled=>ipcRenderer.invoke(F.setAutomaticUpdates,enabled),checkForUpdates:()=>ipcRenderer.invoke(F.checkForUpdates),installUpdate:()=>ipcRenderer.invoke(F.installUpdate),openReleasePage:()=>ipcRenderer.invoke(F.openReleasePage),
    getPerformanceSettings:()=>ipcRenderer.invoke(F.getPerformanceSettings),setPerformanceSettings:enabled=>ipcRenderer.invoke(F.setPerformanceSettings,enabled),
    getSnapshot: () => ipcRenderer.invoke(CHANNELS.getSnapshot),
    onState: callback => subscribe(CHANNELS.state, callback),
    onIcons: callback => subscribe(CHANNELS.icons, callback),
    onError: callback => subscribe(CHANNELS.error, callback),
    beginPointer: button => ipcRenderer.invoke(CHANNELS.beginPointer, button),
    endPointer: request => ipcRenderer.invoke(CHANNELS.endPointer, request),
    applyConfiguration: configuration => ipcRenderer.invoke(CHANNELS.applyConfiguration, configuration),
    addURLTarget: request => ipcRenderer.invoke(CHANNELS.addURLTarget, request),
    chooseTarget: request => ipcRenderer.invoke(CHANNELS.chooseTarget, request),
    listInstalledApplications: refresh => ipcRenderer.invoke(CHANNELS.listApplications, refresh),
    installedApplicationIcons: ids => ipcRenderer.invoke(CHANNELS.applicationIcons, ids),
    addInstalledApplication: request => ipcRenderer.invoke(CHANNELS.addApplication, request),
    dropTargets: request => ipcRenderer.invoke(CHANNELS.dropTargets, request),
    removeTarget: request => ipcRenderer.invoke(CHANNELS.removeTarget, request),
    moveTarget: request => ipcRenderer.invoke(CHANNELS.moveTarget, request),
    renameTarget: request => ipcRenderer.invoke(CHANNELS.renameTarget, request),
    moveTargetToFace: request => ipcRenderer.invoke(CHANNELS.moveTargetToFace, request),
    renameGroup: request => ipcRenderer.invoke(CHANNELS.renameGroup, request),
    launch: request => ipcRenderer.invoke(CHANNELS.launch, request),
    launchFace: face => ipcRenderer.invoke(CHANNELS.launchFace, face),
    place: placement => ipcRenderer.invoke(CHANNELS.place, placement),
    showSettings: () => ipcRenderer.invoke(CHANNELS.showSettings),
    quit: () => ipcRenderer.invoke(CHANNELS.quit),
    closeExpanded: () => ipcRenderer.invoke(CHANNELS.closeExpanded),
    getDroppedPaths: files => files.map(file => webUtils.getPathForFile(file)).filter(Boolean)
};
contextBridge.exposeInMainWorld('tcube', bridge);
