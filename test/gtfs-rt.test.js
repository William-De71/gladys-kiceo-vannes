import { test } from 'node:test';
import assert from 'node:assert/strict';

import { decodeFeed, readVarint } from '../src/gtfs-rt.js';
import { TRIP_UPDATES, NOW, encodeFeed, varint } from './helpers/fixtures.js';

test('varints, negative ones on 64 bits', () => {
  assert.deepEqual(readVarint(varint(300), 0), [300n, 2]);
  assert.equal(BigInt.asIntN(64, readVarint(varint(-44), 0)[0]), -44n);
  assert.throws(() => readVarint(Buffer.from([0x80]), 0), { kind: 'invalid' });
});

test('the real trip updates of Kicéo', () => {
  const feed = decodeFeed(TRIP_UPDATES);
  // The trip updates and the time of the fixture are one reading.
  assert.equal(feed.timestamp, NOW / 1000);
  assert.equal(feed.tripUpdates.length, 12);
  assert.deepEqual(feed.alerts, []);
  const [first] = feed.tripUpdates;
  // The trip, its route, its direction and its service day.
  assert.deepEqual(
    [first.tripId, first.routeId, first.directionId, first.startDate],
    ['2-34144268', '2', 1, '20261207'],
  );
  // A time on every event, never a delay.
  const events = feed.tripUpdates.flatMap((update) =>
    update.stops.flatMap((stop) => [stop.arrival, stop.departure].filter(Boolean)),
  );
  assert.equal(events.length, 640);
  assert.ok(events.every((event) => Number.isFinite(event.time) && event.delay === null));
  // A trip cancelled (17:54, long gone) and two platforms skipped by a trip
  // of the next morning, without a time.
  assert.deepEqual(
    feed.tripUpdates.filter((update) => update.cancelled).map((update) => update.tripId),
    ['2-19202084'],
  );
  const skipped = feed.tripUpdates.flatMap((update) => update.stops.filter((stop) => stop.skipped));
  assert.deepEqual(
    skipped.map((stop) => [stop.stopId, stop.arrival, stop.departure]),
    [
      ['537', null, null],
      ['541', null, null],
    ],
  );
  // The runs under way from their first platform (stop_sequence 1).
  assert.deepEqual(first.stops.slice(0, 2), [
    {
      sequence: 1,
      stopId: '619',
      arrival: { delay: null, time: 1796669445 },
      departure: { delay: null, time: 1796669481 },
      skipped: false,
      noData: false,
    },
    {
      sequence: 2,
      stopId: '560',
      arrival: { delay: null, time: 1796669529 },
      departure: { delay: null, time: 1796669651 },
      skipped: false,
      noData: false,
    },
  ]);
});

test('cancelled trips, skipped stops, effects; garbage refused', () => {
  const feed = decodeFeed(
    encodeFeed({
      tripUpdates: [
        { tripId: '1', routeId: 'T1', cancelled: true },
        {
          tripId: '2',
          routeId: 'C4',
          directionId: 1,
          startDate: '20261206',
          stops: [
            { stopId: '596', time: 1796557000, delay: -30 },
            { stopId: '597', skipped: true },
          ],
        },
      ],
      alerts: [
        {
          id: 'a',
          routeIds: ['C'],
          stopIds: ['596'],
          effect: 1,
          url: 'https://x.fr',
        },
      ],
    }),
  );
  assert.equal(feed.tripUpdates[0].cancelled, true);
  const [arrival, skipped] = feed.tripUpdates[1].stops;
  assert.deepEqual(arrival.departure, { delay: -30, time: 1796557000 });
  assert.equal(feed.tripUpdates[1].startDate, '20261206');
  assert.equal(skipped.skipped, true);
  assert.equal(feed.tripUpdates[1].directionId, 1);
  assert.deepEqual(
    [feed.alerts[0].effect, feed.alerts[0].stopIds, feed.alerts[0].url],
    [1, ['596'], 'https://x.fr'],
  );
  assert.throws(() => decodeFeed(Buffer.from('<html>Bad Gateway</html>')), { kind: 'invalid' });
  assert.throws(() => decodeFeed(Buffer.alloc(0)), { kind: 'invalid' });
});
