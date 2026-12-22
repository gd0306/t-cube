import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ConfigurationArchiveStore } from '../src/core/configuration-archive';
import {
    COLLECTIBLE_CATALOG,
    TOTAL_DROP_WEIGHT,
    collectibleSpec,
    collectibleSpecForRoll,
    drawCollectibleSpec,
} from '../src/core/collectible-catalog';
import {
    COLLECTIBLE_RARITIES,
    COLLECTIBLE_THEME_IDS,
    compareCollectibleRarity,
    type CollectibleRarity,
    type CollectibleThemeId,
} from '../src/shared/collectibles';
import {
    CollectibleStore,
    CollectibleStoreError,
    WindowsRegistryEntitlementLedger,
    isRegistryKeyMissingError,
    type EntitlementLedger,
    type ExecFileRunner,
    type StarterGrantAnchor,
} from '../src/main/collectible-store';

class InMemoryEntitlementLedger implements EntitlementLedger {
    anchor: StarterGrantAnchor | null;
    readError: Error | null = null;
    writeError: Error | null = null;
    readCalls = 0;
    writeCalls = 0;
    onWrite?: (anchor: StarterGrantAnchor) => Promise<void> | void;

    constructor(anchor: StarterGrantAnchor | null = null) {
        this.anchor = anchor ? { ...anchor } : null;
    }

    async readStarterGrant(): Promise<StarterGrantAnchor | null> {
        this.readCalls += 1;
        if (this.readError) throw this.readError;
        return this.anchor ? { ...this.anchor } : null;
    }

    async recordStarterGrant(anchor: StarterGrantAnchor): Promise<void> {
        this.writeCalls += 1;
        if (this.writeError) throw this.writeError;
        await this.onWrite?.(anchor);
        this.anchor = { ...anchor };
    }
}

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-collectibles-'));
    try {
        await run(dir);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

test('19-theme 5-tier rarity order, drop weights, and deterministic roll boundaries match spec', () => {
    assert.deepEqual([...COLLECTIBLE_RARITIES], ['R', 'SR', 'SSR', 'UR', 'SP']);
    assert.deepEqual([...COLLECTIBLE_THEME_IDS], [
        'quantumFrost',
        'emeraldVine',
        'sakuraMist',
        'abyssalTide',
        'amberHoney',
        'cloudMochi',
        'fusionCore',
        'floraHeart',
        'coralPearl',
        'starlightPlush',
        'frostmoonRelic',
        'arcOverdrive',
        'sylvanBloom',
        'leviathanSurge',
        'crimsonPhoenix',
        'astralPrism',
        'celestialSakura',
        'solarisCrown',
        'eventHorizon',
    ]);
    assert.ok(compareCollectibleRarity('R', 'SR') < 0);
    assert.ok(compareCollectibleRarity('SR', 'SSR') < 0);
    assert.ok(compareCollectibleRarity('SSR', 'UR') < 0);
    assert.ok(compareCollectibleRarity('UR', 'SP') < 0);
    assert.ok(compareCollectibleRarity('SP', 'R') > 0);
    assert.equal(compareCollectibleRarity('SSR', 'SSR'), 0);

    assert.equal(COLLECTIBLE_CATALOG.length, 19);
    assert.deepEqual(
        COLLECTIBLE_CATALOG.map(spec => spec.dropWeight),
        [
            5080, 5080, 5080, 5080, 5080, 5080,
            1520, 1520, 1520, 1520, 1520,
            405, 405, 405, 405,
            80, 80, 80,
            60,
        ],
    );
    assert.equal(TOTAL_DROP_WEIGHT, 40000);
    assert.equal(collectibleSpec('eventHorizon').displayName, '视界奇点');
    assert.equal(collectibleSpec('eventHorizon').hasFloatingWings, true);
    assert.equal(collectibleSpec('quantumFrost').hasInnerCore, false);

    const boundaries: Array<[number, CollectibleThemeId, CollectibleRarity]> = [
        [0, 'quantumFrost', 'R'],
        [5079, 'quantumFrost', 'R'],
        [5080, 'emeraldVine', 'R'],
        [10159, 'emeraldVine', 'R'],
        [10160, 'sakuraMist', 'R'],
        [15239, 'sakuraMist', 'R'],
        [15240, 'abyssalTide', 'R'],
        [20319, 'abyssalTide', 'R'],
        [20320, 'amberHoney', 'R'],
        [25399, 'amberHoney', 'R'],
        [25400, 'cloudMochi', 'R'],
        [30479, 'cloudMochi', 'R'],
        [30480, 'fusionCore', 'SR'],
        [31999, 'fusionCore', 'SR'],
        [32000, 'floraHeart', 'SR'],
        [33519, 'floraHeart', 'SR'],
        [33520, 'coralPearl', 'SR'],
        [35039, 'coralPearl', 'SR'],
        [35040, 'starlightPlush', 'SR'],
        [36559, 'starlightPlush', 'SR'],
        [36560, 'frostmoonRelic', 'SR'],
        [38079, 'frostmoonRelic', 'SR'],
        [38080, 'arcOverdrive', 'SSR'],
        [38484, 'arcOverdrive', 'SSR'],
        [38485, 'sylvanBloom', 'SSR'],
        [38889, 'sylvanBloom', 'SSR'],
        [38890, 'leviathanSurge', 'SSR'],
        [39294, 'leviathanSurge', 'SSR'],
        [39295, 'crimsonPhoenix', 'SSR'],
        [39699, 'crimsonPhoenix', 'SSR'],
        [39700, 'astralPrism', 'UR'],
        [39779, 'astralPrism', 'UR'],
        [39780, 'celestialSakura', 'UR'],
        [39859, 'celestialSakura', 'UR'],
        [39860, 'solarisCrown', 'UR'],
        [39939, 'solarisCrown', 'UR'],
        [39940, 'eventHorizon', 'SP'],
        [39999, 'eventHorizon', 'SP'],
    ];
    for (const [roll, expectedId, expectedRarity] of boundaries) {
        const byRoll = collectibleSpecForRoll(roll);
        const drawn = drawCollectibleSpec(max => {
            assert.equal(max, 40000);
            return roll;
        });
        assert.equal(byRoll.id, expectedId);
        assert.equal(byRoll.rarity, expectedRarity);
        assert.deepEqual(drawn, byRoll);
    }
});

test('first launch grants 1 starter ticket and writes Anchor 2 ledger before collectibles.json', async () => {
    await withTempDir(async dir => {
        const filePath = path.join(dir, 'collectibles.json');
        let fileExistedDuringLedgerWrite = false;
        const ledger = new InMemoryEntitlementLedger();
        ledger.onWrite = async () => {
            fileExistedDuringLedgerWrite = await access(filePath).then(() => true, () => false);
        };
        const fixedNow = new Date('2026-12-15T00:00:00.456Z');
        const store = new CollectibleStore(filePath, {
            ledger,
            now: () => fixedNow,
            generateId: () => 'grant-0001',
        });

        const snapshot = await store.loadOrBootstrap();
        assert.equal(fileExistedDuringLedgerWrite, false);
        assert.equal(snapshot.readOnlyError, null);
        assert.equal(snapshot.storagePath, filePath);
        assert.equal(snapshot.effectiveEquippedThemeId, null);
        assert.equal(snapshot.state.version, 1);
        assert.deepEqual(snapshot.state.starterGrant, {
            issued: true,
            grantId: 'grant-0001',
            issuedAt: '2026-12-15T00:00:00Z',
        });
        assert.equal(snapshot.state.drawTickets, 3);
        assert.equal(snapshot.state.equippedThemeId, null);
        assert.deepEqual(snapshot.state.owned, {});
        assert.deepEqual(snapshot.state.stats, { totalDraws: 0, pityCounter: 0 });
        assert.deepEqual(snapshot.state.history, []);

        assert.equal(ledger.writeCalls, 1);
        assert.deepEqual(ledger.anchor, {
            issued: true,
            grantId: 'grant-0001',
            issuedAt: '2026-12-15T00:00:00Z',
        });

        const disk = JSON.parse(await readFile(filePath, 'utf8'));
        assert.equal(disk.version, 1);
        assert.equal(disk.drawTickets, 3);
        assert.equal(disk.equippedThemeId, null);
        assert.ok(Object.hasOwn(disk, 'equippedThemeId'));
    });
});

test('reinstall with deleted collectibles.json and existing ledger reconciles to issued=true, drawTickets=0', async () => {
    await withTempDir(async dir => {
        const filePath = path.join(dir, 'collectibles.json');
        const ledger = new InMemoryEntitlementLedger({
            issued: true,
            grantId: 'original-grant-id',
            issuedAt: '2026-12-10T12:30:00Z',
        });
        const store = new CollectibleStore(filePath, { ledger });

        const snapshot = await store.loadOrBootstrap();
        assert.equal(snapshot.readOnlyError, null);
        assert.deepEqual(snapshot.state.starterGrant, {
            issued: true,
            grantId: 'original-grant-id',
            issuedAt: '2026-12-10T12:30:00Z',
        });
        assert.equal(snapshot.state.drawTickets, 0);
        assert.equal(ledger.writeCalls, 0);

        const disk = JSON.parse(await readFile(filePath, 'utf8'));
        assert.equal(disk.starterGrant.issued, true);
        assert.equal(disk.starterGrant.grantId, 'original-grant-id');
        assert.equal(disk.drawTickets, 0);
    });
});

test('upgrade with existing issued collectibles.json backfills missing ledger without adding extra tickets', async () => {
    await withTempDir(async dir => {
        const filePath = path.join(dir, 'collectibles.json');
        await writeFile(
            filePath,
            JSON.stringify(
                {
                    version: 1,
                    starterGrant: {
                        issued: true,
                        grantId: 'existing-grant-123',
                        issuedAt: '2026-12-15T00:00:00Z',
                    },
                    drawTickets: 0,
                    equippedThemeId: 'quantumFrost',
                    owned: {
                        quantumFrost: {
                            firstObtainedAt: '2026-12-15T00:05:00Z',
                            count: 1,
                        },
                    },
                    stats: { totalDraws: 1, pityCounter: 0 },
                    history: [
                        {
                            id: 'draw-1',
                            themeId: 'quantumFrost',
                            rarity: 'R',
                            source: 'starter',
                            drawnAt: '2026-12-15T00:05:00Z',
                        },
                    ],
                },
                null,
                2,
            ),
            'utf8',
        );

        const ledger = new InMemoryEntitlementLedger(null);
        const store = new CollectibleStore(filePath, { ledger });
        const snapshot = await store.loadOrBootstrap();

        assert.equal(snapshot.readOnlyError, null);
        assert.equal(snapshot.state.drawTickets, 0);
        assert.equal(snapshot.effectiveEquippedThemeId, 'quantumFrost');
        assert.deepEqual(ledger.anchor, {
            issued: true,
            grantId: 'existing-grant-123',
            issuedAt: '2026-12-15T00:00:00Z',
        });
        assert.equal(ledger.writeCalls, 1);
    });
});

test('ledger write failure fails closed without granting ticket or creating collectibles.json', async () => {
    await withTempDir(async dir => {
        const filePath = path.join(dir, 'collectibles.json');
        const ledger = new InMemoryEntitlementLedger();
        ledger.writeError = new Error('Registry access denied');
        const store = new CollectibleStore(filePath, { ledger });

        const snapshot = await store.loadOrBootstrap();
        assert.ok(snapshot.readOnlyError);
        assert.match(snapshot.readOnlyError, /Registry access denied|防重/);
        assert.equal(snapshot.state.drawTickets, 0);
        assert.equal(snapshot.state.starterGrant.issued, false);
        assert.equal(await access(filePath).then(() => true, () => false), false);

        await assert.rejects(store.draw(), error => error instanceof CollectibleStoreError);
        await assert.rejects(store.equip('quantumFrost'), error => error instanceof CollectibleStoreError);
        assert.equal(await access(filePath).then(() => true, () => false), false);
    });
});

test('corrupt JSON, unsupported version, negative counts, and unknown theme IDs stay read-only without modifying bytes', async () => {
    await withTempDir(async dir => {
        const cases: Array<{ name: string; content: string }> = [
            { name: 'corrupt.json', content: '{not valid json' },
            { name: 'future.json', content: '{"version": 99, "future": true}' },
            {
                name: 'negative-count.json',
                content: JSON.stringify({
                    version: 1,
                    starterGrant: { issued: true, grantId: 'g1', issuedAt: '2026-12-15T00:00:00Z' },
                    drawTickets: 0,
                    equippedThemeId: null,
                    owned: { quantumFrost: { firstObtainedAt: '2026-12-15T00:05:00Z', count: -1 } },
                    stats: { totalDraws: 0, pityCounter: 0 },
                    history: [],
                }),
            },
            {
                name: 'unknown-theme.json',
                content: JSON.stringify({
                    version: 1,
                    starterGrant: { issued: true, grantId: 'g1', issuedAt: '2026-12-15T00:00:00Z' },
                    drawTickets: 1,
                    equippedThemeId: null,
                    owned: { nonexistentTheme: { firstObtainedAt: '2026-12-15T00:05:00Z', count: 1 } },
                    stats: { totalDraws: 0, pityCounter: 0 },
                    history: [],
                }),
            },
        ];

        for (const item of cases) {
            const filePath = path.join(dir, item.name);
            const rawBytes = Buffer.from(item.content, 'utf8');
            await writeFile(filePath, rawBytes);
            const ledger = new InMemoryEntitlementLedger();
            const store = new CollectibleStore(filePath, { ledger });

            const snapshot = await store.loadOrBootstrap();
            assert.ok(snapshot.readOnlyError, `${item.name} must enter read-only protection`);
            assert.equal(store.isReadOnly, true);
            assert.equal(snapshot.state.drawTickets, 0);
            assert.equal(snapshot.effectiveEquippedThemeId, null);
            assert.equal(ledger.writeCalls, 0);
            assert.deepEqual(await readFile(filePath), rawBytes);

            await assert.rejects(
                store.draw(),
                error => error instanceof CollectibleStoreError && error.code === 'readOnlyProtected',
            );
            await assert.rejects(
                store.equip('quantumFrost'),
                error => error instanceof CollectibleStoreError && error.code === 'readOnlyProtected',
            );
            assert.deepEqual(await readFile(filePath), rawBytes);
        }

        // Fixing the file and calling reload() recovers cleanly.
        const recoverablePath = path.join(dir, 'corrupt.json');
        await writeFile(
            recoverablePath,
            JSON.stringify({
                version: 1,
                starterGrant: { issued: true, grantId: 'g-ok', issuedAt: '2026-12-15T00:00:00Z' },
                drawTickets: 0,
                equippedThemeId: 'fusionCore',
                owned: { fusionCore: { firstObtainedAt: '2026-12-15T00:05:00Z', count: 1 } },
                stats: { totalDraws: 1, pityCounter: 0 },
                history: [],
            }),
            'utf8',
        );
        const store = new CollectibleStore(recoverablePath, { ledger: new InMemoryEntitlementLedger() });
        await writeFile(recoverablePath, '{corrupt', 'utf8');
        assert.ok((await store.loadOrBootstrap()).readOnlyError);
        await writeFile(
            recoverablePath,
            JSON.stringify({
                version: 1,
                starterGrant: { issued: true, grantId: 'g-ok', issuedAt: '2026-12-15T00:00:00Z' },
                drawTickets: 0,
                equippedThemeId: 'fusionCore',
                owned: { fusionCore: { firstObtainedAt: '2026-12-15T00:05:00Z', count: 1 } },
                stats: { totalDraws: 1, pityCounter: 0 },
                history: [],
            }),
            'utf8',
        );
        const reloaded = await store.reload();
        assert.equal(reloaded.readOnlyError, null);
        assert.equal(store.isReadOnly, false);
        assert.equal(reloaded.effectiveEquippedThemeId, 'fusionCore');
    });
});

test('concurrent Promise.all with 3 starter tickets yields 3 successes and 1 noTicketsAvailable', async () => {
    await withTempDir(async dir => {
        const filePath = path.join(dir, 'collectibles.json');
        const ledger = new InMemoryEntitlementLedger();
        let nextId = 0;
        const store = new CollectibleStore(filePath, {
            ledger,
            roll: () => 39995,
            generateId: () => `id-${++nextId}`,
            now: () => new Date('2026-12-15T01:02:03Z'),
        });

        const bootstrapped = await store.loadOrBootstrap();
        assert.equal(bootstrapped.state.drawTickets, 3);

        const settled = await Promise.allSettled([store.draw(), store.draw(), store.draw(), store.draw()]);
        const fulfilled = settled.filter(
            (r): r is PromiseFulfilledResult<Awaited<ReturnType<CollectibleStore['draw']>>> => r.status === 'fulfilled',
        );
        const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

        assert.equal(fulfilled.length, 3);
        assert.equal(rejected.length, 1);
        assert.ok(rejected[0].reason instanceof CollectibleStoreError);
        assert.equal((rejected[0].reason as CollectibleStoreError).code, 'noTicketsAvailable');

        const lastResult = fulfilled[fulfilled.length - 1].value;
        assert.equal(lastResult.record.themeId, 'eventHorizon');
        assert.equal(lastResult.record.rarity, 'SP');
        assert.equal(lastResult.record.source, 'starter');
        assert.equal(lastResult.snapshot.state.drawTickets, 0);
        assert.equal(lastResult.snapshot.state.stats.totalDraws, 3);
        assert.equal(lastResult.snapshot.state.owned.eventHorizon?.count, 3);
        assert.equal(lastResult.snapshot.state.history.length, 3);

        const fresh = new CollectibleStore(filePath, { ledger });
        const persisted = await fresh.loadOrBootstrap();
        assert.equal(persisted.state.drawTickets, 0);
        assert.equal(persisted.state.stats.totalDraws, 3);
        assert.equal(persisted.state.history.length, 3);
    });
});

test('equip rejects unowned themes and hand-edited unowned equippedThemeId resolves effectiveEquippedThemeId to null', async () => {
    await withTempDir(async dir => {
        const filePath = path.join(dir, 'collectibles.json');
        const ledger = new InMemoryEntitlementLedger();
        const store = new CollectibleStore(filePath, {
            ledger,
            roll: () => 0, // quantumFrost
        });

        await store.loadOrBootstrap();
        await assert.rejects(
            store.equip('eventHorizon'),
            error => error instanceof CollectibleStoreError && error.code === 'themeNotOwned',
        );

        await store.draw();
        const equipped = await store.equip('quantumFrost');
        assert.equal(equipped.effectiveEquippedThemeId, 'quantumFrost');
        assert.equal(equipped.state.equippedThemeId, 'quantumFrost');

        const unequipped = await store.equip(null);
        assert.equal(unequipped.effectiveEquippedThemeId, null);
        assert.equal(unequipped.state.owned.quantumFrost?.count, 1);

        await writeFile(
            filePath,
            JSON.stringify({
                version: 1,
                starterGrant: { issued: true, grantId: 'g1', issuedAt: '2026-12-15T00:00:00Z' },
                drawTickets: 0,
                equippedThemeId: 'eventHorizon',
                owned: {
                    quantumFrost: { firstObtainedAt: '2026-12-15T00:05:00Z', count: 1 },
                },
                stats: { totalDraws: 1, pityCounter: 0 },
                history: [],
            }),
            'utf8',
        );

        const reloaded = await store.reload();
        assert.equal(reloaded.readOnlyError, null);
        assert.equal(reloaded.state.equippedThemeId, 'eventHorizon');
        assert.equal(reloaded.effectiveEquippedThemeId, null);
        assert.equal(reloaded.state.owned.quantumFrost?.count, 1);
    });
});

test('WindowsRegistryEntitlementLedger invokes reg.exe cleanly with windowsHide and skips reg.exe on non-win32 dev mode', async () => {
    const calls: Array<{ file: string; args: readonly string[]; options: { windowsHide: true } }> = [];
    const values = new Map<string, { type: string; data: string }>();

    const mockExec: ExecFileRunner = async (file, args, options) => {
        calls.push({ file, args: [...args], options });
        if (args[0] === 'query') {
            if (!values.size) {
                throw Object.assign(new Error('Command failed'), {
                    code: 1,
                    stderr: 'ERROR: The system was unable to find the specified registry key or value.\r\n',
                });
            }
            const lines = ['', 'HKEY_CURRENT_USER\\Software\\T-Cube\\Collectibles'];
            for (const [name, entry] of values.entries()) {
                const formatted = entry.type === 'REG_DWORD' ? `0x${Number(entry.data).toString(16)}` : entry.data;
                lines.push(`    ${name}    ${entry.type}    ${formatted}`);
            }
            return { stdout: lines.join('\r\n'), stderr: '' };
        }
        if (args[0] === 'add') {
            const name = args[args.indexOf('/v') + 1];
            const type = args[args.indexOf('/t') + 1];
            const data = args[args.indexOf('/d') + 1];
            values.set(name, { type, data });
            return { stdout: 'The operation completed successfully.\r\n', stderr: '' };
        }
        throw new Error(`Unexpected reg command: ${args.join(' ')}`);
    };

    const ledger = new WindowsRegistryEntitlementLedger({ exec: mockExec });
    assert.equal(await ledger.readStarterGrant(), null);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].file, 'reg.exe');
    assert.deepEqual(calls[0].args, ['query', 'HKCU\\Software\\T-Cube\\Collectibles']);
    assert.deepEqual(calls[0].options, { windowsHide: true });

    await ledger.recordStarterGrant({
        issued: true,
        grantId: 'uuid-abc-123',
        issuedAt: '2026-12-15T00:00:00Z',
    });
    assert.equal(calls.length, 4);
    assert.deepEqual(
        calls.slice(1).map(c => c.args),
        [
            ['add', 'HKCU\\Software\\T-Cube\\Collectibles', '/v', 'StarterGrantIssued', '/t', 'REG_DWORD', '/d', '1', '/f'],
            ['add', 'HKCU\\Software\\T-Cube\\Collectibles', '/v', 'StarterGrantId', '/t', 'REG_SZ', '/d', 'uuid-abc-123', '/f'],
            ['add', 'HKCU\\Software\\T-Cube\\Collectibles', '/v', 'StarterGrantIssuedAt', '/t', 'REG_SZ', '/d', '2026-12-15T00:00:00Z', '/f'],
        ],
    );
    assert.deepEqual(await ledger.readStarterGrant(), {
        issued: true,
        grantId: 'uuid-abc-123',
        issuedAt: '2026-12-15T00:00:00Z',
    });

    const deniedLedger = new WindowsRegistryEntitlementLedger({
        exec: async () => {
            throw Object.assign(new Error('Access denied'), {
                code: 1,
                stderr: 'ERROR: Access is denied.',
            });
        },
    });
    await assert.rejects(
        deniedLedger.readStarterGrant(),
        error => error instanceof CollectibleStoreError && error.code === 'ledgerUnavailable',
    );

    // Localized GBK (zh-CN Windows reg.exe) missing-key vs access-denied buffer decoding.
    // "找不到" in GB18030 is [0xd5, 0xd2, 0xb2, 0xbb, 0xb5, 0xbd]; "拒绝访问" is [0xbe, 0xdc, 0xbe, 0xf8, 0xb7, 0xc3, 0xce, 0xca].
    assert.equal(
        isRegistryKeyMissingError({ stderr: Buffer.from([0xd5, 0xd2, 0xb2, 0xbb, 0xb5, 0xbd]) }),
        true,
    );
    assert.equal(
        isRegistryKeyMissingError({ stderr: Buffer.from([0xbe, 0xdc, 0xbe, 0xf8, 0xb7, 0xc3, 0xce, 0xca]) }),
        false,
    );

    const nonWinDevLedger = new WindowsRegistryEntitlementLedger({ platform: 'darwin' });
    assert.equal(await nonWinDevLedger.readStarterGrant(), null);
    await nonWinDevLedger.recordStarterGrant({
        issued: true,
        grantId: 'dev-grant',
        issuedAt: '2026-12-15T00:00:00Z',
    });
    assert.deepEqual(await nonWinDevLedger.readStarterGrant(), {
        issued: true,
        grantId: 'dev-grant',
        issuedAt: '2026-12-15T00:00:00Z',
    });
});

test('ConfigurationArchiveStore backup and restore leave collectibles.json isolated and untouched', async () => {
    await withTempDir(async dir => {
        const configPath = path.join(dir, 'configuration.json');
        const libraryPath = path.join(dir, 'content-library.json');
        const collectiblesPath = path.join(dir, 'collectibles.json');
        const store = new CollectibleStore(collectiblesPath, {
            ledger: new InMemoryEntitlementLedger(),
            roll: () => 39720, // astralPrism (UR)
        });
        await store.loadOrBootstrap();
        await store.draw();
        await store.equip('astralPrism');
        const beforeBytes = await readFile(collectiblesPath);

        const archives = new ConfigurationArchiveStore(configPath, libraryPath);
        const archive = await archives.currentArchive();
        await archives.restore(archive);

        assert.deepEqual(await readFile(collectiblesPath), beforeBytes);
    });
});

test('ownership optional serialNumber and editionLimit round-trip and validate bounds', async () => {
    await withTempDir(async dir => {
        const filePath = path.join(dir, 'collectibles.json');
        const limitedPayload = {
            version: 1,
            starterGrant: { issued: true, grantId: 'g-1', issuedAt: '2026-12-15T00:00:00Z' },
            drawTickets: 0,
            equippedThemeId: 'eventHorizon',
            owned: {
                eventHorizon: {
                    firstObtainedAt: '2026-12-15T00:00:00Z',
                    count: 1,
                    serialNumber: 7,
                    editionLimit: 50,
                },
            },
            stats: { totalDraws: 1, pityCounter: 0 },
            history: [],
        };
        await writeFile(filePath, JSON.stringify(limitedPayload, null, 2), 'utf8');

        const store = new CollectibleStore(filePath, { ledger: new InMemoryEntitlementLedger() });
        const snap = await store.loadOrBootstrap();
        assert.equal(snap.readOnlyError, null);
        assert.equal(snap.state.owned.eventHorizon?.serialNumber, 7);
        assert.equal(snap.state.owned.eventHorizon?.editionLimit, 50);

        const invalidPayload = structuredClone(limitedPayload);
        invalidPayload.owned.eventHorizon.serialNumber = 51;
        await writeFile(filePath, JSON.stringify(invalidPayload, null, 2), 'utf8');
        const invalidSnap = await new CollectibleStore(filePath, { ledger: new InMemoryEntitlementLedger() }).loadOrBootstrap();
        assert.notEqual(invalidSnap.readOnlyError, null);
    });
});
