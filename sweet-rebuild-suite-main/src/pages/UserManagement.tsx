import { Fragment, useState, useEffect, useMemo } from "react";
import { Users, Plus, Shield, Pencil, UserCheck, UserX, Loader2, X, Search } from "lucide-react";
import Breadcrumbs from "@/components/Breadcrumbs";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { motion } from "framer-motion";
import { cn, pluralize } from "@/utils/utils";
import { useToast } from "@/hooks/use-toast";
import { usePermission } from "@/hooks/usePermission";
import { useAuth } from "@/contexts/AuthContext";
import { useIsMobile } from "@/hooks/use-mobile";
import api from "@/utils/api";
import { formatApiError, errorTag } from "@/utils/apiError";

interface UserData {
  id: number;
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  full_name: string;
  role: string;
  is_active: boolean;
  is_owner?: boolean;
  // Signs in to the Django admin (review 4's S4); only the owner changes such an account.
  is_staff?: boolean;
  date_joined: string;
  last_login: string | null;
}

const ROLE_CONFIG = {
  admin: { label: "Admin", color: "text-destructive", bg: "bg-destructive/12", desc: "Full access" },
  editor: { label: "Editor", color: "text-chart-3", bg: "bg-chart-3/12", desc: "Create & edit" },
  viewer: { label: "Viewer", color: "text-chart-1", bg: "bg-chart-1/12", desc: "Read only" },
};

const roleOf = (u: UserData) => ROLE_CONFIG[u.role as keyof typeof ROLE_CONFIG] || ROLE_CONFIG.viewer;
// Initials sourced from full_name (display name) with username fallback — matches the convention used on
// CustomerList / BusinessList for consistency.
const initialOf = (u: UserData) => (u.full_name || u.username || "?").trim().charAt(0).toUpperCase();
const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

// No change the server refuses (D-03): your own role and status, and unless you are the owner, the owner's account or
// one with Django admin access (is_staff: another admin could set its password and enter the Django admin as it; S4).
const lockedFor = (u: UserData, me: { id: string; isOwner?: boolean } | null | undefined) =>
  String(u.id) === String(me?.id) ? "You" : me?.isOwner ? "" : u.is_owner ? "Owner" : u.is_staff ? "Owner only" : "";
const LOCKED_WHY: Record<string, string> = {
  You: "Another admin changes your role or status",
  Owner: "Only the owner can change the owner's account",
  "Owner only": "Only the owner can change an account with Django admin access",
};

/** "You", "Owner" or "Owner only" where the buttons would be. Said to a screen reader too: a tooltip never reaches a
 *  keyboard or a touch (review of G7). `relative` holds the absolutely placed sr-only text inside the table's scroller:
 *  with no positioned ancestor it escaped the scroller's clip and widened the page to 827 px at 768 (measured). */
function LockedNote({ who, className }: { who: string; className?: string }) {
  return (
    <span className={cn("relative text-[11px] text-muted-foreground", className)} title={LOCKED_WHY[who]}>
      <span>{who}</span>
      <span className="sr-only">: {LOCKED_WHY[who]}</span>
    </span>
  );
}

/** A user on a phone or a tablet (P1-f, I-1): what the table's row says, as a card, its buttons 44 px to tap. The role
 *  is a select straight away, as drawn, in place of the table's pencil. */
function UserCard({ u, lockedAs, onRole, onToggle, onSetPassword }: {
  u: UserData;
  lockedAs: string;
  onRole: (id: number, role: string) => void;
  onToggle: (id: number, isActive: boolean, username: string) => void;
  onSetPassword: (u: UserData) => void;
}) {
  const rc = roleOf(u);
  const name = u.full_name || u.username;
  return (
    <li className="elevated-card rounded-2xl p-3.5 space-y-2.5">
      <div className="flex items-center gap-2.5">
        <div className={cn("w-9 h-9 rounded-xl flex items-center justify-center text-[13px] font-bold shrink-0",
          lockedAs === "You" ? "bg-primary text-primary-foreground" : "bg-primary/15 text-primary")}>
          {initialOf(u)}
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-[14px] font-semibold text-foreground truncate">{name}</p>
          <p className="text-[12px] text-muted-foreground truncate">@{u.username}{u.email ? ` · ${u.email}` : ""}</p>
        </div>
        <span className={cn("premium-badge text-[10px] shrink-0", u.is_active ? "bg-success/12 text-success" : "bg-destructive/12 text-destructive")}>
          {u.is_active ? "Active" : "Inactive"}
        </span>
      </div>
      <div className="flex items-center gap-2 text-[13px]">
        <span className="w-11 shrink-0 text-muted-foreground">Role</span>
        {/* An owner's role is no one's to change here (review "wave", W2): they are an admin whatever is picked. */}
        {lockedAs || u.is_owner ? (
          <>
            <span className={cn("premium-badge text-[10px]", rc.bg, rc.color)}>{rc.label}</span>
            {lockedAs && <LockedNote who={lockedAs} className="ml-auto" />}
          </>
        ) : (
          <select aria-label={`Role, ${name}`} value={u.role} onChange={(e) => onRole(u.id, e.target.value)} className="premium-select flex-1 min-w-0">
            <option value="admin">Admin</option>
            <option value="editor">Editor</option>
            <option value="viewer">Viewer</option>
          </select>
        )}
      </div>
      {!lockedAs && (
        // Set password as on the table's row (D-24), in its gold outline, and like the row offered only where the
        // other buttons are: the phone had no way to set a password. Its name starts with the words it shows, as its
        // neighbours' do, so "Tap Set password" in Voice Control finds it (M-3).
        <div className="flex gap-2">
          <button type="button" onClick={() => onSetPassword(u)} aria-label={`Set password, ${name}`}
            className="flex-1 h-11 rounded-xl border border-primary/50 text-primary text-[13px] font-medium hover:bg-primary/10 transition-colors">
            Set password
          </button>
          <button type="button" onClick={() => onToggle(u.id, u.is_active, u.username)} aria-label={`${u.is_active ? "Deactivate" : "Activate"} ${name}`}
            className={cn("flex-1 h-11 rounded-xl border border-border text-[13px] font-medium hover:bg-secondary/40 transition-colors",
              u.is_active ? "text-destructive" : "text-success")}>
            {u.is_active ? "Deactivate" : "Activate"}
          </button>
        </div>
      )}
      <p className="text-[12px] text-muted-foreground">
        Joined {u.date_joined ? shortDate(u.date_joined) : "—"} · last login {u.last_login ? shortDate(u.last_login) : "never"}
      </p>
    </li>
  );
}

/**
 * An email that may wrap only after its "@" and its dots (review of D-24, M-3): wrapping anywhere broke even short ones
 * mid-word ("vlodha98@g / mail.com"). A <wbr> adds nothing to the text, so a copy is the email as typed.
 */
function wrappableEmail(email: string) {
  return email.split(/([@.])/).map((part, i) => (part === "@" || part === "." ? <Fragment key={i}>{part}<wbr /></Fragment> : part));
}

/**
 * An admin sets a person's password, typed twice (D-24): nobody could reset a forgotten one in the app. The server runs
 * Django's password checks and its words are shown as they come.
 */
function SetPasswordDialog({ person, onClose }: { person: UserData | null; onClose: () => void }) {
  const { toast } = useToast();
  // A phone's boxes are 44 px to tap, with the boxes' own 14 px text, as the bill form's phone boxes. iOS Safari
  // doesn't zoom in on a focused box under 16 px here: index.html's viewport has maximum-scale=1 for that (S-2).
  const isMobile = useIsMobile();
  const box = cn("premium-input", isMobile ? "h-11" : "text-[13px]");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  // A fresh pair of boxes for each person.
  useEffect(() => { setPassword(""); setAgain(""); setProblem(""); }, [person]);
  // The last person shown, so the title still names them while the dialog closes (review of D-24).
  const [last, setLast] = useState(person);
  if (person && person !== last) setLast(person);
  const shown = person ?? last;
  // Not while it saves: an answer that came back after it closed landed in the next person's dialog (review).
  const close = () => { if (!saving) onClose(); };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!person) return;
    if (password !== again) { setProblem("The two passwords don't match."); return; }
    setProblem("");
    setSaving(true);
    try {
      await api.patch("users/", { user_id: person.id, password });
      toast({
        title: "Password set",
        description: `${person.first_name || person.full_name || person.username} is signed out on every device, and signs in with the new password.`,
      });
      onClose();
    } catch (err) {
      setProblem(formatApiError(err, "Could not set the password."));
    }
    setSaving(false);
  };

  return (
    <Dialog open={!!person} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent aria-describedby={undefined} className="glass-panel rounded-2xl sm:rounded-2xl w-full max-w-sm p-6">
        <DialogTitle className="text-base font-display font-bold text-foreground">
          Set {shown?.first_name || shown?.full_name || shown?.username}'s password
        </DialogTitle>
        <form onSubmit={submit} className="space-y-3">
          {/* Whose password it is, for the browser: Chrome offered to save it as the admin's own (review of D-24). */}
          <input type="text" autoComplete="username" value={shown?.username ?? ""} readOnly hidden />
          <div className="space-y-1.5">
            <label htmlFor="set-password-new" className="text-[11px] font-semibold text-foreground uppercase tracking-wider">New password</label>
            <input id="set-password-new" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className={box} />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="set-password-again" className="text-[11px] font-semibold text-foreground uppercase tracking-wider">Again</label>
            <input id="set-password-again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} className={box} />
          </div>
          {problem && <p role="alert" className="text-[12px] text-destructive">{problem}</p>}
          <div className="flex gap-2 justify-end pt-1">
            <button type="button" onClick={close} disabled={saving} className="premium-btn-ghost text-[12px] disabled:opacity-40">Cancel</button>
            <button type="submit" disabled={!password || !again || saving} className="premium-btn-primary text-[12px] disabled:opacity-40">
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Set password
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function UserManagement() {
  const { toast } = useToast();
  const { canManageUsers } = usePermission();
  const { user: me } = useAuth();
  // Cards below 1024 px, on tablets too: there the table, with Set password, outgrew its card and hid Deactivate behind
  // a sideways scroll (I-1). From 1024 the card is 832 px wide, and the table fits it.
  const cards = useIsMobile(1024);
  const [users, setUsers] = useState<UserData[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState({ username: "", password: "", email: "", first_name: "", last_name: "", role: "editor" });
  // Typed twice, so a typo can't lock a new person out (D-24); never sent.
  const [confirmPassword, setConfirmPassword] = useState("");
  const [settingPasswordFor, setSettingPasswordFor] = useState<UserData | null>(null);
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | "admin" | "editor" | "viewer">("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("all");

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (q && !u.username.toLowerCase().includes(q) && !(u.full_name || "").toLowerCase().includes(q) && !(u.email || "").toLowerCase().includes(q)) return false;
      if (roleFilter !== "all" && u.role !== roleFilter) return false;
      if (statusFilter === "active" && !u.is_active) return false;
      if (statusFilter === "inactive" && u.is_active) return false;
      return true;
    });
  }, [users, search, roleFilter, statusFilter]);

  const fetchUsers = async () => {
    try {
      const res = await api.get("users/");
      setUsers(res.data);
    } catch (err: any) {
      // Previously swallowed silently — the user saw an infinite skeleton
      // when the API errored (e.g. 403 due to JWT expiry). Surface the
      // failure so they can refresh or re-login.
      toast({ title: `Failed to load users ${errorTag(err)}`, description: formatApiError(err, "Could not fetch user list."), variant: "destructive", duration: 12000 });
    }
    setLoading(false);
  };

  // An admin's list (AdminOnlyPermission): anyone else asked first and got a 403 toast under "Access Denied" (D-14).
  useEffect(() => { if (canManageUsers) fetchUsers(); }, [canManageUsers]);

  if (!canManageUsers) {
    return (
      <div className="p-6 lg:p-8">
        <div className="elevated-card rounded-2xl p-12 flex flex-col items-center gap-4 text-center max-w-md mx-auto">
          <div className="w-16 h-16 rounded-2xl bg-destructive/10 border border-destructive/20 flex items-center justify-center">
            <Shield className="w-8 h-8 text-destructive/60" />
          </div>
          <div>
            <p className="text-[15px] font-semibold text-foreground">Access Denied</p>
            <p className="text-[12px] text-muted-foreground mt-1">Only admins can manage users. Contact your workspace owner if you need access.</p>
          </div>
        </div>
      </div>
    );
  }

  const handleCreate = async () => {
    if (!createForm.username || !createForm.password) {
      toast({ title: "Missing Fields", description: "Username and password required.", variant: "destructive" });
      return;
    }
    if (createForm.password !== confirmPassword) {
      toast({ title: "Passwords don't match", description: "Type the same password in both boxes.", variant: "destructive" });
      return;
    }
    setCreating(true);
    try {
      await api.post("users/", createForm);
      toast({ title: "User Created", description: `${createForm.username} added as ${createForm.role}` });
      setShowCreate(false);
      setCreateForm({ username: "", password: "", email: "", first_name: "", last_name: "", role: "editor" });
      setConfirmPassword("");
      fetchUsers();
    } catch (err: any) {
      toast({ title: `Failed ${errorTag(err)}`, description: formatApiError(err, "Could not create user."), variant: "destructive", duration: 12000 });
    }
    setCreating(false);
  };

  const handleRoleChange = async (userId: number, newRole: string) => {
    // Optimistic update — flip the badge instantly, reconcile from server
    // on success, roll back on failure. Previously the page did a full
    // fetchUsers() refetch after every change, producing a ~200ms blink
    // of the badge dropping back to its old value before the new one
    // appeared.
    const prev = users;
    setUsers((current) => current.map((u) => u.id === userId ? { ...u, role: newRole } : u));
    setEditingId(null);
    try {
      await api.patch("users/", { user_id: userId, role: newRole });
      toast({ title: "Role Updated", description: `Changed to ${newRole}` });
    } catch (err: any) {
      setUsers(prev); // roll back
      toast({ title: `Failed ${errorTag(err)}`, description: formatApiError(err, "Could not update role."), variant: "destructive", duration: 12000 });
    }
  };

  const handleToggleActive = async (userId: number, isActive: boolean, username: string) => {
    // Soft guard against the admin deactivating themselves and losing access
    // to this page. The backend should enforce this too, but a confirm here
    // keeps the user from a foot-gun click.
    if (isActive) {
      const ok = confirm(`Deactivate "${username}"? They won't be able to sign in until you reactivate.`);
      if (!ok) return;
    }
    const prev = users;
    setUsers((current) => current.map((u) => u.id === userId ? { ...u, is_active: !isActive } : u));
    try {
      await api.patch("users/", { user_id: userId, is_active: !isActive });
      toast({ title: isActive ? "User Deactivated" : "User Activated", description: username });
    } catch (err: any) {
      setUsers(prev); // roll back
      toast({ title: `Failed ${errorTag(err)}`, description: formatApiError(err, "Could not toggle user state."), variant: "destructive", duration: 12000 });
    }
  };

  // No users, or none the filters keep: the table's last row, or a card of its own on a phone.
  const noUsers = (
    <>
      <Users className="w-8 h-8 mx-auto mb-2 opacity-30" />
      <p className="text-sm font-medium text-foreground/70">
        {users.length === 0 ? "No users yet" : "No users match these filters"}
      </p>
      {users.length === 0 ? (
        <button onClick={() => setShowCreate(true)} className="mt-2 text-[12px] text-primary hover:underline font-medium inline-flex items-center gap-1.5">
          <Plus className="w-3 h-3" /> Create your first user
        </button>
      ) : (
        <button onClick={() => { setSearch(""); setRoleFilter("all"); setStatusFilter("all"); }} className="mt-2 text-[12px] text-primary hover:underline font-medium">Clear filters</button>
      )}
    </>
  );

  return (
    <div className="space-y-5 max-w-4xl mx-auto p-6 lg:p-8">
      <Breadcrumbs items={[{ label: "Settings", href: "/billing/settings" }, { label: "User Management" }]} />

      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center">
            <Users className="w-5 h-5 text-primary" />
          </div>
          <div>
            <h1 className="text-2xl font-display font-bold text-foreground tracking-tight">User Management</h1>
            <p className="text-sm text-muted-foreground">
              {users.length === filteredUsers.length
                ? pluralize(users.length, "user")
                : `${filteredUsers.length} of ${pluralize(users.length, "user")}`}
            </p>
          </div>
        </div>
        <button onClick={() => setShowCreate(!showCreate)} className={cn("text-[13px]", showCreate ? "premium-btn-ghost" : "premium-btn-primary")}>
          {showCreate ? <><X className="w-4 h-4" /> Cancel</> : <><Plus className="w-4 h-4" /> Add User</>}
        </button>
      </div>

      {/* Filter row — search by name / username / email, role, active.
          Past a handful of users the page was an undifferentiated scroll;
          this makes it actually navigable. */}
      {users.length > 3 && (
        <div className="elevated-card rounded-2xl p-3 flex items-center gap-2 flex-wrap">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, username, or email…" className="premium-input pl-9 w-full text-[13px]" />
          </div>
          <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value as any)} className="premium-select text-[12px]">
            <option value="all">All Roles</option>
            <option value="admin">Admin</option>
            <option value="editor">Editor</option>
            <option value="viewer">Viewer</option>
          </select>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as any)} className="premium-select text-[12px]">
            <option value="all">All Status</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
          {(search || roleFilter !== "all" || statusFilter !== "all") && (
            <button onClick={() => { setSearch(""); setRoleFilter("all"); setStatusFilter("all"); }} className="text-[12px] text-destructive hover:underline font-medium px-2">Clear</button>
          )}
        </div>
      )}

      {/* Create User Form */}
      {showCreate && (
        <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} className="elevated-card rounded-2xl p-5 space-y-4">
          <h3 className="text-[13px] font-display font-semibold">Create New User</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* The whole first row, so Password and Confirm password pair on the second (review of D-24). */}
            <input value={createForm.username} onChange={(e) => setCreateForm(p => ({ ...p, username: e.target.value }))} placeholder="Username *" className="premium-input text-[13px] sm:col-span-2" />
            <input value={createForm.password} onChange={(e) => setCreateForm(p => ({ ...p, password: e.target.value }))} placeholder="Password *" type="password" autoComplete="new-password" className="premium-input text-[13px]" />
            <input value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="Confirm password *" type="password" autoComplete="new-password" className="premium-input text-[13px]" />
            <input value={createForm.first_name} onChange={(e) => setCreateForm(p => ({ ...p, first_name: e.target.value }))} placeholder="First Name" className="premium-input text-[13px]" />
            <input value={createForm.last_name} onChange={(e) => setCreateForm(p => ({ ...p, last_name: e.target.value }))} placeholder="Last Name" className="premium-input text-[13px]" />
            <input value={createForm.email} onChange={(e) => setCreateForm(p => ({ ...p, email: e.target.value }))} placeholder="Email" className="premium-input text-[13px]" />
            <select value={createForm.role} onChange={(e) => setCreateForm(p => ({ ...p, role: e.target.value }))} className="premium-select text-[13px]">
              <option value="admin">Admin — Full access</option>
              <option value="editor">Editor — Create & edit</option>
              <option value="viewer">Viewer — Read only</option>
            </select>
          </div>
          <div className="flex gap-2 justify-end">
            <button onClick={() => setShowCreate(false)} className="premium-btn-ghost text-[12px]">Cancel</button>
            <button onClick={handleCreate} disabled={creating} className="premium-btn-primary text-[12px]">
              {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />} Create
            </button>
          </div>
        </motion.div>
      )}

      {/* Users: a card each on a phone or a tablet, where the table ran off the screen (P1-f, I-1); the table from
          1024 px. */}
      {cards && !loading ? (
        filteredUsers.length === 0 ? (
          <div className="elevated-card rounded-2xl text-center py-12 text-muted-foreground">{noUsers}</div>
        ) : (
          <ul aria-label="Users" className="space-y-3">
            {filteredUsers.map((u) => (
              <UserCard key={u.id} u={u} lockedAs={lockedFor(u, me)} onRole={handleRoleChange} onToggle={handleToggleActive} onSetPassword={setSettingPasswordFor} />
            ))}
          </ul>
        )
      ) : (
      <div className="elevated-card rounded-2xl overflow-hidden">
        {loading ? (
          <div className="p-12 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-muted-foreground" /></div>
        ) : (
          <div className="overflow-x-auto -mx-px">
          {/* Cells 16 px in from their edges, not 20 (I-1): with Set password, 20 px cells outgrew the 832 px card in
              Arial's widths, even with short names. */}
          <table className="table-premium text-[13px] min-w-[720px] [&_th]:px-4 [&_td]:px-4">
            <thead><tr><th>User</th><th>Email</th><th>Role</th><th>Status</th><th>Joined</th><th>Last Login</th><th>Actions</th></tr></thead>
            <tbody>
              {filteredUsers.map((u) => {
                const rc = roleOf(u);
                const initial = initialOf(u);
                const lockedAs = lockedFor(u, me);
                return (
                  <tr key={u.id}>
                    <td>
                      <div className="flex items-center gap-2">
                        <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary text-[11px] font-bold">
                          {initial}
                        </div>
                        {/* At most 88 px, so the table fits its card (I-1): a long @username ends with "…", whole
                            in its title, and a name with no space to wrap at (the username, when there's no name)
                            breaks. */}
                        <div className="max-w-[88px]">
                          <p className="font-medium break-words">{u.full_name || u.username}</p>
                          <p className="text-[10px] text-muted-foreground truncate" title={`@${u.username}`}>@{u.username}</p>
                        </div>
                      </div>
                    </td>
                    {/* A long email wraps: with Set password the table outgrew an 832 px card (review of D-24). */}
                    <td className="text-muted-foreground">{u.email ? wrappableEmail(u.email) : "-"}</td>
                    <td>
                      {editingId === u.id ? (
                        <select defaultValue={u.role} onChange={(e) => handleRoleChange(u.id, e.target.value)} onBlur={() => setEditingId(null)} autoFocus
                          className="premium-select text-[11px] w-24">
                          <option value="admin">Admin</option>
                          <option value="editor">Editor</option>
                          <option value="viewer">Viewer</option>
                        </select>
                      ) : (
                        <span className={cn("premium-badge text-[10px]", rc.bg, rc.color)}>{rc.label}</span>
                      )}
                    </td>
                    <td>
                      <span className={cn("premium-badge text-[10px]", u.is_active ? "bg-success/12 text-success" : "bg-destructive/12 text-destructive")}>
                        {u.is_active ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="text-muted-foreground text-[11px]" title={u.date_joined ? new Date(u.date_joined).toLocaleString("en-IN") : ""}>
                      {u.date_joined ? shortDate(u.date_joined) : "—"}
                    </td>
                    <td className="text-muted-foreground text-[11px]">
                      {u.last_login ? shortDate(u.last_login) : "Never"}
                    </td>
                    <td>
                      {lockedAs ? (
                        <LockedNote who={lockedAs} />
                      ) : (
                      // 44 px to tap, drawn as before (D-25): the 26 px pencil and Deactivate reach 16 px out across
                      // the cell's padding and 9 px up and down, the 32 px Set password 6 px up and down, and each 2 px
                      // into the 4 px between two, where they meet. Set password's insets are 1 px more, as an ::after
                      // starts inside its 1 px border (S-1).
                      // No pencil on an owner's row, the owner's own view included: an owner is an admin whatever role
                      // is picked, and the server refuses the change (review "wave", W2). Set password, first then,
                      // reaches across the cell's padding as the pencil does.
                      <div className="flex items-center gap-1">
                        {!u.is_owner && (
                        <button onClick={() => setEditingId(u.id)} className="relative after:absolute after:-inset-y-[9px] after:-left-4 after:-right-0.5 p-1.5 rounded-lg hover:bg-secondary/50 text-muted-foreground hover:text-primary transition-colors" title="Change role">
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        )}
                        <button onClick={() => setSettingPasswordFor(u)} className={cn("relative after:absolute after:-inset-y-[7px] h-8 px-2.5 rounded-[10px] border border-primary/50 text-primary text-[12px] font-medium whitespace-nowrap hover:bg-primary/10 transition-colors",
                          u.is_owner ? "after:-left-[17px] after:-right-[3px]" : "after:-inset-x-[3px]")}>
                          Set password
                        </button>
                        <button onClick={() => handleToggleActive(u.id, u.is_active, u.username)} className="relative after:absolute after:-inset-y-[9px] after:-left-0.5 after:-right-4 p-1.5 rounded-lg hover:bg-secondary/50 text-muted-foreground transition-colors" title={u.is_active ? "Deactivate" : "Activate"}>
                          {u.is_active ? <UserX className="w-3.5 h-3.5 hover:text-destructive" /> : <UserCheck className="w-3.5 h-3.5 hover:text-success" />}
                        </button>
                      </div>
                      )}
                    </td>
                  </tr>
                );
              })}
              {filteredUsers.length === 0 && !loading && (
                <tr>
                  <td colSpan={7} className="text-center py-12 text-muted-foreground">{noUsers}</td>
                </tr>
              )}
            </tbody>
          </table>
          </div>
        )}
      </div>
      )}

      <SetPasswordDialog person={settingPasswordFor} onClose={() => setSettingPasswordFor(null)} />

      {/* Role legend — collapsed by default. Reference info that's
          mostly read once and then ignored; folding it saves ~180px on
          the typical render. Stays first-class via the chevron. */}
      <details className="elevated-card rounded-2xl group">
        <summary className="flex items-center justify-between p-4 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
          <div className="flex items-center gap-2">
            <Shield className="w-3.5 h-3.5 text-muted-foreground" />
            <h3 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">Role Permissions</h3>
          </div>
          <span className="text-muted-foreground group-open:rotate-90 transition-transform">›</span>
        </summary>
        <div className="px-5 pb-5 grid grid-cols-1 sm:grid-cols-3 gap-4 text-[12px]">
          {Object.entries(ROLE_CONFIG).map(([key, cfg]) => (
            <div key={key} className="space-y-1">
              <span className={cn("premium-badge text-[10px]", cfg.bg, cfg.color)}>{cfg.label}</span>
              <ul className="text-[11px] text-muted-foreground space-y-0.5 mt-1">
                {key === "admin" && <><li>Create, edit, delete</li><li>Settings & user management</li><li>Import & export</li></>}
                {key === "editor" && <><li>Create & edit records</li><li>Import data</li><li>Cannot delete or manage users</li></>}
                {key === "viewer" && <><li>View all data</li><li>Export & print</li><li>Cannot create, edit, or delete</li></>}
              </ul>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}
