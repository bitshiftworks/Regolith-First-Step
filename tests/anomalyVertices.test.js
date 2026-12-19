import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILD_CATALOG } from '../src/data/config.js';
import { getTileUnlockTier, isTileInBounds } from '../src/sim/mapBounds.js';
import {
    discoverAnomaliesAtTile,
    getAnomaliesAtTile,
    getAnomalyNearFootprint,
    checkFootprintClear,
} from '../src/sim/storage.js';
import { isInCoreUmbilical } from '../src/sim/logisticsGraph.js';
import { isTileBlockedByCrater, isVertexInCraterRimAnnulus } from '../src/sim/craters.js';

const incidentTiles = ({ vx, vy }) => [
    { col: vx - 1, row: vy - 1 },
    { col: vx, row: vy - 1 },
    { col: vx - 1, row: vy },
    { col: vx, row: vy },
];

function setupBuilderDom() {
    globalThis.window = {
        innerWidth: 1024,
        innerHeight: 768,
        devicePixelRatio: 1,
        addEventListener() {},
    };
    const context = new Proxy({}, {
        get: (_, key) => key === 'createRadialGradient' || key === 'createLinearGradient'
            ? () => ({ addColorStop() {} })
            : () => {},
    });
    globalThis.document = { createElement: () => ({ getContext: () => context }) };
}

test('vertex deposits map to all four incident tiles and require exact footprint coverage', () => {
    const deposit = { id: 'ice-1', type: 'ice', vx: 35, vy: 36, discovered: true };
    for (const tile of incidentTiles(deposit)) {
        assert.deepEqual(getAnomaliesAtTile(tile.col, tile.row, [deposit]), [deposit]);
        const hidden = { ...deposit, discovered: false };
        assert.deepEqual(discoverAnomaliesAtTile(tile.col, tile.row, [hidden]), [hidden]);
        assert.equal(hidden.discovered, true);
    }

    assert.equal(getAnomalyNearFootprint(34, 35, 2, 2, [deposit], 'ice'), deposit);
    assert.equal(getAnomalyNearFootprint(34, 34, 2, 2, [deposit], 'ice'), null);
    assert.equal(getAnomalyNearFootprint(33, 35, 3, 2, [deposit], 'ice'), deposit);
    assert.equal(getAnomalyNearFootprint(34, 35, 3, 2, [deposit], 'ice'), deposit);
    assert.equal(getAnomalyNearFootprint(35, 35, 3, 2, [deposit], 'ice'), null);

    const builder = {
        cols: 60,
        rows: 60,
        revealed: new Uint8Array(60 * 60).fill(1),
        structures: [],
        supplyPods: [],
        anomalies: [deposit],
    };
    assert.equal(checkFootprintClear(34, 35, 2, 2, builder, BUILD_CATALOG).ok, true);
    builder.anomalies = [{ type: 'wreckage', col: 34, row: 35, scanned: false }];
    assert.equal(checkFootprintClear(34, 35, 2, 2, builder, BUILD_CATALOG).reason, 'WRECKAGE');
});

test('upgraded catalog structures use 2x2 footprints without changing other footprint sizes', () => {
    for (const type of [
        'habitat',
        'sinterer',
        'hydroponics',
        'scrubber',
        'landing_pad',
        'maintenance_bay',
        'launch_complex',
    ]) {
        assert.deepEqual([BUILD_CATALOG[type].w, BUILD_CATALOG[type].h], [2, 2]);
    }
    for (const type of ['solar', 'battery', 'road', 'substation', 'comms_relay']) {
        assert.deepEqual([BUILD_CATALOG[type].w || 1, BUILD_CATALOG[type].h || 1], [1, 1]);
    }
    assert.deepEqual([BUILD_CATALOG.ag_hangar.w, BUILD_CATALOG.ag_hangar.h], [3, 2]);
});

test('each generated colony has two clear starter crosshairs and keeps rich deposits outside the core', async () => {
    setupBuilderDom();
    const { BaseBuilderEngine } = await import('../src/phases/builder.js');
    const { GameState } = await import('../src/sim/state.js');
    const { LANDING_ZONES } = await import('../src/data/config.js');

    for (const [siteId, seed] of [
        ['south-pole-rim', 1],
        ['mid-latitudes-mare', 37],
        ['far-side-basin', 91],
    ]) {
        GameState.committedSite = LANDING_ZONES.find((site) => site.id === siteId);
        GameState.metSeconds = seed;
        BaseBuilderEngine.initColony(null, {}, 'standard', false, null);
        const builder = GameState.builder;
        const starters = builder.anomalies.filter((anomaly) => anomaly.starterUmbilical);
        assert.equal(starters.length, 2, `${siteId} should have two starter deposits`);
        assert.deepEqual(starters.map((anomaly) => anomaly.type).sort(), ['ice', 'vein']);
        assert.ok(starters.every((anomaly) => anomaly.tier === 1 && !anomaly.highYield));
        assert.ok(starters.every((anomaly) => anomaly.discovered));

        const [first, second] = starters;
        assert.ok(
            Math.abs(first.vx - second.vx) >= 2 ||
            Math.abs(first.vy - second.vy) >= 2
        );

        const landmarks = builder.structures.filter((structure) => structure.isLandmark);
        for (const deposit of starters) {
            const tiles = incidentTiles(deposit);
            assert.ok(tiles.some(({ col, row }) => builder.revealed[row * builder.cols + col] === 1));
            assert.ok(tiles.every(({ col, row }) => isTileInBounds(col, row, 1)));
            assert.ok(tiles.every(({ col, row }) => getTileUnlockTier(col, row) === 1));
            assert.ok(tiles.every(({ col, row }) => !isTileBlockedByCrater(col, row, builder.craters)));
            assert.ok(tiles.every(({ col, row }) =>
                isInCoreUmbilical(
                    { col, row, w: 1, h: 1 },
                    builder.landerCol,
                    builder.landerRow,
                    BUILD_CATALOG
                )
            ));
            for (const tile of tiles) {
                for (const landmark of landmarks) {
                    const w = landmark.w || 1;
                    const h = landmark.h || 1;
                    assert.ok(
                        tile.col < landmark.col ||
                        tile.col >= landmark.col + w ||
                        tile.row < landmark.row ||
                        tile.row >= landmark.row + h
                    );
                }
            }
        }

        const pod = builder.structures.find((structure) => structure.id === 'lm-pod');
        assert.ok(pod);
        for (const deposit of starters) {
            assert.ok(
                !incidentTiles(deposit).some(
                    (tile) => tile.col === pod.col && tile.row === pod.row
                )
            );
        }

        assert.equal(builder.anomalies.filter((a) => a.type === 'ice' && a.tier === 1).length, 2);
        assert.equal(builder.anomalies.filter((a) => a.type === 'vein' && a.tier === 1).length, 4);
        for (const deposit of builder.anomalies.filter(
            (anomaly) => anomaly.type === 'ice' || anomaly.type === 'vein'
        )) {
            assert.ok(Number.isInteger(deposit.vx) && Number.isInteger(deposit.vy));
            const tiles = incidentTiles(deposit);
            assert.ok(tiles.every(({ col, row }) => isTileInBounds(col, row, 5)));
            assert.ok(tiles.every(({ col, row }) =>
                getTileUnlockTier(col, row) === getTileUnlockTier(tiles[0].col, tiles[0].row)
            ));
            assert.ok(tiles.every(({ col, row }) => !isTileBlockedByCrater(col, row, builder.craters)));
            if (deposit.highYield) {
                assert.ok(tiles.every(({ col, row }) =>
                    !isInCoreUmbilical(
                        { col, row, w: 1, h: 1 },
                        builder.landerCol,
                        builder.landerRow,
                        BUILD_CATALOG
                    )
                ));
            }
        }

        builder.structures.push({
            id: 'test-launch',
            type: 'launch_complex',
            col: 36,
            row: 30,
            w: 2,
            h: 2,
        });
        builder.roads = ['32,30', '32,31', '32,32', '33,32', '34,32', '35,32', '36,32', '37,32'];
        assert.equal(BaseBuilderEngine.isCrawlerwayConnected(), true);
    }
});

test('2x2 Landing Pad prep and Launch Complex validation cover all four tiles', async () => {
    setupBuilderDom();
    const { BaseBuilderEngine } = await import('../src/phases/builder.js');
    const { GameState } = await import('../src/sim/state.js');
    BaseBuilderEngine.initColony(null, {}, 'standard', false, null);
    const builder = GameState.builder;
    builder.activeTier = 4;
    builder.milestones.commsRelayUnlocked = true;
    builder.anomalies = [];
    builder.craters = [];
    builder.revealed.fill(1);
    builder.resources.regolith = 30;

    assert.equal(BaseBuilderEngine.startSitePrep(24, 24), true);
    assert.equal(builder.resources.regolith, 18);
    assert.deepEqual(
        [builder.sitePrepJobs[0].w, builder.sitePrepJobs[0].h],
        [2, 2]
    );
    for (let i = 0; i < 40; i++) BaseBuilderEngine.update(0.1);
    for (const { col, row } of [
        { col: 24, row: 24 },
        { col: 25, row: 24 },
        { col: 24, row: 25 },
        { col: 25, row: 25 },
    ]) {
        assert.equal(builder.tiles[row * builder.cols + col].isPrepped, true);
    }
    builder.anomalies = [{ id: 'prep-blocker', type: 'ice', vx: 27, vy: 25 }];
    const regolithAfterPrep = builder.resources.regolith;
    assert.equal(BaseBuilderEngine.startSitePrep(26, 24), false);
    assert.equal(builder.resources.regolith, regolithAfterPrep);
    builder.anomalies = [];

    for (const { col, row } of [
        { col: 40, row: 40 },
        { col: 41, row: 40 },
        { col: 40, row: 41 },
        { col: 41, row: 41 },
    ]) {
        builder.tiles[row * builder.cols + col].isPrepped = true;
    }
    assert.equal(BaseBuilderEngine.isLaunchComplexSiteValid(40, 40).ok, true);
    builder.tiles[41 * builder.cols + 41].isPrepped = false;
    assert.equal(
        BaseBuilderEngine.isLaunchComplexSiteValid(40, 40).reason,
        'PREP SITE FIRST (12t)'
    );
    builder.tiles[41 * builder.cols + 41].isPrepped = true;
    builder.craters = [{ cx: 41.5, cy: 41.5, radius: 0.4, rimBuffer: 0.65, graded: false }];
    assert.equal(
        BaseBuilderEngine.isLaunchComplexSiteValid(40, 40).reason,
        'CRATER / OBSTRUCTED'
    );
    builder.craters = [];
    builder.anomalies = [{ id: 'launch-blocker', type: 'vein', vx: 41, vy: 41 }];
    assert.equal(
        BaseBuilderEngine.isLaunchComplexSiteValid(40, 40).reason,
        'CRATER / OBSTRUCTED'
    );
    builder.anomalies = [];
    builder.structures.push({
        id: 'test-habitat',
        type: 'habitat',
        col: 43,
        row: 40,
        w: 2,
        h: 2,
    });
    assert.equal(
        BaseBuilderEngine.isLaunchComplexSiteValid(40, 40).reason,
        'BLAST ZONE: 3+ TILES FROM HABITATS'
    );
    assert.equal(
        BaseBuilderEngine.isLaunchComplexSiteValid(54, 54).reason,
        'FOOTPRINT OUT OF BOUNDS'
    );
});

test('vertex rim sites require all incident tiles to remain crater-clear', () => {
    const crater = { cx: 20.5, cy: 20.5, radius: 0.8, rimBuffer: 0.65, graded: false };
    assert.equal(isVertexInCraterRimAnnulus(20, 20, [crater]), false);
    assert.equal(isVertexInCraterRimAnnulus(0, 20, [crater]), false);
});
