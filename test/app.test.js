// The whole integration against the fake Gladys of the SDK
// (`@gladysassistant/integration-sdk/testing`), which checks the discovered
// devices, the states and the scene events like the host API does, and a
// fake Kicéo serving real (reduced) open data.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { validateWidgetContent } from '@gladysassistant/integration-sdk';

import { createApp, SCENE_ACTIONS, ACTIONS, IDLE_INTERVAL_MS } from '../src/app.js';
import { WIDGETS } from '../src/widgets.js';
import { TRIGGERS } from '../src/events.js';
import { formatTime } from '../src/time.js';
import {
  fakeKiceo,
  storePath,
  silent,
  encodeFeed,
  NOW,
  TZ,
  GTFS_URL,
  TRIP_UPDATES_URL,
  GTFS_LAST_MODIFIED,
} from './helpers/fixtures.js';

const CONFIG = {
  stop_1: 'République',
  stop_1_line: 'ligne 2',
  stop_1_direction: 'Kersec',
  stop_2: 'le port',
  stop_3: 'Nulle part',
  // A field of an older form: Kicéo has no traffic, it is ignored.
  lines: '1, 2',
  interval: '60',
  language: 'fr',
};
const URLS = { gtfsUrl: GTFS_URL, tripUpdatesUrl: TRIP_UPDATES_URL };
const PREFIX = 'ext:test-integration';
const GARES_T1 = `${PREFIX}:stop:republique_2_kersec`;
const REPUBLIQUE = `${PREFIX}:stop:le-port`;
const MINUTE = 60 * 1000;
const TRIP_UPDATES = 'trip_updates';

/**
 * @description The integration, connected to a fake Gladys and a fake Kicéo.
 * @param {object} [options] - `{ config, path, logger, tripUpdates }`:
 * `tripUpdates` the feed of the first reading (the real one by default).
 * @returns {Promise<object>} `{ gladys, app, api, clock, path }`.
 */
async function startApp({
  config = CONFIG,
  path = storePath(),
  logger = silent,
  tripUpdates = null,
} = {}) {
  const clock = { now: NOW };
  const api = fakeKiceo();
  if (tripUpdates) {
    api.state.tripUpdates = tripUpdates;
  }
  const gladys = createFakeGladys({ config });
  const app = createApp(gladys, {
    fetch: api,
    ...URLS,
    storePath: path,
    now: () => clock.now,
    timeZone: TZ,
    timers: false,
    logger,
  });
  await gladys.connect();
  await app.whenReady();
  return { gladys, app, api, clock, path };
}

/**
 * @description A trip update written like Kicéo writes it: the time of
 * its platform, no delay, the service day of the run.
 * @param {object} passage - The passage it updates.
 * @param {object} [fields] - `{ delay }` in minutes, or `{ cancelled }`.
 * @returns {object} For encodeFeed().
 */
const updateOf = (passage, { delay = 0, cancelled = false } = {}) => ({
  tripId: passage.trip.split('@')[0],
  startDate: passage.trip.split('@')[1],
  routeId: passage.lineId,
  cancelled,
  stops: cancelled
    ? []
    : [
        {
          stopId: passage.platform,
          time: (passage.scheduled + delay * MINUTE) / 1000,
        },
      ],
});

const created = async (gladys, externalId) => {
  const device = gladys.fake.discoveredDevices.find((d) => d.external_id === externalId);
  assert.ok(device, `${externalId} is offered`);
  await gladys.fake.deviceCreated(device);
  return device;
};
const eventsOf = (gladys, key) => gladys.fake.sceneEvents.filter((event) => event.key === key);
const realtimeReads = (app) => app.api.requests.byEndpoint[TRIP_UPDATES] ?? 0;

test('two stops become two devices; unknown names are reported', async (t) => {
  const { gladys, api } = await startApp();
  t.after(() => gladys.fake.shutdown());
  assert.deepEqual(
    gladys.fake.discoveredDevices.map((device) => [device.external_id, device.name]),
    [
      [GARES_T1, 'Kicéo République (2 → Kersec)'],
      [REPUBLIQUE, 'Kicéo Le Port'],
    ],
  );
  const status = gladys.fake.connectionStatus;
  assert.equal(status.connected, true);
  assert.equal(
    status.message.fr,
    'Connecté au réseau Kicéo : 2 arrêt(s), temps réel lu toutes les 60 s. Inconnu ou ambigu : Nulle part.',
  );
  // The timetable once, the real time of both stops in one request; no alert.
  assert.deepEqual(
    api.calls.map((call) => call.path),
    [GTFS_URL, TRIP_UPDATES_URL],
  );
  // The first readings are a baseline: nothing fires.
  assert.deepEqual(gladys.fake.sceneEvents, []);
});

test('created devices get their states, sent again after the creation', async (t) => {
  const { gladys, app, api, clock } = await startApp();
  t.after(() => gladys.fake.shutdown());
  await created(gladys, GARES_T1);
  await created(gladys, REPUBLIQUE);
  const [next] = app.getSnapshot('republique_2_kersec').passages;
  assert.deepEqual(
    [next.trip, next.destination, next.realtime],
    ['2-33620039@20261207', 'Kersec', true],
  );
  assert.equal(gladys.fake.lastState(`${GARES_T1}:wait`), Math.floor((next.at - NOW) / MINUTE));
  assert.equal(gladys.fake.lastState(`${GARES_T1}:next`), '2 → Kersec · 5 min');
  assert.equal(gladys.fake.lastState(`${GARES_T1}:delay`), 0);
  // The last bus 2 towards Kersec tonight: no following one.
  assert.equal(gladys.fake.lastState(`${GARES_T1}:following`), undefined);
  // Le Port: the 1 towards Clinique Océane, a minute late, then the 2.
  assert.equal(
    gladys.fake.lastState(`${REPUBLIQUE}:next`),
    '1 → Clinique Océane · 5 min (+1 min de retard)',
  );
  assert.equal(gladys.fake.lastState(`${REPUBLIQUE}:following`), 6);
  // The bus gets four minutes late.
  api.state.tripUpdates = encodeFeed({
    timestamp: (NOW + MINUTE) / 1000,
    tripUpdates: [updateOf(next, { delay: 4 })],
  });
  clock.now += MINUTE;
  await app.readStops();
  assert.equal(gladys.fake.lastState(`${GARES_T1}:delay`), 4);
  assert.match(gladys.fake.lastState(`${GARES_T1}:next`), /\(\+4 min de retard\)$/);
});

test('departure soon: fired close to its mark, once, between two readings too', async (t) => {
  // The last 2 towards Kersec tonight, announced 25 minutes ahead at the
  // first reading (a baseline: nothing fires).
  const { gladys, app, api, clock } = await startApp({
    config: { stop_1: 'République', stop_1_line: '2', stop_1_direction: 'Kersec', language: 'en' },
    tripUpdates: encodeFeed({
      tripUpdates: [
        {
          tripId: '2-33620039',
          startDate: '20261207',
          routeId: '2',
          stops: [{ stopId: '603', time: (NOW + 25 * MINUTE) / 1000 }],
        },
      ],
    }),
  });
  t.after(() => gladys.fake.shutdown());
  const [passage] = app.getSnapshot('republique_2_kersec').passages;
  assert.equal(passage.trip, '2-33620039@20261207');
  clock.now += MINUTE;
  const at = clock.now + 12 * MINUTE;
  api.state.tripUpdates = encodeFeed({
    timestamp: clock.now / 1000,
    tripUpdates: [updateOf(passage, { delay: (at - passage.scheduled) / MINUTE })],
  });
  await app.readStops({ force: true });
  const ours = () =>
    eventsOf(gladys, TRIGGERS.DEPARTURE_SOON).filter(
      (event) => event.data.time === formatTime(at, TZ),
    );
  assert.deepEqual(ours(), []);
  // Seven minutes later, without a reading: the 5-minute mark (between readings).
  clock.now += 7 * MINUTE + 10000;
  await app.checkReminders();
  assert.deepEqual(
    ours().map((event) => [event.data.minutes, event.data.line, event.data.destination]),
    [['5', '2', 'Kersec']],
  );
  assert.equal(ours()[0].data.stop, `${PREFIX}:stop:republique_2_kersec`);
  assert.match(
    ours()[0].data.summary,
    new RegExp(`^2 towards Kersec leaves République in 5 min \\(${formatTime(at, TZ)}`),
  );
  await app.checkReminders();
  await app.readStops({ force: true });
  assert.equal(ours().length, 1);
});

test('departure cancelled: fired once per trip of the next hour, kept across a restart', async (t) => {
  const path = storePath();
  const config = { stop_1: 'République', stop_1_line: '2', language: 'fr' };
  const { gladys, app, api, clock } = await startApp({ config, path });
  t.after(() => gladys.fake.shutdown());
  const passage = app
    .getSnapshot('republique_2')
    .passages.filter((entry) => entry.destination === 'Kersec')[0];
  assert.equal(formatTime(passage.scheduled, TZ), '20:20');
  api.state.tripUpdates = encodeFeed({ tripUpdates: [updateOf(passage, { cancelled: true })] });
  await app.readStops({ force: true });
  await app.readStops({ force: true });
  const cancelled = eventsOf(gladys, TRIGGERS.DEPARTURE_CANCELLED);
  assert.deepEqual(
    cancelled.map((event) => [event.data.line, event.data.time, event.data.stop]),
    [['2', '20:20', `${PREFIX}:stop:republique_2`]],
  );
  assert.equal(cancelled[0].data.summary, 'Le 2 de 20:20 vers Kersec à République est supprimé.');
  // Left out of the waits; the route has no other trip tonight, so the
  // widget shows no row for it (a route without a trip that runs is no row).
  const widget = await gladys.fake.widgetGet(WIDGETS.DEPARTURES, { settings: {}, language: 'fr' });
  assert.deepEqual(
    widget.data.content.components[2].items
      .filter((item) => item.label === '2 → Kersec')
      .map((item) => [item.value, item.color]),
    [],
  );
  // A restart on the same /data: nothing replayed, nothing downloaded again.
  const second = createFakeGladys({ config });
  t.after(() => second.fake.shutdown());
  const calls = api.calls.length;
  clock.now += MINUTE;
  const restarted = createApp(second, {
    fetch: api,
    ...URLS,
    storePath: path,
    now: () => clock.now,
    timeZone: TZ,
    timers: false,
    logger: silent,
  });
  await second.connect();
  await restarted.whenReady();
  await restarted.readStops({ force: true });
  assert.deepEqual(eventsOf(second, TRIGGERS.DEPARTURE_CANCELLED), []);
  assert.deepEqual(
    api.calls.slice(calls).map((call) => call.path),
    [TRIP_UPDATES_URL, TRIP_UPDATES_URL],
  );
});

test('a platform skipped at the first reading: a cancelled passage, a baseline', async (t) => {
  // No platform of these stops is skipped in the reading of the fixtures:
  // the 1 towards Clinique Océane skipping République (a diversion), by
  // hand, written like Kicéo writes it (no time, the service day).
  const { gladys, app } = await startApp({
    config: {
      stop_1: 'République',
      stop_1_line: '1',
      stop_1_direction: 'Clinique',
      language: 'fr',
    },
    tripUpdates: encodeFeed({
      tripUpdates: [
        {
          tripId: '2-19136521',
          startDate: '20261207',
          routeId: '1',
          stops: [{ stopId: '605', skipped: true }],
        },
      ],
    }),
  });
  t.after(() => gladys.fake.shutdown());
  const stop = `${PREFIX}:stop:republique_1_clinique`;
  await created(gladys, stop);
  assert.deepEqual(
    app
      .getSnapshot('republique_1_clinique')
      .passages.map((p) => [p.destination, formatTime(p.scheduled, TZ), p.cancelled]),
    [['Clinique Océane', '20:20', true]],
  );
  // Left out of the waits: it was the last bus of the evening.
  assert.equal(gladys.fake.lastState(`${stop}:next`), 'Aucun passage annoncé');
  // Already cancelled at the first reading: no event.
  await app.readStops({ force: true });
  assert.deepEqual(eventsOf(gladys, TRIGGERS.DEPARTURE_CANCELLED), []);
});

test('without an estimate: the timetable, said so, no delay published', async (t) => {
  const { gladys, app, api } = await startApp({
    config: {
      stop_1: 'République',
      stop_1_line: '2',
      stop_1_direction: 'Kersec',
      language: 'fr',
    },
  });
  t.after(() => gladys.fake.shutdown());
  const stop = `${PREFIX}:stop:republique_2_kersec`;
  await created(gladys, stop);
  const delays = () =>
    gladys.fake.states.filter((state) => state.device_feature_external_id === `${stop}:delay`)
      .length;
  const published = delays();
  assert.equal(published, 1);
  api.state.tripUpdates = encodeFeed({ tripUpdates: [] });
  await app.readStops({ force: true });
  assert.equal(gladys.fake.lastState(`${stop}:next`), '2 → Kersec · 6 min (théorique)');
  assert.equal(delays(), published);
});

test('one request for every stop; quiet stops every 10 minutes', async (t) => {
  const { gladys, app, clock } = await startApp({
    config: {
      stop_1: 'République',
      stop_2: 'Le Port',
      stop_2_line: '1',
      interval: '30',
      added_stops: [
        { stop: 'gare-sncf-sud', line: '', direction: '' },
        { stop: 'republique', line: '19', direction: '' },
      ],
    },
  });
  t.after(() => gladys.fake.shutdown());
  assert.equal(app.getStops().length, 4);
  // The stored route id "19" is the line 6a.
  assert.equal(app.getStops()[3].name, 'République (6a)');
  const before = realtimeReads(app);
  clock.now += 31 * 1000;
  await app.readStops();
  assert.equal(realtimeReads(app), before + 1, 'four devices, one request');
  // The 7 leaves Gare SNCF Sud tomorrow only: read every 10 minutes.
  const quietStop = await startApp({
    config: { stop_1: 'Gare SNCF Sud', stop_1_line: '7' },
  });
  t.after(() => quietStop.gladys.fake.shutdown());
  const quiet = realtimeReads(quietStop.app);
  quietStop.clock.now += MINUTE;
  await quietStop.app.readStops();
  assert.equal(realtimeReads(quietStop.app), quiet);
  quietStop.clock.now += IDLE_INTERVAL_MS;
  await quietStop.app.readStops();
  assert.equal(realtimeReads(quietStop.app), quiet + 1);
});

test('the open data down: a clear status; without real time, the timetable', async (t) => {
  const { gladys, app, api, clock } = await startApp();
  t.after(() => gladys.fake.shutdown());
  await created(gladys, GARES_T1);
  api.state.fail = 503;
  clock.now += 2 * MINUTE;
  await app.readStops();
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.match(gladys.fake.connectionStatus.message.en, /do not answer \(trip_updates: HTTP 503\)/);
  // The timetable kept in /data still gives the departures.
  assert.match(gladys.fake.lastState(`${GARES_T1}:next`), /\(théorique\)$/);
  api.state.fail = null;
  clock.now += 2 * MINUTE;
  await app.readStops();
  assert.equal(gladys.fake.connectionStatus.connected, true);
  assert.doesNotMatch(gladys.fake.lastState(`${GARES_T1}:next`), /théorique/);
  // The real time alone failing (the timetable is kept): the status says it,
  // the timetable meanwhile.
  api.state.failRealtime = 502;
  clock.now += 2 * MINUTE;
  await app.readStops();
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.match(gladys.fake.lastState(`${GARES_T1}:next`), /\(théorique\)$/);
});

test('widgets: followed stops, a typed stop; valid in every language', async (t) => {
  const { gladys } = await startApp();
  t.after(() => gladys.fake.shutdown());
  for (const language of ['en', 'fr', 'de', 'es']) {
    const answers = [
      await gladys.fake.widgetGet(WIDGETS.DEPARTURES, { settings: {}, language }),
      await gladys.fake.widgetGet(WIDGETS.DEPARTURES, {
        settings: { stops: [GARES_T1, REPUBLIQUE] },
        language,
      }),
      await gladys.fake.widgetGet(WIDGETS.DEPARTURES, {
        settings: { stop_name: 'République', line: '1' },
        language,
      }),
    ];
    for (const answer of answers) {
      assert.equal(answer.success, true);
      assert.deepEqual(validateWidgetContent(answer.data.content), [], language);
    }
  }
  const typed = await gladys.fake.widgetGet(WIDGETS.DEPARTURES, {
    settings: { stop_name: 'République', line: '1' },
    language: 'fr',
  });
  const [heading, , status] = typed.data.content.components;
  assert.equal(heading.text, 'République (1)');
  assert.deepEqual(
    status.items.map((item) => [item.label, item.value]),
    [
      ['1 → Cliscouët', '5 min'],
      ['1 → Clinique Océane', '6 min'],
      ['1 → Cassard', 'demain 06:40'],
    ],
  );
  const unknown = await gladys.fake.widgetGet(WIDGETS.DEPARTURES, {
    settings: { stop_name: 'République', line: 'Z9' },
    language: 'en',
  });
  assert.equal(unknown.data.content.components[0].text, 'Unknown or ambiguous: Z9.');
});

test('scene action: the next departures of a stop', async (t) => {
  const { gladys } = await startApp();
  t.after(() => gladys.fake.shutdown());
  const next = await gladys.fake.sceneAction(SCENE_ACTIONS.GET_NEXT_DEPARTURES, {
    stop: REPUBLIQUE,
  });
  assert.equal(next.success, true);
  const { outputs } = next.data;
  assert.deepEqual(
    [outputs.found, outputs.line, outputs.destination, outputs.minutes, outputs.realtime],
    [true, '1', 'Clinique Océane', 5, true],
  );
  assert.equal(outputs.delay_minutes, 1);
  // The 2 towards P+R Ouest follows.
  assert.equal(
    outputs.summary,
    'Prochain passage à Le Port : 1 vers Clinique Océane dans 5 min. Le suivant dans 6 min.',
  );
  // No device given: the first stop.
  const first = await gladys.fake.sceneAction(SCENE_ACTIONS.GET_NEXT_DEPARTURES, {});
  assert.equal(first.data.outputs.stop_name, 'République (2 → Kersec)');
  assert.deepEqual(Object.values(SCENE_ACTIONS), ['get_next_departures']);
});

test('configuration actions: test, find a stop, diagnostic', async (t) => {
  const { gladys, api } = await startApp();
  t.after(() => gladys.fake.shutdown());
  const tested = await gladys.fake.action(ACTIONS.TEST_CONNECTION);
  assert.equal(tested.success, true);
  const fr = tested.data.message.fr;
  assert.match(fr, /^Open data Kicéo joint : 7 lignes, 157 arrêts/);
  assert.match(fr, /République \(2 → Kersec\) : \d+ passage\(s\), prochain 2 dans 5 min/);
  assert.match(fr, /Le Port : 6 passage\(s\), prochain 1 dans 5 min/);
  assert.match(fr, /inconnu ou ambigu : Nulle part$/);
  // The timetable asked again with If-Modified-Since: a 304.
  const gtfs = api.calls.filter((call) => call.path === GTFS_URL);
  assert.equal(gtfs.length, 2);
  assert.equal(gtfs[1].headers['if-modified-since'], GTFS_LAST_MODIFIED);
  const found = await gladys.fake.action(ACTIONS.SEARCH_STOP, { query: 'le port' });
  const text = found.data.message.fr;
  assert.match(text, /^Saisissez le nom/);
  // The short ids of the platforms, the lines in the order of the network.
  assert.match(text, /\n• Le Port \[585, 586, 587, 588\] → 1, 2, 5, 11$/);
  const short = await gladys.fake.action(ACTIONS.SEARCH_STOP, { query: 'r' });
  assert.match(short.data.message.en, /at least two letters/);
  const none = await gladys.fake.action(ACTIONS.SEARCH_STOP, { query: 'zzz' });
  assert.equal(none.data.message.en, 'No stop matches "zzz".');
  const diagnostic = await gladys.fake.action(ACTIONS.DIAGNOSTIC);
  assert.match(diagnostic.data.message.en, /Kicéo diagnostic/);
});

test('test the connection: the open data unreachable', async (t) => {
  const { gladys, api } = await startApp();
  t.after(() => gladys.fake.shutdown());
  api.state.fail = 'network';
  const tested = await gladys.fake.action(ACTIONS.TEST_CONNECTION);
  // The timetable kept answers for the lines and stops; the real time says
  // the failure.
  assert.match(tested.data.message.fr, /^Open data Kicéo joint : 7 lignes, 157 arrêts · /);
  assert.match(
    tested.data.message.fr,
    / · Open data Kicéo : l’open data du réseau Kicéo ne répond pas · /,
  );
  assert.match(tested.data.message.en, /Kicéo open data: the open data of Kicéo do not answer/);
});

test('add, list and remove stops with the buttons, beyond the three of the form', async (t) => {
  const { gladys, app } = await startApp();
  t.after(() => gladys.fake.shutdown());
  const added = await gladys.fake.action(ACTIONS.ADD_STOP, {
    stop: 'gare sud',
    line: 'ligne 6a',
  });
  assert.match(added.data.message.en, /^Stop added: Gare SNCF Sud \(6a\)\. 3 stop\(s\)/);
  // Stored as resolved: the stop code and the route id of the 6a.
  assert.deepEqual(gladys.fake.config.added_stops, [
    { stop: 'gare-sncf-sud', line: '19', direction: '' },
  ]);
  assert.ok(
    gladys.fake.discoveredDevices.some(
      (device) => device.external_id === `${PREFIX}:stop:gare-sncf-sud_6a`,
    ),
  );
  const snapshot = app.getSnapshot('gare-sncf-sud_6a');
  assert.ok(snapshot.passages.length > 0);
  assert.ok(snapshot.passages.every((p) => p.lineId === '19' && p.line === '6a'));
  const again = await gladys.fake.action(ACTIONS.ADD_STOP, { stop: 'Gare SNCF Sud', line: '6a' });
  assert.match(again.data.message.en, /already followed/);
  const unknown = await gladys.fake.action(ACTIONS.ADD_STOP, { stop: 'Nowhere' });
  assert.equal(unknown.data.message.en, 'Unknown or ambiguous: Nowhere.');
  const list = await gladys.fake.action(ACTIONS.LIST_STOPS);
  assert.equal(
    list.data.message.fr,
    '4 arrêt(s) suivi(s) :\n' +
      '1. République (2 → Kersec) (formulaire, arrêt 1)\n' +
      '2. Le Port (formulaire, arrêt 2)\n' +
      '3. Nulle part (formulaire, arrêt 3, inconnu ou ambigu)\n' +
      '4. Gare SNCF Sud (6a)',
  );
  const inForm = await gladys.fake.action(ACTIONS.REMOVE_STOP, { stop: '2' });
  assert.match(inForm.data.message.en, /is stop 2 of the form/);
  const removed = await gladys.fake.action(ACTIONS.REMOVE_STOP, { stop: '4' });
  assert.match(removed.data.message.en, /^Stop removed: Gare SNCF Sud \(6a\)/);
  assert.deepEqual(gladys.fake.config.added_stops, []);
  assert.equal(app.getStops().length, 2);
});
