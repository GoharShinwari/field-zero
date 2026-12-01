import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({
  server: { middlewareMode: true, ws: false },
  optimizeDeps: { noDiscovery: true },
  appType: 'custom',
});
const originalWindow = globalThis.window;

try {
  const { PlayNotices, playerFeedback } = await server.ssrLoadModule('/src/playFeedback.ts');
  const { parseControlBindings, controlCopy, logicalKey } = await server.ssrLoadModule('/src/controlBindings.ts');
  const { abilityHudControls, aimedHudControls, resolveAbilityHudControls } =
    await server.ssrLoadModule('/src/abilityHudControls.ts');
  const { ABILITY_CATALOG } = await server.ssrLoadModule('/src/config.ts');

  const timers = new Map();
  let nextTimer = 0;
  globalThis.window = {
    setTimeout(callback) { timers.set(++nextTimer, callback); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
  };
  const element = { dataset: {}, hidden: true, textContent: '' };
  const notices = new PlayNotices(element);
  notices.show('Cleared two placed items', 'confirmation', 0);
  notices.show('Arrived at Market Square', 'world', 100);
  notices.show('Not enough energy', 'warning', 200);
  notices.show('Out of water', 'warning', 450);
  notices.show('Not enough energy', 'warning', 750);
  assert.equal(element.textContent, 'Not enough energy');
  assert.equal(element.dataset.kind, 'warning');
  assert.equal(timers.size, 1);
  assert.equal(nextTimer, 3, 'duplicate and equal-priority notices should not extend the display');
  timers.get(nextTimer)();
  assert.equal(element.hidden, true);
  notices.show('Not enough energy', 'warning', 2700);
  assert.equal(element.hidden, true, 'a held input cannot immediately repeat an expired warning');
  notices.show('Not enough energy', 'warning', 3700);
  assert.equal(element.hidden, false);
  assert.equal(playerFeedback('NOT ENOUGH ROOM'), 'Not enough room');
  assert.equal(playerFeedback('Portal A closed'), 'Portal A closed');

  const layout = parseControlBindings({ activate: 'KeyI', interact: 'KeyI', view: 'KeyW' });
  assert.deepEqual(layout, { activate: 'KeyI', interact: 'KeyE', view: 'KeyV' });
  assert.equal(logicalKey('KeyI', layout), 'KeyQ');
  assert.equal(logicalKey('KeyQ', layout), '');
  assert.equal(logicalKey('Space', layout), 'Space');
  assert.equal(controlCopy('Hold Q to draw water', layout), 'Hold I to draw water');
  assert.deepEqual(Object.keys(abilityHudControls).sort(), ABILITY_CATALOG.filter((ability) => ability.available)
    .map((ability) => ability.id).sort(), 'every playable ability exposes controls during gameplay');
  const activeFlight = resolveAbilityHudControls('flight', aimedHudControls.flight);
  assert.ok(abilityHudControls.flight.some(([key, action]) => key === 'X' && action === 'Air brake'));
  assert.deepEqual(activeFlight, [['Q', 'End flight'], ...abilityHudControls.flight.slice(1)]);
  for (const [ability, context, expected] of [
    ['teleport', aimedHudControls.blink, ['G', 'Shift+Y']],
    ['fire', aimedHudControls.fireWave, ['X', 'Alt+LMB']],
    ['water', aimedHudControls.thaw, ['Alt+Wheel', 'RMB']],
    ['explosion', aimedHudControls.blast, ['X', '[ ]']],
    ['time', aimedHudControls.rewind, ['Wheel', 'Alt+X', 'Shift+X']],
    ['limitless', aimedHudControls.limitless, ['X', 'Alt+LMB', 'Q / 1–3']],
    ['clones', aimedHudControls.observe, ['N', 'X', '[ ]']],
  ]) {
    const controls = resolveAbilityHudControls(ability, context);
    assert.equal(controls.length, abilityHudControls[ability].length, `${ability} retains every control in context`);
    for (const key of expected) assert.ok(controls.some(([candidate]) => candidate === key), `${ability} retains ${key}`);
  }
  const [[releaseBlink]] = resolveAbilityHudControls('teleport', aimedHudControls.blink);
  assert.equal(controlCopy(releaseBlink, layout), 'Release I');
  console.log('Passed notice priority, deduplication, expiry, binding conflicts and full ability controls in context.');
} finally {
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
  await server.close();
}
