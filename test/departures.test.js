import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  directionTerms,
  serviceStart,
  indexTripUpdates,
  applyRealtime,
  buildPassages,
  minutesLeft,
  upcomingPassages,
  cancelledPassages,
  routeOf,
} from '../src/departures.js';
import { decodeFeed } from '../src/gtfs-rt.js';
import {
  NOW,
  TRIP_UPDATES,
  encodeFeed,
  paris,
  passage,
  fixturePassages,
  GTFS_ZIP,
} from './helpers/fixtures.js';
import { readGtfs } from '../src/gtfs.js';
import { groupStops } from '../src/network.js';

const MINUTE = 60 * 1000;
const index = (tripUpdates) => indexTripUpdates(decodeFeed(encodeFeed({ tripUpdates })));

test('GTFS times count from noon minus 12 hours, even when the clocks change', () => {
  assert.equal(serviceStart('20261207'), Date.parse('2026-12-06T23:00:00Z'));
  // 25 October 2026: back to winter time at 03:00. Noon minus 12 hours is
  // 01:00 summer time, not midnight.
  assert.equal(serviceStart('20261025'), Date.parse('2026-10-24T23:00:00Z'));
  // The time of the fixture is 20:13:47 of the service day of the 7th.
  assert.equal(paris('20:13:47'), NOW);
  assert.deepEqual(directionTerms('Kersec | Clinique Océane'), ['kersec', 'clinique oceane']);
  assert.deepEqual(directionTerms(''), []);
});

test('real time: the estimate of the platform closest to the timetable', () => {
  const scheduled = paris('20:17');
  const at = (minutes) => (scheduled + minutes * MINUTE) / 1000;
  const REPUBLIQUE = '603';
  const LE_PORT = '585';
  const GARE = '620';
  const updates = index([
    {
      // A loop calls twice at one platform.
      tripId: '1',
      startDate: '20261207',
      stops: [
        { stopId: REPUBLIQUE, time: at(-40), delay: 0 },
        { stopId: LE_PORT, time: at(-5), delay: 0 },
        { stopId: REPUBLIQUE, time: at(3), delay: 180 },
        { stopId: REPUBLIQUE, time: at(2), delay: 120 },
      ],
    },
    { tripId: '2', startDate: '20261207', cancelled: true },
    // A skipped platform (no time: a diversion).
    { tripId: '3', startDate: '20261207', stops: [{ stopId: REPUBLIQUE, skipped: true }] },
    // A platform left out in the middle of a run: the platform before gives
    // its delay.
    {
      tripId: '4',
      startDate: '20261207',
      stops: [{ stopId: LE_PORT, time: at(-5) + 30, delay: 30 }],
    },
  ]);
  assert.equal(updates.get('1').startDate, '20261207');
  assert.deepEqual(applyRealtime(updates.get('1'), REPUBLIQUE, scheduled, NOW), {
    at: scheduled + 2 * MINUTE,
    realtime: true,
    cancelled: false,
    passed: false,
  });
  assert.equal(applyRealtime(updates.get('2'), REPUBLIQUE, scheduled, NOW).cancelled, true);
  // A cancelled trip of today says nothing of tomorrow.
  assert.equal(
    applyRealtime(updates.get('2'), REPUBLIQUE, scheduled + 24 * 60 * MINUTE, NOW).cancelled,
    false,
  );
  assert.equal(
    applyRealtime(updates.get('3'), REPUBLIQUE, scheduled + MINUTE, NOW).cancelled,
    true,
  );
  // No update, or one of another day: the timetable only.
  assert.deepEqual(applyRealtime(undefined, REPUBLIQUE, scheduled, NOW), {
    at: scheduled,
    realtime: false,
    cancelled: false,
    passed: false,
  });
  assert.equal(
    applyRealtime(updates.get('1'), REPUBLIQUE, scheduled + 24 * 60 * MINUTE, NOW).realtime,
    false,
  );
  assert.deepEqual(applyRealtime(updates.get('4'), GARE, scheduled, NOW), {
    at: scheduled + 30000,
    realtime: true,
    cancelled: false,
    passed: false,
  });
  // A platform missing from the update of a run under way with no delay
  // before it, due within half an hour, is passed (Kicéo sends every
  // platform of a run under way: never seen).
  const missing = index([{ tripId: '5', stops: [{ stopId: LE_PORT, time: at(-5) }] }]);
  assert.deepEqual(applyRealtime(missing.get('5'), GARE, scheduled, NOW), {
    at: scheduled,
    realtime: false,
    cancelled: false,
    passed: true,
  });
  // Due later, it keeps its timetable.
  assert.deepEqual(applyRealtime(missing.get('5'), GARE, scheduled + 35 * MINUTE, NOW), {
    at: scheduled + 35 * MINUTE,
    realtime: false,
    cancelled: false,
    passed: false,
  });
  // The run of another day (21 hours later) says nothing of it.
  assert.equal(
    applyRealtime(missing.get('5'), GARE, scheduled + 21 * 60 * MINUTE, NOW).passed,
    false,
  );
  // Kicéo sends a time and no delay: the time is the estimate, the delay is
  // the estimate minus the timetable.
  const timeOnly = index([{ tripId: '7', stops: [{ stopId: LE_PORT, time: at(2) }] }]);
  assert.deepEqual(timeOnly.get('7').stops, [
    { stopId: LE_PORT, at: scheduled + 2 * MINUTE, delay: null, skipped: false },
  ]);
  assert.deepEqual(applyRealtime(timeOnly.get('7'), LE_PORT, scheduled, NOW), {
    at: scheduled + 2 * MINUTE,
    realtime: true,
    cancelled: false,
    passed: false,
  });
  // A start_date that is no date is ignored.
  assert.equal(index([{ tripId: '6', startDate: 'soon' }]).get('6').startDate, '');
});

test('the start_date of an update: another service day is not corrected', () => {
  const REPUBLIQUE = '603';
  const timetable = {
    services: { W: ['20261207'] },
    trips: { t1: ['T1', 'W', 'Université', 0] },
    rows: [['t1', REPUBLIQUE, (20 * 60 + 17) * 60]],
  };
  const update = (startDate) =>
    index([
      {
        tripId: 't1',
        startDate,
        stops: [{ stopId: REPUBLIQUE, time: (paris('20:17') + 3 * MINUTE) / 1000, delay: 180 }],
      },
    ]);
  const today = buildPassages({
    timetable,
    stop: { ids: [REPUBLIQUE] },
    realtime: update('20261207'),
    now: NOW,
  });
  assert.deepEqual(
    today.map((p) => [p.trip, p.realtime, p.delay]),
    [['t1@20261207', true, 3]],
  );
  // The update of the run of the 5th: today keeps its timetable.
  const other = buildPassages({
    timetable,
    stop: { ids: [REPUBLIQUE] },
    realtime: update('20261206'),
    now: NOW,
  });
  assert.deepEqual(
    other.map((p) => [p.trip, p.realtime]),
    [['t1@20261207', false]],
  );
});

test('the real feed: runs under way, cancellations and diversions of the day', async () => {
  const updates = indexTripUpdates(decodeFeed(TRIP_UPDATES));
  assert.equal(updates.size, 12);
  // The 2 towards Kersec due at 20:20 at République (603): its estimate,
  // without a delay (the delay is the estimate minus the timetable).
  const bus = updates.get('2-33620039');
  assert.equal(bus.startDate, '20261207');
  assert.deepEqual(
    bus.stops.find((stop) => stop.stopId === '603'),
    { stopId: '603', at: 1796671183000, delay: null, skipped: false },
  );
  // Every platform from the first (those already left included).
  assert.equal(bus.stops.length, 25);
  assert.equal(bus.stops[0].stopId, '591');
  // The cancelled trip of 17:54, and a trip of the next morning skipping two
  // platforms: the feed keeps them for their service day.
  assert.deepEqual(updates.get('2-19202084'), {
    cancelled: true,
    startDate: '20261207',
    stops: [],
  });
  assert.deepEqual(
    updates.get('2-52756485').stops.map((stop) => [stop.stopId, stop.skipped]),
    [
      ['537', true],
      ['541', true],
    ],
  );
  assert.equal(updates.get('2-52756485').startDate, '20261208');
  const republique = await fixturePassages('République');
  const timetable = await fixturePassages('République', { realtime: false });
  assert.equal(republique.length, timetable.length);
  assert.ok(timetable.every((p) => !p.realtime && p.delay === 0));
  assert.ok(republique.slice(0, 4).every((p) => p.realtime));
});

test('the passages of a real stop: timetable, real time, filters', async () => {
  const republique = await fixturePassages('République');
  // The last buses of the evening in real time, then the next morning.
  assert.equal(republique.length, 8);
  assert.equal(republique.filter((p) => p.realtime).length, 4);
  assert.ok(republique.every((p, i) => i === 0 || republique[i - 1].at <= p.at));
  assert.deepEqual(
    republique
      .slice(0, 5)
      .map((p) => [p.line, p.destination, p.realtime, p.delay, minutesLeft(p, NOW)]),
    [
      ['2', 'Kersec', true, 0, 5],
      ['1', 'Cliscouët', true, 0, 5],
      ['1', 'Clinique Océane', true, 1, 6],
      ['2', 'P+R Ouest', true, 2, 7],
      ['5', 'Quais de Séné', false, 0, 618],
    ],
  );
  assert.ok(republique.every((p) => p.at > NOW - 30000 && p.at <= NOW + 24 * 60 * MINUTE));
  const routes = Map.groupBy(republique, routeOf);
  assert.ok([...routes.values()].every((list) => list.length <= 8));
  // Filters: the line 1 towards Clinique Océane; the line 2, both ways.
  const one = await fixturePassages('République', { lineId: '1', direction: 'clinique' });
  assert.deepEqual(
    one.map((p) => [p.trip, p.realtime, p.delay, minutesLeft(p, NOW)]),
    [['2-19136521@20261207', true, 1, 6]],
  );
  const two = await fixturePassages('République', { lineId: '2' });
  assert.deepEqual(
    two.map((p) => [p.destination, p.platform]),
    [
      ['Kersec', '603'],
      ['P+R Ouest', '605'],
    ],
  );
  assert.deepEqual(buildPassages({ timetable: null, stop: { ids: [] }, now: NOW }), []);
});

test('a line silent for three hours: its first departure of the next 24 hours', async () => {
  const reference = await readGtfs(GTFS_ZIP);
  const stop = groupStops(reference.stops, reference.linesByStop).find(
    (s) => s.name === 'République',
  );
  const { timetable } = await readGtfs(GTFS_ZIP, {
    stopIds: new Set(stop.ids),
    from: '20261206',
    to: '20261213',
  });
  // Monday 21:30, the evening over: the first buses of Tuesday morning (the
  // fixture holds the morning to 06:40), then the last ones of Tuesday
  // evening for the lines silent until then.
  const list = buildPassages({ timetable, stop, now: paris('21:30') });
  assert.deepEqual(
    list.slice(0, 3).map((p) => [p.line, p.destination, p.trip, p.realtime, p.at]),
    [
      ['5', 'Quais de Séné', '2-85852182@20261208', false, paris('30:32')],
      ['1', 'Clinique Océane', '2-19136549@20261208', false, paris('30:33')],
      ['1', 'Cassard', '2-17039387@20261208', false, paris('30:40')],
    ],
  );
});

test('a cancelled trip or a skipped platform: a cancelled passage', async () => {
  // No trip of the evening at République is cancelled in the reading of the
  // fixtures: the 2 towards Kersec turned into a cancelled trip by hand, the
  // 2 towards P+R Ouest skipping the platform (a diversion).
  const reference = await readGtfs(GTFS_ZIP);
  const stop = groupStops(reference.stops, reference.linesByStop).find(
    (s) => s.name === 'République',
  );
  const { timetable } = await readGtfs(GTFS_ZIP, {
    stopIds: new Set(stop.ids),
    from: '20261206',
    to: '20261213',
  });
  const realtime = index([
    { tripId: '2-33620039', startDate: '20261207', cancelled: true },
    {
      tripId: '2-34144264',
      startDate: '20261207',
      stops: [{ stopId: '605', skipped: true }],
    },
  ]);
  const passages = buildPassages({ timetable, stop, realtime, now: NOW, lineId: '2' });
  assert.deepEqual(
    cancelledPassages(passages, NOW).map((p) => [p.trip.split('@')[0], p.destination, p.realtime]),
    [
      ['2-34144264', 'P+R Ouest', false],
      ['2-33620039', 'Kersec', false],
    ],
  );
  assert.equal(upcomingPassages(passages, NOW).length, passages.length - 2);
  // The cancelled trip of 17:54 in the real feed is long gone: nothing.
  const real = await fixturePassages('République');
  assert.deepEqual(cancelledPassages(real, NOW), []);
});

test('an early vehicle gone from the platform is not announced', () => {
  const REPUBLIQUE = '603';
  const timetable = {
    services: { W: ['20261207'] },
    trips: {
      t1: ['T1', 'W', 'Université', 0],
      t2: ['T1', 'W', 'Université', 0],
    },
    rows: [
      ['t1', REPUBLIQUE, (20 * 60 + 14) * 60],
      ['t2', REPUBLIQUE, (20 * 60 + 29) * 60],
    ],
  };
  const realtime = index([
    // t1 is ahead of its time: Point Central is already left (its estimate in the
    // past).
    { tripId: 't1', stops: [{ stopId: REPUBLIQUE, time: NOW / 1000 - 60, delay: -137 }] },
    {
      tripId: 't2',
      stops: [{ stopId: REPUBLIQUE, time: (NOW + 15 * MINUTE) / 1000 + 15, delay: 0 }],
    },
  ]);
  const list = buildPassages({ timetable, stop: { ids: [REPUBLIQUE] }, realtime, now: NOW });
  assert.deepEqual(
    list.map((p) => [p.trip, p.realtime, p.delay]),
    [['t2@20261207', true, 0]],
  );
  // Without real time, the timetable.
  assert.equal(buildPassages({ timetable, stop: { ids: [REPUBLIQUE] }, now: NOW }).length, 2);
});

test('a trip leaving from two platforms of one stop is listed once', () => {
  const timetable = {
    services: { W: ['20261207'] },
    trips: { t1: ['7', 'W', 'Laxou Plateau de Haye', 0] },
    rows: [
      ['t1', '603', (20 * 60 + 17) * 60],
      ['t1', '605', (20 * 60 + 19) * 60],
    ],
  };
  const list = buildPassages({
    timetable,
    stop: { ids: ['603', '605'] },
    now: NOW,
    lineName: (id) => id,
  });
  assert.deepEqual(
    list.map((p) => [p.line, p.platform]),
    [['7', '605']],
  );
});

test('waits, the passages to come, the cancelled ones', () => {
  const list = [
    passage({ time: '20:13' }),
    passage({ time: '20:22', cancelled: true }),
    passage({ time: '20:25' }),
  ];
  assert.equal(minutesLeft(list[2], NOW), 11);
  assert.equal(minutesLeft(list[0], NOW), 0);
  assert.deepEqual(
    upcomingPassages(list, NOW).map((p) => p.trip),
    ['2-20:25'],
  );
  assert.deepEqual(
    cancelledPassages(list, NOW).map((p) => p.trip),
    ['2-20:22'],
  );
  assert.equal(routeOf(list[0]), '2|kersec');
  assert.equal(passage({ line: '11' }).lineId, '11');
  assert.equal(passage({ line: '6a' }).lineId, '19');
});
