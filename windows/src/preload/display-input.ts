import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('displayInput', {
    list: () => ipcRenderer.invoke('display-input:list'),
    save: (identity: string, mapping: unknown) => ipcRenderer.invoke('display-input:save', { identity, mapping }),
    remove: (identity: string) => ipcRenderer.invoke('display-input:remove', { identity }),
    switch: (identity: string, target: string | number) => typeof target === 'number'
        ? ipcRenderer.invoke('display-input:switch', { identity, targetCode: target })
        : ipcRenderer.invoke('display-input:switch', { identity, target }),
    brightness: (identity: string, percent: number) => ipcRenderer.invoke('display-input:brightness', { identity, percent }),
    close: () => ipcRenderer.invoke('display-input:close'),
    onDisplaysChanged: (callback: () => void) => { ipcRenderer.on('display-input:displays-changed', () => callback()); }
});
