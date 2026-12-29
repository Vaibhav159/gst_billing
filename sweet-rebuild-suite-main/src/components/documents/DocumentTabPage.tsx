/**
 * The Invoices page on its Challans, Credit notes or Drafts tab: today's header, the tabs, and the tab's list. The
 * header's button follows the tab: New challan on Challans; none on Credit notes (a note is made from a bill) or
 * Drafts (one is saved from the bill form).
 */
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Plus, Receipt } from "lucide-react";
import Breadcrumbs from "@/components/Breadcrumbs";
import { usePermission } from "@/hooks/usePermission";
import ChallansTab from "./ChallansTab";
import CreditNotesTab from "./CreditNotesTab";
import DraftsTab from "./DraftsTab";
import type { SalesTab } from "./DocumentTabs";

const SUBTITLES: Record<Exclude<SalesTab, "bills">, string> = {
  challans: "Delivery challans · goods sent on approval",
  "credit-notes": "Credit notes · goods that came back after a sale",
  drafts: "Saved drafts · bills not yet made",
};

export default function DocumentTabPage({ tab, tabs, phone }: { tab: Exclude<SalesTab, "bills">; tabs: ReactNode; phone: boolean }) {
  const { canCreate } = usePermission();
  const body = tab === "challans" ? <ChallansTab phone={phone} />
    : tab === "credit-notes" ? <CreditNotesTab phone={phone} /> : <DraftsTab phone={phone} />;

  if (phone) {
    return (
      <div className="p-4 pb-40 space-y-4">
        <div>
          <h1 className="text-2xl font-display font-bold text-foreground tracking-tight">Invoices</h1>
          <p className="text-xs text-muted-foreground mt-0.5">{SUBTITLES[tab]}</p>
        </div>
        {tabs}
        {body}
      </div>
    );
  }
  return (
    <div className="p-6 lg:p-8 space-y-6 animate-fade-in">
      <Breadcrumbs items={[{ label: "Invoices" }]} />
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-primary/20 to-primary/5 border border-primary/20 flex items-center justify-center">
            <Receipt className="w-5 h-5 text-primary" />
          </div>
          <div>
            <h1 className="text-3xl font-display font-bold text-foreground tracking-tight">Invoices</h1>
            <p className="text-sm text-muted-foreground mt-0.5">{SUBTITLES[tab]}</p>
          </div>
        </div>
        {tab === "challans" && canCreate && (
          <Link to="/billing/challan/new" className="premium-btn-primary text-[13px] self-start lg:self-auto"><Plus className="w-4 h-4" /> New challan</Link>
        )}
      </div>
      {tabs}
      {body}
    </div>
  );
}
