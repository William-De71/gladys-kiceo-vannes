// The traps of the Gladys core that the fake Gladys does not catch
// (community feedback, thread 11005): a device is only polled with
// should_poll AND poll_frequency, every feature needs min / max / read_only /
// has_feedback, a wrong category / type pair shows no icon nor label, and a
// single invalid field rejects the whole discovery batch.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import {
  DEVICE_FEATURE_CATEGORIES,
  DEVICE_FEATURE_TYPES,
  DEVICE_FEATURE_UNITS,
} from '@gladysassistant/integration-sdk';

import {
  stopKey,
  followedName,
  idsOf,
  parseExternalId,
  buildStopDevice,
  buildStopStates,
  DEVICE_TYPES,
} from '../src/device.js';
import { LANGUAGES } from '../src/i18n.js';
import { fakeGladys, NOW, TZ, passage } from './helpers/fixtures.js';

const REPUBLIQUE_2 = {
  stop: { code: 'republique', name: 'République' },
  line: { id: '2', name: '2', mode: 'bus' },
  direction: 'Kersec',
};
REPUBLIQUE_2.key = stopKey(REPUBLIQUE_2.stop, REPUBLIQUE_2.line, REPUBLIQUE_2.direction);
REPUBLIQUE_2.name = followedName(REPUBLIQUE_2);
const GARE = {
  stop: { code: 'gare-sncf-sud', name: 'Gare SNCF Sud' },
  line: null,
  direction: '',
};
GARE.key = stopKey(GARE.stop, null, '');
GARE.name = followedName(GARE);
// The line 6a is the route "19": the device uses its name.
const PORT_6A = {
  stop: { code: 'le-port', name: 'Le Port' },
  line: { id: '19', name: '6a', mode: 'bus' },
  direction: '',
};
PORT_6A.key = stopKey(PORT_6A.stop, PORT_6A.line, '');
PORT_6A.name = followedName(PORT_6A);
const PASSAGES = [
  passage({ time: '20:26', delay: 1 }),
  passage({ time: '20:41', delay: 0 }),
  passage({ time: '20:22', line: '6a', destination: 'P+R Ouest' }),
];
const forStop = (list) => list.filter((entry) => entry.lineId === '2').sort((a, b) => a.at - b.at);

const devices = (language) => [
  buildStopDevice(fakeGladys, REPUBLIQUE_2, language),
  buildStopDevice(fakeGladys, GARE, language),
  buildStopDevice(fakeGladys, PORT_6A, language),
];

// Pairs with an icon and a label in the Gladys front (front/src/utils/consts.js).
const PAIRS = [
  [DEVICE_FEATURE_CATEGORIES.TEXT, DEVICE_FEATURE_TYPES.TEXT.TEXT, undefined],
  [
    DEVICE_FEATURE_CATEGORIES.DURATION,
    DEVICE_FEATURE_TYPES.DURATION.INTEGER,
    DEVICE_FEATURE_UNITS.MINUTES,
  ],
];
test('devices are never polled by Gladys: the integration has its own timer', () => {
  for (const device of devices('en')) {
    assert.equal(device.should_poll, false, device.external_id);
    assert.equal(device.poll_frequency, undefined);
  }
});

test('every feature carries min, max, read_only and has_feedback, in every language', () => {
  for (const language of LANGUAGES) {
    for (const device of devices(language)) {
      for (const feature of device.features) {
        for (const key of ['min', 'max']) {
          assert.equal(typeof feature[key], 'number', `${feature.external_id}.${key}`);
        }
        assert.ok(feature.min <= feature.max, feature.external_id);
        assert.equal(feature.read_only, true, feature.external_id);
        assert.equal(feature.has_feedback, false, feature.external_id);
        assert.ok(feature.name.length > 0 && feature.name.length <= 255);
      }
      const names = new Set(device.features.map((feature) => feature.name));
      assert.equal(names.size, device.features.length, 'every feature has its own name');
    }
  }
});

test('category / type / unit pairs known to the Gladys front, from the SDK constants', () => {
  for (const feature of devices('en').flatMap((device) => device.features)) {
    assert.ok(
      PAIRS.some(
        ([category, type, unit]) =>
          feature.category === category && feature.type === type && feature.unit === unit,
      ),
      `${feature.external_id}: ${feature.category}/${feature.type}/${feature.unit}`,
    );
  }
});

test('ids from the code of the stop, the line name and the direction; read back', () => {
  const [republique, gare, port] = devices('fr');
  assert.equal(republique.external_id, 'ext:kiceo-vannes:stop:republique_2_kersec');
  assert.equal(republique.name, 'Kicéo République (2 → Kersec)');
  assert.equal(republique.model, 'Kicéo');
  assert.equal(gare.external_id, 'ext:kiceo-vannes:stop:gare-sncf-sud');
  assert.equal(gare.name, 'Kicéo Gare SNCF Sud');
  // The line name ("6a"), never the route id ("19").
  assert.deepEqual(
    [port.external_id, port.name],
    ['ext:kiceo-vannes:stop:le-port_6a', 'Kicéo Le Port (6a)'],
  );
  assert.deepEqual(parseExternalId('ext:kiceo-vannes:stop:gare-sncf-sud:wait'), {
    type: 'stop',
    key: 'gare-sncf-sud',
  });
  assert.deepEqual(parseExternalId('ext:kiceo-vannes:stop:le-port_6a'), {
    type: 'stop',
    key: 'le-port_6a',
  });
  // No line device: a line id is not ours.
  assert.equal(parseExternalId('ext:kiceo-vannes:line:t1'), null);
  assert.equal(parseExternalId('something'), null);
  // Other accents or case in the direction: the same device.
  assert.equal(stopKey(REPUBLIQUE_2.stop, REPUBLIQUE_2.line, 'KERSEC'), REPUBLIQUE_2.key);
  assert.deepEqual(
    republique.params.map((param) => [param.name, param.value]),
    [
      ['KICEO_STOP', 'République'],
      ['KICEO_LINE', '2'],
      ['KICEO_DIRECTION', 'Kersec'],
    ],
  );
  assert.deepEqual(
    gare.params.map((param) => param.name),
    ['KICEO_STOP'],
  );
});

test('stop states: the next passage, the two waits and the delay', () => {
  const states = buildStopStates(fakeGladys, REPUBLIQUE_2, forStop(PASSAGES), {
    language: 'fr',
    now: NOW,
    timeZone: TZ,
  });
  const byKey = Object.fromEntries(
    states.map((s) => [s.device_feature_external_id.split(':').pop(), s.state ?? s.text]),
  );
  // 20:13:47: the bus of 20:26, 1 min late (20:27), then the one of 20:41.
  assert.equal(byKey.wait, 13);
  assert.equal(byKey.following, 27);
  assert.equal(byKey.delay, 1);
  assert.equal(byKey.next, '2 → Kersec · 13 min (+1 min de retard)');
  // An early one counts 0.
  const early = buildStopStates(
    fakeGladys,
    REPUBLIQUE_2,
    [passage({ time: '20:36', delay: -10 })],
    {
      language: 'fr',
      now: NOW,
      timeZone: TZ,
    },
  );
  assert.equal(early.find((s) => s.device_feature_external_id.endsWith(':delay')).state, 0);
  // The timetable only: no delay published, the text says it.
  const scheduled = buildStopStates(
    fakeGladys,
    REPUBLIQUE_2,
    [passage({ time: '20:19', realtime: false })],
    { language: 'en', now: NOW, timeZone: TZ },
  );
  assert.deepEqual(
    scheduled.map((s) => s.device_feature_external_id.split(':').pop()),
    ['next', 'wait'],
  );
  assert.equal(scheduled[0].text, '2 → Kersec · 5 min (timetable)');
  // At 20:13, the first trip of the next service day (05:42 on the 8th) is
  // tomorrow on the clock.
  const morning = buildStopStates(
    fakeGladys,
    REPUBLIQUE_2,
    [passage({ time: '29:42', realtime: false })],
    { language: 'fr', now: NOW, timeZone: TZ },
  );
  assert.equal(morning[0].text, '2 → Kersec · demain 05:42 (théorique)');
  // Nothing announced: the waits are left untouched.
  const empty = buildStopStates(fakeGladys, GARE, [], { language: 'es', now: NOW });
  assert.deepEqual(
    empty.map((s) => s.text),
    ['Ningún paso anunciado'],
  );
});

test('the discovery batch and the states pass the checks of the fake host API', async (t) => {
  const gladys = createFakeGladys({});
  t.after(() => gladys.fake.shutdown());
  await gladys.connect();
  for (const language of LANGUAGES) {
    await gladys.publishDiscoveredDevices([
      buildStopDevice(gladys, REPUBLIQUE_2, language),
      buildStopDevice(gladys, PORT_6A, language),
    ]);
  }
  const [stop, other] = gladys.fake.discoveredDevices;
  await gladys.fake.deviceCreated(stop);
  await gladys.fake.deviceCreated(other);
  await gladys.publishStates(
    buildStopStates(gladys, REPUBLIQUE_2, forStop(PASSAGES), { language: 'en', now: NOW }),
  );
  assert.equal(idsOf(gladys, DEVICE_TYPES.STOP, REPUBLIQUE_2.key).device, stop.external_id);
  assert.equal(idsOf(gladys, DEVICE_TYPES.STOP, PORT_6A.key).device, other.external_id);
  assert.equal(gladys.fake.lastState(`${stop.external_id}:wait`), 13);
});
