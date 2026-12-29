import { Children, cloneElement, isValidElement, useEffect, useId, useRef, useState } from "react";
import { useGstinLookup } from "@/hooks/useGstinLookup";
import { validateGstin } from "@/utils/gstin";
import GstinStatus from "@/components/GstinStatus";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { UserPlus, Phone, Mail, MapPin, Hash, CreditCard, Save } from "lucide-react";
import { stateChoices, stateOfGstin } from "@/utils/stateOptions";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/utils/utils";
import { useCustomers, type Customer } from "@/hooks/useDataStore";
import api from "@/utils/api";
import { findByName, isNameTaken, nameTakenText, sameName } from "@/utils/nameClash";
import { formatApiError, errorTag } from "@/utils/apiError";
import { mobileProblem, phoneDigits } from "@/utils/phone";
import { isEmail } from "@/utils/email";

interface QuickCustomerModalProps {
  open: boolean;
  onClose: () => void;
  // The firms the new customer is linked to: the invoice form's, already loaded (B-24). The pop-up loaded them again.
  businessIds: string[];
  // address and pan: the invoice form's tax warnings read them (a blank one is a real blank, not "not loaded").
  // The customer to put on the bill: the one just added, or the one already on file that "Use them" picks (B-17).
  onCreated: (customer: { id: string; name: string; gst: string; state: string; mobile: string; address: string; pan: string }) => void;
  // Practice (local): the customer is kept only with the practice bill, never sent: no POST and no name look-up. It
  // comes back with a negative id, which no customer on file has.
  local?: boolean;
}

export default function QuickCustomerModal({ open, onClose, businessIds, onCreated, local = false }: QuickCustomerModalProps) {
  const { toast } = useToast();
  // Only to create: the list is never shown, and loaded 1,000 customers with the form (B-24); onCreated hands the
  // form the new one.
  const { create: createCustomer } = useCustomers(undefined, undefined, false);
  const [form, setForm] = useState({
    name: "", gst: "", pan: "", mobile: "", email: "", state: "", address: "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});

  // A name already on file (B-17): names are unique, and a second "Ramesh Kumar" was refused with a raw 400. The
  // server is asked once for a name, as its box is left or on Create; the strip offers that customer, or a name with
  // the town added.
  const [clash, setClash] = useState<Customer | null>(null);
  // The answer for the name asked last, kept as it comes: leaving the box by clicking Create asks once, not twice.
  const lookedUp = useRef<{ name: string; found: Promise<Customer | null> } | null>(null);
  const nameNow = useRef("");
  const findClash = (name: string, again = false): Promise<Customer | null> => {
    const wanted = name.trim().replace(/\s+/g, " ");
    if (!wanted) return Promise.resolve(null);
    if (!again && lookedUp.current && sameName(lookedUp.current.name, wanted)) return lookedUp.current.found;
    const found = api.get("customers/", { params: { search: wanted, page_size: 50 } })
      .then((res) => {
        const rows: Customer[] = res.data?.results ?? (Array.isArray(res.data) ? res.data : []);
        // The very name typed before one of it in another case: an import's "RAMESH KUMAR" beside "Ramesh Kumar"
        // (review of B-17).
        return findByName(rows, wanted) ?? null;
      })
      .catch(() => null); // The server's own refusal still stands behind it.
    lookedUp.current = { name: wanted, found };
    return found;
  };
  const checkName = async (name: string) => {
    const found = await findClash(name);
    if (sameName(nameNow.current, name)) setClash(found);
  };

  const handleChange = (field: string, val: string) => {
    const processed = (field === "gst" || field === "pan") ? val.toUpperCase() : val;
    setForm((p) => ({ ...p, [field]: processed }));
    if (errors[field]) setErrors((p) => ({ ...p, [field]: "" }));
    if (field === "name") { nameNow.current = processed; setClash(null); }
  };

  const reset = () => {
    setForm({ name: "", gst: "", pan: "", mobile: "", email: "", state: "", address: "" });
    setErrors({});
    setClash(null);
    nameNow.current = "";
    // The pop-up serves bill after bill: a name it has just added is on file for the next (review of B-17).
    lookedUp.current = null;
  };
  const pickOnFile = (c: Customer) => {
    onCreated({
      id: String(c.id), name: c.name, gst: c.gst_number || "", state: c.state_name || "", mobile: c.mobile_number || "",
      address: c.address || "", pan: c.pan_number || "",
    });
    reset();
  };

  const gstinState = useGstinLookup(form.gst);
  useEffect(() => {
    if (gstinState.status !== "done" || !gstinState.data.valid) return;
    const d = gstinState.data;
    setForm((p) => ({
      ...p,
      name: p.name || d.trade_name || d.legal_name || p.name,
      pan: p.pan || d.pan || "",
      state: p.state || d.state_name || "",
      address: p.address || d.address || "",
    }));
    // A name it fills in is looked up as a typed one is, which raised no strip (review of B-17).
    const filled = !form.name.trim() && (d.trade_name || d.legal_name);
    if (filled && !local) {
      nameNow.current = filled;
      void checkName(filled);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gstinState]);

  const handleGSTChange = (val: string) => {
    const upper = val.toUpperCase();
    handleChange("gst", upper);
    const state = !form.state && stateOfGstin(upper)?.value;
    if (state) setForm((p) => ({ ...p, state }));
  };

  const validate = () => {
    const errs: Record<string, string> = {};
    if (!form.name.trim()) errs.name = "Name is required";
    const mobile = mobileProblem(form.mobile);
    if (mobile) errs.mobile = mobile;
    if (form.gst) { const v = validateGstin(form.gst); if (!v.ok) errs.gst = v.reason; }
    // What Django takes, and no more, as on the customer and firm forms (D-28): "a@b.c" went to the server and came
    // back refused.
    if (form.email && !isEmail(form.email.trim())) errs.email = "Enter valid email";
    return errs;
  };

  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const errs = validate();
    if (Object.keys(errs).length > 0) {
      setErrors(errs);
      return;
    }
    if (local) {
      onCreated({
        id: String(-Date.now()), name: form.name.trim(), gst: form.gst, state: form.state, mobile: form.mobile,
        address: form.address, pan: form.pan,
      });
      reset();
      return;
    }
    setSubmitting(true);
    const onFile = await findClash(form.name);
    if (onFile) {
      setClash(onFile);
      setSubmitting(false);
      return;
    }
    try {
      // Send with correct API field names
      const payload = {
        name: form.name,
        gst_number: form.gst,
        pan_number: form.pan,
        mobile_number: form.mobile,
        email: form.email,
        // The box holds the server's spelling (D-29): upper-cased, "Jammu & Kashmir" was refused.
        state_name: form.state,
        address: form.address,
        businesses: businessIds,
      };
      const created = await createCustomer(payload);
      toast({ title: "Customer Created", description: form.name });
      onCreated({
        id: String(created.id),
        name: created.name || form.name,
        gst: created.gst_number || form.gst,
        state: created.state_name || form.state,
        mobile: created.mobile_number || form.mobile,
        address: created.address ?? form.address,
        pan: created.pan_number ?? form.pan,
      });
      reset();
    } catch (err: any) {
      // Added meanwhile, or missed by the look-up: the strip if that customer can be found now, else the same words.
      const onFileNow = isNameTaken(err) ? await findClash(form.name, true) : null;
      if (onFileNow) setClash(onFileNow);
      else toast({
        title: `Creation Failed ${errorTag(err)}`, variant: "destructive", duration: 12000,
        description: isNameTaken(err) ? nameTakenText({ name: form.name.trim() }, form, false) : formatApiError(err, "Could not create customer."),
      });
    }
    setSubmitting(false);
  };

  // Radix Dialog: focus trap, Escape, outside-click, aria-modal and a named
  // close control for free. The hand-rolled overlay had none of them (E7).
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="glass-panel rounded-2xl sm:rounded-2xl w-full max-w-lg p-6 space-y-5 max-h-[90vh] overflow-y-auto z-[60]">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center">
                  <UserPlus className="w-5 h-5 text-primary" />
                </div>
                <div>
                  <DialogTitle className="text-base font-display font-bold text-foreground">Quick Add Customer</DialogTitle>
                  <DialogDescription className="text-[12px] text-muted-foreground">
                    {local ? "Kept only with this practice bill, on this device" : "Create without leaving the invoice"}
                  </DialogDescription>
                </div>
              </div>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Name" icon={UserPlus} required error={errors.name}>
                  <input type="text" value={form.name} onChange={(e) => handleChange("name", e.target.value)} onBlur={() => { if (!local) void checkName(form.name); }}
                    placeholder="Customer name" className={cn("premium-input", errors.name && "border-destructive/50", clash && "border-amber-500")} />
                </Field>
                <Field label="Mobile" icon={Phone} error={errors.mobile}>
                  <input type="tel" inputMode="numeric" autoComplete="tel-national" value={form.mobile} onChange={(e) => handleChange("mobile", phoneDigits(e.target.value))}
                    placeholder="10-digit (optional)" className={cn("premium-input tabular-nums", errors.mobile && "border-destructive/50")} />
                </Field>
                {clash && (
                  <div role="status" className="sm:col-span-2 flex items-center gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-[12px] text-foreground">
                    <span className="flex-1">{nameTakenText(clash, form, true)}</span>
                    <button type="button" onClick={() => pickOnFile(clash)} className="premium-btn-primary !h-[34px] !px-3 !rounded-[10px] !text-[12px] whitespace-nowrap shrink-0">
                      Use them
                    </button>
                  </div>
                )}
                <Field label="GST Number" icon={Hash} error={errors.gst}>
                  <input type="text" value={form.gst} onChange={(e) => handleGSTChange(e.target.value)}
                    placeholder="e.g. 27AABCK5461H1ZO" maxLength={15}
                    className={cn("premium-input font-mono uppercase tracking-wider", errors.gst && "border-destructive/50")} />
                  <GstinStatus state={gstinState} />
                </Field>
                <Field label="State" icon={MapPin}>
                  <select value={form.state} onChange={(e) => handleChange("state", e.target.value)} className="premium-select w-full">
                    <option value="">Select State</option>
                    {stateChoices(form.state).map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </select>
                </Field>
                <Field label="Email" icon={Mail} error={errors.email}>
                  <input type="email" maxLength={255} value={form.email} onChange={(e) => handleChange("email", e.target.value)}
                    placeholder="email@example.com" className={cn("premium-input", errors.email && "border-destructive/50")} />
                </Field>
                <Field label="PAN" icon={CreditCard}>
                  <input type="text" value={form.pan} onChange={(e) => handleChange("pan", e.target.value.toUpperCase())}
                    placeholder="AABCK5461H" maxLength={10} className="premium-input font-mono uppercase" />
                </Field>
                {/* Sent with the customer all along, and printed on the bill, but never shown (B-17). */}
                <div className="sm:col-span-2">
                  <Field label="Address" icon={MapPin}>
                    <textarea value={form.address} onChange={(e) => handleChange("address", e.target.value)} rows={2}
                      placeholder="House, street, town (printed on the bill)" className="premium-input h-auto py-2.5 resize-none" />
                  </Field>
                </div>
              </div>

              <div className="flex gap-3 pt-2">
                <button type="button" onClick={onClose} className="premium-btn-ghost flex-1 h-10 text-[13px]">Cancel</button>
                <button type="submit" disabled={submitting} className="premium-btn-primary flex-1 h-10 text-[13px] disabled:opacity-60">
                  <Save className="w-4 h-4" /> {local ? "Add to practice bill" : "Create Customer"}
                </button>
              </div>
            </form>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, icon: Icon, required, error, children }: {
  label: string; icon: any; required?: boolean; error?: string; children: React.ReactNode;
}) {
  // The label names its field, as in the firm form (review of B-38): none was tied, and the State box had no name.
  const id = useId();
  let tied = false;
  const field = Children.map(children, (child) => {
    if (tied || !isValidElement(child) || !["input", "select", "textarea"].includes(child.type as string)) return child;
    tied = true;
    return cloneElement(child as React.ReactElement<Record<string, unknown>>, { id });
  });
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-[11px] font-semibold text-foreground uppercase tracking-wider flex items-center gap-1.5">
        <Icon className="w-3 h-3 text-muted-foreground" /> {label}
        {required && <span className="text-destructive">*</span>}
      </label>
      {field}
      {error && <p className="text-[10px] text-destructive">{error}</p>}
    </div>
  );
}
