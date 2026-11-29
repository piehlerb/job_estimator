import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Lead, LeadStage } from '../types/index.js';
import {
  buildToContactReport,
  buildToContactRows,
  filterToContactRows,
  hasLeadResponded,
  matchesToContactDue,
} from './leadToContactReport.js';

// Built from local components so calendar-day assertions hold in any timezone
function localIso(y: number, m: number, d: number, h = 12): string {
  return new Date(y, m - 1, d, h).toISOString();
}

const now = new Date(2026, 10, 29, 15); // Nov 29 2026, 3 PM local

function lead(id: string, stage: LeadStage, created: string, contacts: string[] = [], extra: Partial<Lead> = {}): Lead {
  return {
    id,
    name: id,
    firstSeenAt: created,
    stage,
    createdAt: created,
    updatedAt: created,
    contactLog: contacts.length
      ? contacts.map((at, index) => ({ id: `${id}-${index}`, channel: index % 2 ? 'text' : 'call', at }))
      : null,
    ...extra,
  };
}

const ids = (rows: { lead: Lead }[]) => rows.map((row) => row.lead.id);

const leads = [
  lead('fresh', 'New', localIso(2026, 11, 29, 9)),
  lead('attempted', 'Contact Attempted', localIso(2026, 11, 20), [localIso(2026, 11, 21), localIso(2026, 11, 27)]),
  lead('ghosted', 'Lost', localIso(2026, 10, 1), [localIso(2026, 10, 5)], { dispositionReason: 'Unresponsive' }),
  lead('oldNew', 'New', localIso(2026, 11, 1)),
  lead('engaged', 'Engaged', localIso(2026, 11, 10), [localIso(2026, 11, 28)]),
  lead('quoted', 'Quoted', localIso(2026, 11, 5), [localIso(2026, 11, 12)]),
  lead('lostPrice', 'Lost', localIso(2026, 10, 15), [localIso(2026, 10, 20)], { dispositionReason: 'Price/Budget' }),
  lead('dq', 'Disqualified', localIso(2026, 11, 28)),
  lead('gone', 'New', localIso(2026, 11, 28), [], { deleted: true }),
];

describe('hasLeadResponded', () => {
  test('stages before Engaged have not responded', () => {
    assert.equal(hasLeadResponded({ stage: 'New' }), false);
    assert.equal(hasLeadResponded({ stage: 'Contact Attempted' }), false);
  });

  test('Engaged and later have responded', () => {
    for (const stage of ['Engaged', 'Call Booked', 'Estimate Booked', 'Estimate Completed', 'Quoted', 'Won'] as LeadStage[]) {
      assert.equal(hasLeadResponded({ stage }), true, stage);
    }
  });

  test('a Lost lead responded unless it was lost as Unresponsive', () => {
    assert.equal(hasLeadResponded({ stage: 'Lost', dispositionReason: 'Price/Budget' }), true);
    assert.equal(hasLeadResponded({ stage: 'Lost' }), true);
    assert.equal(hasLeadResponded({ stage: 'Lost', dispositionReason: 'Unresponsive' }), false);
  });
});

describe('buildToContactReport', () => {
  test('never includes disqualified or deleted leads', () => {
    const all = ids(buildToContactReport(leads, { now }));
    assert.ok(!all.includes('dq'));
    assert.ok(!all.includes('gone'));
    assert.equal(all.length, 7);
  });

  test('splits leads by whether they have responded', () => {
    assert.deepEqual(ids(buildToContactReport(leads, { now, group: 'not-responded' })).sort(), [
      'attempted',
      'fresh',
      'ghosted',
      'oldNew',
    ]);
    assert.deepEqual(ids(buildToContactReport(leads, { now, group: 'responded' })).sort(), ['engaged', 'lostPrice', 'quoted']);
  });

  test('sorts by lead created date either way', () => {
    const group = 'not-responded';
    assert.deepEqual(ids(buildToContactReport(leads, { now, group, sort: 'created-newest' })), [
      'fresh',
      'attempted',
      'oldNew',
      'ghosted',
    ]);
    assert.deepEqual(ids(buildToContactReport(leads, { now, group, sort: 'created-oldest' })), [
      'ghosted',
      'oldNew',
      'attempted',
      'fresh',
    ]);
  });

  test('longest since contact puts never-contacted leads first, oldest lead first among them', () => {
    assert.deepEqual(ids(buildToContactReport(leads, { now, group: 'not-responded', sort: 'contact-longest' })), [
      'oldNew',
      'fresh',
      'ghosted',
      'attempted',
    ]);
  });

  test('most recent contact puts never-contacted leads last', () => {
    assert.deepEqual(ids(buildToContactReport(leads, { now, group: 'responded', sort: 'contact-recent' })), [
      'engaged',
      'quoted',
      'lostPrice',
    ]);
    assert.deepEqual(ids(buildToContactReport(leads, { now, group: 'not-responded', sort: 'contact-recent' })), [
      'attempted',
      'ghosted',
      'oldNew',
      'fresh',
    ]);
  });

  test('a stage filter can never bring back disqualified leads', () => {
    const rows = buildToContactReport(leads, { now, stages: new Set<LeadStage>(['Disqualified', 'Quoted']) });
    assert.deepEqual(ids(rows), ['quoted']);
  });

  test('filters by source, with an empty string meaning no source', () => {
    const sourced = [
      lead('google', 'New', localIso(2026, 11, 2), [], { source: 'Google' }),
      lead('padded', 'New', localIso(2026, 11, 3), [], { source: ' Google ' }),
      lead('blank', 'New', localIso(2026, 11, 4)),
    ];
    assert.deepEqual(ids(buildToContactReport(sourced, { now, source: 'Google', sort: 'created-oldest' })), ['google', 'padded']);
    assert.deepEqual(ids(buildToContactReport(sourced, { now, source: '' })), ['blank']);
  });

  test('carries days since the lead came in and since the last contact', () => {
    const rows = buildToContactRows(leads, now);
    const attempted = rows.find((row) => row.lead.id === 'attempted');
    assert.equal(attempted?.daysSinceCreated, 9);
    assert.equal(attempted?.daysSinceContact, 2);
    assert.equal(attempted?.responded, false);
    assert.equal(rows.find((row) => row.lead.id === 'fresh')?.daysSinceCreated, 0);
  });
});

describe('matchesToContactDue', () => {
  test('a day threshold keeps never-contacted leads and those last contacted at least that long ago', () => {
    assert.equal(matchesToContactDue({ daysSinceContact: undefined }, 3), true);
    assert.equal(matchesToContactDue({ daysSinceContact: 3 }, 3), true);
    assert.equal(matchesToContactDue({ daysSinceContact: 2 }, 3), false);
    assert.equal(matchesToContactDue({ daysSinceContact: 0 }, 1), false);
  });

  test("'never' keeps only leads nobody has called or texted", () => {
    assert.equal(matchesToContactDue({ daysSinceContact: undefined }, 'never'), true);
    assert.equal(matchesToContactDue({ daysSinceContact: 40 }, 'never'), false);
  });

  test('due filtering through the report', () => {
    const rows = filterToContactRows(buildToContactRows(leads, now), { group: 'not-responded', due: 7, sort: 'created-oldest' });
    assert.deepEqual(ids(rows), ['ghosted', 'oldNew', 'fresh']);
  });
});
