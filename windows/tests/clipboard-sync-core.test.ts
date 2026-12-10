import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    DEFAULT_CLIPBOARD_SYNC_RELAY_URL,
    defaultClipboardSyncSettings,
    normalizeDeviceName,
    type ClipboardSyncSettings,
} from '../src/shared/clipboard-sync';
import {
    defaultDeviceName,
    deriveSyncKeys,
    generateSyncKey,
    maskSyncKey,
    openSyncPayload,
    resolveClipboardSyncRelayURL,
    sealPlaintextBytes,
    sealSyncPayload,
    validateClipboardSyncSettings,
    validateSyncKey,
    validateSyncRelayURL,
    type ClipboardSyncWirePayload,
} from '../src/core/clipboard-sync-core';
import {
    ClipboardSyncSecretStore,
    ClipboardSyncSettingsStore,
} from '../src/core/clipboard-sync-stores';
import { ClipboardArchive } from '../src/core/ai-core';
import { ClipboardArchiveStore, type SecretCipher } from '../src/core/ai-stores';
import { ClipboardHistory } from '../src/core/clipboard-history';
import { defaultConfiguration } from '../src/core/configuration';
import { ConfigurationArchiveStore } from '../src/core/configuration-archive';

const CANONICAL_SYNC_KEY = 'tcube-7k9m2x-p4q8n3-v6w2r9-b5c8t4';
const CANONICAL_NONCE_HEX = '000102030405060708090a0b';
const CANONICAL_PLAINTEXT =
    '{"v":1,"messageId":"550e8400-e29b-41d4-a716-446655440000","deviceId":"8f2a9c10-1111-4222-8333-444455556666","deviceName":"MacBook","text":"hello cross-device","sentAt":1765296000000}';
const CANONICAL_ROOM_ID = 'fed43669a27e61120a4ef5a02f86fd54eeba29c941c4d56fb022d961eadffeb8';
const CANONICAL_AUTH_TOKEN = 'f723d92e03bad25bae65a1a0b62955bd7d327c70d0020fa1632a904c9645db42';
const CANONICAL_ENC_KEY_HEX = 'b56fd54bbbee2cb7f3be8c4ea4c51f18a319f00a23e14ff2b776825c3ae73922';
const CANONICAL_SEALED =
    'AAECAwQFBgcICQoLBgKWhF/5fYzK/Cto+SCuCdHaCHymUMvK1umZdcJNIHP09rgDVKPzRVf1gi2IidF6cSXsfR4AMRltDYlZZHfp6Jn1rP32Qw1/uSUjnXbRV/PDJsWXU4qATdRlBFmUtdx8HoKLi/28gLvuzRJZuRM5XQDxfw2dMTjF8FX7b0qfR5f4TPqvH/IFEuKdnRTsF/H7pY9Vdv+PeCHgviOnW/GtmcOnYnwSf5pWzyQNj70IbplLdG90KICaaP7zm5z8UAxf/rGXZrTi';

test('canonical cross-platform vector matches byte-for-byte and enforces payload bounds', () => {
    const derived = deriveSyncKeys(CANONICAL_SYNC_KEY);
    assert.equal(derived.roomId, CANONICAL_ROOM_ID);
    assert.equal(derived.authToken, CANONICAL_AUTH_TOKEN);
    assert.equal(derived.encKey.toString('hex'), CANONICAL_ENC_KEY_HEX);

    // Surrounding whitespace trims identically to macOS before deriving HKDF material.
    const trimmedDerived = deriveSyncKeys(`  ${CANONICAL_SYNC_KEY}\n`);
    assert.equal(trimmedDerived.roomId, derived.roomId);
    assert.equal(trimmedDerived.authToken, derived.authToken);
    assert.deepEqual(trimmedDerived.encKey, derived.encKey);

    const nonce = Buffer.from(CANONICAL_NONCE_HEX, 'hex');
    const sealedRaw = sealPlaintextBytes(Buffer.from(CANONICAL_PLAINTEXT, 'utf8'), CANONICAL_SYNC_KEY, nonce);
    assert.equal(sealedRaw, CANONICAL_SEALED);

    const expectedPayload: ClipboardSyncWirePayload = {
        v: 1,
        messageId: '550e8400-e29b-41d4-a716-446655440000',
        deviceId: '8f2a9c10-1111-4222-8333-444455556666',
        deviceName: 'MacBook',
        text: 'hello cross-device',
        sentAt: 1765296000000,
    };
    const sealedPayload = sealSyncPayload(expectedPayload, CANONICAL_SYNC_KEY, nonce);
    assert.equal(sealedPayload, CANONICAL_SEALED);

    const openedCanonical = openSyncPayload(CANONICAL_SEALED, CANONICAL_SYNC_KEY);
    assert.deepEqual(openedCanonical, expectedPayload);

    // Random nonce produces distinct ciphertexts and still decrypts cleanly.
    const randomA = sealSyncPayload(expectedPayload, CANONICAL_SYNC_KEY);
    const randomB = sealSyncPayload(expectedPayload, CANONICAL_SYNC_KEY);
    assert.notEqual(randomA, randomB);
    assert.deepEqual(openSyncPayload(randomA, CANONICAL_SYNC_KEY), expectedPayload);
    assert.deepEqual(openSyncPayload(randomB, CANONICAL_SYNC_KEY), expectedPayload);

    // Invalid nonce length and invalid payload fields reject on seal.
    assert.throws(() => sealSyncPayload(expectedPayload, CANONICAL_SYNC_KEY, Buffer.from([1, 2])));
    assert.throws(() => sealSyncPayload({ ...expectedPayload, v: 2 as unknown as 1 }, CANONICAL_SYNC_KEY));
    assert.throws(() => sealSyncPayload({ ...expectedPayload, messageId: '  ' }, CANONICAL_SYNC_KEY));
    assert.throws(() => sealSyncPayload({ ...expectedPayload, deviceId: '' }, CANONICAL_SYNC_KEY));
    assert.throws(() => sealSyncPayload({ ...expectedPayload, deviceName: '   ' }, CANONICAL_SYNC_KEY));
    assert.throws(() => sealSyncPayload({ ...expectedPayload, deviceName: 'x'.repeat(33) }, CANONICAL_SYNC_KEY));
    assert.throws(() => sealSyncPayload({ ...expectedPayload, text: '   \n ' }, CANONICAL_SYNC_KEY));
    assert.throws(() => sealSyncPayload({ ...expectedPayload, text: 'a\0b' }, CANONICAL_SYNC_KEY));
    assert.throws(() => sealSyncPayload({ ...expectedPayload, text: 'x'.repeat(65537) }, CANONICAL_SYNC_KEY));
});

test('tampered ciphertext, wrong key, wrong AAD, and malformed base64 fail decryption', () => {
    const combined = Buffer.from(CANONICAL_SEALED, 'base64');

    // Tamper ciphertext byte
    const tamperedCipher = Buffer.from(combined);
    tamperedCipher[14] ^= 0x01;
    assert.throws(() => openSyncPayload(tamperedCipher.toString('base64'), CANONICAL_SYNC_KEY));

    // Tamper authentication tag byte
    const tamperedTag = Buffer.from(combined);
    tamperedTag[tamperedTag.length - 1] ^= 0x80;
    assert.throws(() => openSyncPayload(tamperedTag.toString('base64'), CANONICAL_SYNC_KEY));

    // Malformed / non-strict Base64 and truncated payloads
    assert.throws(() => openSyncPayload('not-valid-base64!', CANONICAL_SYNC_KEY));
    assert.throws(() => openSyncPayload(`${CANONICAL_SEALED}!`, CANONICAL_SYNC_KEY));
    assert.throws(() => openSyncPayload(combined.subarray(0, 20).toString('base64'), CANONICAL_SYNC_KEY));

    // Wrong sync key
    assert.throws(() => openSyncPayload(CANONICAL_SEALED, 'tcube-aaaaaa-bbbbbb-cccccc-dddddd'));

    // Wrong AAD using the same encKey must fail openSyncPayload
    const derived = deriveSyncKeys(CANONICAL_SYNC_KEY);
    const nonce = Buffer.from(CANONICAL_NONCE_HEX, 'hex');
    const wrongAAD = Buffer.from(`t-cube-clip-v1:${'0'.repeat(64)}`, 'utf8');
    const cipher = createCipheriv('aes-256-gcm', derived.encKey, nonce);
    cipher.setAAD(wrongAAD);
    const wrongCipher = Buffer.concat([cipher.update(CANONICAL_PLAINTEXT, 'utf8'), cipher.final()]);
    const wrongAADBase64 = Buffer.concat([nonce, wrongCipher, cipher.getAuthTag()]).toString('base64');
    assert.throws(() => openSyncPayload(wrongAADBase64, CANONICAL_SYNC_KEY));

    const validAAD = Buffer.from(`t-cube-clip-v1:${derived.roomId}`, 'utf8');

    // Valid AES-GCM envelope with grapheme-clustered deviceName (>32 code points) still opens cleanly for cross-platform interop.
    const emojiDeviceName = '👨‍👩‍👧‍👦'.repeat(6);
    const emojiPayload: ClipboardSyncWirePayload = {
        v: 1,
        messageId: '550e8400-e29b-41d4-a716-446655440000',
        deviceId: '8f2a9c10-1111-4222-8333-444455556666',
        deviceName: emojiDeviceName,
        text: 'hello',
        sentAt: 1765296000000,
    };
    const emojiCipher = createCipheriv('aes-256-gcm', derived.encKey, nonce);
    emojiCipher.setAAD(validAAD);
    const emojiBytes = Buffer.concat([emojiCipher.update(JSON.stringify(emojiPayload), 'utf8'), emojiCipher.final()]);
    const emojiBase64 = Buffer.concat([nonce, emojiBytes, emojiCipher.getAuthTag()]).toString('base64');
    assert.deepEqual(openSyncPayload(emojiBase64, CANONICAL_SYNC_KEY), emojiPayload);

    // Valid AES-GCM envelope carrying unsupported inner payload version must fail validation.
    const badInnerCipher = createCipheriv('aes-256-gcm', derived.encKey, nonce);
    badInnerCipher.setAAD(validAAD);
    const badInnerText = JSON.stringify({
        v: 2,
        messageId: '550e8400-e29b-41d4-a716-446655440000',
        deviceId: '8f2a9c10-1111-4222-8333-444455556666',
        deviceName: 'MacBook',
        text: 'hello',
        sentAt: 1765296000000,
    });
    const badInnerBytes = Buffer.concat([badInnerCipher.update(badInnerText, 'utf8'), badInnerCipher.final()]);
    const badInnerBase64 = Buffer.concat([nonce, badInnerBytes, badInnerCipher.getAuthTag()]).toString('base64');
    assert.throws(() => openSyncPayload(badInnerBase64, CANONICAL_SYNC_KEY));
});

test('sync key generator and validation enforce format and length rules', () => {
    const pattern = /^tcube-[a-z0-9]{6}(-[a-z0-9]{6}){3}$/;
    const generated = new Set<string>();
    for (let i = 0; i < 20; i++) {
        const key = generateSyncKey();
        assert.match(key, pattern);
        assert.equal(validateSyncKey(key), key);
        generated.add(key);
    }
    assert.equal(generated.size, 20);

    const minKey = 'a'.repeat(16);
    const maxKey = 'z'.repeat(128);
    const utf8MinKey = '密'.repeat(16);
    assert.equal(validateSyncKey(`  ${minKey}  `), minKey);
    assert.equal(validateSyncKey(maxKey), maxKey);
    assert.equal(validateSyncKey(utf8MinKey), utf8MinKey);

    for (const invalid of [
        '',
        '   \n\t ',
        'short-key',
        'a'.repeat(15),
        'a'.repeat(129),
        '密'.repeat(43),
        '12345678\n90123456',
        '12345678\x0090123456',
    ]) {
        assert.throws(() => validateSyncKey(invalid));
    }
});

test('relay URL validation allows official, custom https, and loopback http while rejecting unsafe URLs', () => {
    assert.equal(DEFAULT_CLIPBOARD_SYNC_RELAY_URL, 'https://tcube.gd306.cn/api/clipboard-sync');
    assert.equal(validateSyncRelayURL(DEFAULT_CLIPBOARD_SYNC_RELAY_URL), DEFAULT_CLIPBOARD_SYNC_RELAY_URL);
    assert.equal(validateSyncRelayURL('  https://sync.example.com/relay/// '), 'https://sync.example.com/relay');
    assert.equal(validateSyncRelayURL('http://127.0.0.1:8789'), 'http://127.0.0.1:8789');
    assert.equal(validateSyncRelayURL('http://localhost:8789/sync'), 'http://localhost:8789/sync');
    assert.equal(validateSyncRelayURL('http://[::1]:8789'), 'http://[::1]:8789');

    for (const invalid of [
        '',
        '   ',
        'http://example.com/api/clipboard-sync',
        'http://192.168.1.10:8789',
        'ftp://tcube.gd306.cn/api',
        'https://user:pass@tcube.gd306.cn/api/clipboard-sync',
        'http://user@127.0.0.1:8789',
        'https://:@tcube.gd306.cn/api/clipboard-sync',
        'https://tcube.gd306.cn/api/clipboard-sync?token=1',
        'https://tcube.gd306.cn/api/clipboard-sync#section',
        'https://tcube.gd306.cn/api/clipboard-sync?',
        'https://tcube.gd306.cn/api/clipboard-sync\x00',
        'http://0.0.0.0:8789',
        'not a url',
    ]) {
        assert.throws(() => validateSyncRelayURL(invalid), `Expected URL rejection: ${invalid}`);
    }
});

test('settings and DPAPI secret stores persist safely, preserve corrupt files, and stay excluded from ConfigurationArchiveStore', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tcube-sync-stores-'));
    try {
        const settingsPath = join(dir, 'clipboard-sync-settings.json');
        const secretPath = join(dir, 'clipboard-sync-secret.json');
        const settingsStore = new ClipboardSyncSettingsStore(settingsPath);

        const cipher: SecretCipher = {
            encrypt: raw => Buffer.from(`dpapi:${raw}`, 'utf8').toString('base64'),
            decrypt: encoded => {
                const decoded = Buffer.from(encoded, 'base64').toString('utf8');
                if (!decoded.startsWith('dpapi:')) throw new Error('bad dpapi payload');
                return decoded.slice(6);
            },
        };
        const secretStore = new ClipboardSyncSecretStore(secretPath, cipher);
        assert.equal(secretStore.isEncrypted, true);

        const defaults = await settingsStore.load();
        assert.equal(defaults.version, 1);
        assert.equal(defaults.enabled, false);
        assert.ok(defaults.deviceId.length > 0);
        assert.ok(defaults.deviceName.length >= 1 && defaults.deviceName.length <= 32);
        assert.equal(defaults.autoApplyToClipboard, true);
        assert.equal(defaults.skipSensitiveText, true);
        assert.equal(defaults.customServerURL, '');
        assert.equal(resolveClipboardSyncRelayURL(defaults), DEFAULT_CLIPBOARD_SYNC_RELAY_URL);

        assert.equal(normalizeDeviceName('Office-PC.local'), 'Office-PC');
        assert.equal(normalizeDeviceName('   '), 'Windows');
        assert.equal(normalizeDeviceName('x'.repeat(40)).length, 32);
        assert.ok(defaultDeviceName().length >= 1 && defaultDeviceName().length <= 32);
        assert.equal(defaultClipboardSyncSettings().enabled, false);

        const updated: ClipboardSyncSettings = {
            version: 1,
            enabled: true,
            deviceId: '8f2a9c10-1111-4222-8333-444455556666',
            deviceName: 'Office-Workstation',
            autoApplyToClipboard: false,
            skipSensitiveText: true,
            customServerURL: 'http://127.0.0.1:8789',
        };
        await settingsStore.save(updated);
        assert.deepEqual(await settingsStore.load(), updated);
        assert.equal(resolveClipboardSyncRelayURL(updated), 'http://127.0.0.1:8789');

        assert.throws(() => validateClipboardSyncSettings({ ...updated, version: 2 }));
        assert.throws(() => validateClipboardSyncSettings({ ...updated, deviceName: '   ' }));
        assert.throws(() => validateClipboardSyncSettings({ ...updated, customServerURL: 'http://example.com' }));

        // Secret store encrypts with DPAPI cipher and never writes plaintext key when cipher is available.
        assert.equal(await secretStore.getSyncKey(), undefined);
        assert.equal(await secretStore.hasSyncKey(), false);
        assert.equal(await secretStore.getMaskedSyncKey(), undefined);

        await secretStore.setSyncKey(CANONICAL_SYNC_KEY);
        await secretStore.validateReadable();
        const rawEncryptedSecret = await readFile(secretPath, 'utf8');
        assert.ok(!rawEncryptedSecret.includes(CANONICAL_SYNC_KEY));
        assert.equal(await secretStore.getSyncKey(), CANONICAL_SYNC_KEY);
        assert.equal(await secretStore.hasSyncKey(), true);
        assert.equal(await secretStore.getMaskedSyncKey(), '••••c8t4');
        assert.equal(maskSyncKey('abcd'), '••••');

        if (process.platform !== 'win32') {
            const info = await stat(secretPath);
            assert.equal(info.mode & 0o777, 0o600);
        }

        // Encrypted file opened without DPAPI cipher rejects rather than returning raw ciphertext or downgrading to plaintext.
        const fallbackReader = new ClipboardSyncSecretStore(secretPath, null);
        assert.equal(fallbackReader.isEncrypted, false);
        await assert.rejects(fallbackReader.getSyncKey());
        await assert.rejects(fallbackReader.setSyncKey(CANONICAL_SYNC_KEY));
        assert.equal(await readFile(secretPath, 'utf8'), rawEncryptedSecret);

        await assert.rejects(secretStore.setSyncKey('short'));
        await assert.rejects(secretStore.setSyncKey('   '));

        // Fallback when cipher === null stores with restricted 0600 permissions.
        const plainSecretPath = join(dir, 'plain-sync-secret.json');
        const plainStore = new ClipboardSyncSecretStore(plainSecretPath, null);
        await plainStore.setSyncKey(CANONICAL_SYNC_KEY);
        assert.equal(await plainStore.getSyncKey(), CANONICAL_SYNC_KEY);
        if (process.platform !== 'win32') {
            const info = await stat(plainSecretPath);
            assert.equal(info.mode & 0o777, 0o600);
        }

        // ConfigurationArchiveStore must never include sync settings or sync secret.
        const configPath = join(dir, 'configuration.json');
        const libraryPath = join(dir, 'content-library.json');
        await writeFile(configPath, JSON.stringify(defaultConfiguration()));
        await writeFile(libraryPath, JSON.stringify({ version: 1, items: [] }));
        const archiveStore = new ConfigurationArchiveStore(configPath, libraryPath);
        const archiveJSON = JSON.stringify(await archiveStore.currentArchive());
        assert.ok(!archiveJSON.includes(CANONICAL_SYNC_KEY));
        assert.ok(!archiveJSON.includes('Office-Workstation'));
        assert.ok(!archiveJSON.includes('clipboard-sync'));

        await secretStore.clearSyncKey();
        assert.equal(await secretStore.getSyncKey(), undefined);
        assert.equal(await secretStore.hasSyncKey(), false);

        // Corrupt settings file must be preserved and block writes.
        await writeFile(settingsPath, '{broken-settings');
        await assert.rejects(settingsStore.load());
        await assert.rejects(settingsStore.save(defaultClipboardSyncSettings()));
        assert.equal(await readFile(settingsPath, 'utf8'), '{broken-settings');

        // Future settings version must be preserved and block writes.
        const futureSettings = JSON.stringify({
            version: 99,
            enabled: false,
            deviceId: 'id',
            deviceName: 'Win',
            autoApplyToClipboard: true,
            skipSensitiveText: true,
            customServerURL: '',
        });
        await writeFile(settingsPath, futureSettings);
        await assert.rejects(settingsStore.load());
        await assert.rejects(settingsStore.save(defaultClipboardSyncSettings()));
        assert.equal(await readFile(settingsPath, 'utf8'), futureSettings);

        // Corrupt secret file must be preserved and block all mutations.
        await writeFile(secretPath, '{broken-secret');
        await assert.rejects(secretStore.getSyncKey());
        await assert.rejects(secretStore.validateReadable());
        await assert.rejects(secretStore.setSyncKey(CANONICAL_SYNC_KEY));
        await assert.rejects(secretStore.clearSyncKey());
        assert.equal(await readFile(secretPath, 'utf8'), '{broken-secret');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('clipboard history and archive preserve sourceDeviceName and remain compatible with legacy JSON', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tcube-sync-history-'));
    try {
        const now = 1_800_000_000_000;
        const history = new ClipboardHistory();
        assert.equal(history.record('local note', now), true);
        assert.equal(history.snapshot()[0].sourceDeviceName, undefined);

        assert.equal(history.record('SELECT * FROM orders;', now + 1, 'Office-PC'), true);
        const remote = history.snapshot()[0];
        assert.equal(remote.sourceDeviceName, 'Office-PC');
        assert.equal(remote.copiedAt, now + 1);

        // Blank sourceDeviceName normalizes to undefined.
        assert.equal(history.record('blank device', now + 2, '   '), true);
        assert.equal(history.snapshot()[0].sourceDeviceName, undefined);

        // Pinning, categorizing, and editing preserve sourceDeviceName.
        assert.equal(history.togglePin(remote.id), true);
        assert.equal(history.snapshot().find(e => e.id === remote.id)?.sourceDeviceName, 'Office-PC');
        assert.equal(history.setCategory(remote.id, '开发与代码', 'manual'), true);
        assert.equal(history.snapshot().find(e => e.id === remote.id)?.sourceDeviceName, 'Office-PC');
        history.edit(remote.id, 'SELECT * FROM orders LIMIT 10;');
        assert.equal(history.snapshot().find(e => e.id === remote.id)?.sourceDeviceName, 'Office-PC');

        // Duplicate promotion updates sourceDeviceName to the latest copy source.
        assert.equal(history.record('local note', now + 5, 'MacBook-Pro'), true);
        assert.equal(history.snapshot().find(e => e.text === 'local note')?.sourceDeviceName, 'MacBook-Pro');
        assert.equal(history.record('local note', now + 6), true);
        assert.equal(history.snapshot().find(e => e.text === 'local note')?.sourceDeviceName, undefined);

        // ClipboardArchive & ClipboardArchiveStore round-trip sourceDeviceName and restore into ClipboardHistory.
        const archive = new ClipboardArchive();
        const archivedId = '22222222-2222-4222-8222-222222222222';
        assert.equal(
            archive.record({ id: archivedId, text: 'from mac', capturedAt: now, sourceDeviceName: 'MacBook-Air' }),
            true,
        );
        assert.equal(archive.snapshot()[0].sourceDeviceName, 'MacBook-Air');

        // Pinning, categorizing, and editing in ClipboardArchive also preserve sourceDeviceName.
        assert.equal(archive.setPinned(archivedId, true), true);
        assert.equal(archive.snapshot()[0].sourceDeviceName, 'MacBook-Air');
        assert.equal(archive.setCategory(archivedId, '开发与代码', 'manual', now + 500), true);
        assert.equal(archive.snapshot()[0].sourceDeviceName, 'MacBook-Air');
        assert.equal(archive.updateText(archivedId, 'from mac edited'), true);
        assert.equal(archive.snapshot()[0].sourceDeviceName, 'MacBook-Air');

        const archivePath = join(dir, 'clipboard-archive.json');
        const archiveStore = new ClipboardArchiveStore(archivePath);
        await archiveStore.save(archive.snapshot());
        const loaded = await archiveStore.load(now + 60_000);
        assert.equal(loaded[0].sourceDeviceName, 'MacBook-Air');
        assert.equal(loaded[0].isPinned, true);
        assert.equal(loaded[0].text, 'from mac edited');

        const restored = new ClipboardHistory();
        restored.restoreArchived(loaded);
        assert.equal(restored.snapshot()[0].sourceDeviceName, 'MacBook-Air');

        // Legacy archive JSON without sourceDeviceName loads cleanly.
        await writeFile(
            archivePath,
            JSON.stringify({
                version: 1,
                entries: [
                    {
                        id: '11111111-1111-4111-8111-111111111111',
                        text: 'legacy item',
                        capturedAt: now,
                        isPinned: false,
                    },
                ],
            }),
        );
        const decodedLegacy = await archiveStore.load();
        assert.equal(decodedLegacy.length, 1);
        assert.equal(decodedLegacy[0].text, 'legacy item');
        assert.equal(decodedLegacy[0].sourceDeviceName, undefined);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
