import { useMemo, useState } from 'react';
import { MessageSquare } from 'lucide-react';
import type { Lead, LeadStage } from '../types';
import { LEAD_STAGES } from '../lib/leadPipeline';
import { LEAD_CONTACT_REPORT_EXCLUDED_STAGES } from '../lib/leadContactReport';
import {
  buildToContactRows,
  filterToContactRows,
  LEAD_RESPONDED_STAGES,
  type ToContactDue,
  type ToContactGroup,
  type ToContactRow,
  type ToContactSort,
} from '../lib/leadToContactReport';
import { stageBadgeClass } from '../lib/leadStageStyles';
import { ContactCounts, LastContactedBadge, PhoneLink } from './LeadLastContactedReport';
import LeadNameLink from './LeadNameLink';

interface LeadToContactReportProps {
  leads: Lead[];
  /** Opens a lead; omitted when the viewer can't open the Leads page */
  onOpenLead?: (leadId: string) => void;
}

const REPORT_STAGES = LEAD_STAGES.filter((stage) => !LEAD_CONTACT_REPORT_EXCLUDED_STAGES.has(stage));

/** Stages a lead in each group can be at. Lost leads can be in either (Unresponsive ones haven't responded). */
const GROUP_STAGES: Record<ToContactGroup, LeadStage[]> = {
  'not-responded': REPORT_STAGES.filter((stage) => !LEAD_RESPONDED_STAGES.has(stage) || stage === 'Lost'),
  responded: REPORT_STAGES.filter((stage) => LEAD_RESPONDED_STAGES.has(stage)),
};

const GROUPS: { id: ToContactGroup; label: string; hint: string }[] = [
  { id: 'not-responded', label: "Haven't responded", hint: 'New, Contact Attempted, or Lost as Unresponsive' },
  { id: 'responded', label: 'Have responded', hint: 'Engaged or further along' },
];

const SORTS: { id: ToContactSort; label: string }[] = [
  { id: 'created-newest', label: 'Newest lead first' },
  { id: 'created-oldest', label: 'Oldest lead first' },
  { id: 'contact-longest', label: 'Longest since contact' },
  { id: 'contact-recent', label: 'Most recent contact' },
];

const DUE_OPTIONS: { value: string; due: ToContactDue; label: string }[] = [
  { value: 'any', due: 'any', label: 'Any time' },
  { value: 'never', due: 'never', label: 'Never contacted' },
  { value: '1', due: 1, label: 'Not contacted today' },
  { value: '3', due: 3, label: '3+ days ago or never' },
  { value: '7', due: 7, label: '7+ days ago or never' },
  { value: '14', due: 14, label: '14+ days ago or never' },
];

const ALL_SOURCES = '__all__';
const NO_SOURCE = '__none__';

function leadName(lead: Lead): string {
  return lead.name?.trim() || lead.phone || lead.email || 'Unknown lead';
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function ageLabel(days: number): string {
  if (days === 0) return 'Came in today';
  if (days === 1) return '1 day old';
  return `${days} days old`;
}

function TextLink({ phone }: { phone?: string }) {
  if (!phone) return null;
  return (
    <a
      href={`sms:${phone}`}
      className="inline-flex items-center gap-1 text-xs text-slate-500 underline-offset-2 hover:text-[#4d7820] hover:underline"
      title="Text this lead"
    >
      <MessageSquare size={12} aria-hidden="true" />
      Text
    </a>
  );
}

function StageBadge({ stage }: { stage: LeadStage }) {
  return (
    <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${stageBadgeClass(stage)}`}>{stage}</span>
  );
}

function CreatedCell({ row }: { row: ToContactRow }) {
  return (
    <>
      <p className="whitespace-nowrap text-sm text-slate-700">{formatDateTime(row.lead.createdAt)}</p>
      <p className="mt-0.5 text-xs text-slate-500">{ageLabel(row.daysSinceCreated)}</p>
    </>
  );
}

export default function LeadToContactReport({ leads, onOpenLead }: LeadToContactReportProps) {
  const [group, setGroup] = useState<ToContactGroup>('not-responded');
  // Fresh leads want speed; leads already talking want whoever has waited longest
  const [sortByGroup, setSortByGroup] = useState<Record<ToContactGroup, ToContactSort>>({
    'not-responded': 'created-newest',
    responded: 'contact-longest',
  });
  const [dueValue, setDueValue] = useState('any');
  const [source, setSource] = useState(ALL_SOURCES);
  const [hiddenStages, setHiddenStages] = useState<Set<LeadStage>>(() => new Set());

  const sort = sortByGroup[group];
  const due = DUE_OPTIONS.find((option) => option.value === dueValue)?.due ?? 'any';
  const groupStages = GROUP_STAGES[group];

  const allRows = useMemo(() => buildToContactRows(leads), [leads]);

  const groupCounts = useMemo(() => {
    const counts: Record<ToContactGroup, number> = { 'not-responded': 0, responded: 0 };
    allRows.forEach((row) => counts[row.responded ? 'responded' : 'not-responded']++);
    return counts;
  }, [allRows]);

  const groupRows = useMemo(() => filterToContactRows(allRows, { group, sort }), [allRows, group, sort]);

  const sources = useMemo(() => {
    const names = new Set<string>();
    let hasBlank = false;
    groupRows.forEach((row) => {
      const name = row.lead.source?.trim();
      if (name) names.add(name);
      else hasBlank = true;
    });
    return { names: [...names].sort((a, b) => a.localeCompare(b)), hasBlank };
  }, [groupRows]);

  const stageCounts = useMemo(() => {
    const counts = new Map<LeadStage, number>();
    groupRows.forEach((row) => counts.set(row.lead.stage, (counts.get(row.lead.stage) || 0) + 1));
    return counts;
  }, [groupRows]);

  const rows = useMemo(() => {
    const stages = new Set(groupStages.filter((stage) => !hiddenStages.has(stage)));
    const sourceFilter = source === ALL_SOURCES ? undefined : source === NO_SOURCE ? '' : source;
    return filterToContactRows(groupRows, { stages, source: sourceFilter, due, sort });
  }, [groupRows, groupStages, hiddenStages, source, due, sort]);

  const totals = useMemo(() => {
    let never = 0;
    let overWeek = 0;
    let withinWeek = 0;
    rows.forEach((row) => {
      if (row.daysSinceContact === undefined) never++;
      else if (row.daysSinceContact > 7) overWeek++;
      else withinWeek++;
    });
    return { never, overWeek, withinWeek };
  }, [rows]);

  const toggleStage = (stage: LeadStage) => {
    setHiddenStages((current) => {
      const next = new Set(current);
      if (next.has(stage)) next.delete(stage);
      else next.add(stage);
      return next;
    });
  };

  const visibleStageCount = groupStages.filter((stage) => !hiddenStages.has(stage)).length;
  const allStagesShown = visibleStageCount === groupStages.length;
  const sourceMissing =
    source !== ALL_SOURCES && (source === NO_SOURCE ? !sources.hasBlank : !sources.names.includes(source));
  const filtersActive = dueValue !== 'any' || source !== ALL_SOURCES || !allStagesShown;

  const resetFilters = () => {
    setDueValue('any');
    setSource(ALL_SOURCES);
    setHiddenStages(new Set());
  };

  const selectClass =
    'rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus:border-gf-lime focus:outline-none focus:ring-2 focus:ring-gf-lime/40';

  return (
    <section className="space-y-4 sm:space-y-6">
      <div className="border-b border-slate-200 pb-4 sm:flex sm:items-end sm:justify-between sm:gap-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#4d7820]">Lead follow-up</p>
          <h2 className="mt-1 text-xl font-bold text-slate-900">To Contact</h2>
          <p className="mt-1 text-sm text-slate-600">
            Leads that aren't disqualified, split by whether they've responded yet.
          </p>
        </div>
        <div className="mt-3 text-right sm:mt-0">
          <p className="text-2xl font-bold tabular-nums text-slate-900">{rows.length}</p>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Leads shown</p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:gap-4" role="tablist" aria-label="Response status">
        {GROUPS.map(({ id, label, hint }) => {
          const active = group === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setGroup(id)}
              className={`rounded-xl border p-3 text-left transition-colors sm:p-4 ${
                active
                  ? 'border-gf-lime bg-white shadow-sm ring-1 ring-gf-lime'
                  : 'border-slate-200 bg-slate-50 hover:border-slate-300 hover:bg-white'
              }`}
            >
              <p className={`text-xl font-bold tabular-nums sm:text-2xl ${active ? 'text-slate-900' : 'text-slate-500'}`}>
                {groupCounts[id]}
              </p>
              <p className={`mt-0.5 text-sm font-semibold ${active ? 'text-slate-900' : 'text-slate-600'}`}>{label}</p>
              <p className="mt-0.5 hidden text-xs text-slate-500 sm:block">{hint}</p>
            </button>
          );
        })}
      </div>

      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3 sm:p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-semibold text-slate-700">Sort</span>
            <select
              value={sort}
              onChange={(event) => setSortByGroup((current) => ({ ...current, [group]: event.target.value as ToContactSort }))}
              className={selectClass}
            >
              {SORTS.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-semibold text-slate-700">Last contacted</span>
            <select value={dueValue} onChange={(event) => setDueValue(event.target.value)} className={selectClass}>
              {DUE_OPTIONS.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-semibold text-slate-700">Source</span>
            <select value={source} onChange={(event) => setSource(event.target.value)} className={selectClass}>
              <option value={ALL_SOURCES}>All sources</option>
              {sources.names.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
              {sources.hasBlank && <option value={NO_SOURCE}>No source</option>}
              {sourceMissing && <option value={source}>{source === NO_SOURCE ? 'No source' : source} (none here)</option>}
            </select>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs font-semibold text-slate-700">Stages</span>
          {groupStages.map((stage) => {
            const active = !hiddenStages.has(stage);
            return (
              <button
                key={stage}
                type="button"
                onClick={() => toggleStage(stage)}
                aria-pressed={active}
                className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                  active
                    ? 'border-gf-lime bg-white text-slate-900'
                    : 'border-slate-200 bg-transparent text-slate-400 hover:text-slate-600'
                }`}
              >
                {stage} <span className="tabular-nums text-slate-400">{stageCounts.get(stage) || 0}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() =>
              setHiddenStages((current) => {
                const next = new Set(current);
                groupStages.forEach((stage) => (allStagesShown ? next.add(stage) : next.delete(stage)));
                return next;
              })
            }
            className="ml-1 text-xs font-semibold text-[#4d7820] hover:underline"
          >
            {allStagesShown ? 'Clear' : 'All'}
          </button>
          {filtersActive && (
            <button type="button" onClick={resetFilters} className="ml-auto text-xs font-semibold text-slate-500 hover:text-slate-800 hover:underline">
              Reset filters
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 sm:gap-4">
        {[
          { label: 'Never contacted', value: totals.never, tone: 'text-red-700' },
          { label: 'Over 7 days', value: totals.overWeek, tone: 'text-amber-700' },
          { label: 'Within 7 days', value: totals.withinWeek, tone: 'text-green-700' },
        ].map(({ label, value, tone }) => (
          <div key={label} className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
            <p className={`text-xl font-bold tabular-nums sm:text-2xl ${tone}`}>{value}</p>
            <p className="mt-0.5 text-xs text-slate-500">{label}</p>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
        {rows.length === 0 ? (
          <div className="px-5 py-10 text-center text-sm text-slate-500">
            {visibleStageCount === 0
              ? 'Pick at least one stage to see leads.'
              : groupRows.length === 0
                ? group === 'not-responded'
                  ? 'Every lead has responded.'
                  : 'No leads have responded yet.'
                : 'No leads match these filters.'}
          </div>
        ) : (
          <>
            {/* Phones: one card per lead */}
            <ul className="divide-y divide-slate-100 sm:hidden">
              {rows.map((row) => (
                <li key={row.lead.id} className="px-4 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <LeadNameLink leadId={row.lead.id} onOpenLead={onOpenLead} className="truncate">{leadName(row.lead)}</LeadNameLink>
                      <div className="flex flex-wrap items-center gap-x-3">
                        <PhoneLink phone={row.lead.phone} />
                        <TextLink phone={row.lead.phone} />
                      </div>
                    </div>
                    <LastContactedBadge row={row} />
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <StageBadge stage={row.lead.stage} />
                    <ContactCounts row={row} />
                    {row.lead.source && <span className="text-xs text-slate-500">{row.lead.source}</span>}
                  </div>
                  <p className="mt-1.5 text-xs text-slate-500">
                    Created {formatDateTime(row.lead.createdAt)} · {ageLabel(row.daysSinceCreated)}
                  </p>
                </li>
              ))}
            </ul>

            {/* Tablets and up: table */}
            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full text-left">
                <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-4 py-3 font-semibold sm:px-5">Lead</th>
                    <th className="px-4 py-3 font-semibold">Stage</th>
                    <th className="whitespace-nowrap px-4 py-3 font-semibold">Lead created</th>
                    <th className="whitespace-nowrap px-4 py-3 font-semibold">Last contacted</th>
                    <th className="whitespace-nowrap px-4 py-3 font-semibold">Calls · Texts</th>
                    <th className="hidden px-4 py-3 font-semibold sm:px-5 lg:table-cell">Source</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((row) => (
                    <tr key={row.lead.id} className="align-top transition-colors hover:bg-slate-50/80">
                      <td className="px-4 py-3 sm:px-5">
                        <LeadNameLink leadId={row.lead.id} onOpenLead={onOpenLead} className="whitespace-nowrap">{leadName(row.lead)}</LeadNameLink>
                        <div className="flex flex-wrap items-center gap-x-3">
                          <PhoneLink phone={row.lead.phone} />
                          <TextLink phone={row.lead.phone} />
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <StageBadge stage={row.lead.stage} />
                      </td>
                      <td className="px-4 py-3">
                        <CreatedCell row={row} />
                      </td>
                      <td className="px-4 py-3">
                        <LastContactedBadge row={row} />
                        {row.lastContactedAt && (
                          <p className="mt-1 whitespace-nowrap text-xs text-slate-500">{formatDateTime(row.lastContactedAt)}</p>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <ContactCounts row={row} />
                      </td>
                      <td className="hidden px-4 py-3 text-sm text-slate-600 sm:px-5 lg:table-cell">{row.lead.source || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
