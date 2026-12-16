/**
 * Smoke: EA-tagged directions stay private to viewers who have that EA.
 * Run: node scripts/test-signal-ea-scope.js
 */
const {
  filterSignalEventsByEaAccess,
  parseEaIds,
} = require('../api/_lib/signalAccess');

function assert(cond, msg) {
  if (!cond) {
    console.error('FAIL', msg);
    process.exit(1);
  }
}

const rows = [
  { id: '1', title: 'Broadcast', ea_id: null },
  { id: '2', title: 'TRILLIONS', ea_id: 'ea_trillions' },
  { id: '3', title: 'BULL', ea_id: 'ea_bull' },
  { id: '4', title: 'Mapped', eaId: 'ea_trillions' },
];

assert(parseEaIds('a,b a').join(',') === 'a,b', 'parseEaIds dedupes');
assert(parseEaIds(['x', '', 'x', 'y']).join(',') === 'x,y', 'parseEaIds array');

const none = filterSignalEventsByEaAccess(rows, { eaIds: [] });
assert(none.length === 1 && none[0].id === '1', 'no eaIds → broadcast only');

const bull = filterSignalEventsByEaAccess(rows, { eaIds: ['ea_bull'] });
assert(
  bull.map((r) => r.id).join(',') === '1,3',
  'bull viewer sees broadcast + BULL only',
);

const tri = filterSignalEventsByEaAccess(rows, {
  eaIds: ['ea_trillions'],
});
assert(
  tri.map((r) => r.id).join(',') === '1,2,4',
  'trillions viewer sees matching EA rows',
);

const all = filterSignalEventsByEaAccess(rows, { includeAll: true });
assert(all.length === 4, 'includeAll returns everything');

// Mukundi repro: mentor chose TRILLIONS; client only has BULL → hide TRILLIONS.
const mukundi = filterSignalEventsByEaAccess(rows, {
  eaIds: ['ea_bull'],
});
assert(
  !mukundi.some((r) => String(r.ea_id || r.eaId || '') === 'ea_trillions'),
  'Mukundi with BULL must not see TRILLIONS AI PRO signal',
);

console.log('OK signal EA scope filter');
