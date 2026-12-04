import { useState, useEffect, useRef } from 'react';
import Layout from './components/Layout';
import Dashboard from './pages/Dashboard';
import JobForm from './pages/JobForm';
import JobSheet from './pages/JobSheet';
import ChipSystems from './pages/ChipSystems';
import ChipBlends from './pages/ChipBlends';
import Laborers from './pages/Laborers';
import Costs from './pages/Costs';
import Pricing from './pages/Pricing';
import Settings from './pages/Settings';
import Inventory from './pages/Inventory';
import Calendar from './pages/Calendar';
import Reporting from './pages/Reporting';
import Leads from './pages/Leads';
import Customers from './pages/Customers';
import ReferralAssociates from './pages/ReferralAssociates';
import Products from './pages/Products';
import Organization from './pages/Organization';
import Backup from './pages/Backup';
import ShoppingList from './pages/ShoppingList';
import Login from './pages/Login';
import SetNewPassword from './pages/SetNewPassword';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { useAuth } from './contexts/AuthContext';
import { useAutoSync } from './hooks/useAutoSync';
import { migrateCustomersFromJobs, cleanupMigratedCustomerDuplicates, migrateJobsDisableGasHeater } from './lib/jobMigration';
import { seedOfflineData } from './lib/seedData';
import { getAllJobs, updateJob, ensureCoatingInventorySeeded } from './lib/db';

import { canWrite, isPageAllowed, pickLandingPage, type AppPage } from './lib/permissions';

type Page = AppPage;

function App() {
  const [currentPage, setCurrentPage] = useState<Page>('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [leadIdForNewJob, setLeadIdForNewJob] = useState<string | null>(null);
  // Lead to open when the Leads page is reached from a report
  const [focusLeadId, setFocusLeadId] = useState<string | null>(null);
  const [returnPage, setReturnPage] = useState<Page>('dashboard');
  const [offlineMode, setOfflineMode] = useState(false);
  const isOnline = useOnlineStatus();
  const { user, loading, organization, permissions, orgLoading, needsPasswordReset } = useAuth();
  // Mirrors the server-side write rules (org_can_write in
  // supabase/migrations/*_area_permission_levels.sql). Background writes a member
  // isn't allowed to make would be rejected on push, so skip them here.
  const canWriteJobs = !organization || permissions.jobs === 'write';
  const canWriteCustomers = canWriteJobs || canWrite(permissions, 'customers');
  const canWriteInventory = canWriteJobs || canWrite(permissions, 'inventory');
  const canWriteJobsRef = useRef(canWriteJobs);
  canWriteJobsRef.current = canWriteJobs;

  // Redirect users away from pages they don't have permission to view
  useEffect(() => {
    if (organization && !isPageAllowed(currentPage, permissions)) {
      setCurrentPage(pickLandingPage(permissions));
    }
  }, [permissions, organization, currentPage]);
  const notifiedThisSessionRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let intervalId: number | null = null;

    const checkDueReminders = async () => {
      try {
        if (typeof window === 'undefined' || !('Notification' in window)) return;
        if (Notification.permission !== 'granted') return;

        const notifyReminder = async (title: string, body: string, tag: string) => {
          if ('serviceWorker' in navigator) {
            try {
              const reg = await navigator.serviceWorker.ready;
              if (reg?.showNotification) {
                await reg.showNotification(title, { body, tag });
                return;
              }
            } catch (error) {
              console.warn('Service worker notification failed, falling back to Notification API:', error);
            }
          }

          new Notification(title, { body, tag });
        };

        const allJobs = await getAllJobs();
        const now = new Date();

        for (const job of allJobs) {
          const reminders = job.reminders || [];
          let changed = false;

          const updatedReminders = reminders.map((reminder) => {
            if (reminder.completed || reminder.notifiedAt) {
              return reminder;
            }

            const due = reminder.dueAt
              ? new Date(reminder.dueAt)
              : new Date(`${reminder.dueDate}T${reminder.dueTime}`);
            const key = `${job.id}:${reminder.id}`;
            if (isNaN(due.getTime()) || due.getTime() > now.getTime() || notifiedThisSessionRef.current.has(key)) {
              return reminder;
            }

            void notifyReminder(
              reminder.subject,
              reminder.details || `${job.name || 'Untitled Job'} reminder is due`,
              key
            );

            notifiedThisSessionRef.current.add(key);
            changed = true;
            return {
              ...reminder,
              notifiedAt: now.toISOString(),
              updatedAt: now.toISOString(),
            };
          });

          if (changed && canWriteJobsRef.current) {
            await updateJob({
              ...job,
              reminders: updatedReminders,
              updatedAt: now.toISOString(),
              synced: false,
            });
          }
        }
      } catch (error) {
        console.warn('Reminder notification check failed:', error);
      }
    };

    checkDueReminders();
    intervalId = window.setInterval(checkDueReminders, 60000);

    return () => {
      if (intervalId) {
        window.clearInterval(intervalId);
      }
    };
  }, []);

  // Auto sync - enabled only when user is authenticated and online
  const { triggerSync } = useAutoSync({
    enabled: !!user && !offlineMode,
    intervalMinutes: 5, // Sync every 5 minutes
    onSyncComplete: (result) => {
      if (result.errors.length > 0) {
        console.warn('Sync completed with errors:', result.errors);
      }
    },
    onSyncError: (error) => {
      console.error('Sync error:', error);
    },
  });

  // One-time migration: seed customers store from existing job data
  useEffect(() => {
    if (!user && !offlineMode) return;
    if (orgLoading) return;

    // Seed default data for offline/demo users (skips if data already exists)
    if (offlineMode) {
      seedOfflineData().catch((err) => {
        console.warn('[Seed] Failed to seed offline data:', err);
      });
    }

    if (canWriteCustomers) {
      migrateCustomersFromJobs().then((count) => {
        if (count > 0) {
          console.log(`[Migration] Seeded ${count} customer(s) from job history`);
        }
      }).catch((err) => {
        console.warn('[Migration] Customer seed failed:', err);
      });

      cleanupMigratedCustomerDuplicates().then((count) => {
        if (count > 0) {
          console.log(`[Migration] Removed ${count} duplicate migrated- customer(s)`);
        }
      }).catch((err) => {
        console.warn('[Migration] Customer cleanup failed:', err);
      });
    }

    if (canWriteJobs) {
      migrateJobsDisableGasHeater().then((count) => {
        if (count > 0) {
          console.log(`[Migration] Backfilled disableGasHeater for ${count} job(s)`);
        }
      }).catch((err) => {
        console.warn('[Migration] disableGasHeater backfill failed:', err);
      });
    }

    // One-time conversion: seed SKU-level coating inventory from legacy top/base coat singletons
    if (canWriteInventory) {
      ensureCoatingInventorySeeded().then((count) => {
        if (count > 0) {
          console.log(`[Migration] Seeded ${count} coating inventory SKU(s) from legacy inventory`);
        }
      }).catch((err) => {
        console.warn('[Migration] Coating inventory seed failed:', err);
      });
    }
  }, [user, offlineMode, orgLoading, canWriteJobs, canWriteCustomers, canWriteInventory]);

  const handleNavigation = (page: Page, jobId?: string, returnTo?: Page) => {
    let target = page;
    // Read-only job access: rewrite edit/new requests to job-sheet (or block new entirely)
    if (organization && permissions.jobs === 'read') {
      if (page === 'edit-job' && jobId) target = 'job-sheet';
      if (page === 'new-job') return;
    }
    if (organization && !isPageAllowed(target, permissions)) {
      return;
    }
    setCurrentPage(target);
    if (jobId) setEditingJobId(jobId);
    if (target !== 'new-job' || !jobId) setLeadIdForNewJob(null);
    setFocusLeadId(null);
    if (returnTo) {
      setReturnPage(returnTo);
    } else if (currentPage !== 'edit-job' && currentPage !== 'new-job' && currentPage !== 'job-sheet') {
      setReturnPage(currentPage);
    }
    setSidebarOpen(false);
  };

  const handleBackToDashboard = () => {
    setCurrentPage(returnPage);
    setEditingJobId(null);
    setLeadIdForNewJob(null);
  };

  const handleNewJobFromLead = (leadId: string) => {
    if (organization && permissions.jobs !== 'write') return;
    if (organization && !isPageAllowed('new-job', permissions)) return;

    setEditingJobId(null);
    setLeadIdForNewJob(leadId);
    setReturnPage('leads');
    setCurrentPage('new-job');
    setSidebarOpen(false);
  };

  const canOpenLeads = !organization || isPageAllowed('leads', permissions);

  // Open one lead from a report; the Leads page sends the user back here when done
  const handleOpenLead = (leadId: string) => {
    if (!canOpenLeads) return;
    setReturnPage(currentPage);
    setCurrentPage('leads');
    setFocusLeadId(leadId);
    setSidebarOpen(false);
  };

  const handleLoginSuccess = () => {
    // User logged in successfully, app will re-render with user data
    setCurrentPage('dashboard');
  };

  const handleContinueOffline = () => {
    // User chose to use app offline
    setOfflineMode(true);
  };

  // Show loading state while checking auth
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-gf-lime mx-auto mb-4"></div>
          <p className="text-slate-600">Loading...</p>
        </div>
      </div>
    );
  }

  // Show password reset screen when user clicked a reset link
  if (needsPasswordReset) {
    return <SetNewPassword />;
  }

  // Show login screen if not authenticated and not in offline mode
  if (!user && !offlineMode) {
    return <Login onSuccess={handleLoginSuccess} onContinueOffline={handleContinueOffline} />;
  }

  // Job Sheet is rendered outside Layout (no sidebar/menu)
  if (currentPage === 'job-sheet' && editingJobId) {
    return <JobSheet jobId={editingJobId} onBack={handleBackToDashboard} />;
  }

  // User is authenticated or in offline mode - show main app
  return (
    <Layout
      currentPage={currentPage}
      sidebarOpen={sidebarOpen}
      onSidebarToggle={() => setSidebarOpen(!sidebarOpen)}
      onNavigate={handleNavigation}
      isOnline={isOnline}
      onManualSync={triggerSync}
    >
      {currentPage === 'dashboard' && (
        <Dashboard
          onNewJob={() => handleNavigation('new-job')}
          onEditJob={(id) => handleNavigation('edit-job', id)}
          onViewJobSheet={(id) => handleNavigation('job-sheet', id)}
        />
      )}
      {currentPage === 'new-job' && (
        <JobForm
          leadId={leadIdForNewJob || undefined}
          onBack={handleBackToDashboard}
          onEditJob={(id) => handleNavigation('edit-job', id)}
        />
      )}
      {currentPage === 'edit-job' && editingJobId && (
        <JobForm key={editingJobId} jobId={editingJobId} onBack={handleBackToDashboard} onEditJob={(id) => handleNavigation('edit-job', id)} onViewJobSheet={(id) => handleNavigation('job-sheet', id)} />
      )}
      {currentPage === 'chip-systems' && (
        <ChipSystems />
      )}
      {currentPage === 'chip-blends' && (
        <ChipBlends />
      )}
      {currentPage === 'laborers' && (
        <Laborers />
      )}
      {currentPage === 'costs' && (
        <Costs />
      )}
      {currentPage === 'pricing' && (
        <Pricing />
      )}
      {currentPage === 'settings' && (
        <Settings />
      )}
      {currentPage === 'inventory' && (
        <Inventory onEditJob={(id) => handleNavigation('edit-job', id, 'inventory')} />
      )}
      {currentPage === 'calendar' && (
        <Calendar onEditJob={(id) => handleNavigation('edit-job', id)} />
      )}
      {currentPage === 'reporting' && (
        <Reporting
          onEditJob={(id) => handleNavigation('edit-job', id)}
          onOpenLead={canOpenLeads ? handleOpenLead : undefined}
        />
      )}
      {currentPage === 'leads' && (
        <Leads
          key={focusLeadId ?? 'all'}
          onNewJobFromLead={handleNewJobFromLead}
          onEditJob={(id) => handleNavigation('edit-job', id)}
          focusLeadId={focusLeadId ?? undefined}
          onBack={focusLeadId ? () => handleNavigation(returnPage) : undefined}
        />
      )}
      {currentPage === 'customers' && (
        <Customers />
      )}
      {currentPage === 'referral-associates' && (
        <ReferralAssociates />
      )}
      {currentPage === 'products' && (
        <Products />
      )}
      {currentPage === 'organization' && (
        <Organization />
      )}
      {currentPage === 'backup' && (
        <Backup />
      )}
      {currentPage === 'shopping-list' && (
        <ShoppingList />
      )}
    </Layout>
  );
}

export default App;
