import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  fold,
  slug,
  lineOf,
  byLine,
  groupStops,
  findLine,
  findStop,
  shortId,
  searchStops,
  gtfsDate,
  createNetwork,
  MODES,
} from '../src/network.js';
import { readGtfs } from '../src/gtfs.js';
import { createKiceoClient } from '../src/kiceo-api.js';
import { createStore } from '../src/store.js';
import { newDaySince } from '../src/time.js';
import {
  GTFS_ZIP,
  NOW,
  TZ,
  fakeKiceo,
  makeZip,
  gtfsFiles,
  GTFS_URL,
  TRIP_UPDATES_URL,
  storePath,
  silent,
  GTFS_LAST_MODIFIED,
} from './helpers/fixtures.js';
import { fingerprint } from '../src/kiceo-api.js';

const reference = await readGtfs(GTFS_ZIP);
const lines = reference.routes.map(lineOf).sort(byLine);
const stops = groupStops(reference.stops, reference.linesByStop);

test('names folded for comparisons, slugs for the ids', () => {
  assert.equal(fold('Gare SNCF Sud'), 'gare sncf sud');
  assert.equal(fold('Corn er Houët'), 'corn er houet');
  assert.equal(slug("Presqu'île de Rhuys"), 'presqu-ile-de-rhuys');
  assert.equal(slug('Clinique Océane'), 'clinique-oceane');
  assert.equal(gtfsDate(NOW, TZ), '20261207');
  // The short form of a GTFS id: Kicéo sends plain ids.
  assert.equal(shortId('603'), '603');
  assert.equal(shortId('KICEO:StopPoint:603'), '603');
  assert.equal(shortId(''), '');
});

test('lines: route id, public name, mode and colour, in the order of Kicéo', () => {
  assert.deepEqual(
    lines.find((line) => line.name === '6a'),
    {
      id: '19',
      name: '6a',
      longName: 'P+R Ouest - République - Gare SNCF Sud - PIBS 2 - IUT - P+R Ouest',
      mode: 'bus',
      color: '#E75294',
      order: 10,
    },
  );
  // The route_sort_order of Kicéo; every line is a bus.
  assert.deepEqual(
    lines.map((line) => [line.name, line.mode]),
    [
      ['1', 'bus'],
      ['2', 'bus'],
      ['4', 'bus'],
      ['5', 'bus'],
      ['6a', 'bus'],
      ['7', 'bus'],
      ['11', 'bus'],
    ],
  );
  // Without a sort order: the numbered lines (6a and 6b among them), then
  // the others by name; any other route type is a bus.
  const all = [
    { id: '21', shortName: 'TRM', type: 3 },
    { id: '346', shortName: 'DS - A', type: 3 },
    { id: '22', shortName: 'D1', type: 3 },
    { id: '377', shortName: '602', type: 3 },
    { id: '13', shortName: '20', type: 3 },
    { id: '20', shortName: '6b', type: 3 },
    { id: '19', shortName: '6a', type: 3 },
    { id: '1', shortName: '1', type: 3 },
    { id: 'X', shortName: 'X', type: 715 },
  ]
    .map(lineOf)
    .sort(byLine);
  assert.deepEqual(
    all.map((line) => line.name),
    ['1', '6a', '6b', '20', '602', 'D1', 'DS - A', 'TRM', 'X'],
  );
  assert.equal(all.at(-1).mode, MODES.BUS);
  // A network that sends its order keeps it.
  const ordered = [
    { id: '2', shortName: '2', type: 3, sortOrder: 1 },
    { id: 'T', shortName: 'T', type: 0, sortOrder: 2 },
  ]
    .map(lineOf)
    .sort(byLine);
  assert.deepEqual(
    ordered.map((line) => line.id),
    ['2', 'T'],
  );
});

test('a line is typed the way riders read it', () => {
  const id = (typed) => findLine(lines, typed)?.id ?? null;
  assert.equal(id('1'), '1');
  assert.equal(id('ligne 2'), '2');
  assert.equal(id('bus 11'), '11');
  assert.equal(id('6a'), '19');
  assert.equal(id('6A'), '19');
  assert.equal(id('ligne 6a'), '19');
  // No tram at Kicéo: "tram" names none.
  assert.equal(id('Tramway'), null);
  // One tram only (another network): that one.
  const single = [lineOf({ id: 'T', shortName: 'T', type: 0 })];
  assert.equal(findLine(single, 'tram')?.id, 'T');
  // The route ids that differ from the names: by name, or by route id.
  const network = [
    ...lines,
    lineOf({ id: '346', shortName: 'DS - A', type: 3 }),
    lineOf({ id: '366', shortName: '9', type: 3 }),
  ];
  assert.equal(findLine(network, 'DS - A')?.id, '346');
  assert.equal(findLine(network, 'DSA')?.id, '346');
  assert.equal(findLine(network, '9')?.id, '366');
  assert.equal(findLine(network, 'ligne 9')?.id, '366');
  // The route id last: "19" is the route of the 6a.
  assert.equal(findLine(network, '19')?.id, '19');
  // Not in the fixture, or not a line: unknown.
  assert.equal(id('12'), null);
  assert.equal(id('D1'), null);
  assert.equal(id('A'), null);
  assert.equal(id(''), null);
});

test('stops: the platforms of one name in one place, their codes and lines', () => {
  assert.equal(stops.length, 157);
  // République: the platforms of every line.
  assert.deepEqual(
    stops.find((stop) => stop.name === 'République'),
    {
      code: 'republique',
      name: 'République',
      ids: ['603', '605', '606'],
      platforms: ['603', '605', '606'],
      lines: ['5', '1', '11', '7', '4', '2', '19'],
      lat: 47.65602,
      lon: -2.75967,
    },
  );
  const port = stops.find((stop) => stop.name === 'Le Port');
  assert.equal(port.code, 'le-port');
  assert.deepEqual(port.platforms, ['585', '586', '587', '588']);
  assert.deepEqual(port.lines, ['1', '11', '5', '2']);
  // "Fourchêne 1" and "Fourchêne 2" are two names, so two stops.
  assert.deepEqual(
    stops.filter((stop) => stop.name.startsWith('Fourchêne')).map((stop) => stop.code),
    ['fourchene-1', 'fourchene-2'],
  );
  // Every code is unique.
  assert.equal(new Set(stops.map((stop) => stop.code)).size, stops.length);
  // A name in two places makes two stops, "-2" for the place of the
  // greater smallest platform id (many in the villages around Vannes).
  const homonyms = groupStops(
    [
      { id: '20', code: '', name: 'Le Moustoir', lat: 47.62, lon: -2.82 },
      { id: '21', code: '', name: 'Le Moustoir', lat: 47.6205, lon: -2.8205 },
      { id: '10', code: '', name: 'Le Moustoir', lat: 47.75, lon: -2.7 },
      { id: '31', code: '', name: 'Corn er Houët', lat: 0, lon: 0 },
      { id: '32', code: '', name: 'Corn-er-Houët', lat: 0, lon: 0 },
    ],
    {},
  );
  assert.deepEqual(
    homonyms.map((stop) => [stop.code, stop.ids]),
    [
      ['corn-er-houet', ['31', '32']],
      ['le-moustoir', ['10']],
      ['le-moustoir-2', ['20', '21']],
    ],
  );
});

test('a stop is typed by its name, a few of its words or a platform id', () => {
  const name = (typed) => findStop(stops, typed)?.name ?? null;
  assert.equal(name('République'), 'République');
  assert.equal(name('REPUBLIQUE'), 'République');
  assert.equal(name('republique'), 'République');
  assert.equal(name('gare sncf sud'), 'Gare SNCF Sud');
  assert.equal(name('gare sud'), 'Gare SNCF Sud');
  assert.equal(name('oceane'), 'Clinique Océane');
  assert.equal(name('pibs'), 'PIBS 2');
  // A platform id.
  assert.equal(name('603'), 'République');
  assert.equal(name('620'), 'Gare SNCF Sud');
  // Several stops hold the words: the user says which.
  assert.equal(name('gare'), null);
  assert.equal(name('fourchene'), null);
  assert.equal(name('Nulle part'), null);
  assert.equal(name(''), null);
  assert.deepEqual(
    searchStops(stops, 'gare').map((stop) => stop.name),
    ['Gare SNCF Nord', 'Gare SNCF Sud', 'Garenne'],
  );
  assert.deepEqual(searchStops(stops, '  '), []);
});

/**
 * @description A network on the fake Kicéo, with its store.
 * @param {object} [options] - `{ path, clock }`.
 * @returns {Promise<object>} `{ network, api, fetch, store, clock, path }`.
 */
async function network({ path = storePath(), clock = { now: NOW } } = {}) {
  const fetch = fakeKiceo();
  const api = createKiceoClient({
    fetch,
    now: () => clock.now,
    gtfsUrl: GTFS_URL,
    tripUpdatesUrl: TRIP_UPDATES_URL,
  });
  const store = createStore({ path });
  await store.load();
  return {
    network: createNetwork({
      api,
      store,
      zipPath: join(dirname(path), 'kiceo-vannes-gtfs.zip'),
      now: () => clock.now,
      isNewDay: (since) => newDaySince(since, clock.now, TZ),
      timeZone: TZ,
      logger: silent,
    }),
    api,
    fetch,
    store,
    clock,
    path,
  };
}

test('the timetable is read once, kept with the zip, asked again with If-Modified-Since', async () => {
  const first = await network();
  assert.equal((await first.network.lines()).length, 7);
  assert.equal((await first.network.stops()).length, 157);
  await first.network.resolveStop('gare sud');
  assert.equal(first.fetch.calls.length, 1);
  assert.equal(first.store.data.network.version, GTFS_LAST_MODIFIED);
  assert.ok(existsSync(join(dirname(first.path), 'kiceo-vannes-gtfs.zip')));
  // A restart: the store and the zip, nothing downloaded.
  const restart = await network({ path: first.path });
  assert.equal((await restart.network.resolveLine('ligne 6a')).id, '19');
  assert.equal(restart.fetch.calls.length, 0);
  // The next day (after 04:00): asked again, a 304, nothing read.
  restart.clock.now = NOW + 24 * 3600 * 1000;
  await restart.network.lines();
  assert.deepEqual(
    restart.fetch.calls.map((call) => [call.path, call.headers['if-modified-since']]),
    [[GTFS_URL, GTFS_LAST_MODIFIED]],
  );
  assert.equal(restart.api.requests.notModified, 1);
  // A new timetable is read: a line less.
  const files = gtfsFiles();
  restart.fetch.state.zip = makeZip({
    ...files,
    'routes.txt': files['routes.txt']
      .split('\n')
      .filter((line) => !line.startsWith('11,'))
      .join('\n'),
  });
  restart.fetch.state.lastModified = 'Sat, 05 Dec 2026 18:30:00 GMT';
  assert.equal((await restart.network.lines(true)).length, 6);
  assert.equal(restart.store.data.network.version, 'Sat, 05 Dec 2026 18:30:00 GMT');
  // A failure keeps what is known.
  restart.fetch.state.fail = 503;
  assert.equal((await restart.network.lines(true)).length, 6);
});

test('a server without Last-Modified: the zip compared by its SHA-1', async () => {
  const { network: net, fetch, store } = await network();
  fetch.state.lastModified = '';
  await net.lines();
  assert.equal(store.data.network.version, fingerprint(GTFS_ZIP));
});

test('without anything kept, a failure is an error', async () => {
  const { network: net, fetch } = await network();
  fetch.state.fail = 'network';
  await assert.rejects(net.lines(), { kind: 'unreachable' });
});

test('the timetable of the stops: built from the zip, kept while it holds them', async () => {
  const { network: net } = await network();
  const central = await net.resolveStop('République');
  const station = await net.resolveStop('gare sncf sud');
  const first = await net.timetable([central]);
  assert.deepEqual(first.codes, ['republique']);
  // From yesterday (by the calendar) to six days ahead.
  assert.equal(first.from, '20261206');
  assert.equal(first.to, '20261213');
  assert.ok(first.rows.length > 10);
  assert.ok(first.rows.every(([, stopId]) => central.ids.includes(stopId)));
  // Kept as is for the same stop.
  assert.equal(await net.timetable([central]), first);
  // Another stop: both.
  const both = await net.timetable([station]);
  assert.deepEqual(both.codes, ['republique', 'gare-sncf-sud']);
  assert.equal(net.describeTimetable().stops.length, 2);
  // The lines of the stop of a platform.
  assert.deepEqual(net.linesOfPlatform('606'), ['5', '1', '11', '7', '4', '2', '19']);
  assert.equal(net.peekLine('19').name, '6a');
  assert.equal(net.peekLine('1').name, '1');
  assert.equal(net.peekLine('19').mode, 'bus');
});
