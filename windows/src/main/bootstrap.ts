import { app, dialog } from 'electron';
import { DesktopApplication, userDataDirectory } from './desktop';
import { ExtensionHostRegistry, resolveAppIdentity } from '../shared/extension-host';

export function startDesktopApp(
    extensionRegistry: ExtensionHostRegistry = new ExtensionHostRegistry(resolveAppIdentity()),
): void {
    const identity = extensionRegistry.identity;
    app.setName(identity.appName);
    app.setPath('userData', userDataDirectory(process.platform, app.getPath('appData'), undefined, identity));
    const locked = app.requestSingleInstanceLock();
    if (!locked) {
        app.quit();
        return;
    }
    app.on('window-all-closed', () => { /* The tray keeps the launcher running. */ });
    void app.whenReady().then(async () => {
        const desktop = new DesktopApplication(__dirname, {}, extensionRegistry);
        await desktop.start();
    }).catch(error => {
        dialog.showErrorBox(`${identity.appName} could not start`, String(error));
        app.quit();
    });
}
