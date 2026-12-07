import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  zipEntries,
  readEntry,
  splitCsvLine,
  eachRow,
  gtfsSeconds,
  serviceDates,
  readGtfs,
  cleanName,
} from '../src/gtfs.js';
import { GTFS_ZIP, makeZip, gtfsFiles } from './helpers/fixtures.js';

test('a zip, deflated or stored, read through its central directory', async () => {
  for (const store of [false, true]) {
    const zip = makeZip({ 'a.txt': 'héllo', 'dir/b.txt': 'b' }, { store });
    const entries = zipEntries(zip);
    assert.deepEqual([...entries.keys()], ['a.txt', 'b.txt']);
    assert.equal((await readEntry(zip, entries, 'a.txt')).toString('utf8'), 'héllo');
    assert.equal(await readEntry(zip, entries, 'none.txt'), null);
  }
  assert.throws(() => zipEntries(Buffer.from('not a zip at all, not at all')), {
    kind: 'invalid',
  });
});

test('CSV: quotes, CRLF, a byte order mark', () => {
  assert.deepEqual(splitCsvLine('a,"b, c",d'), ['a', 'b, c', 'd']);
  assert.deepEqual(splitCsvLine('"say ""hi""",x'), ['say "hi"', 'x']);
  const rows = [];
  eachRow(Buffer.from('﻿id,name\r\n1,"Gare, Vannes"\r\n\r\n2,GARE\r\n'), (row, column) =>
    rows.push([row[column('id')], row[column('name')]]),
  );
  assert.deepEqual(rows, [
    ['1', 'Gare, Vannes'],
    ['2', 'GARE'],
  ]);
  eachRow(null, () => assert.fail('no row'));
});

test('GTFS times beyond midnight; the dates of the services', () => {
  assert.equal(gtfsSeconds('06:43:00'), 6 * 3600 + 43 * 60);
  assert.equal(gtfsSeconds('25:10:30'), 25 * 3600 + 10 * 60 + 30);
  assert.equal(gtfsSeconds('soon'), null);
  const calendar = Buffer.from(
    'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n' +
      'WEEK,1,1,1,1,1,0,0,20261001,20261231\n',
  );
  const dates = Buffer.from(
    'service_id,date,exception_type\nWEEK,20261028,2\nSUN,20261101,1\nOLD,20250101,1\n',
  );
  assert.deepEqual(Object.fromEntries(serviceDates(calendar, dates, '20261026', '20261102')), {
    WEEK: ['20261026', '20261027', '20261029', '20261030', '20261102'],
    SUN: ['20261101'],
  });
});

test('names as written, spaces tidied', () => {
  assert.equal(cleanName('  Gare  SNCF Sud '), 'Gare SNCF Sud');
  assert.equal(cleanName('Saint-J. Baptiste'), 'Saint-J. Baptiste');
  assert.equal(cleanName(undefined), '');
});

test('the GTFS of Kicéo: reference data, then the departures of some platforms', async () => {
  const reference = await readGtfs(GTFS_ZIP);
  // The routes that run (all route_type 3), with the sort order of Kicéo;
  // the route ids are numbers that may differ from the names ("19" for 6a).
  assert.deepEqual(
    reference.routes.map((route) => [route.id, route.shortName, route.type, route.sortOrder]),
    [
      ['1', '1', 3, 5],
      ['2', '2', 3, 6],
      ['4', '4', 3, 8],
      ['5', '5', 3, 9],
      ['19', '6a', 3, 10],
      ['7', '7', 3, 12],
      ['11', '11', 3, 16],
    ],
  );
  // The platforms only: the stations (location_type 1, "2497") are skipped.
  assert.equal(reference.stops.length, 221);
  assert.equal(reference.timetable, null);
  assert.ok(!reference.stops.some((stop) => stop.id === '2497'));
  assert.deepEqual(
    reference.stops.filter((stop) => stop.name === 'République').map((stop) => stop.id),
    ['603', '605', '606'],
  );
  // The names as Kicéo writes them, accents included.
  assert.ok(reference.stops.some((stop) => stop.name === 'Gare SNCF Sud'));
  assert.ok(reference.stops.some((stop) => stop.name === 'Clinique Océane'));
  // République: most lines at 603, the 6a at 606.
  const lines = (id) => [...reference.linesByStop[id]].sort();
  assert.deepEqual(lines('603'), ['1', '11', '2', '4', '5', '7']);
  assert.deepEqual(lines('606'), ['19']);
  const ids = ['603', '605', '606'];
  const { timetable } = await readGtfs(GTFS_ZIP, {
    stopIds: new Set(ids),
    from: '20261207',
    to: '20261208',
  });
  assert.equal(timetable.rows.length, 18);
  assert.deepEqual(
    ids.map((id) => timetable.rows.filter((row) => row[1] === id).length),
    [10, 7, 1],
  );
  // calendar.txt and calendar_dates.txt: the weekdays, Monday and Tuesday.
  assert.deepEqual(timetable.services, { 59: ['20261207', '20261208'] });
  // The destination: the name of the last stop.
  assert.deepEqual(timetable.trips['2-85852182'], ['5', '59', 'Quais de Séné', 0]);
  for (const [tripId, stopId, seconds] of timetable.rows) {
    assert.ok(ids.includes(stopId));
    assert.ok(seconds >= 6 * 3600 && seconds <= 21 * 3600, `${tripId} ${seconds}`);
    const trip = timetable.trips[tripId];
    assert.ok(timetable.services[trip[1]].length > 0, tripId);
  }
  // A terminus is an arrival, never a departure: the line 11 ends at Le
  // Port (platform 585, no pickup there).
  const { timetable: end } = await readGtfs(GTFS_ZIP, {
    stopIds: new Set(['585']),
    from: '20261206',
    to: '20261213',
  });
  assert.ok(!end.rows.some(([id]) => id === '2-185663489'));
});

test('on demand (pickup_type 2): never a departure', async () => {
  // Kicéo sends no call on demand today: a call of the line 5 at République
  // turned on demand by hand is no departure.
  const trip = '2-85852182';
  const files = gtfsFiles();
  const regular = `${trip},06:32:00,06:32:00,603,15,,6125,0,0`;
  assert.ok(files['stop_times.txt'].includes(regular));
  const range = { stopIds: new Set(['603']), from: '20261208', to: '20261208' };
  const { timetable } = await readGtfs(GTFS_ZIP, range);
  assert.ok(timetable.rows.some(([tripId]) => tripId === trip));
  const onDemand = files['stop_times.txt'].replace(
    regular,
    `${trip},06:32:00,06:32:00,603,15,,6125,2,0`,
  );
  const { timetable: booked } = await readGtfs(
    makeZip({ ...files, 'stop_times.txt': onDemand }),
    range,
  );
  assert.ok(!booked.rows.some(([tripId]) => tripId === trip));
});

test('a line dropping riders on demand ("FLEX…") is left out with its own platforms', async () => {
  // None at Kicéo today: a made-up line through a made-up platform.
  const files = gtfsFiles();
  const zip = makeZip({
    ...files,
    'routes.txt': `${files['routes.txt'].trimEnd()}\nFLEX,Kicéo,FLEX,Flex,,3,,000000,FFFFFF,99\n`,
    'trips.txt': `${files['trips.txt'].trimEnd()}\nFLEX,59,FLEX-1,Flex,,0,,,,\n`,
    'stops.txt': `${files['stops.txt'].trimEnd()}\nFX0,FX0,Flex zone,,47.65,-2.75,,0,,0,,\n`,
    'stop_times.txt': `${files['stop_times.txt'].trimEnd()}\nFLEX-1,21:00:00,21:00:00,603,1,,0,0,0\nFLEX-1,21:10:00,21:10:00,FX0,2,,0,0,0\n`,
  });
  const reference = await readGtfs(zip);
  assert.ok(!reference.routes.some((route) => route.id === 'FLEX'));
  assert.ok(!reference.stops.some((stop) => stop.id === 'FX0'));
  assert.ok(reference.stops.some((stop) => stop.id === '603'));
});

test('destinations: the last stop of the trip, whatever the headsign', async () => {
  const files = {
    'routes.txt': 'route_id,route_short_name,route_type\nR,9,3\n',
    'stops.txt':
      'stop_id,stop_name,stop_lat,stop_lon\nS1,Un,48.00,0.19\nS2,Deux Sèvres,48.01,0.19\n',
    'trips.txt':
      'route_id,service_id,trip_id,trip_headsign\nR,W,t1,DEUX SEVRES\nR,W,t2,Aller\nR,W,t3,\n',
    'calendar.txt':
      'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n' +
      'W,1,1,1,1,1,1,1,20261201,20261231\n',
    'stop_times.txt':
      'trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type\n' +
      't1,08:00:00,08:00:00,S1,1,0\nt1,08:05:00,08:05:00,S2,2,0\n' +
      't2,09:00:00,09:00:00,S1,1,\nt2,09:05:00,09:05:00,S2,2,\n' +
      't3,10:00:00,10:00:00,S1,1,2\nt3,10:05:00,10:05:00,S2,2,2\n',
  };
  const zip = makeZip(files);
  const reference = await readGtfs(zip);
  assert.deepEqual(reference.linesByStop, { S1: ['R'], S2: ['R'] });
  const { timetable } = await readGtfs(zip, {
    stopIds: new Set(['S1']),
    from: '20261203',
    to: '20261203',
  });
  assert.deepEqual(
    timetable.rows.map(([tripId]) => [tripId, timetable.trips[tripId][2]]),
    [
      ['t1', 'Deux Sèvres'],
      ['t2', 'Deux Sèvres'],
    ],
  );
  // A line on demand everywhere is no line.
  const onDemand = await readGtfs(
    makeZip({
      ...files,
      'stop_times.txt': files['stop_times.txt'].replace(/,0\n/g, ',2\n').replace(/,\n/g, ',2\n'),
    }),
  );
  assert.deepEqual(onDemand.routes, []);
});

test('a GTFS without its files is refused', async () => {
  await assert.rejects(readGtfs(makeZip({ 'agency.txt': 'agency_id\n1\n' })), {
    kind: 'invalid',
  });
});
