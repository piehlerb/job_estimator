import type { ReactNode } from 'react';

interface LeadNameLinkProps {
  leadId: string;
  /** Opens the lead. When missing (no access to Leads) the name renders as plain text. */
  onOpenLead?: (leadId: string) => void;
  className?: string;
  children: ReactNode;
}

/** A lead's name in a report, clickable to open that lead on the Leads page. */
export default function LeadNameLink({ leadId, onOpenLead, className = '', children }: LeadNameLinkProps) {
  if (!onOpenLead) {
    return <p className={`font-medium text-slate-900 ${className}`}>{children}</p>;
  }
  return (
    <button
      type="button"
      onClick={() => onOpenLead(leadId)}
      className={`block max-w-full rounded text-left font-medium text-gf-dark-green underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-gf-lime ${className}`}
    >
      {children}
    </button>
  );
}
