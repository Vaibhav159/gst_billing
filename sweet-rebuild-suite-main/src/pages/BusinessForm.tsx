import { Children, cloneElement, isValidElement, useEffect, useId, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { stateChoices, stateOfGstin } from "@/utils/stateOptions";
import { gstStateName } from "@/utils/taxRules";
import { useBusinesses, useBusiness } from "@/hooks/useDataStore";
import Breadcrumbs from "@/components/Breadcrumbs";
import UnsavedChangesDialog from "@/components/UnsavedChangesDialog";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";
import {
  Save, X, AlertTriangle, Building2, Pencil, Phone, Mail, MapPin,
  Hash, CreditCard, Landmark, CheckCircle2, Info, FileText, Upload, Trash2, Image, Lock,
} from "lucide-react";
import { motion } from "framer-motion";
import { useToast } from "@/hooks/use-toast";
import { useGstinLookup } from "@/hooks/useGstinLookup";
import { gstinKey, validateGstin } from "@/utils/gstin";
import GstinStatus from "@/components/GstinStatus";
import { cn } from "@/utils/utils";
import { formatApiError, errorTag } from "@/utils/apiError";
import { usePermission } from "@/hooks/usePermission";
import { mobileProblem, phoneDigits } from "@/utils/phone";
import { isEmail } from "@/utils/email";

const fadeUp = {
  hidden: { opacity: 0, y: 16 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.4, ease: "easeOut" as const } },
};
const stagger = { hidden: {}, visible: { transition: { staggerChildren: 0.06 } } };

// The firm's details only an admin changes (D-16; decided 25 and 26 Oct), as the server lists them in
// BusinessViewSet.ADMIN_FIELDS. The signature goes only as an upload, which an editor isn't offered.
const ADMIN_FIELDS = ["name", "address", "gst_number", "pan_number", "email", "bank_name", "bank_account_number",
  "bank_ifsc_code", "bank_branch_name"] as const;

export default function BusinessForm() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { items: firms = [], create: createBusiness, update: updateBusiness } = useBusinesses();
  const isEdit = !!id;
  const { item: existing } = useBusiness(isEdit ? id : undefined);
  // The GSTIN every bill files under and the bank account sales bills ask payment into are the admin's (D-16), and so
  // are the name, address, PAN, e-mail and signature every bill prints (decided 26 Oct).
  const { isAdmin } = usePermission();
  const locked = !isAdmin;

  const [form, setForm] = useState({
    name: "",
    gst_number: "",
    pan_number: "",
    state_name: "",
    address: "",
    mobile_number: "",
    email: "",
    invoice_prefix: "",
    bank_name: "",
    bank_account_number: "",
    bank_ifsc_code: "",
    bank_branch_name: "",
  });

  useEffect(() => {
    if (isEdit && existing) {
      const apiState = existing.state_name || "";
      // As the State box holds it, the server's spelling (D-29); one the GST list doesn't know shows as it is.
      const matchedState = gstStateName(apiState) || apiState;
      setForm({
        name: existing.name || "",
        gst_number: existing.gst_number || "",
        pan_number: existing.pan_number || "",
        state_name: matchedState,
        address: existing.address || "",
        mobile_number: existing.mobile_number || "",
        email: existing.email || "",
        invoice_prefix: (existing as any).invoice_prefix || "",
        bank_name: existing.bank_name || "",
        bank_account_number: existing.bank_account_number || "",
        bank_ifsc_code: existing.bank_ifsc_code || "",
        bank_branch_name: existing.bank_branch_name || "",
      });
    }
  }, [existing, isEdit]);
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [signatureFile, setSignatureFile] = useState<File | null>(null);
  const [signaturePreview, setSignaturePreview] = useState<string | null>(null);
  const [removeSignature, setRemoveSignature] = useState(false);

  // Load existing signature preview
  useEffect(() => {
    if (isEdit && existing?.signature_image_url) {
      setSignaturePreview(existing.signature_image_url);
    }
  }, [existing, isEdit]);

  // Any way off the page asks while the form has unsaved changes: the menu,
  // the phone's tabs, Back, a shortcut key, Cancel (B-03). After a save, leave().
  const { blocker, leave } = useUnsavedChanges(dirty);


  const handleChange = (field: string, val: string) => {
    const processedVal = (field === "gst_number" || field === "pan_number" || field === "bank_ifsc_code") ? val.toUpperCase() : val;
    setForm((p) => ({ ...p, [field]: processedVal }));
    setDirty(true);
    if (errors[field]) setErrors((p) => ({ ...p, [field]: "" }));
  };

  const gstinState = useGstinLookup(form.gst_number);
  useEffect(() => {
    if (gstinState.status !== "done" || !gstinState.data.valid) return;
    const d = gstinState.data;
    // Not the address or PAN for an editor: filled in here, they showed in fields locked "Only an admin can change
    // this", holding what the firm doesn't (review of G9). (A saved firm always has a name.)
    setForm((p) => ({
      ...p,
      name: p.name || d.trade_name || d.legal_name || p.name,
      pan_number: locked ? p.pan_number : p.pan_number || d.pan || "",
      state_name: p.state_name || d.state_name || "",
      address: locked ? p.address : p.address || d.address || "",
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gstinState]);

  const handleGSTChange = (val: string) => {
    const upper = val.toUpperCase();
    handleChange("gst_number", upper);
    const state = !form.state_name && stateOfGstin(upper)?.value;
    if (state) setForm((p) => ({ ...p, state_name: state }));
  };

  const validate = () => {
    const errs: Record<string, string> = {};
    // A name on file already, in any case, refused here rather than as the server's message (review S6).
    const named = form.name.trim().toLowerCase();
    const onFile = !locked && named
      ? firms.find((b) => String(b.id) !== String(id ?? "") && (b.name || "").trim().toLowerCase() === named) : undefined;
    if (!form.name.trim()) errs.name = "Business name is required";
    else if (onFile) errs.name = `A firm named ${onFile.name} is on file.`;
    // The server needs a mobile, an address and a GSTIN, and said so in its own words (D-28). An editor isn't asked for
    // the address or GSTIN: only an admin may change them, and an editor's save leaves them out.
    const mobile = form.mobile_number.trim() ? mobileProblem(form.mobile_number, existing?.mobile_number || "") : "Mobile number is required";
    if (mobile) errs.mobile_number = mobile;
    if (!locked && !form.address.trim()) errs.address = "Address is required";
    // Not what this person can't change (review of G7): a GSTIN, IFSC, PAN or e-mail stored before these checks is an
    // admin's to fix.
    // What Django takes, and no more (review S6): "a@b.c" passed here and came back refused.
    if (form.email && !locked && !isEmail(form.email.trim())) errs.email = "Enter valid email";
    if (!locked && !form.gst_number.trim()) errs.gst_number = "GST number is required";
    else if (form.gst_number && !locked) { const v = validateGstin(form.gst_number); if (!v.ok) errs.gst_number = v.reason; }
    if (form.pan_number && !locked && !/^[A-Z]{5}\d{4}[A-Z]$/.test(form.pan_number)) errs.pan_number = "Invalid PAN format (e.g. AAKPL4741M)";
    if (form.bank_ifsc_code && !locked && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(form.bank_ifsc_code)) errs.bank_ifsc_code = "Enter valid IFSC code";
    return errs;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const errs = validate();
    if (Object.keys(errs).length > 0) {
      setErrors(errs);
      toast({ title: "Validation Error", description: "Please fix the highlighted fields.", variant: "destructive" });
      return;
    }
    // The State box holds the server's spelling (D-29): upper-cased, "Jammu & Kashmir" was refused.
    const payload: any = { ...form };
    // An editor's save leaves out what's the admin's: sent back, a detail an admin changed meanwhile was refused, for a
    // field the editor never touched (review of G9). Before the lock it quietly undid the admin's change.
    if (locked) ADMIN_FIELDS.forEach((field) => delete payload[field]);
    // Use FormData if there's a signature file to upload
    let data: any;
    if (signatureFile || removeSignature) {
      const fd = new FormData();
      Object.entries(payload).forEach(([k, v]) => { if (v !== undefined && v !== null) fd.append(k, v as string); });
      if (signatureFile) fd.append("signature_image", signatureFile);
      if (removeSignature) fd.append("signature_image", "");
      data = fd;
    } else {
      data = payload;
    }
    // A GSTIN another firm has is asked about, naming that firm, and allowed (the audit rerun's O-1; the user's answer
    // of 21 Nov, "Warn, then allow"): a branch under one registration keeps its own bill book. In capitals with the
    // spaces out; not on an edit that keeps the firm's own GSTIN. The server takes it either way.
    const gstin = locked ? "" : gstinKey(form.gst_number);
    const sharing = gstin && gstin !== gstinKey(existing?.gst_number)
      ? firms.filter((b) => String(b.id) !== String(id ?? "") && gstinKey(b.gst_number) === gstin) : [];
    if (sharing.length && !confirm(`GSTIN already used by ${sharing.map((b) => b.name).join(", ")}: ${isEdit ? "save" : "add"} anyway?`)) {
      return;
    }
    try {
      if (isEdit) {
        await updateBusiness(id!, data);
        toast({ title: "Business Updated", description: form.name });
      } else {
        await createBusiness(data);
        toast({ title: "Business Created", description: form.name });
      }
      setDirty(false);
      leave("/billing/business/list");
    } catch (err: any) {
      toast({ title: `Save Failed ${errorTag(err)}`, description: formatApiError(err, "Could not save business."), variant: "destructive", duration: 12000 });
    }
  };

  // Completion meter
  const completionFields = ["name", "mobile_number", "gst_number", "pan_number", "email", "state_name", "address", "bank_name", "bank_account_number", "bank_ifsc_code", "bank_branch_name"];
  const filledCount = completionFields.filter((f) => (form as any)[f]?.trim()).length;
  const completionPct = Math.round((filledCount / completionFields.length) * 100);

  const gstHint = stateOfGstin(form.gst_number) && `State: ${stateOfGstin(form.gst_number)!.label}`;

  return (
    <div className="p-6 lg:p-10 space-y-7 max-w-[1440px] mx-auto">
      <Breadcrumbs items={[{ label: "Businesses", href: "/billing/business/list" }, { label: isEdit ? "Edit" : "New Business" }]} />

      {/* Header */}
      <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}
        className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-chart-4/20 to-chart-4/5 border border-chart-4/20 flex items-center justify-center">
            {isEdit ? <Pencil className="w-5 h-5 text-chart-4" /> : <Building2 className="w-5 h-5 text-chart-4" />}
          </div>
          <div>
            <h1 className="text-3xl font-display font-bold text-foreground tracking-tight">
              {isEdit ? "Edit Business" : "New Business"}
            </h1>
            <p className="text-sm text-muted-foreground mt-0.5">
              {isEdit ? `Editing ${existing?.name}` : "Register a new business entity"}
            </p>
          </div>
        </div>
        {dirty && (
          <motion.span initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }}
            className="text-[13px] text-warning flex items-center gap-1.5 bg-warning/8 border border-warning/20 px-3 py-1.5 rounded-lg">
            <AlertTriangle className="w-3.5 h-3.5" /> Unsaved changes
          </motion.span>
        )}
      </motion.div>

      <form onSubmit={handleSubmit} data-unsaved={dirty || undefined}>
        <motion.div variants={stagger} initial="hidden" animate="visible"
          className="grid grid-cols-1 lg:grid-cols-12 gap-6">

          {/* ── Main Form ── */}
          <motion.div variants={fadeUp} className="lg:col-span-8 space-y-6">

            {/* Basic Information */}
            <div className="elevated-card rounded-2xl p-6 lg:p-7 space-y-6">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-chart-4/10 flex items-center justify-center">
                  <FileText className="w-4 h-4 text-chart-4" />
                </div>
                <h2 className="text-sm font-display font-semibold text-foreground uppercase tracking-wider">Basic Information</h2>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <FormField label="Business Name" icon={Building2} required={!locked} error={errors.name} locked={locked}>
                  <input type="text" value={form.name} onChange={(e) => handleChange("name", e.target.value)} readOnly={locked}
                    placeholder="e.g. Sharma Gold Pvt Ltd" className={cn("premium-input read-only:opacity-70", errors.name && "border-destructive/50 focus:ring-destructive/30")} />
                </FormField>

                <FormField label="Mobile Number" icon={Phone} required error={errors.mobile_number}>
                  <input type="tel" inputMode="numeric" autoComplete="tel-national" value={form.mobile_number} onChange={(e) => handleChange("mobile_number", phoneDigits(e.target.value))}
                    placeholder="10-digit number" className={cn("premium-input tabular-nums", errors.mobile_number && "border-destructive/50 focus:ring-destructive/30")} />
                </FormField>

                <FormField label="Email Address" icon={Mail} error={errors.email} locked={locked}>
                  <input type="email" maxLength={255} value={form.email} onChange={(e) => handleChange("email", e.target.value)} readOnly={locked}
                    placeholder="info@business.com" className={cn("premium-input read-only:opacity-70", errors.email && "border-destructive/50 focus:ring-destructive/30")} />
                </FormField>

                <FormField label="Invoice Prefix" icon={FileText} hint={form.invoice_prefix ? `Preview: ${form.invoice_prefix}/2026-27/1` : "Plain numbers (1, 2, 3...)"}>
                  <input type="text" value={form.invoice_prefix} onChange={(e) => handleChange("invoice_prefix", e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ""))}
                    placeholder="e.g. SGJ, LJ (optional)" className="premium-input font-mono uppercase" maxLength={20} />
                </FormField>

                <FormField label="State" icon={MapPin}>
                  <select value={form.state_name} onChange={(e) => handleChange("state_name", e.target.value)} className="premium-select w-full">
                    <option value="">Select State</option>
                    {/* With the State held, if the list hasn't it, as a choice of its own (review of D-29). */}
                    {stateChoices(form.state_name).map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </select>
                </FormField>

                <div className="md:col-span-2">
                  <FormField label="Address" icon={MapPin} required={!locked} error={errors.address} locked={locked}>
                    <textarea value={form.address} onChange={(e) => handleChange("address", e.target.value)} readOnly={locked}
                      placeholder="Full address with pin code..." rows={3} maxLength={255}
                      className={cn("premium-input h-auto py-3 resize-none read-only:opacity-70", errors.address && "border-destructive/50 focus:ring-destructive/30")} />
                  </FormField>
                </div>
              </div>
            </div>

            {/* Tax Details */}
            <div className="elevated-card rounded-2xl p-6 lg:p-7 space-y-6">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-chart-3/10 flex items-center justify-center">
                  <Hash className="w-4 h-4 text-chart-3" />
                </div>
                <h2 className="text-sm font-display font-semibold text-foreground uppercase tracking-wider">Tax Information</h2>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <FormField label="GST Number" icon={Hash} required={!locked} error={errors.gst_number} hint={gstHint} locked={locked}>
                  <input type="text" value={form.gst_number} onChange={(e) => handleGSTChange(e.target.value)} readOnly={locked}
                    placeholder="e.g. 27AABCS1429B1Z1" maxLength={15}
                    className={cn("premium-input font-mono uppercase tracking-wider read-only:opacity-70", errors.gst_number && "border-destructive/50 focus:ring-destructive/30")} />
                  <GstinStatus state={gstinState} />
                </FormField>

                <FormField label="PAN Number" icon={CreditCard} error={errors.pan_number} locked={locked}>
                  <input type="text" value={form.pan_number} onChange={(e) => handleChange("pan_number", e.target.value)} readOnly={locked}
                    placeholder="e.g. AABCS1429B" maxLength={10}
                    className={cn("premium-input font-mono uppercase tracking-wider read-only:opacity-70", errors.pan_number && "border-destructive/50 focus:ring-destructive/30")} />
                </FormField>
              </div>
            </div>

            {/* Bank Details */}
            <div className="elevated-card rounded-2xl p-6 lg:p-7 space-y-6">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center">
                  <Landmark className="w-4 h-4 text-primary" />
                </div>
                <h2 className="text-sm font-display font-semibold text-foreground uppercase tracking-wider">Bank Details</h2>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <FormField label="Bank Name" icon={Landmark} locked={locked}>
                  <input type="text" value={form.bank_name} onChange={(e) => handleChange("bank_name", e.target.value)} readOnly={locked}
                    placeholder="e.g. State Bank of India" className="premium-input read-only:opacity-70" />
                </FormField>

                <FormField label="Account Number" icon={CreditCard} locked={locked}>
                  <input type="text" inputMode="numeric" autoComplete="off" value={form.bank_account_number} onChange={(e) => handleChange("bank_account_number", e.target.value)} readOnly={locked}
                    placeholder="Account number" className="premium-input font-mono tabular-nums read-only:opacity-70" />
                </FormField>

                <FormField label="IFSC Code" icon={Hash} error={errors.bank_ifsc_code} locked={locked}>
                  <input type="text" value={form.bank_ifsc_code} onChange={(e) => handleChange("bank_ifsc_code", e.target.value)} readOnly={locked}
                    placeholder="e.g. SBIN0001234" maxLength={11}
                    className={cn("premium-input font-mono uppercase tracking-wider read-only:opacity-70", errors.bank_ifsc_code && "border-destructive/50 focus:ring-destructive/30")} />
                </FormField>

                <FormField label="Branch" icon={MapPin} locked={locked}>
                  <input type="text" value={form.bank_branch_name} onChange={(e) => handleChange("bank_branch_name", e.target.value)} readOnly={locked}
                    placeholder="e.g. Zaveri Bazaar" className="premium-input read-only:opacity-70" />
                </FormField>
              </div>
            </div>

            {/* Signature Upload */}
            <section aria-labelledby="signature-title" className="elevated-card rounded-2xl p-6 lg:p-7 space-y-6">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-chart-1/10 flex items-center justify-center">
                  <Image className="w-4 h-4 text-chart-1" />
                </div>
                <h2 id="signature-title" className="text-sm font-display font-semibold text-foreground uppercase tracking-wider">Authorised Signatory</h2>
              </div>
              <p className="text-[11px] text-muted-foreground">
                {locked ? "Printed on invoices above \"Authorised Signatory\"." : "Upload a signature image to appear on invoices above \"Authorised Signatory\"."}
              </p>
              {locked ? (
                <div className="space-y-3">
                  {signaturePreview ? (
                    <div className="relative border border-border/50 rounded-xl p-4 bg-secondary/10 flex items-center justify-center">
                      <img src={signaturePreview} alt="Signature" className="max-h-24 object-contain" />
                    </div>
                  ) : (
                    <p className="text-[12px] text-muted-foreground">No signature yet.</p>
                  )}
                  <p className="text-[11px] text-muted-foreground flex items-center gap-1">
                    <Lock className="w-3 h-3" /> Only an admin can change this.
                  </p>
                </div>
              ) : signaturePreview && !removeSignature ? (
                <div className="space-y-3">
                  <div className="relative border border-border/50 rounded-xl p-4 bg-secondary/10 flex items-center justify-center">
                    <img src={signaturePreview} alt="Signature" className="max-h-24 object-contain" />
                  </div>
                  <div className="flex gap-2">
                    <label className="premium-btn-ghost text-[12px] flex-1 cursor-pointer">
                      <Upload className="w-3.5 h-3.5" /> Change
                      <input type="file" accept="image/*" className="hidden" onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          setSignatureFile(file);
                          setSignaturePreview(URL.createObjectURL(file));
                          setRemoveSignature(false);
                          setDirty(true);
                        }
                      }} />
                    </label>
                    <button type="button" onClick={() => { setRemoveSignature(true); setSignatureFile(null); setSignaturePreview(null); setDirty(true); }}
                      className="premium-btn-outline text-[12px] border-destructive/30 text-destructive">
                      <Trash2 className="w-3.5 h-3.5" /> Remove
                    </button>
                  </div>
                </div>
              ) : (
                <label className="block border-2 border-dashed border-border/50 rounded-xl p-8 text-center cursor-pointer hover:border-primary/30 hover:bg-primary/2 transition-all">
                  <Upload className="w-6 h-6 text-muted-foreground mx-auto mb-2" />
                  <p className="text-[12px] font-medium text-foreground">Click to upload signature</p>
                  <p className="text-[10px] text-muted-foreground mt-1">PNG or JPG, transparent background recommended</p>
                  <input type="file" accept="image/*" className="hidden" onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      setSignatureFile(file);
                      setSignaturePreview(URL.createObjectURL(file));
                      setRemoveSignature(false);
                      setDirty(true);
                    }
                  }} />
                </label>
              )}
            </section>
          </motion.div>

          {/* ── Sidebar ── */}
          {/* The whole column sticks, not its first card: the Tips card under it slid under the stuck card. It ends as far
              above the window's bottom as it starts below the top bar, and scrolls inside on a short laptop. */}
          <motion.div variants={fadeUp} className="lg:col-span-4 space-y-5 lg:sticky lg:top-24 lg:self-start lg:max-h-[calc(100vh-8rem)] lg:overflow-y-auto">
            <div className="elevated-card rounded-2xl p-6 space-y-3">
              <button type="submit" className="premium-btn-primary w-full h-11 text-[14px] font-semibold">
                <Save className="w-4 h-4" /> {isEdit ? "Update Business" : "Create Business"}
              </button>
              <button type="button" onClick={() => navigate("/billing/business/list")} className="premium-btn-ghost w-full h-11 text-[14px]">
                <X className="w-4 h-4" /> Cancel
              </button>

              {/* Completion meter */}
              <div className="pt-4 border-t border-border/30 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] text-muted-foreground font-medium">Profile Completion</span>
                  <span className={cn("text-[13px] font-bold tabular-nums",
                    completionPct === 100 ? "text-success" : completionPct > 50 ? "text-chart-1" : "text-muted-foreground"
                  )}>{completionPct}%</span>
                </div>
                <div className="w-full h-2 bg-secondary/40 rounded-full overflow-hidden">
                  <motion.div initial={{ width: 0 }} animate={{ width: `${completionPct}%` }}
                    transition={{ duration: 0.5, ease: "easeOut" as const }}
                    className={cn("h-full rounded-full transition-colors",
                      completionPct === 100 ? "bg-success" : "bg-gradient-to-r from-chart-4/60 to-chart-4"
                    )} />
                </div>
                <div className="space-y-1.5">
                  {completionFields.map((f) => {
                    const filled = !!(form as any)[f]?.trim();
                    const labels: Record<string, string> = {
                      name: "Business Name", mobile_number: "Mobile", gst_number: "GST Number", pan_number: "PAN",
                      email: "Email", state_name: "State", address: "Address",
                      bank_name: "Bank Name", bank_account_number: "Account No.", bank_ifsc_code: "IFSC Code", bank_branch_name: "Branch",
                    };
                    return (
                      <div key={f} className="flex items-center gap-2 text-[11px]">
                        <div className={cn("w-1.5 h-1.5 rounded-full", filled ? "bg-success" : "bg-border")} />
                        <span className={cn(filled ? "text-muted-foreground line-through" : "text-foreground")}>{labels[f]}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Tips */}
            <div className="elevated-card rounded-2xl p-5 space-y-3">
              <div className="flex items-center gap-2">
                <Info className="w-4 h-4 text-chart-3" />
                <h3 className="text-[12px] font-display font-semibold text-foreground uppercase tracking-wider">Tips</h3>
              </div>
              <ul className="space-y-2 text-[11px] text-muted-foreground">
                <li className="flex items-start gap-2"><span className="w-1 h-1 rounded-full bg-chart-3 mt-1.5 shrink-0" />GST number auto-detects state from the first 2 digits.</li>
                <li className="flex items-start gap-2"><span className="w-1 h-1 rounded-full bg-chart-3 mt-1.5 shrink-0" />GST, PAN & IFSC are auto-uppercased as you type.</li>
                <li className="flex items-start gap-2"><span className="w-1 h-1 rounded-full bg-chart-3 mt-1.5 shrink-0" />Bank details are printed on invoices for payment reference.</li>
                <li className="flex items-start gap-2"><span className="w-1 h-1 rounded-full bg-chart-3 mt-1.5 shrink-0" />Complete all fields for a professional invoice appearance.</li>
              </ul>
            </div>
          </motion.div>
        </motion.div>
      </form>

      <UnsavedChangesDialog blocker={blocker} />
    </div>
  );
}

/* Reusable form field wrapper */
function FormField({ label, icon: Icon, required, error, hint, locked, children }: {
  label: string; icon: React.ElementType; required?: boolean; error?: string; hint?: string; locked?: boolean; children: React.ReactNode;
}) {
  // The label names the field and its notes describe it, for a screen reader (review of G7): the lock note was
  // only seen, and the label named nothing.
  const id = useId();
  const notes = [error && `${id}-error`, hint && !error && `${id}-hint`, locked && `${id}-locked`].filter(Boolean).join(" ") || undefined;
  let tied = false;
  const field = Children.map(children, (child) => {
    if (tied || !isValidElement(child) || !["input", "select", "textarea"].includes(child.type as string)) return child;
    tied = true;
    // A field marked required says so to a screen reader too (D-28).
    return cloneElement(child as React.ReactElement<Record<string, unknown>>, { id, "aria-describedby": notes, "aria-required": required || undefined });
  });
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="flex items-center gap-1.5 text-[12px] font-semibold text-foreground uppercase tracking-wider">
        <Icon className="w-3 h-3 text-muted-foreground" />
        {label}
        {required && <span className="text-destructive">*</span>}
      </label>
      {field}
      {error && (
        <p id={`${id}-error`} className="text-[11px] text-destructive flex items-center gap-1">
          <AlertTriangle className="w-3 h-3" /> {error}
        </p>
      )}
      {hint && !error && (
        <p id={`${id}-hint`} className="text-[11px] text-chart-3 flex items-center gap-1">
          <CheckCircle2 className="w-3 h-3" /> {hint}
        </p>
      )}
      {locked && (
        <p id={`${id}-locked`} className="text-[11px] text-muted-foreground flex items-center gap-1">
          <Lock className="w-3 h-3" /> Only an admin can change this.
        </p>
      )}
    </div>
  );
}
