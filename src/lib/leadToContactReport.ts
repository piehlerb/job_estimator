import type { Lead, LeadStage } from '../types/index.js';
import { buildLeadContactReport, daysSinceLocalDay, type LeadContactReportRow } from './leadContactReport.js';

/**
 * The contact log only records calls and texts made *to* a lead, so whether a
 * lead has responded is read from its stage: anything past Contact Attempted
 * means they talked back. A lead closed as Lost because it was Unresponsive
 * never did.
 */
export const LEAD_RESPONDED_STAGES: ReadonlySet<LeadStage> = new Set<LeadStage>([
  'Engaged',
  'Call Booked',
  'Estimate Booked',
  'Estimate Completed',
  'Quoted',
  'Won',
  'Lost',
]);

export function hasLeadResponded(lead: Pick<Lead, 'stage' | 'dispositionReason'>): boolean {
  if (lead.stage === 'Lost' && lead.dispositionReason === 'Unresponsive') return false;
  return LEAD_RESPONDED_STAGES.has(lead.stage);
}

export type ToContactGroup = 'not-responded' | 'responded';

export type ToContactSort =
  /** Newest lead first */
  | 'created-newest'
  /** Oldest lead first */
  | 'created-oldest'
  /** Never-contacted leads first, then the longest since a call or text */
  | 'contact-longest'
  /** Most recently contacted first, never-contacted leads last */
  | 'contact-recent';

/**
 * 'any' keeps every lead; a number keeps leads never contacted plus those whose
 * last call or text was at least that many calendar days ago (1 = not today).
 */
export type ToContactDue = 'any' | 'never' | number;

export interface ToContactRow extends LeadContactReportRow {
  responded: boolean;
  /** Whole local calendar days since the lead came in (0 = today) */
  daysSinceCreated: number;
}

export interface ToContactOptions {
  group?: ToContactGroup;
  sort?: ToContactSort;
  due?: ToContactDue;
  stages?: ReadonlySet<LeadStage>;
  /** Lead source to keep; '' keeps leads with no source */
  source?: string;
  now?: Date;
}

/** Every lead that isn't disqualified or deleted, with its response status and contact summary */
export function buildToContactRows(leads: Lead[], now: Date = new Date()): ToContactRow[] {
  return buildLeadContactReport(leads, { now }).map((row) => ({
    ...row,
    responded: hasLeadResponded(row.lead),
    daysSinceCreated: daysSinceLocalDay(row.lead.createdAt, now),
  }));
}

export function matchesToContactDue(row: Pick<ToContactRow, 'daysSinceContact'>, due: ToContactDue): boolean {
  if (due === 'any') return true;
  if (row.daysSinceContact === undefined) return true;
  if (due === 'never') return false;
  return row.daysSinceContact >= due;
}

function time(value: string | undefined): number {
  const ms = value ? new Date(value).getTime() : NaN;
  return Number.isNaN(ms) ? 0 : ms;
}

function label(lead: Lead): string {
  return (lead.name?.trim() || lead.phone || lead.email || '').toLowerCase();
}

export function sortToContactRows(rows: ToContactRow[], sort: ToContactSort): ToContactRow[] {
  const byCreated = (a: ToContactRow, b: ToContactRow) => time(a.lead.createdAt) - time(b.lead.createdAt);
  const byName = (a: ToContactRow, b: ToContactRow) => label(a.lead).localeCompare(label(b.lead));

  return [...rows].sort((a, b) => {
    if (sort === 'created-newest') return -byCreated(a, b) || byName(a, b);
    if (sort === 'created-oldest') return byCreated(a, b) || byName(a, b);

    const aNever = !a.lastContactedAt;
    const bNever = !b.lastContactedAt;
    const longest = sort === 'contact-longest';
    if (aNever !== bNever) return (aNever ? -1 : 1) * (longest ? 1 : -1);
    if (!aNever) {
      const diff = time(a.lastContactedAt) - time(b.lastContactedAt);
      if (diff !== 0) return longest ? diff : -diff;
    }
    // Same contact time (or both never contacted): oldest lead has waited longest
    return byCreated(a, b) || byName(a, b);
  });
}

/** Apply the report's filters to rows from buildToContactRows, then sort them */
export function filterToContactRows(rows: ToContactRow[], options: Omit<ToContactOptions, 'now'> = {}): ToContactRow[] {
  const { group, sort = 'created-newest', due = 'any', stages, source } = options;
  const kept = rows.filter(
    (row) =>
      (!group || row.responded === (group === 'responded')) &&
      (!stages || stages.has(row.lead.stage)) &&
      (source === undefined || (row.lead.source?.trim() || '') === source) &&
      matchesToContactDue(row, due)
  );
  return sortToContactRows(kept, sort);
}

export function buildToContactReport(leads: Lead[], options: ToContactOptions = {}): ToContactRow[] {
  const { now = new Date(), ...filters } = options;
  return filterToContactRows(buildToContactRows(leads, now), filters);
}
