import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ConfigurationStore } from '../src/core/store';
import { LauncherHost } from '../src/main/application';
import {
    CollectibleStore,
    type EntitlementLedger,
    type ExecFileRunner,
    type StarterGrantAnchor,
} from '../src/main/collectible-store';
import { HttpDeviceGrantClient } from '../src/main/device-grant-client';
import {
    deriveDeviceId,
    resolveWindowsDeviceId,
    WINDOWS_FALLBACK_DEVICE_KEY,
    WINDOWS_MACHINE_GUID_KEY,
} from '../src/main/device-identity';
import { normalizeAndValidateDeviceId } from '../src/shared/device-identity';

class MemoryLedger implements EntitlementLedger {
    anchor: StarterGrantAnchor | null = null;
    async readStarterGrant(): Promise<StarterGrantAnchor | null> {
        return this.anchor ? { ...this.anchor } : null;
    }
    async recordStarterGrant(anchor: StarterGrantAnchor): Promise<void> {
        this.anchor = { ...anchor };
    }
}

test('cross-platform device ID vectors match Python and Swift bit-for-bit', () => {
    const macId = deriveDeviceId('M', '8F1A2B3C-4D5E-6F70-8192-A3B4C5D6E7F8');
    const winId = deriveDeviceId('W', '8f1a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8');

    assert.equal(macId, 'TC-M-AQD5-N770-KYT3-N');
    assert.equal(winId, 'TC-W-6P4A-HZF9-DHX7-E');
    assert.equal(deriveDeviceId('W', '  8F1A2B3C-4D5E-6F70-8192-A3B4C5D6E7F8 \r\n'), winId);
    assert.equal(deriveDeviceId('W', '   '), null);

    assert.deepEqual(normalizeAndValidateDeviceId(' tc-w-6p4a-hzf9-dhx7-e '), {
        deviceId: 'TC-W-6P4A-HZF9-DHX7-E',
        platform: 'W',
    });
    assert.equal(normalizeAndValidateDeviceId('TC-W-6P4A-HZF9-DHX7-0'), null);
    assert.equal(normalizeAndValidateDeviceId('TC-X-6P4A-HZF9-DHX7-E'), null);
    assert.equal(normalizeAndValidateDeviceId('TC-W-6P4A-HZF9-IHX7-E'), null);
});

test('resolveWindowsDeviceId reads MachineGuid and falls back to persisted HKCU anchor when unavailable', async () => {
    const machineGuidExec: ExecFileRunner = async (_file, args) => {
        if (args[0] === 'query' && args[1] === WINDOWS_MACHINE_GUID_KEY) {
            return {
                stdout: `\r\n${WINDOWS_MACHINE_GUID_KEY}\r\n    MachineGuid    REG_SZ    8f1a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8\r\n`,
                stderr: '',
            };
        }
        throw new Error('Unexpected reg call');
    };
    const fromMachineGuid = await resolveWindowsDeviceId({ exec: machineGuidExec, platform: 'win32' });
    assert.equal(fromMachineGuid, 'TC-W-6P4A-HZF9-DHX7-E');

    const hkcuStore = new Map<string, string>();
    const fallbackExec: ExecFileRunner = async (_file, args) => {
        if (args[0] === 'query' && args[1] === WINDOWS_MACHINE_GUID_KEY) {
            throw new Error('ERROR: Access is denied.');
        }
        if (args[0] === 'query' && args[1] === WINDOWS_FALLBACK_DEVICE_KEY) {
            const val = hkcuStore.get('FallbackHardwareId');
            if (!val) throw new Error('ERROR: The system was unable to find the specified registry key or value.');
            return {
                stdout: `\r\n${WINDOWS_FALLBACK_DEVICE_KEY}\r\n    FallbackHardwareId    REG_SZ    ${val}\r\n`,
                stderr: '',
            };
        }
        if (args[0] === 'add' && args[1] === WINDOWS_FALLBACK_DEVICE_KEY) {
            const dataIdx = args.indexOf('/d');
            hkcuStore.set('FallbackHardwareId', args[dataIdx + 1]);
            return { stdout: 'The operation completed successfully.', stderr: '' };
        }
        throw new Error(`Unexpected reg call: ${args.join(' ')}`);
    };

    const first = await resolveWindowsDeviceId({
        exec: fallbackExec,
        platform: 'win32',
        generateUuid: () => '11111111-2222-3333-4444-555555555555',
    });
    const second = await resolveWindowsDeviceId({
        exec: fallbackExec,
        platform: 'win32',
        generateUuid: () => '99999999-8888-7777-6666-555555555555',
    });
    assert.equal(first, second);
    assert.equal(normalizeAndValidateDeviceId(first)?.platform, 'W');
});

test('legacy collectibles.json without appliedGrantIds decodes cleanly and applies remote grants idempotently', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tcube-win-grants-'));
    try {
        const filePath = path.join(dir, 'collectibles.json');
        await writeFile(
            filePath,
            JSON.stringify({
                version: 1,
                starterGrant: {
                    issued: true,
                    grantId: 'starter-1',
                    issuedAt: '2026-01-01T00:00:00Z',
                },
                drawTickets: 0,
                equippedThemeId: null,
                owned: {},
                stats: { totalDraws: 1, pityCounter: 0 },
                history: [],
            }),
            'utf8',
        );

        const store = new CollectibleStore(filePath, { ledger: new MemoryLedger() });
        const loaded = await store.loadOrBootstrap();
        assert.equal(loaded.readOnlyError, null);
        assert.deepEqual(loaded.state.appliedGrantIds, []);

        const first = await store.applyRemoteGrants([
            { grantId: 'grt_01', type: 'draw_tickets', amount: 3, reason: 'VIP' },
            { grantId: 'grt_01', type: 'draw_tickets', amount: 3, reason: 'dup' },
            { grantId: 'grt_02', type: 'future_type', amount: 1 },
        ]);
        assert.equal(first.addedTickets, 3);
        assert.deepEqual(first.newlyAppliedGrantIds, ['grt_01']);
        assert.equal(first.snapshot.state.drawTickets, 3);
        assert.deepEqual(first.snapshot.state.appliedGrantIds, ['grt_01']);

        const second = await store.applyRemoteGrants([
            { grantId: 'grt_01', type: 'draw_tickets', amount: 3 },
        ]);
        assert.equal(second.addedTickets, 0);
        assert.deepEqual(second.newlyAppliedGrantIds, []);
        assert.equal(second.snapshot.state.drawTickets, 3);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('LauncherHost.syncCollectibleGrants claims, persists, acks, and self-heals lost ack over loopback HTTP', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tcube-win-sync-'));
    const pending = [
        { grantId: 'grt_win_1', type: 'draw_tickets', amount: 2, reason: 'Beta', createdAt: '2026-12-15T10:00:00Z' },
    ];
    let failAck = true;
    let lastClaimApplied: string[] = [];
    const ackedBatches: string[][] = [];

    const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
            if (req.method === 'POST' && req.url === '/v1/client/claim') {
                lastClaimApplied = Array.isArray(body.appliedGrantIds) ? body.appliedGrantIds : [];
                const appliedSet = new Set(lastClaimApplied);
                const grants = pending.filter(g => !appliedSet.has(g.grantId));
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, deviceId: body.deviceId, grants }));
                return;
            }
            if (req.method === 'POST' && req.url === '/v1/client/ack') {
                if (failAck) {
                    res.writeHead(503, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: false, error: 'temp_unavailable' }));
                    return;
                }
                const ids: string[] = Array.isArray(body.grantIds) ? body.grantIds : [];
                ackedBatches.push(ids);
                const set = new Set(ids);
                for (let i = pending.length - 1; i >= 0; i--) {
                    if (set.has(pending[i].grantId)) pending.splice(i, 1);
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, acked: ids.length }));
                return;
            }
            res.writeHead(404);
            res.end();
        });
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
        const configStore = new ConfigurationStore(path.join(dir, 'configuration.json'));
        await configStore.load();
        const collectibleStore = new CollectibleStore(path.join(dir, 'collectibles.json'), {
            ledger: new MemoryLedger(),
        });
        const snapshotsChanged: number[] = [];
        const host = new LauncherHost(configStore, {
            platform: 'win32',
            cursor: () => ({ x: 0, y: 0 }),
            input: () => ({ available: false, controlHeld: false, primaryDown: false, secondaryDown: false }),
            screens: () => [{ x: 0, y: 0, width: 1920, height: 1080 }],
            setFrame: () => {},
            setVisible: () => {},
            openPath: async () => '',
            openExternal: async () => {},
            showSettings: () => {},
            showExpanded: () => {},
            closeExpanded: () => {},
            stateChanged: () => {},
            iconsChanged: () => {},
            error: () => {},
            validateTarget: async p => ({ id: '1', path: p, name: 'x', kind: 'file' }),
            chooseTarget: async () => [],
            quit: () => {},
            refreshIcons: async () => ({}),
            collectibles: collectibleStore,
            collectiblesChanged: snap => { snapshotsChanged.push(snap.state.drawTickets); },
            deviceIdProvider: async () => 'TC-W-6P4A-HZF9-DHX7-E',
            deviceGrantClient: new HttpDeviceGrantClient(baseUrl),
            appVersion: '1.1.7',
        });

        const initial = await host.getCollectibles();
        assert.equal(initial.deviceId, 'TC-W-6P4A-HZF9-DHX7-E');
        assert.equal(initial.state.drawTickets, 3);

        // First sync: +2 credited locally even though ack returns 503, and unseen grant red dot turns on.
        const r1 = await host.syncCollectibleGrants();
        assert.equal(r1.addedTickets, 2);
        assert.equal(r1.snapshot.state.drawTickets, 5);
        assert.equal(r1.snapshot.state.hasUnseenGrantBadge, true);
        assert.equal(r1.snapshot.deviceId, 'TC-W-6P4A-HZF9-DHX7-E');

        // Clicking「星穹祈愿」clears the red dot durably.
        const cleared = await host.markCollectibleGrantBadgeSeen();
        assert.equal(cleared.state.hasUnseenGrantBadge, false);

        // Second sync: sends appliedGrantIds, no double credit and red dot stays off!
        failAck = false;
        const r2 = await host.syncCollectibleGrants();
        assert.equal(r2.addedTickets, 0);
        assert.deepEqual(lastClaimApplied, ['grt_win_1']);
        assert.equal(r2.snapshot.state.drawTickets, 5);
        assert.equal(r2.snapshot.state.hasUnseenGrantBadge, false);

        // Third sync with new grant: credits +4, acks cleanly, and re-enables red dot.
        pending.push({
            grantId: 'grt_win_2',
            type: 'draw_tickets',
            amount: 4,
            reason: 'Event',
            createdAt: '2026-12-15T10:05:00Z',
        });
        const r3 = await host.syncCollectibleGrants();
        assert.equal(r3.addedTickets, 4);
        assert.equal(r3.snapshot.state.drawTickets, 9);
        assert.equal(r3.snapshot.state.hasUnseenGrantBadge, true);
        assert.deepEqual(ackedBatches[ackedBatches.length - 1], ['grt_win_2']);
        assert.ok(snapshotsChanged.includes(9));

        // Draw and equip a theme, then apply remote reset_collection(clearTickets: true) + draw_tickets(20).
        const drawn = await host.drawCollectible();
        await host.equipCollectible(drawn.record.themeId);
        pending.push(
            {
                grantId: 'grt_win_reset',
                type: 'reset_collection',
                amount: 0,
                clearTickets: true,
                reason: 'Reset test',
                createdAt: '2026-12-16T08:00:00Z',
            } as typeof pending[number],
            {
                grantId: 'grt_win_topup',
                type: 'draw_tickets',
                amount: 20,
                reason: 'Topup after reset',
                createdAt: '2026-12-16T08:00:00Z',
            },
        );
        const r4 = await host.syncCollectibleGrants();
        assert.equal(r4.didResetCollection, true);
        assert.equal(r4.addedTickets, 20);
        assert.deepEqual(r4.snapshot.state.owned, {});
        assert.equal(r4.snapshot.state.history.length, 0);
        assert.equal(r4.snapshot.state.equippedThemeId, null);
        assert.equal(r4.snapshot.effectiveEquippedThemeId, null);
        assert.equal(r4.snapshot.state.drawTickets, 20);
        assert.equal(r4.snapshot.state.hasUnseenGrantBadge, true);
        assert.deepEqual(ackedBatches[ackedBatches.length - 1], ['grt_win_reset', 'grt_win_topup']);
        assert.ok(snapshotsChanged.includes(20));
    } finally {
        server.close();
        await rm(dir, { recursive: true, force: true });
    }
});

test('first draw after a reset preserves 300 granted tickets exactly once across restarts', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tcube-first-draw-'));
    try {
        const store = new CollectibleStore(path.join(dir, 'collectibles.json'), { ledger: new MemoryLedger() });
        await store.loadOrBootstrap();
        await store.draw();
        const grants = [
            { grantId: 'reset', type: 'reset_collection', clearTickets: true, amount: 0 },
            ...[1, 2, 3].map(n => ({ grantId: 'grant-' + n, type: 'draw_tickets', amount: 100 })),
        ];
        await store.applyRemoteGrants(grants);
        assert.equal((await store.reload()).state.drawTickets, 300);
        assert.equal((await store.draw()).snapshot.state.drawTickets, 300);
        await store.reload();
        await store.applyRemoteGrants(grants);
        assert.equal((await store.draw()).snapshot.state.drawTickets, 299);
        assert.equal((await store.reload()).state.stats.totalDraws, 2);
        await store.applyRemoteGrants([
            { grantId: 'reset-ten', type: 'reset_collection', clearTickets: true },
            { grantId: 'nine', type: 'draw_tickets', amount: 9 },
        ]);
        await store.reload();
        const ten = await store.drawBatch(10);
        assert.equal(ten.records.length, 10);
        assert.equal(ten.snapshot.state.drawTickets, 0);
        await assert.rejects(store.draw());
        await store.applyRemoteGrants([{ grantId: 'more', type: 'draw_tickets', amount: 1 }]);
        assert.equal((await store.draw()).snapshot.state.drawTickets, 0);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a reset gives exactly one independent draw even when the ticket balance is zero', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tcube-reset-zero-'));
    try {
        const store = new CollectibleStore(path.join(dir, 'collectibles.json'), { ledger: new MemoryLedger() });
        await store.loadOrBootstrap();
        await store.applyRemoteGrants([{ grantId: 'reset', type: 'reset_collection', clearTickets: true }]);
        await store.reload();
        await assert.rejects(store.drawBatch(10));
        assert.equal((await store.draw()).snapshot.state.drawTickets, 0);
        await assert.rejects(store.draw());
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('HttpDeviceGrantClient caps claim appliedGrantIds to 500 and batches ack requests to 200', async () => {
    let lastClaimApplied: string[] = [];
    const ackBatches: number[] = [];

    const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
            if (req.method === 'POST' && req.url === '/v1/client/claim') {
                lastClaimApplied = Array.isArray(body.appliedGrantIds) ? body.appliedGrantIds : [];
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, grants: [] }));
                return;
            }
            if (req.method === 'POST' && req.url === '/v1/client/ack') {
                const ids: string[] = Array.isArray(body.grantIds) ? body.grantIds : [];
                ackBatches.push(ids.length);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, acked: ids.length }));
                return;
            }
            res.writeHead(404);
            res.end();
        });
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const client = new HttpDeviceGrantClient(`http://127.0.0.1:${address.port}`);
    try {
        const applied = Array.from({ length: 520 }, (_, i) => `grt_old_${String(i).padStart(4, '0')}`);
        await client.claim('TC-W-6P4A-HZF9-DHX7-E', '0.28.0', applied);
        assert.equal(lastClaimApplied.length, 500);
        assert.equal(lastClaimApplied[0], 'grt_old_0020');
        assert.equal(lastClaimApplied[499], 'grt_old_0519');

        const toAck = Array.from({ length: 205 }, (_, i) => `grt_new_${String(i).padStart(4, '0')}`);
        await client.ack('TC-W-6P4A-HZF9-DHX7-E', toAck);
        assert.deepEqual(ackBatches, [200, 5]);
    } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
    }
});
