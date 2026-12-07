// The widget contents pass the validator of the SDK (what the core would
// drop or truncate), in every language.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateWidgetContent } from '@gladysassistant/integration-sdk';

import {
  buildDeparturesWidget,
  messageContent,
  readCount,
  routeValue,
  BOARD_COUNT,
  WIDGETS,
} from '../src/widgets.js';
import { LANGUAGES } from '../src/i18n.js';
import { NOW, TZ, passage, fixturePassages } from './helpers/fixtures.js';

const REPUBLIQUE = await fixturePassages('République');
const PORT = await fixturePassages('Le Port');

/**
 * @description Assert that the core would keep the content whole.
 * @param {object} content - The content.
 * @param {string} label - For the message.
 */
function assertValid(content, label) {
  assert.deepEqual(validateWidgetContent(content), [], label);
}

test('one widget only: the departures (Kicéo reads no traffic)', () => {
  assert.deepEqual(WIDGETS, { DEPARTURES: 'departures' });
});

test('departures widget: one compact row per route, soonest first, in every language', () => {
  for (const language of LANGUAGES) {
    const content = buildDeparturesWidget({
      title: 'République',
      passages: REPUBLIQUE,
      readAt: NOW,
      count: 6,
      language,
      now: NOW,
      timeZone: TZ,
    });
    assertValid(content, language);
    const [heading, caption, status] = content.components;
    assert.equal(heading.text, 'République');
    assert.match(caption.text, /^Kicéo · .*20:13/);
    assert.equal(status.items.length, 6);
  }
  // République: the last buses of the evening, then the first ones of the
  // next morning, with their day.
  const republique = buildDeparturesWidget({
    title: 'République',
    passages: REPUBLIQUE,
    readAt: NOW,
    count: 6,
    language: 'fr',
    now: NOW,
    timeZone: TZ,
  });
  assert.deepEqual(
    republique.components[2].items.map((item) => [item.label, item.value, item.color]),
    [
      ['2 → Kersec', '5 min', 'success'],
      ['1 → Cliscouët', '5 min', 'success'],
      ['1 → Clinique Océane', '6 min', 'success'],
      ['2 → P+R Ouest', '7 min', 'success'],
      ['5 → Quais de Séné', 'demain 06:32', 'success'],
      ['1 → Cassard', 'demain 06:40', 'success'],
    ],
  );
  // Le Port: the same lines, a minute later.
  const port = buildDeparturesWidget({
    title: 'Le Port',
    passages: PORT,
    readAt: NOW,
    count: 4,
    language: 'fr',
    now: NOW,
    timeZone: TZ,
  });
  assert.deepEqual(
    port.components[2].items.map((item) => [item.label, item.value, item.color]),
    [
      ['1 → Clinique Océane', '5 min', 'success'],
      ['2 → P+R Ouest', '6 min', 'success'],
      ['2 → Kersec', '6 min', 'success'],
      ['1 → Cliscouët', '6 min', 'success'],
    ],
  );
});

test('departures widget: a cancelled trip and a late one colour their row', () => {
  const passages = [
    passage({ time: '20:18', cancelled: true, trip: 'C1' }),
    passage({ time: '20:26', trip: 'C2' }),
    passage({ time: '20:16', line: '5', destination: 'Quais de Séné', delay: 6 }),
    passage({ time: '20:20', line: '7', destination: 'Saint-Avé Le Poteau' }),
  ].sort((a, b) => a.at - b.at);
  const content = buildDeparturesWidget({
    title: 'République',
    passages,
    readAt: NOW,
    count: 6,
    language: 'fr',
    now: NOW,
    timeZone: TZ,
  });
  assertValid(content, 'troubled');
  assert.deepEqual(
    content.components[2].items.map((item) => [item.label, item.value, item.color]),
    [
      ['7 → Saint-Avé Le Poteau', '6 min', 'success'],
      ['5 → Quais de Séné', '8 min', 'warning'],
      ['2 → Kersec', 'supprimé 20:18 · 12 min', 'warning'],
    ],
  );
});

test('departures widget: the two next trips, the cancellations of the hour, the colour of what is shown', () => {
  const rows = (passages) =>
    buildDeparturesWidget({
      title: 'République',
      passages: passages.sort((a, b) => a.at - b.at),
      readAt: NOW,
      count: 6,
      language: 'fr',
      now: NOW,
      timeZone: TZ,
    }).components[2].items.map((item) => [item.label, item.value, item.color]);
  // A short destination: room for two trips and a cancellation.
  const short = (fields) => passage({ line: '6a', destination: 'Cliscouët', ...fields });
  // A cancellation after the two next trips is shown: it explains the orange.
  assert.deepEqual(
    rows([
      short({ time: '20:20' }),
      short({ time: '20:30' }),
      short({ time: '20:40', cancelled: true }),
    ]),
    [['6a → Cliscouët', '6 min · 16 min · supprimé 20:40', 'warning']],
  );
  // A cancellation between two trips does not hide the second one.
  assert.deepEqual(
    rows([
      short({ time: '20:20' }),
      short({ time: '20:30', cancelled: true }),
      short({ time: '20:40' }),
    ]),
    [['6a → Cliscouët', '6 min · supprimé 20:30 · 26 min', 'warning']],
  );
  // Beyond the hour, the same service day: still two trips.
  assert.deepEqual(rows([short({ time: '21:33' }), short({ time: '21:42' })]), [
    ['6a → Cliscouët', '21:33 · 21:42', 'success'],
  ]);
  // Too long for one line: the trip after the next goes first, then the
  // latest cancellations; the next trip that runs always stays.
  const far = (fields) => passage({ line: '6a', destination: 'Clinique Océane', ...fields });
  assert.deepEqual(
    rows([
      far({ time: '20:17', cancelled: true }),
      far({ time: '20:18', cancelled: true }),
      far({ time: '20:21' }),
      far({ time: '20:35' }),
    ]),
    [['6a → Clinique Océane', 'supprimé 20:17 · 7 min', 'warning']],
  );
  // A row cut down to its next trip is no longer orange for what it hides.
  const longest = (fields) =>
    passage({
      line: '6a',
      destination: 'Arradon Médiathèque / Clinique Océane / Saint-Avé Le Poteau',
      ...fields,
    });
  assert.deepEqual(
    rows([longest({ time: '20:18', cancelled: true }), longest({ time: '20:21' })]).map(
      ([, value, color]) => [value, color],
    ),
    [['7 min', 'success']],
  );
});

test('departures widget: times beyond an hour, the next days, nothing announced', () => {
  const options = { language: 'en', now: NOW, timeZone: TZ };
  const late = [passage({ time: '20:20' }), passage({ time: '20:46', realtime: false })];
  assert.equal(routeValue(late, options), '6 min · 32 min');
  // Later today on the clock stays a plain time.
  assert.equal(routeValue([passage({ time: '21:42' })], options), '21:42');
  const timetable = (time) => passage({ time, realtime: false });
  assert.equal(routeValue([timetable('23:50')], options), '23:50');
  const sunday = buildDeparturesWidget({
    title: 'Kersec',
    passages: [timetable('29:55'), timetable('30:16')],
    readAt: NOW,
    count: 6,
    language: 'fr',
    now: NOW,
    timeZone: TZ,
  });
  assertValid(sunday, 'tomorrow');
  assert.equal(sunday.components[2].items[0].value, 'demain 05:55');
  assert.equal(routeValue([timetable('53:10')], options), 'Wed 05:10');
  const empty = buildDeparturesWidget({
    title: 'Kersec',
    passages: [],
    readAt: NOW,
    count: 6,
    language: 'de',
    now: NOW,
    timeZone: TZ,
  });
  assertValid(empty, 'empty');
  assert.equal(
    empty.components[1].text,
    'Keine Abfahrt angekündigt. Kicéo · aktualisiert um 20:13.',
  );
  assert.equal(empty.ttl_seconds, 300);
});

test('departures widget: several stops in one list, a row per stop then its routes', () => {
  const content = buildDeparturesWidget({
    boards: [
      {
        title: 'République',
        label: 'République',
        passages: REPUBLIQUE.filter((p) => p.lineId === '2'),
        readAt: NOW,
      },
      { title: 'Le Port', label: 'Le Port', passages: PORT, readAt: NOW - 60000 },
      { title: 'Clinique Océane', label: 'Clinique Océane', passages: [], readAt: NOW },
    ],
    count: 6,
    language: 'fr',
    now: NOW,
    timeZone: TZ,
  });
  assertValid(content, 'several');
  const [heading, caption, status] = content.components;
  assert.equal(heading.text, 'République · Le Port · Clinique Océane');
  assert.equal(caption.text, 'Kicéo');
  assert.equal(status.items[0].icon, 'map-pin');
  assert.equal(status.items[0].value, 'lu à 20:13');
  // Ten rows at most: each stop keeps its row, its routes share the rest.
  assert.deepEqual(
    status.items.map((item) => [item.label, item.value]),
    [
      ['République', 'lu à 20:13'],
      ['2 → Kersec', '5 min'],
      ['2 → P+R Ouest', '7 min'],
      ['Le Port', 'lu à 20:12'],
      ['1 → Clinique Océane', '5 min'],
      ['2 → P+R Ouest', '6 min'],
      ['Clinique Océane', 'Aucun passage annoncé'],
    ],
  );
  assert.ok(status.items.length <= 10);
});

test('messages and settings', () => {
  assertValid(messageContent('Hello'), 'message');
  assert.equal(readCount(undefined, BOARD_COUNT), BOARD_COUNT.default);
  assert.equal(readCount('99', BOARD_COUNT), BOARD_COUNT.max);
  assert.equal(readCount(0, BOARD_COUNT), BOARD_COUNT.min);
});
