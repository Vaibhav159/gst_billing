import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import Breadcrumbs from "@/components/Breadcrumbs";
import { Settings as SettingsIcon, Save, Building2, FileText, Keyboard, Sparkles, Database, Download, Trash2, HardDrive, AlertTriangle, Check } from "lucide-react";
import { useBusinesses } from "@/hooks/useDataStore";
import api from "@/utils/api";
import { useToast } from "@/hooks/use-toast";
import { motion } from "framer-motion";
import { cn } from "@/utils/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import { useMobileMode } from "@/contexts/MobileModeContext";
import { Switch } from "@/components/ui/switch";
// Invoice template removed — Tally format is the standard

import { fetchPreferences, patchPreferences, SETTINGS_STORAGE_KEY } from "@/hooks/usePreferences";
import { todayLocal } from "@/utils/localDate";
import { removeUserKey, settingsUnsentHere, signedInHere, USER_KEYS, writeUserKey } from "@/utils/userStorage";

// No Financial Year, Default GST, Auto-detect IGST, Show HSN codes or Amount in words (D-13): nothing read them. A
// copy the server still holds is left there, and goes back with a save as it came.
interface SettingsForm {
  defaultBusinessId: string;
  invoicePrefix: string;
  invoiceStartNumber: number;
  currency: string;
}

function loadSettings(fallbackBusinessId: string): SettingsForm {
  const defaults = {
    defaultBusinessId: fallbackBusinessId,
    invoicePrefix: "SGJ",
    invoiceStartNumber: 108,
    currency: "INR",
  };
  try {
    const stored = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (stored) {
      return { ...defaults, ...JSON.parse(stored) };
    }
  } catch {
    // ignore corrupt data
  }
  return defaults;
}

export default function Settings() {
  const { toast } = useToast();
  const isMobile = useIsMobile();
  const { mobileMode, setMobileMode } = useMobileMode();
  const { items: businesses } = useBusinesses();
  const [settings, setSettings] = useState(() => loadSettings(businesses[0]?.id || ""));
  // The settings kept here are a save that didn't reach the server (review "wave", W6): opened again, the page said
  // "All changes saved" over them, with no Save. They open unsaved, saying so, until a save gets through.
  const [unsent, setUnsent] = useState(settingsUnsentHere);

  // Server copy wins over the localStorage mirror once it arrives, so the
  // same preferences follow the user to any device. Not over an unsent save: it fills only what that lacks.
  useEffect(() => {
    let alive = true;
    fetchPreferences().then((server) => {
      if (alive && server && Object.keys(server).length > 0) {
        setSettings((p) => (settingsUnsentHere() ? { ...server, ...p } : { ...p, ...server }));
      }
    });
    return () => { alive = false; };
  }, []);
  const [nextInvoiceInfo, setNextInvoiceInfo] = useState<string>("");
  // `dirty` tracks whether any field has changed since the last save.
  // Drives the save bar's enabled state + label, so the sticky button isn't
  // a phantom CTA when nothing's pending.
  const [dirty, setDirty] = useState(unsent);

  // useState initializer runs before businesses load (async fetch), so
  // defaultBusinessId starts empty and stays empty even after the dropdown
  // visually shows the first business. Sync state once businesses arrive.
  useEffect(() => {
    if (!settings.defaultBusinessId && businesses.length > 0) {
      setSettings((p) => ({ ...p, defaultBusinessId: String(businesses[0].id) }));
    }
  }, [businesses, settings.defaultBusinessId]);

  // Fetch real next invoice number when business changes
  useEffect(() => {
    if (!settings.defaultBusinessId) return;
    api.get(`invoices/next_invoice_number/?business_id=${settings.defaultBusinessId}&type_of_invoice=outward`)
      .then(res => {
        const next = res.data?.next_invoice_number || "";
        setNextInvoiceInfo(next);
        // Extract prefix and number from format like "SGJ/2026-27/1" or plain "125"
        const match = next.match(/^([A-Za-z]+\/)\d{4}-\d{2}\/(\d+)$/);
        if (match) {
          setSettings(p => ({ ...p, invoicePrefix: match[1].replace("/", ""), invoiceStartNumber: parseInt(match[2]) }));
        } else {
          const num = parseInt(next);
          if (!isNaN(num)) setSettings(p => ({ ...p, invoicePrefix: "", invoiceStartNumber: num }));
        }
      })
      .catch(() => {});
  }, [settings.defaultBusinessId]);

  const set = (field: string, val: any) => {
    setSettings((p) => ({ ...p, [field]: val }));
    setDirty(true);
  };
  const handleSave = async () => {
    // The offline copy is for the person who saved, and no one who signed in meanwhile (review of G7, round 3).
    const owner = signedInHere();
    try {
      await patchPreferences(settings);
      setDirty(false);
      removeUserKey(USER_KEYS.settingsUnsent, owner);
      setUnsent(false);
      toast({ title: "Settings Saved", description: "Saved to your account — they follow you to any device." });
    } catch {
      // Offline or server hiccup: keep the local mirror so nothing is lost, marked as not on the server (W6).
      writeUserKey(SETTINGS_STORAGE_KEY, JSON.stringify(settings), owner);
      writeUserKey(USER_KEYS.settingsUnsent, "1", owner);
      setUnsent(true);
      // Not saved, as the offline banner says (D-19), and Save stays to try again: it said "Saved locally — will apply
      // on this device", and the bar "All changes saved" (review of D-13, S-6).
      toast({ title: "Settings not saved", description: "Could not reach the server. Nothing can be saved until you reconnect; then save again.", variant: "destructive" });
    }
  };

  const sections = [
    ...(isMobile ? [{
      title: "Mobile Mode", icon: Sparkles,
      fields: (
        <div className="flex items-center justify-between p-4 rounded-xl bg-secondary/20">
          <div>
            <p className="text-[13px] font-semibold text-foreground">{mobileMode === "easy" ? "Easy Mode" : "Expert Mode"}</p>
            {/* Kept by this phone, not with the account's preferences the page's subtitle names (review of D-13, S-6). */}
            <p className="text-[11px] text-muted-foreground mt-0.5">
              {mobileMode === "easy" ? "Simplified daily workflow" : "Full features & reports"} · On this phone
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-muted-foreground">Easy</span>
            <Switch
              checked={mobileMode === "expert"}
              onCheckedChange={(checked) => setMobileMode(checked ? "expert" : "easy")}
            />
            <span className="text-[11px] text-muted-foreground">Expert</span>
          </div>
        </div>
      ),
    }] : []),
    {
      title: "Business Defaults", icon: Building2,
      fields: (
        <div className={cn("grid gap-4", isMobile ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2")}>
          <div className="space-y-1.5"><label className="text-[11px] font-semibold text-foreground uppercase tracking-wider">Default Business</label><select value={settings.defaultBusinessId} onChange={(e) => set("defaultBusinessId", e.target.value)} className="premium-select w-full">{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
        </div>
      ),
    },
    {
      title: "Invoice Config", icon: FileText,
      fields: (
        <div className={cn("grid gap-4", isMobile ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2")}>
          <div className="space-y-1.5"><label className="text-[11px] font-semibold text-foreground uppercase tracking-wider">Next Invoice Number</label><div className="premium-input bg-secondary/20 cursor-default flex items-center">{nextInvoiceInfo || "Select a business above"}</div><p className="text-[10px] text-muted-foreground">Invoice prefix is set per business (edit business to change)</p></div>
          <div className="space-y-1.5"><label className="text-[11px] font-semibold text-foreground uppercase tracking-wider">Currency</label><div className="premium-input bg-secondary/20 cursor-default flex items-center">₹ INR</div><p className="text-[10px] text-muted-foreground">All amounts are in Indian rupees; other currencies are not supported</p></div>
        </div>
      ),
    },
    ...(!isMobile ? [{
      title: "Keyboard Shortcuts", icon: Keyboard,
      // Collapsed by default — this is reference info, not a setting.
      // Saves ~150px of vertical space on the typical render.
      fields: (
        <details className="group">
          <summary className="flex items-center justify-between cursor-pointer list-none [&::-webkit-details-marker]:hidden text-[12px] text-muted-foreground hover:text-foreground transition-colors">
            <span>Show 7 shortcuts</span>
            <span className="text-[10px] group-open:rotate-90 transition-transform">›</span>
          </summary>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3">
            {[{ keys: "N", desc: "New Invoice" }, { keys: "D", desc: "Dashboard" }, { keys: "C", desc: "Customers" }, { keys: "I", desc: "Invoices" }, { keys: "P", desc: "Products" }, { keys: "⌘S", desc: "Save form" }, { keys: "Esc", desc: "Close modal" }].map((s) => (
              <div key={s.keys} className="flex items-center justify-between p-2.5 rounded-lg bg-secondary/20">
                <span className="text-[12px] text-muted-foreground">{s.desc}</span>
                <kbd className="px-2 py-0.5 rounded bg-secondary/50 border border-border/50 text-[11px] font-mono font-bold text-foreground">{s.keys}</kbd>
              </div>
            ))}
          </div>
        </details>
      ),
    }] : []),
    // Invoice template removed — using Tally Classic format
    // The destructive action ("Clear Local Settings") lives in its own
    // Danger Zone card below so a misclick is less likely.
    {
      title: "Data Management", icon: Database,
      fields: (
        <div className="space-y-3">
          <div className="flex items-center justify-between p-3 rounded-xl bg-secondary/20">
            <div>
              <p className="text-[13px] font-semibold text-foreground">Export Settings</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">Download a JSON snapshot of your preferences</p>
            </div>
            <button onClick={() => {
              const data = { settings, exportedAt: new Date().toISOString() };
              const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a"); a.href = url; a.download = `gst-app-settings-export-${todayLocal()}.json`; a.click();
              URL.revokeObjectURL(url);
              toast({ title: "Settings Exported", description: "Settings backup downloaded." });
            }}
              className="px-3 py-1.5 rounded-lg text-[12px] font-medium bg-primary/10 text-primary hover:bg-primary/20 transition-colors flex items-center gap-1.5">
              <Download className="w-3.5 h-3.5" /> Export
            </button>
          </div>
          <div className="flex items-center justify-between p-3 rounded-xl bg-secondary/20">
            <div>
              <p className="text-[13px] font-semibold text-foreground">Backup & Restore</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">Full database backup (invoices, customers, products)</p>
            </div>
            <Link to="/billing/backup"
              className="px-3 py-1.5 rounded-lg text-[12px] font-medium bg-chart-3/10 text-chart-3 hover:bg-chart-3/20 transition-colors flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5" /> Open
            </Link>
          </div>
        </div>
      ),
    },
    {
      title: "Danger Zone", icon: AlertTriangle,
      danger: true,
      fields: (
        <div className="flex items-center justify-between p-3 rounded-xl bg-destructive/5 border border-destructive/15">
          <div>
            <p className="text-[13px] font-semibold text-foreground">Reset Preferences</p>
            <p className="text-[11px] text-muted-foreground mt-0.5">Reset your saved preferences to defaults, on this device and your account. Business data is untouched.</p>
          </div>
          <button onClick={async () => {
            if (!confirm("Reset all preferences to defaults? Business data is untouched.")) return;
            localStorage.removeItem(SETTINGS_STORAGE_KEY);
            localStorage.removeItem(USER_KEYS.settingsUnsent);
            const defaults = loadSettings(businesses[0]?.id || "");
            setSettings(defaults);
            setDirty(false);
            setUnsent(false);
            try { await patchPreferences(Object.fromEntries(Object.keys(defaults).map((k) => [k, null]))); } catch { /* offline — mirror already cleared */ }
            toast({ title: "Preferences Reset", description: "Back to defaults.", variant: "destructive" });
          }}
            className="px-3 py-1.5 rounded-lg text-[12px] font-medium bg-destructive/10 text-destructive hover:bg-destructive/20 transition-colors flex items-center gap-1.5 shrink-0">
            <Trash2 className="w-3.5 h-3.5" /> Clear
          </button>
        </div>
      ),
    },
  ];

  return (
    <div data-unsaved={dirty || undefined} className={cn("space-y-5 animate-fade-in max-w-4xl mx-auto", isMobile ? "p-4 pb-28" : "p-6 lg:p-8 space-y-6")}>
      <Breadcrumbs items={[{ label: "Settings" }]} />
      <div className="flex items-center gap-3 flex-wrap">
        <div className={cn("rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center", isMobile ? "w-10 h-10" : "w-12 h-12")}><SettingsIcon className="w-5 h-5 text-primary" /></div>
        <div className="flex-1 min-w-0">
          <h1 className={cn("font-display font-bold text-foreground tracking-tight", isMobile ? "text-xl" : "text-3xl")}>Settings</h1>
          <p className="text-xs text-muted-foreground mt-0.5">Preferences are saved to your account</p>
          {/* In the Unsaved changes mark's words' colour and weight: the change is here, not on the server (W6). */}
          {unsent && <p className="text-[11px] font-semibold text-warning mt-0.5">Not saved yet: save again once you're online.</p>}
        </div>
        {/* Unsaved-changes indicator — gives the user a peripheral signal so
            they don't navigate away mid-edit and lose the change. */}
        {dirty && !isMobile && (
          <span className="text-[11px] font-semibold text-warning bg-warning/10 px-2.5 py-1 rounded-full">
            Unsaved changes
          </span>
        )}
      </div>
      <div className="space-y-4">
        {sections.map((section, i) => {
          const Icon = section.icon;
          const danger = (section as any).danger;
          return (
            <motion.div key={section.title} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.08 }}
              className={cn("elevated-card rounded-2xl p-5 space-y-4", danger && "border-destructive/30")}>
              <div className="flex items-center gap-2">
                <Icon className={cn("w-4 h-4", danger ? "text-destructive" : "text-primary")} />
                <h2 className={cn("text-[13px] font-display font-semibold", danger ? "text-destructive" : "text-foreground")}>{section.title}</h2>
              </div>
              {section.fields}
            </motion.div>
          );
        })}
      </div>
      {/* Sticky save bar — disabled when nothing's pending. Label flips to
          "All changes saved" so the bar is informative even at rest. On a
          phone it sticks above the tab bar, not behind it. */}
      <div className={cn(
        "sticky z-30 -mx-4 px-4 py-3 bg-card/95 backdrop-blur-md border-t border-border/50",
        isMobile ? "above-tab-bar -mx-4 px-4" : "bottom-0 -mx-6 lg:-mx-8 px-6 lg:px-8"
      )}>
        <div className={cn("flex items-center gap-3 max-w-4xl mx-auto", isMobile ? "justify-between" : "justify-end")}>
          {!dirty && (
            <span className="text-[11px] text-muted-foreground flex items-center gap-1.5">
              <Check className="w-3.5 h-3.5 text-success" /> All changes saved
            </span>
          )}
          <button onClick={handleSave} disabled={!dirty} className={cn("premium-btn-primary text-[13px] disabled:opacity-40 disabled:cursor-not-allowed", isMobile && "flex-1")}>
            <Save className="w-4 h-4" /> {dirty ? "Save Settings" : "Saved"}
          </button>
        </div>
      </div>
    </div>
  );
}
