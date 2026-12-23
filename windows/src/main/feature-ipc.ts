import {FEATURE_CHANNELS as C} from '../shared/feature-channels';
import type {DesktopBridge} from '../shared/contracts';
import type {WindowRole} from './ipc';
interface Event {sender:{id:number;mainFrame:unknown};senderFrame:unknown}
export interface FeatureIPC {handle(channel:string,callback:(event:Event,value?:unknown)=>Promise<unknown>):void}
export const FEATURE_ROLES:Partial<Record<keyof DesktopBridge,WindowRole[]>>={
    useClipboardHistoryText:['library'],
    editClipboardHistoryEntry:['library','clipboard-quick'],copyClipboardQuickEntry:['clipboard-quick'],dismissClipboardQuick:['clipboard-quick'],
    pasteClipboardQuickEntry:['clipboard-quick'],
    togglePinClipboardEntry:['library','clipboard-quick'],saveClipboardHistoryImage:['library','clipboard-quick'],
    getClipboardHistoryImage:['library'],previewClipboardHistoryMerge:['library'],useClipboardHistoryMerge:['library'],
    showClipboardHistory:['widget','settings','expanded','library','clipboard-quick'],getClipboardHistory:['library','clipboard-quick'],setClipboardHistoryEnabled:['library','clipboard-quick'],deleteClipboardHistoryEntry:['library','clipboard-quick'],clearClipboardHistory:['library'],useClipboardHistoryEntry:['library'],
    showLibrary:['widget','settings','expanded','library','cube-ai'],getLibrary:['library'],saveSnippet:['library'],deleteSnippet:['library'],moveSnippet:['library'],useSnippetText:['library'],captureClipboard:['library'],
    exportContentLibrary:['library'],importContentLibrary:['library'],
    getMaintenanceState:['settings'],exportBackup:['settings'],previewImportBackup:['settings'],confirmImportBackup:['settings'],createBackup:['settings'],deleteBackup:['settings'],repairLauncher:['settings'],revealBackups:['settings'],
    getLifecycleState:['settings'],setLoginEnabled:['settings'],setAutomaticUpdates:['settings'],checkForUpdates:['settings'],installUpdate:['settings'],openReleasePage:['settings'],getPerformanceSettings:['settings','widget'],setPerformanceSettings:['settings'],
    getAIState:['settings','library','clipboard-quick','cube-ai'],
    saveAIProfile:['settings'],deleteAIProfile:['settings'],setActiveAIProfile:['settings'],testAIConnection:['settings'],
    setClipboardArchiveEnabled:['settings'],clearClipboardArchive:['settings'],setAutoCategorizeEnabled:['settings'],
    updateWeeklyDigestSchedule:['settings'],saveAICustomAction:['settings'],deleteAICustomAction:['settings'],
    categorizeClipboardEntries:['library','clipboard-quick'],setClipboardEntryCategory:['library','clipboard-quick'],
    runAITextAction:['library','clipboard-quick'],runDirectAITextAction:['cube-ai'],readCubeAIClipboard:['cube-ai'],
    useCubeAIText:['cube-ai'],dismissCubeAI:['cube-ai'],saveCubeAITemplate:['cube-ai'],openCubeAIDraftInLibrary:['cube-ai'],
    openAISettings:['library','clipboard-quick','cube-ai'],showLibraryWithAI:['library','clipboard-quick'],
    useClipboardQuickText:['clipboard-quick'],
    suggestSnippetGroups:['library'],applySnippetGroups:['library'],generateStructuredSnippet:['library','cube-ai'],
    previewWeeklyDigest:['library'],cancelWeeklyDigest:['library'],cancelCubeAIRequest:['cube-ai'],
    generateWeeklyDigest:['library'],deleteWeeklyDigest:['library'],exportWeeklyDigest:['library'],dismissWeeklyReminder:['library'],
    showWeeklyDigest:['widget','settings','expanded','library','clipboard-quick'],
    getClipboardSyncState:['settings','library','clipboard-quick'],
    saveClipboardSyncSettings:['settings'],clearClipboardSyncSecret:['settings'],
    generateClipboardSyncKey:['settings'],copyClipboardSyncDraftKey:['settings'],
    testClipboardSyncConnection:['settings'],pushClipboardEntryToSync:['library','clipboard-quick'],
    getVoiceModelState:['settings','voice'],downloadVoiceModel:['settings','voice'],
    cancelVoiceModelDownload:['settings','voice'],importVoiceModelDirectory:['settings'],
    deleteVoiceModel:['settings'],setVoiceControlEnabled:['settings'],setVoiceAutoSubmitEnabled:['settings'],
    getVoiceHUDState:['voice'],pushVoiceAudioChunk:['voice'],finishVoiceListening:['voice'],
    cancelVoiceListening:['voice'],reportVoiceCaptureError:['voice'],executeVoiceSuggestion:['voice'],
    openVoiceAISettings:['voice'],
    getReleaseGuide:['release-guide','settings'],showReleaseGuide:['settings'],
    completeReleaseGuide:['release-guide'],triggerReleaseGuideAction:['release-guide']
};
export function registerFeatureIPC(ipc:FeatureIPC,roles:(id:number)=>WindowRole|null,operations:Record<string,(value:unknown,role:WindowRole)=>unknown>,restoring:()=>boolean,_report?:(error:unknown)=>void,isCubeAIVisible:()=>boolean=()=>true):void{
    for(const[name,allowed]of Object.entries(FEATURE_ROLES)){
        const operation=operations[name];if(!operation)throw new Error(`Missing feature operation: ${name}`);
        const channel=C[name as keyof typeof C];
        ipc.handle(channel,async(event,value)=>{
            const role=roles(event.sender.id);
            if(!role||!allowed!.includes(role)||event.senderFrame!==event.sender.mainFrame)throw new Error('Not authorized');
            if (role === 'cube-ai' && ['readCubeAIClipboard', 'runDirectAITextAction', 'generateStructuredSnippet'].includes(name)
                && !isCubeAIVisible()) throw new Error('Not authorized');
            if(restoring())throw new Error('正在恢复备份，请稍候。');
            if(name !== 'pushVoiceAudioChunk' && value!==undefined&&JSON.stringify(value).length>8*1024*1024)throw new Error('请求过大');
            return await operation(value, role);
        });
    }
}
