import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { getAllAdSpend, getAllJobs, getAllLaborers, getAllLeadAppointments, getAllLeads, getCosts, getDefaultCosts, getPricing, getDefaultPricing, setAdSpend, deleteAdSpend, updateJob } from '../lib/db';
import { calculateJobOutputs, calculateActualCosts, getActualLaborerHours } from '../lib/calculations';
import { ActualCosts, AdSpend, Costs, Job, JobCalculation, JobStatus, Laborer, Lead, LeadAppointment, Pricing } from '../types';
import { loadAllHistoricalJobsFromSupabase } from '../lib/sync';
import ZipGeographyReport from '../components/ZipGeographyReport';
import LeadTrackingReport from '../components/LeadTrackingReport';
import LeadCreatedDateReport from '../components/LeadCreatedDateReport';
import LeadLastContactedReport from '../components/LeadLastContactedReport';
import LeadToContactReport from '../components/LeadToContactReport';
import SpreadRateReport from '../components/SpreadRateReport';
import { localToday, toLocalDateString } from '../lib/dateUtils';
import { useCanEdit } from '../hooks/useAreaAccess';

interface JobWithCalc {
  job: Job;
  calc: JobCalculation;
  mergedCosts: Costs;
  mergedPricing: Pricing;
  mergedLaborers: Laborer[];
}

interface TagAggregate {
  tag: string;
  jobs: number;
  won: number;
  verbal: number;
  pending: number;
  lost: number;
  totalPrice: number;
  totalCosts: number;
  totalMargin: number;
}

interface MonthlyWonRow {
  job: Job;
  calc: JobCalculation;
  estMargin: number;
  actuals: ActualCosts | null;
}

interface EmployeeJobHours {
  jobId: string;
  jobName: string;
  customerName?: string;
  installDate?: string;
  days: number;
  hours: number;
}

interface EmployeeHoursRow {
  laborerId: string;
  laborerName: string;
  totalHours: number;
  jobCount: number;
  jobs: EmployeeJobHours[];
}

const ALL_STATUSES: JobStatus[] = ['Pending', 'Verbal', 'Won', 'Lost'];
type DateRangePreset = 'all' | '30d' | '90d' | 'ytd' | 'custom';
type DateFieldMode = 'install' | 'created';
type ReportView = 'tags' | 'monthly-won' | 'employee-hours' | 'expenses' | 'spread-rates' | 'lead-tracking' | 'leads-by-created-date' | 'leads-last-contacted' | 'leads-to-contact' | 'zip-geography';

function getDefaultEmpStart() {
  const d = new Date();
  d.setDate(d.getDate() - 13);
  return toLocalDateString(d);
}

function getDefaultExpStart() {
  const d = new Date();
  return `${d.getFullYear()}-01-01`;
}

const REPORT_VIEWS: ReportView[] = ['tags', 'monthly-won', 'employee-hours', 'expenses', 'spread-rates', 'lead-tracking', 'leads-by-created-date', 'leads-last-contacted', 'leads-to-contact', 'zip-geography'];
const ACTIVE_VIEW_KEY = 'reporting.activeView';

// Remember the open report so coming back from a job or lead lands on the same tab
function readStoredView(): ReportView {
  try {
    const stored = sessionStorage.getItem(ACTIVE_VIEW_KEY);
    if (stored && (REPORT_VIEWS as string[]).includes(stored)) return stored as ReportView;
  } catch {
    // storage unavailable (private mode etc.)
  }
  return 'tags';
}

function storeView(view: ReportView) {
  try {
    sessionStorage.setItem(ACTIVE_VIEW_KEY, view);
  } catch {
    // storage unavailable (private mode etc.)
  }
}

interface ReportingProps {
  onEditJob: (id: string) => void;
  /** Opens a lead on the Leads page; omitted when the viewer can't open Leads */
  onOpenLead?: (id: string) => void;
}

export default function Reporting({ onEditJob, onOpenLead }: ReportingProps) {
  const canEditSpend = useCanEdit('reporting');
  const canEditJobs = useCanEdit('jobs');
  const [jobsWithCalc, setJobsWithCalc] = useState<JobWithCalc[]>([]);
  const [allLaborers, setAllLaborers] = useState<Laborer[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyMessage, setHistoryMessage] = useState('');
  const [activeView, setActiveViewState] = useState<ReportView>(readStoredView);
  const setActiveView = (view: ReportView) => {
    setActiveViewState(view);
    storeView(view);
  };

  // Tag report filters
  const [statusFilter, setStatusFilter] = useState<JobStatus[]>(['Pending', 'Verbal', 'Won', 'Lost']);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [tagMatchMode, setTagMatchMode] = useState<'any' | 'all'>('any');
  const [dateRangePreset, setDateRangePreset] = useState<DateRangePreset>('all');
  const [dateFieldMode, setDateFieldMode] = useState<DateFieldMode>('install');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');

  // Monthly won jobs month offset (0 = current month, -1 = last month, +1 = next month)
  const [monthOffset, setMonthOffset] = useState(0);

  // Employee hours date range
  const [empStartDate, setEmpStartDate] = useState(getDefaultEmpStart);
  const [empEndDate, setEmpEndDate] = useState(() => localToday());
  const [expandedLaborerIds, setExpandedLaborerIds] = useState<Set<string>>(new Set());

  // Expenses report date range (defaults to year-to-date)
  const [expStartDate, setExpStartDate] = useState(getDefaultExpStart);
  const [expEndDate, setExpEndDate] = useState(() => localToday());

  // Lead tracking data
  const [leads, setLeads] = useState<Lead[]>([]);
  const [leadAppointments, setLeadAppointments] = useState<LeadAppointment[]>([]);
  const [adSpendRecords, setAdSpendRecords] = useState<AdSpend[]>([]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [allJobs, currentCosts, currentPricing, laborers, allLeads, allAppointments, allAdSpend] = await Promise.all([
        getAllJobs(),
        getCosts(),
        getPricing(),
        getAllLaborers(),
        getAllLeads(),
        getAllLeadAppointments(),
        getAllAdSpend(),
      ]);
      setAllLaborers(laborers.filter((l) => !l.deleted));
      setLeads(allLeads);
      setLeadAppointments(allAppointments);
      setAdSpendRecords(allAdSpend);
      const costs = currentCosts || getDefaultCosts();
      const pricing = currentPricing || getDefaultPricing();

      const activeLaborers = laborers.filter((l) => !l.deleted);

      const withCalc = allJobs.map((job) => {
        const mergedCosts: Costs = {
          ...getDefaultCosts(),
          ...job.costsSnapshot,
          antiSlipCostPerGal: job.costsSnapshot.antiSlipCostPerGal ?? costs.antiSlipCostPerGal,
          abrasionResistanceCostPerGal: job.costsSnapshot.abrasionResistanceCostPerGal ?? costs.abrasionResistanceCostPerGal,
        };
        const mergedPricing: Pricing = job.pricingSnapshot
          ? { ...getDefaultPricing(), ...job.pricingSnapshot }
          : pricing;
        // Mirror JobForm: prefer current laborer rates; fall back to snapshot for deleted laborers
        const mergedLaborers: Laborer[] = [
          ...activeLaborers,
          ...job.laborersSnapshot.filter((sl) => !activeLaborers.some((al) => al.id === sl.id)),
        ];
        const calc = calculateJobOutputs(
          {
            floorFootage: job.floorFootage,
            verticalFootage: job.verticalFootage,
            crackFillFactor: job.crackFillFactor,
            travelDistance: job.travelDistance,
            installDate: job.installDate,
            installDays: job.installDays,
            jobHours: job.jobHours,
            totalPrice: job.totalPrice,
            products: job.products,
            includeBasecoatTint: job.includeBasecoatTint || false,
            includeTopcoatTint: job.includeTopcoatTint || false,
            antiSlip: job.antiSlip || false,
            abrasionResistance: job.abrasionResistance || false,
            cyclo1Topcoat: job.cyclo1Topcoat || false,
            cyclo1Coats: job.cyclo1Coats || 0,
            coatingRemoval: job.coatingRemoval || 'None',
            moistureMitigation: job.moistureMitigation || false,
            installSchedule: job.installSchedule,
            tags: job.tags,
            spreadRateOverrides: job.spreadRateOverrides,
          },
          job.systemSnapshot,
          mergedCosts,
          mergedLaborers,
          mergedPricing
        );
        return { job, calc, mergedCosts, mergedPricing, mergedLaborers };
      });

      setJobsWithCalc(withCalc);
    } catch (error) {
      console.error('Error loading reporting data:', error);
    } finally {
      setLoading(false);
    }
  }, []);

  const handleLoadFullHistory = useCallback(async () => {
    if (loadingHistory) return;

    setLoadingHistory(true);
    setHistoryMessage('');

    try {
      const result = await loadAllHistoricalJobsFromSupabase();

      if (result.errors.length > 0) {
        setHistoryMessage(result.errors[0]);
        return;
      }

      setHistoryMessage(`${result.recordsPulled} historical job${result.recordsPulled === 1 ? '' : 's'} loaded.`);
      await loadData();
    } finally {
      setLoadingHistory(false);
    }
  }, [loadData, loadingHistory]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const zipGeographyJobs = useMemo(
    () => jobsWithCalc.map(({ job }) => job),
    [jobsWithCalc]
  );

  // ==================== TAG REPORT ====================

  const availableTags = useMemo(() => {
    const tagSet = new Set<string>();
    jobsWithCalc.forEach(({ job }) => {
      (job.tags || []).forEach((tag) => tagSet.add(tag));
    });
    return Array.from(tagSet).sort((a, b) => a.localeCompare(b));
  }, [jobsWithCalc]);

  const filteredJobs = useMemo(() => {
    const today = new Date();
    const todayDateOnly = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const endOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999);

    const matchesDateRange = (job: Job) => {
      if (dateRangePreset === 'all') return true;
      const installDate = job.installDate;
      const createdAt = job.createdAt;

      const dateValue = dateFieldMode === 'install'
        ? (installDate ? `${installDate}T00:00:00` : '')
        : createdAt;
      if (!dateValue) return false;

      const selectedDate = new Date(dateValue);
      if (Number.isNaN(selectedDate.getTime())) return false;

      if (dateRangePreset === 'custom') {
        if (customStartDate) {
          const start = new Date(`${customStartDate}T00:00:00`);
          if (selectedDate < start) return false;
        }
        if (customEndDate) {
          const end = new Date(`${customEndDate}T23:59:59`);
          if (selectedDate > end) return false;
        }
        return true;
      }

      if (dateRangePreset === 'ytd') {
        const startOfYear = new Date(todayDateOnly.getFullYear(), 0, 1);
        return selectedDate >= startOfYear && selectedDate <= endOfToday;
      }

      const days = dateRangePreset === '30d' ? 30 : 90;
      const start = new Date(todayDateOnly);
      start.setDate(start.getDate() - days);
      return selectedDate >= start && selectedDate <= endOfToday;
    };

    let filtered = jobsWithCalc.filter(({ job }) =>
      statusFilter.includes(job.status) && matchesDateRange(job)
    );

    if (selectedTags.length > 0) {
      filtered = filtered.filter(({ job }) => {
        const jobTags = job.tags || [];
        if (tagMatchMode === 'all') {
          return selectedTags.every((tag) => jobTags.includes(tag));
        }
        return selectedTags.some((tag) => jobTags.includes(tag));
      });
    }

    return filtered;
  }, [jobsWithCalc, statusFilter, selectedTags, tagMatchMode, dateRangePreset, dateFieldMode, customStartDate, customEndDate]);

  const summary = useMemo(() => {
    const totals = filteredJobs.reduce((acc, { job, calc }) => {
      acc.totalPrice += job.totalPrice;
      acc.totalCosts += calc.totalCosts;
      acc.totalMargin += job.totalPrice - calc.totalCosts;
      return acc;
    }, { totalPrice: 0, totalCosts: 0, totalMargin: 0 });

    const marginPct = totals.totalPrice > 0 ? (totals.totalMargin / totals.totalPrice) * 100 : 0;

    return {
      totalJobs: filteredJobs.length,
      ...totals,
      marginPct,
    };
  }, [filteredJobs]);

  const tagAggregates = useMemo(() => {
    const map = new Map<string, TagAggregate>();
    const UNTAGGED = '(Untagged)';

    filteredJobs.forEach(({ job, calc }) => {
      const tags = job.tags || [];
      const tagsToProcess = tags.length > 0 ? tags : [UNTAGGED];

      tagsToProcess.forEach((tag) => {
        if (!map.has(tag)) {
          map.set(tag, {
            tag,
            jobs: 0,
            won: 0,
            verbal: 0,
            pending: 0,
            lost: 0,
            totalPrice: 0,
            totalCosts: 0,
            totalMargin: 0,
          });
        }

        const entry = map.get(tag)!;
        entry.jobs += 1;
        entry.totalPrice += job.totalPrice;
        entry.totalCosts += calc.totalCosts;
        entry.totalMargin += job.totalPrice - calc.totalCosts;

        if (job.status === 'Won') entry.won += 1;
        if (job.status === 'Verbal') entry.verbal += 1;
        if (job.status === 'Pending') entry.pending += 1;
        if (job.status === 'Lost') entry.lost += 1;
      });
    });

    const tagged = Array.from(map.values())
      .filter((a) => a.tag !== UNTAGGED)
      .sort((a, b) => b.totalPrice - a.totalPrice);
    const untagged = map.get(UNTAGGED);
    return untagged ? [...tagged, untagged] : tagged;
  }, [filteredJobs]);

  // ==================== MONTHLY WON JOBS ====================

  const monthlyWonData = useMemo((): MonthlyWonRow[] => {
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + monthOffset + 1, 0, 23, 59, 59);

    return jobsWithCalc
      .filter(({ job }) => {
        if (job.status !== 'Won' || !job.installDate) return false;
        const d = new Date(`${job.installDate}T00:00:00`);
        return d >= monthStart && d <= monthEnd;
      })
      .map(({ job, calc, mergedCosts, mergedPricing, mergedLaborers }) => {
        const estMargin = job.totalPrice - calc.totalCosts;

        let actuals: ActualCosts | null = null;
        if (job.actualInstallSchedule && job.actualInstallSchedule.length > 0) {
          actuals = calculateActualCosts(
            {
              actualSchedule: job.actualInstallSchedule,
              actualBaseCoatGallons: job.actualBaseCoatGallons || 0,
              actualTopCoatGallons: job.actualTopCoatGallons || 0,
              actualCyclo1Gallons: job.actualCyclo1Gallons || 0,
              actualTintOz: job.actualTintOz || 0,
              actualChipBoxes: job.actualChipBoxes || 0,
              actualCrackRepairOz: job.actualCrackRepairOz || 0,
              actualMoistureMitigationGallons: job.actualMoistureMitigationGallons || 0,
              chipBoxCost: job.systemSnapshot?.boxCost ?? 0,
              totalPrice: job.totalPrice,
              products: job.products,
              installDays: job.installDays,
              installDate: job.installDate,
              travelDistance: job.travelDistance,
              disableGasHeater: job.disableGasHeater,
            },
            mergedCosts,
            mergedPricing,
            mergedLaborers
          );
        }

        return { job, calc, estMargin, actuals };
      })
      .sort((a, b) => a.job.installDate.localeCompare(b.job.installDate));
  }, [jobsWithCalc, monthOffset]);

  const monthlyWonSummary = useMemo(() => {
    const jobCount = monthlyWonData.length;
    const totalRevenue = monthlyWonData.reduce((s, r) => s + r.job.totalPrice, 0);
    const totalEstMargin = monthlyWonData.reduce((s, r) => s + r.estMargin, 0);
    const jobsWithActuals = monthlyWonData.filter((r) => r.actuals !== null);
    const totalActualMargin = jobsWithActuals.reduce((s, r) => s + (r.actuals?.actualMargin ?? 0), 0);
    const estMarginPct = totalRevenue > 0 ? (totalEstMargin / totalRevenue) * 100 : 0;
    const actualRevenue = jobsWithActuals.reduce((s, r) => s + r.job.totalPrice, 0);
    const actualMarginPct = actualRevenue > 0 ? (totalActualMargin / actualRevenue) * 100 : 0;
    return { jobCount, totalRevenue, totalEstMargin, estMarginPct, jobsWithActuals: jobsWithActuals.length, totalActualMargin, actualMarginPct };
  }, [monthlyWonData]);

  // ==================== EMPLOYEE HOURS ====================

  const employeeHoursData = useMemo((): EmployeeHoursRow[] => {
    const start = empStartDate ? new Date(`${empStartDate}T00:00:00`) : null;
    const end = empEndDate ? new Date(`${empEndDate}T23:59:59`) : null;

    const map = new Map<string, { name: string; hours: number; jobs: Map<string, EmployeeJobHours> }>();

    jobsWithCalc.forEach(({ job }) => {
      if (job.status !== 'Won' || !job.installDate) return;
      const d = new Date(`${job.installDate}T00:00:00`);
      if (start && d < start) return;
      if (end && d > end) return;

      if (!job.actualInstallSchedule || job.actualInstallSchedule.length === 0) return;
      const schedule = job.actualInstallSchedule;

      schedule.forEach((day) => {
        day.laborerIds.forEach((laborerId) => {
          const laborer =
            job.laborersSnapshot.find((l) => l.id === laborerId) ??
            allLaborers.find((l) => l.id === laborerId);
          const name = laborer?.name ?? `Unknown (${laborerId.slice(0, 8)})`;

          if (!map.has(laborerId)) {
            map.set(laborerId, { name, hours: 0, jobs: new Map() });
          }
          const entry = map.get(laborerId)!;
          const dayHours = getActualLaborerHours(day, laborerId);
          entry.hours += dayHours;

          if (!entry.jobs.has(job.id)) {
            entry.jobs.set(job.id, {
              jobId: job.id,
              jobName: job.name,
              customerName: job.customerName,
              installDate: job.installDate,
              days: 0,
              hours: 0,
            });
          }
          const jobEntry = entry.jobs.get(job.id)!;
          jobEntry.days += 1;
          jobEntry.hours += dayHours;
        });
      });
    });

    return Array.from(map.entries())
      .map(([laborerId, data]) => ({
        laborerId,
        laborerName: data.name,
        totalHours: data.hours,
        jobCount: data.jobs.size,
        jobs: Array.from(data.jobs.values()).sort((a, b) => b.hours - a.hours),
      }))
      .sort((a, b) => b.totalHours - a.totalHours);
  }, [jobsWithCalc, allLaborers, empStartDate, empEndDate]);

  const empTotals = useMemo(() => ({
    totalHours: employeeHoursData.reduce((s, r) => s + r.totalHours, 0),
    uniqueJobs: new Set(employeeHoursData.flatMap((r) => r.jobs.map((j) => j.jobId))).size,
  }), [employeeHoursData]);

  const toggleLaborerExpanded = useCallback((laborerId: string) => {
    setExpandedLaborerIds((prev) => {
      const next = new Set(prev);
      if (next.has(laborerId)) next.delete(laborerId);
      else next.add(laborerId);
      return next;
    });
  }, []);

  // ==================== EXPENSES ====================

  const expensesData = useMemo(() => {
    const start = expStartDate ? new Date(`${expStartDate}T00:00:00`) : null;
    const end = expEndDate ? new Date(`${expEndDate}T23:59:59`) : null;

    const categories: { label: string; field: keyof ActualCosts }[] = [
      { label: 'Chip', field: 'actualChipCost' },
      { label: 'Base Coat', field: 'actualBaseCost' },
      { label: 'Top Coat', field: 'actualTopCost' },
      { label: 'Cyclo 1', field: 'actualCyclo1Cost' },
      { label: 'Tint', field: 'actualTintCost' },
      { label: 'Crack Repair', field: 'actualCrackRepairCost' },
      { label: 'Moisture Mitigation', field: 'actualMoistureMitigationCost' },
      { label: 'Gas – Generator', field: 'actualGasGeneratorCost' },
      { label: 'Gas – Heater', field: 'actualGasHeaterCost' },
      { label: 'Gas – Travel', field: 'actualGasTravelCost' },
      { label: 'Labor', field: 'actualLaborCost' },
      { label: 'Consumables', field: 'actualConsumablesCost' },
      { label: 'Shipping', field: 'actualShippingCost' },
      { label: 'Royalty', field: 'actualRoyaltyCost' },
      { label: 'Adjustments', field: 'actualExpenseAdjustment' },
    ];

    const totals = new Map<string, number>(categories.map((c) => [c.field, 0]));
    let jobCount = 0;

    jobsWithCalc.forEach(({ job, mergedCosts, mergedPricing, mergedLaborers }) => {
      if (job.status !== 'Won' || !job.installDate) return;
      const d = new Date(`${job.installDate}T00:00:00`);
      if (start && d < start) return;
      if (end && d > end) return;
      if (!job.actualInstallSchedule || job.actualInstallSchedule.length === 0) return;

      const actuals = calculateActualCosts(
        {
          actualSchedule: job.actualInstallSchedule,
          actualBaseCoatGallons: job.actualBaseCoatGallons || 0,
          actualTopCoatGallons: job.actualTopCoatGallons || 0,
          actualCyclo1Gallons: job.actualCyclo1Gallons || 0,
          actualTintOz: job.actualTintOz || 0,
          actualChipBoxes: job.actualChipBoxes || 0,
          actualCrackRepairOz: job.actualCrackRepairOz || 0,
          actualMoistureMitigationGallons: job.actualMoistureMitigationGallons || 0,
          chipBoxCost: job.systemSnapshot?.boxCost ?? 0,
          totalPrice: job.totalPrice,
          products: job.products,
          installDays: job.installDays,
          installDate: job.installDate,
          travelDistance: job.travelDistance,
          disableGasHeater: job.disableGasHeater,
          actualExpenseAdjustment: job.actualExpenseAdjustment,
        },
        mergedCosts,
        mergedPricing,
        mergedLaborers
      );

      jobCount += 1;
      categories.forEach(({ field }) => {
        totals.set(field, (totals.get(field) ?? 0) + actuals[field]);
      });
    });

    const rows = categories.map(({ label, field }) => ({
      label,
      field,
      total: totals.get(field) ?? 0,
    }));
    const grandTotal = rows.reduce((s, r) => s + r.total, 0);

    return { rows, grandTotal, jobCount };
  }, [jobsWithCalc, expStartDate, expEndDate]);

  // ==================== LEAD TRACKING ====================

  // One source's spend for a month; null removes it. Errors propagate to the editor.
  const handleSaveSpend = async (month: string, source: string, amount: number | null) => {
    if (!canEditSpend) return;
    const existing = adSpendRecords.find((r) => !r.deleted && r.month === month && (r.source?.trim() ?? '') === source.trim());
    if (amount === null) {
      if (!existing) return;
      await deleteAdSpend(existing.id);
      setAdSpendRecords((prev) => prev.filter((r) => r.id !== existing.id));
      return;
    }
    const saved = await setAdSpend(month, source, amount);
    setAdSpendRecords((prev) => [...prev.filter((r) => r.id !== saved.id), saved]);
  };

  // ==================== SPREAD RATES ====================

  // Flip a job's "ignore in spread report" flag and save it on the job
  const handleToggleSpreadExclude = async (job: Job) => {
    const updated: Job = {
      ...job,
      excludeFromSpreadReport: job.excludeFromSpreadReport ? undefined : true,
      updatedAt: new Date().toISOString(),
      synced: false,
    };
    await updateJob(updated);
    setJobsWithCalc((prev) => prev.map((row) => (row.job.id === job.id ? { ...row, job: updated } : row)));
  };

  // ==================== HANDLERS ====================

  const handleStatusToggle = (status: JobStatus) => {
    setStatusFilter((prev) => {
      if (prev.includes(status)) {
        if (prev.length === 1) return prev;
        return prev.filter((s) => s !== status);
      }
      return [...prev, status];
    });
  };

  const handleTagToggle = (tag: string) => {
    setSelectedTags((prev) => (
      prev.includes(tag)
        ? prev.filter((t) => t !== tag)
        : [...prev, tag]
    ));
  };

  const formatCurrency = (value: number) => (
    new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value)
  );

  const selectedMonth = useMemo(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() + monthOffset, 1);
  }, [monthOffset]);
  const currentMonthLabel = selectedMonth.toLocaleString('default', { month: 'long', year: 'numeric' });

  // ==================== RENDER ====================

  return (
    <div className="p-3 sm:p-4 md:p-6 lg:p-8 max-w-7xl mx-auto">
      <div className="mb-4 sm:mb-6">
        <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">Reporting</h1>
        <p className="text-sm sm:text-base text-slate-600 mt-1">Reports and analytics</p>
      </div>

      <div className="mb-4 sm:mb-6 flex flex-col sm:flex-row sm:items-center gap-2">
        <button
          type="button"
          onClick={handleLoadFullHistory}
          disabled={loadingHistory}
          className="inline-flex items-center justify-center px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 disabled:cursor-not-allowed"
        >
          {loadingHistory ? 'Loading History...' : 'Load Full Job History'}
        </button>
        {historyMessage && (
          <p className="text-xs text-slate-500">{historyMessage}</p>
        )}
      </div>

      {/* Tab Navigation */}
      <div className="flex flex-wrap gap-1 mb-4 sm:mb-6 bg-slate-100 p-1 rounded-lg w-fit">
        {([
          { id: 'tags', label: 'Tag Report' },
          { id: 'monthly-won', label: 'Monthly Won Jobs' },
          { id: 'employee-hours', label: 'Employee Hours' },
          { id: 'expenses', label: 'Expenses' },
          { id: 'spread-rates', label: 'Spread Rates' },
          { id: 'lead-tracking', label: 'Lead Tracking' },
          { id: 'leads-by-created-date', label: 'Leads by Date' },
          { id: 'leads-last-contacted', label: 'Last Contacted' },
          { id: 'leads-to-contact', label: 'To Contact' },
          { id: 'zip-geography', label: 'ZIP Geography' },
        ] as { id: ReportView; label: string }[]).map(({ id, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveView(id)}
            className={`px-3 sm:px-4 py-1.5 sm:py-2 rounded-md text-xs sm:text-sm font-medium transition-colors ${
              activeView === id
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-8 text-center text-slate-600">
          Loading reports...
        </div>
      ) : (
        <>
          {/* ===== TAG REPORT ===== */}
          {activeView === 'tags' && (
            <>
              <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 sm:p-4 md:p-6 mb-4 sm:mb-6">
                <div className="flex flex-col gap-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    <label className="text-xs sm:text-sm text-slate-600 font-medium">Status:</label>
                    {ALL_STATUSES.map((status) => (
                      <button
                        key={status}
                        type="button"
                        onClick={() => handleStatusToggle(status)}
                        className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                          statusFilter.includes(status) ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-500'
                        }`}
                      >
                        {status}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
                    <label className="text-xs sm:text-sm text-slate-600 font-medium">Date Range:</label>
                    <select
                      value={dateFieldMode}
                      onChange={(e) => setDateFieldMode(e.target.value as DateFieldMode)}
                      className="px-2 sm:px-3 py-1.5 sm:py-2 border border-slate-300 rounded-lg text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-gf-lime"
                    >
                      <option value="install">Install Date</option>
                      <option value="created">Created Date</option>
                    </select>
                    <select
                      value={dateRangePreset}
                      onChange={(e) => setDateRangePreset(e.target.value as DateRangePreset)}
                      className="px-2 sm:px-3 py-1.5 sm:py-2 border border-slate-300 rounded-lg text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-gf-lime"
                    >
                      <option value="all">All Time</option>
                      <option value="30d">Last 30 Days</option>
                      <option value="90d">Last 90 Days</option>
                      <option value="ytd">Year to Date</option>
                      <option value="custom">Custom</option>
                    </select>
                    {dateRangePreset === 'custom' && (
                      <>
                        <input
                          type="date"
                          value={customStartDate}
                          onChange={(e) => setCustomStartDate(e.target.value)}
                          className="px-2 sm:px-3 py-1.5 sm:py-2 border border-slate-300 rounded-lg text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-gf-lime"
                        />
                        <input
                          type="date"
                          value={customEndDate}
                          onChange={(e) => setCustomEndDate(e.target.value)}
                          className="px-2 sm:px-3 py-1.5 sm:py-2 border border-slate-300 rounded-lg text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-gf-lime"
                        />
                      </>
                    )}
                  </div>

                  {availableTags.length > 0 && (
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <label className="text-xs sm:text-sm text-slate-600 font-medium">Tag Match:</label>
                        <button
                          type="button"
                          onClick={() => setTagMatchMode('any')}
                          className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                            tagMatchMode === 'any' ? 'bg-green-100 text-green-800' : 'bg-slate-100 text-slate-500'
                          }`}
                        >
                          Any
                        </button>
                        <button
                          type="button"
                          onClick={() => setTagMatchMode('all')}
                          className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                            tagMatchMode === 'all' ? 'bg-green-100 text-green-800' : 'bg-slate-100 text-slate-500'
                          }`}
                        >
                          All
                        </button>
                        {selectedTags.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setSelectedTags([])}
                            className="px-2.5 py-1 rounded-full text-xs font-medium bg-slate-100 text-slate-600 hover:bg-slate-200 transition-colors"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {availableTags.map((tag) => (
                          <button
                            key={tag}
                            type="button"
                            onClick={() => handleTagToggle(tag)}
                            className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                              selectedTags.includes(tag)
                                ? 'bg-indigo-100 text-indigo-800'
                                : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                            }`}
                          >
                            {tag}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-4 sm:mb-6">
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 sm:p-4">
                  <p className="text-xs text-slate-500">Jobs</p>
                  <p className="text-xl sm:text-2xl font-bold text-slate-900">{summary.totalJobs}</p>
                </div>
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 sm:p-4">
                  <p className="text-xs text-slate-500">Total Revenue</p>
                  <p className="text-xl sm:text-2xl font-bold text-slate-900">{formatCurrency(summary.totalPrice)}</p>
                </div>
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 sm:p-4">
                  <p className="text-xs text-slate-500">Total Margin</p>
                  <p className="text-xl sm:text-2xl font-bold text-green-600">{formatCurrency(summary.totalMargin)}</p>
                </div>
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 sm:p-4">
                  <p className="text-xs text-slate-500">Margin %</p>
                  <p className="text-xl sm:text-2xl font-bold text-green-600">{summary.marginPct.toFixed(1)}%</p>
                </div>
              </div>

              <div className="bg-white rounded-lg shadow-sm border border-slate-200 overflow-hidden">
                <div className="p-3 sm:p-4 md:p-6 border-b border-slate-200">
                  <h3 className="text-base sm:text-lg font-semibold text-slate-900">By Tag</h3>
                </div>

                {tagAggregates.length === 0 ? (
                  <div className="p-6 sm:p-8 text-center text-slate-600 text-sm sm:text-base">
                    No jobs match the current filters.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200">
                          <th className="px-4 lg:px-6 py-3 text-left text-sm font-semibold text-slate-700">Tag</th>
                          <th className="px-4 lg:px-6 py-3 text-right text-sm font-semibold text-slate-700">Jobs</th>
                          <th className="px-4 lg:px-6 py-3 text-right text-sm font-semibold text-slate-700">Won</th>
                          <th className="px-4 lg:px-6 py-3 text-right text-sm font-semibold text-slate-700">Verbal</th>
                          <th className="px-4 lg:px-6 py-3 text-right text-sm font-semibold text-slate-700">Pending</th>
                          <th className="px-4 lg:px-6 py-3 text-right text-sm font-semibold text-slate-700">Lost</th>
                          <th className="px-4 lg:px-6 py-3 text-right text-sm font-semibold text-slate-700">Revenue</th>
                          <th className="px-4 lg:px-6 py-3 text-right text-sm font-semibold text-slate-700">Margin</th>
                          <th className="px-4 lg:px-6 py-3 text-right text-sm font-semibold text-slate-700">Margin %</th>
                        </tr>
                      </thead>
                      <tbody>
                        {tagAggregates.map((row) => {
                          const marginPct = row.totalPrice > 0 ? (row.totalMargin / row.totalPrice) * 100 : 0;
                          const isUntagged = row.tag === '(Untagged)';
                          return (
                            <tr key={row.tag} className={`border-b border-slate-200 ${isUntagged ? 'bg-slate-50' : ''}`}>
                              <td className={`px-4 lg:px-6 py-4 text-sm font-medium ${isUntagged ? 'text-slate-400 italic' : 'text-slate-900'}`}>{row.tag}</td>
                              <td className="px-4 lg:px-6 py-4 text-sm text-right text-slate-700">{row.jobs}</td>
                              <td className="px-4 lg:px-6 py-4 text-sm text-right text-green-700">{row.won}</td>
                              <td className="px-4 lg:px-6 py-4 text-sm text-right text-blue-700">{row.verbal}</td>
                              <td className="px-4 lg:px-6 py-4 text-sm text-right text-amber-700">{row.pending}</td>
                              <td className="px-4 lg:px-6 py-4 text-sm text-right text-red-700">{row.lost}</td>
                              <td className="px-4 lg:px-6 py-4 text-sm text-right text-slate-700">{formatCurrency(row.totalPrice)}</td>
                              <td className="px-4 lg:px-6 py-4 text-sm text-right text-green-700">{formatCurrency(row.totalMargin)}</td>
                              <td className="px-4 lg:px-6 py-4 text-sm text-right text-green-700">{marginPct.toFixed(1)}%</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

          {/* ===== MONTHLY WON JOBS ===== */}
          {activeView === 'monthly-won' && (
            <>
              <div className="mb-4 sm:mb-6">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setMonthOffset((prev) => prev - 1)}
                    className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 transition-colors"
                    aria-label="Previous month"
                  >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" /></svg>
                  </button>
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg sm:text-xl font-semibold text-slate-900">{currentMonthLabel}</h2>
                    {monthOffset !== 0 && (
                      <button
                        type="button"
                        onClick={() => setMonthOffset(0)}
                        className="px-2 py-0.5 text-xs font-medium bg-slate-100 text-slate-600 hover:bg-slate-200 rounded-full transition-colors"
                      >
                        Today
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setMonthOffset((prev) => prev + 1)}
                    className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 transition-colors"
                    aria-label="Next month"
                  >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" /></svg>
                  </button>
                </div>
                <p className="text-sm text-slate-500 mt-0.5">Won jobs with install date in {monthOffset === 0 ? 'the current month' : currentMonthLabel}</p>
              </div>

              {/* Summary cards */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-4 sm:mb-6">
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 sm:p-4">
                  <p className="text-xs text-slate-500">Jobs Won</p>
                  <p className="text-xl sm:text-2xl font-bold text-slate-900">{monthlyWonSummary.jobCount}</p>
                </div>
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 sm:p-4">
                  <p className="text-xs text-slate-500">Total Revenue</p>
                  <p className="text-xl sm:text-2xl font-bold text-slate-900">{formatCurrency(monthlyWonSummary.totalRevenue)}</p>
                </div>
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 sm:p-4">
                  <p className="text-xs text-slate-500">Est. Margin</p>
                  <p className="text-xl sm:text-2xl font-bold text-green-600">{formatCurrency(monthlyWonSummary.totalEstMargin)}</p>
                  <p className="text-xs text-slate-400 mt-0.5">{monthlyWonSummary.estMarginPct.toFixed(1)}%</p>
                </div>
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 sm:p-4">
                  <p className="text-xs text-slate-500">Actual Margin</p>
                  {monthlyWonSummary.jobsWithActuals > 0 ? (
                    <>
                      <p className="text-xl sm:text-2xl font-bold text-green-600">{formatCurrency(monthlyWonSummary.totalActualMargin)}</p>
                      <p className="text-xs text-slate-400 mt-0.5">{monthlyWonSummary.actualMarginPct.toFixed(1)}% · {monthlyWonSummary.jobsWithActuals} of {monthlyWonSummary.jobCount} jobs</p>
                    </>
                  ) : (
                    <>
                      <p className="text-xl sm:text-2xl font-bold text-slate-300">—</p>
                      <p className="text-xs text-slate-400 mt-0.5">No actuals recorded</p>
                    </>
                  )}
                </div>
              </div>

              {/* Jobs table */}
              <div className="bg-white rounded-lg shadow-sm border border-slate-200 overflow-hidden">
                <div className="p-3 sm:p-4 border-b border-slate-200">
                  <h3 className="text-base font-semibold text-slate-900">Job Detail</h3>
                </div>
                {monthlyWonData.length === 0 ? (
                  <div className="p-6 sm:p-8 text-center text-slate-600 text-sm">
                    No won jobs with an install date in {currentMonthLabel}.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200">
                          <th className="px-4 py-3 text-left text-sm font-semibold text-slate-700">Job</th>
                          <th className="px-4 py-3 text-left text-sm font-semibold text-slate-700">Install Date</th>
                          <th className="px-4 py-3 text-right text-sm font-semibold text-slate-700">Revenue</th>
                          <th className="px-4 py-3 text-right text-sm font-semibold text-slate-700">Est. Costs</th>
                          <th className="px-4 py-3 text-right text-sm font-semibold text-slate-700">Est. Margin</th>
                          <th className="px-4 py-3 text-right text-sm font-semibold text-slate-700">Est. Margin %</th>
                          <th className="px-4 py-3 text-right text-sm font-semibold text-slate-700">Actual Margin</th>
                          <th className="px-4 py-3 text-right text-sm font-semibold text-slate-700">Actual Margin %</th>
                        </tr>
                      </thead>
                      <tbody>
                        {monthlyWonData.map(({ job, calc, estMargin, actuals }) => {
                          const estPct = job.totalPrice > 0 ? (estMargin / job.totalPrice) * 100 : 0;
                          return (
                            <tr
                              key={job.id}
                              className="border-b border-slate-200 hover:bg-slate-50 cursor-pointer"
                              onClick={() => onEditJob(job.id)}
                            >
                              <td className="px-4 py-3 text-sm font-medium text-gf-dark-green hover:underline">{job.name}</td>
                              <td className="px-4 py-3 text-sm text-slate-600">{job.installDate}</td>
                              <td className="px-4 py-3 text-sm text-right text-slate-700">{formatCurrency(job.totalPrice)}</td>
                              <td className="px-4 py-3 text-sm text-right text-slate-600">{formatCurrency(calc.totalCosts)}</td>
                              <td className="px-4 py-3 text-sm text-right text-green-700">{formatCurrency(estMargin)}</td>
                              <td className="px-4 py-3 text-sm text-right text-green-700">{estPct.toFixed(1)}%</td>
                              {actuals ? (
                                <>
                                  <td className="px-4 py-3 text-sm text-right text-green-700">{formatCurrency(actuals.actualMargin)}</td>
                                  <td className="px-4 py-3 text-sm text-right text-green-700">{actuals.actualMarginPct.toFixed(1)}%</td>
                                </>
                              ) : (
                                <>
                                  <td className="px-4 py-3 text-sm text-right text-slate-300">—</td>
                                  <td className="px-4 py-3 text-sm text-right text-slate-300">—</td>
                                </>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="bg-slate-50 border-t-2 border-slate-300">
                          <td className="px-4 py-3 text-sm font-semibold text-slate-700" colSpan={2}>Total</td>
                          <td className="px-4 py-3 text-sm font-semibold text-right text-slate-700">{formatCurrency(monthlyWonSummary.totalRevenue)}</td>
                          <td className="px-4 py-3 text-sm font-semibold text-right text-slate-600">{formatCurrency(monthlyWonData.reduce((s, r) => s + r.calc.totalCosts, 0))}</td>
                          <td className="px-4 py-3 text-sm font-semibold text-right text-green-700">{formatCurrency(monthlyWonSummary.totalEstMargin)}</td>
                          <td className="px-4 py-3 text-sm font-semibold text-right text-green-700">{monthlyWonSummary.estMarginPct.toFixed(1)}%</td>
                          {monthlyWonSummary.jobsWithActuals > 0 ? (
                            <>
                              <td className="px-4 py-3 text-sm font-semibold text-right text-green-700">{formatCurrency(monthlyWonSummary.totalActualMargin)}</td>
                              <td className="px-4 py-3 text-sm font-semibold text-right text-green-700">{monthlyWonSummary.actualMarginPct.toFixed(1)}%</td>
                            </>
                          ) : (
                            <>
                              <td className="px-4 py-3 text-sm font-semibold text-right text-slate-300">—</td>
                              <td className="px-4 py-3 text-sm font-semibold text-right text-slate-300">—</td>
                            </>
                          )}
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

          {/* ===== EMPLOYEE HOURS ===== */}
          {activeView === 'employee-hours' && (
            <>
              <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 sm:p-4 mb-4 sm:mb-6">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
                  <label className="text-xs sm:text-sm text-slate-600 font-medium whitespace-nowrap">Install Date Range:</label>
                  <input
                    type="date"
                    value={empStartDate}
                    onChange={(e) => setEmpStartDate(e.target.value)}
                    className="px-2 sm:px-3 py-1.5 sm:py-2 border border-slate-300 rounded-lg text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-gf-lime"
                  />
                  <span className="text-slate-400 text-sm">to</span>
                  <input
                    type="date"
                    value={empEndDate}
                    onChange={(e) => setEmpEndDate(e.target.value)}
                    className="px-2 sm:px-3 py-1.5 sm:py-2 border border-slate-300 rounded-lg text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-gf-lime"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setEmpStartDate(getDefaultEmpStart());
                      setEmpEndDate(localToday());
                    }}
                    className="px-3 py-1.5 text-xs font-medium bg-slate-100 text-slate-600 hover:bg-slate-200 rounded-lg transition-colors"
                  >
                    Last 14 Days
                  </button>
                </div>
                <p className="text-xs text-slate-400 mt-2">Shows hours from won jobs with actuals recorded and an install date in this range.</p>
              </div>

              {/* Summary */}
              <div className="grid grid-cols-2 gap-3 sm:gap-4 mb-4 sm:mb-6">
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 sm:p-4">
                  <p className="text-xs text-slate-500">Total Hours</p>
                  <p className="text-xl sm:text-2xl font-bold text-slate-900">{empTotals.totalHours.toFixed(1)}</p>
                </div>
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 sm:p-4">
                  <p className="text-xs text-slate-500">Employees</p>
                  <p className="text-xl sm:text-2xl font-bold text-slate-900">{employeeHoursData.length}</p>
                </div>
              </div>

              <div className="bg-white rounded-lg shadow-sm border border-slate-200 overflow-hidden">
                <div className="p-3 sm:p-4 border-b border-slate-200">
                  <h3 className="text-base font-semibold text-slate-900">Hours by Employee</h3>
                </div>
                {employeeHoursData.length === 0 ? (
                  <div className="p-6 sm:p-8 text-center text-slate-600 text-sm">
                    No won jobs with install dates in the selected range.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200">
                          <th className="px-4 py-3 text-left text-sm font-semibold text-slate-700">Employee</th>
                          <th className="px-4 py-3 text-right text-sm font-semibold text-slate-700">Jobs</th>
                          <th className="px-4 py-3 text-right text-sm font-semibold text-slate-700">Total Hours</th>
                          <th className="px-4 py-3 text-right text-sm font-semibold text-slate-700">Avg Hours/Job</th>
                        </tr>
                      </thead>
                      <tbody>
                        {employeeHoursData.map((row) => {
                          const isExpanded = expandedLaborerIds.has(row.laborerId);
                          return (
                            <Fragment key={row.laborerId}>
                              <tr
                                className="border-b border-slate-200 hover:bg-slate-50 cursor-pointer"
                                onClick={() => toggleLaborerExpanded(row.laborerId)}
                              >
                                <td className="px-4 py-3 text-sm font-medium text-slate-900">
                                  <span className="flex items-center gap-2">
                                    {isExpanded
                                      ? <ChevronDown size={16} className="text-slate-400 shrink-0" />
                                      : <ChevronRight size={16} className="text-slate-400 shrink-0" />}
                                    {row.laborerName}
                                  </span>
                                </td>
                                <td className="px-4 py-3 text-sm text-right text-slate-700">{row.jobCount}</td>
                                <td className="px-4 py-3 text-sm text-right font-semibold text-slate-900">{row.totalHours.toFixed(1)}</td>
                                <td className="px-4 py-3 text-sm text-right text-slate-600">
                                  {row.jobCount > 0 ? (row.totalHours / row.jobCount).toFixed(1) : '—'}
                                </td>
                              </tr>
                              {isExpanded && (
                                <tr className="border-b border-slate-200 bg-slate-50">
                                  <td colSpan={4} className="px-4 py-3">
                                    <table className="w-full">
                                      <thead>
                                        <tr className="border-b border-slate-200">
                                          <th className="px-2 py-1.5 text-left text-xs font-semibold text-slate-500">Job</th>
                                          <th className="px-2 py-1.5 text-left text-xs font-semibold text-slate-500">Install Date</th>
                                          <th className="px-2 py-1.5 text-right text-xs font-semibold text-slate-500">Days</th>
                                          <th className="px-2 py-1.5 text-right text-xs font-semibold text-slate-500">Hours</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {row.jobs.map((jobRow) => (
                                          <tr
                                            key={jobRow.jobId}
                                            className="border-b border-slate-100 last:border-b-0 hover:bg-white cursor-pointer"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              onEditJob(jobRow.jobId);
                                            }}
                                          >
                                            <td className="px-2 py-2 text-sm font-medium text-gf-dark-green hover:underline">
                                              {jobRow.jobName}
                                              {jobRow.customerName && (
                                                <span className="block text-xs font-normal text-slate-500">{jobRow.customerName}</span>
                                              )}
                                            </td>
                                            <td className="px-2 py-2 text-sm text-slate-600">{jobRow.installDate ?? '—'}</td>
                                            <td className="px-2 py-2 text-sm text-right text-slate-600">{jobRow.days}</td>
                                            <td className="px-2 py-2 text-sm text-right font-semibold text-slate-900">{jobRow.hours.toFixed(1)}</td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="bg-slate-50 border-t-2 border-slate-300">
                          <td className="px-4 py-3 text-sm font-semibold text-slate-700">Total</td>
                          <td className="px-4 py-3 text-sm font-semibold text-right text-slate-700">
                            {empTotals.uniqueJobs}
                          </td>
                          <td className="px-4 py-3 text-sm font-semibold text-right text-slate-900">{empTotals.totalHours.toFixed(1)}</td>
                          <td className="px-4 py-3" />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

          {/* ===== EXPENSES ===== */}
          {activeView === 'expenses' && (
            <>
              <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 sm:p-4 mb-4 sm:mb-6">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
                  <label className="text-xs sm:text-sm text-slate-600 font-medium whitespace-nowrap">Install Date Range:</label>
                  <input
                    type="date"
                    value={expStartDate}
                    onChange={(e) => setExpStartDate(e.target.value)}
                    className="px-2 sm:px-3 py-1.5 sm:py-2 border border-slate-300 rounded-lg text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-gf-lime"
                  />
                  <span className="text-slate-400 text-sm">to</span>
                  <input
                    type="date"
                    value={expEndDate}
                    onChange={(e) => setExpEndDate(e.target.value)}
                    className="px-2 sm:px-3 py-1.5 sm:py-2 border border-slate-300 rounded-lg text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-gf-lime"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setExpStartDate(getDefaultExpStart());
                      setExpEndDate(localToday());
                    }}
                    className="px-3 py-1.5 text-xs font-medium bg-slate-100 text-slate-600 hover:bg-slate-200 rounded-lg transition-colors"
                  >
                    Year to Date
                  </button>
                </div>
                <p className="text-xs text-slate-400 mt-2">Shows actual expenses from won jobs with actuals recorded and an install date in this range.</p>
              </div>

              {/* Summary */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-4 sm:mb-6">
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 sm:p-4">
                  <p className="text-xs text-slate-500">Jobs with Actuals</p>
                  <p className="text-xl sm:text-2xl font-bold text-slate-900">{expensesData.jobCount}</p>
                </div>
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 sm:p-4">
                  <p className="text-xs text-slate-500">Total Expenses</p>
                  <p className="text-xl sm:text-2xl font-bold text-slate-900">{formatCurrency(expensesData.grandTotal)}</p>
                </div>
              </div>

              <div className="bg-white rounded-lg shadow-sm border border-slate-200 overflow-hidden">
                <div className="p-3 sm:p-4 border-b border-slate-200">
                  <h3 className="text-base font-semibold text-slate-900">Expenses by Category</h3>
                </div>
                {expensesData.jobCount === 0 ? (
                  <div className="p-6 sm:p-8 text-center text-slate-600 text-sm">
                    No Won jobs with actuals in this date range.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200">
                          <th className="px-4 py-3 text-left text-sm font-semibold text-slate-700">Category</th>
                          <th className="px-4 py-3 text-right text-sm font-semibold text-slate-700">Total</th>
                          <th className="px-4 py-3 text-right text-sm font-semibold text-slate-700">% of Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {expensesData.rows.map((row) => {
                          const isZero = row.total === 0;
                          const pct = expensesData.grandTotal !== 0 ? (row.total / expensesData.grandTotal) * 100 : 0;
                          return (
                            <tr key={row.field} className="border-b border-slate-200 hover:bg-slate-50">
                              <td className={`px-4 py-3 text-sm font-medium ${isZero ? 'text-slate-400' : 'text-slate-900'}`}>{row.label}</td>
                              {isZero ? (
                                <>
                                  <td className="px-4 py-3 text-sm text-right text-slate-300">—</td>
                                  <td className="px-4 py-3 text-sm text-right text-slate-300">—</td>
                                </>
                              ) : (
                                <>
                                  <td className={`px-4 py-3 text-sm text-right ${row.total < 0 ? 'text-red-600' : 'text-slate-700'}`}>{formatCurrency(row.total)}</td>
                                  <td className="px-4 py-3 text-sm text-right text-slate-600">{pct.toFixed(1)}%</td>
                                </>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="bg-slate-50 border-t-2 border-slate-300 font-semibold">
                          <td className="px-4 py-3 text-sm font-semibold text-slate-700">Total</td>
                          <td className="px-4 py-3 text-sm font-semibold text-right text-slate-900">{formatCurrency(expensesData.grandTotal)}</td>
                          <td className="px-4 py-3 text-sm font-semibold text-right text-slate-700">100.0%</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

          {/* ===== SPREAD RATES ===== */}
          {activeView === 'spread-rates' && (
            <SpreadRateReport
              jobs={jobsWithCalc}
              onEditJob={onEditJob}
              onToggleExclude={canEditJobs ? handleToggleSpreadExclude : undefined}
            />
          )}

          {/* ===== ZIP GEOGRAPHY ===== */}
          {activeView === 'zip-geography' && (
            <ZipGeographyReport
              jobs={zipGeographyJobs}
              onEditJob={onEditJob}
            />
          )}

          {/* ===== LEADS BY CREATED DATE ===== */}
          {activeView === 'leads-by-created-date' && <LeadCreatedDateReport leads={leads} appointments={leadAppointments} onOpenLead={onOpenLead} />}
          {activeView === 'leads-last-contacted' && <LeadLastContactedReport leads={leads} onOpenLead={onOpenLead} />}
          {activeView === 'leads-to-contact' && <LeadToContactReport leads={leads} onOpenLead={onOpenLead} />}

          {/* ===== LEAD TRACKING ===== */}
          {activeView === 'lead-tracking' && <LeadTrackingReport leads={leads} appointments={leadAppointments} spendRecords={adSpendRecords} saveSpend={handleSaveSpend} canEditSpend={canEditSpend} />}

        </>
      )}
    </div>
  );
}
