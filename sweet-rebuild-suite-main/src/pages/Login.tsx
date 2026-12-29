import { useEffect, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { Eye, EyeOff, Loader2, ArrowRight } from "lucide-react";
import { motion } from "framer-motion";
import { cn } from "@/utils/utils";
import { useAuth } from "@/contexts/AuthContext";
import { stagger, fadeUp, scaleIn } from "@/utils/animations";
import { KEPT_ON_SIGNOUT } from "@/utils/userStorage";

/** What the sign-in page says when the bill form kept its bill as the person was signed out (DR2-10). */
const KEPT_WORDS = "You were signed out. The bill being typed here is kept on this device, or saved: sign in again, and Add "
  + "bill says which.";
/** And when the device was full, so its copy is in this tab's own storage, which closing the tab loses (CF-11 a). */
const KEPT_IN_TAB_WORDS = "You were signed out. The bill being typed here is kept in this tab only: sign in again here, and Add "
  + "bill says which.";

/**
 * The words for the bill form's mark that it kept its bill at a sign-out (DR2-10), or "" with no mark: "tab" when the copy
 * landed only in this tab's storage, any other mark the device's. Storage blocked: no mark.
 */
function keptOnSignout(): string {
  try {
    const mark = sessionStorage.getItem(KEPT_ON_SIGNOUT);
    return mark === null ? "" : mark === "tab" ? KEPT_IN_TAB_WORDS : KEPT_WORDS;
  } catch {
    return "";
  }
}

export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login, user } = useAuth();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [focused, setFocused] = useState<string | null>(null);
  // The bill form's mark that it kept the bill being typed as the person was signed out, here or in another tab
  // (CHECK-2's fixes, DESIGN.md §9b DR2-10): read once, whatever the address, then cleared, so it is said the once. Cleared
  // when someone is signed in already too: they are sent on, and it isn't theirs to hear later.
  const [kept] = useState(keptOnSignout);
  useEffect(() => {
    try {
      sessionStorage.removeItem(KEPT_ON_SIGNOUT);
    } catch {
      // Storage blocked: there was no mark to clear.
    }
  }, []);

  // The page that sent you here, with its filters (ProtectedRoute's state), else home (D-33). A session that ended
  // sends its page as ?next=, only ever one of this app's (W-10).
  const from = (location.state as { from?: { pathname?: string; search?: string } } | null)?.from;
  const query = new URLSearchParams(location.search);
  const next = query.get("next") ?? "";
  const back = /^\/(?![/\\])/.test(next) && !next.startsWith("/login") ? next : "/";
  const target = from?.pathname ? from.pathname + (from.search ?? "") : back;
  // Work there that wasn't saved (W-10): a new bill's copy on this device is offered back on its page; other changes
  // aren't kept.
  // The bill form's own word that its bill was kept, or saved, says more than the address can (DR2-10).
  const unsaved = kept || (query.get("unsaved") !== "1" ? ""
    : back === "/billing/invoice/add" ? "You were signed out, so the bill wasn't saved. Sign in, and it's still here."
    : "You were signed out, so your changes weren't saved. Sign in and make them again.");

  // Already signed in (opened /login, or Back to it): go on, in its place. navigate() while rendering did nothing, and
  // left a blank page (D-18).
  if (user) return <Navigate to={target} replace />;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!username || !password) { setError("Please enter username and password."); return; }
    
    setLoading(true);
    const result = await login(username, password);
    setLoading(false);
    
    if (!result.success) { setError(result.error || "Something went wrong"); return; }
    // In place of /login, so Back doesn't return to it (D-18).
    navigate(target, { replace: true });
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4 relative overflow-hidden">
      {/* Ambient orbs */}
      <div className="absolute top-[-30%] left-[-20%] w-[700px] h-[700px] rounded-full bg-primary/6 blur-[200px] pointer-events-none animate-float" />
      <div className="absolute bottom-[-25%] right-[-15%] w-[600px] h-[600px] rounded-full bg-chart-3/5 blur-[180px] pointer-events-none animate-float" style={{ animationDelay: "3s" }} />
      <div className="absolute top-[20%] right-[10%] w-[300px] h-[300px] rounded-full bg-chart-2/4 blur-[140px] pointer-events-none animate-float" style={{ animationDelay: "5s" }} />

      <motion.div
        variants={stagger}
        initial="hidden"
        animate="visible"
        className="w-full max-w-[420px] relative z-10"
      >
        {/* Logo & Branding */}
        <motion.div variants={scaleIn} className="text-center mb-10">
          <div className="relative inline-block">
            <div className="w-20 h-20 rounded-2xl overflow-hidden flex items-center justify-center mx-auto glow-primary animate-glow-pulse">
              <img src="/logo.png" alt="GST Billing" className="w-full h-full object-contain" />
            </div>
            <div className="absolute -bottom-1 -right-1 w-6 h-6 rounded-lg bg-success flex items-center justify-center">
              <span className="text-success-foreground text-[10px] font-bold">✓</span>
            </div>
          </div>
          <h1 className="text-3xl font-display font-bold gradient-text mt-6">GST Billing</h1>
          <p className="text-[13px] text-muted-foreground mt-2 tracking-wide">Professional Suite</p>
        </motion.div>

        {/* Login Card */}
        <motion.div variants={fadeUp} className="elevated-card rounded-2xl p-8">
          
          <h2 className="text-lg font-display font-semibold text-foreground mb-1">
            Welcome back
          </h2>
          <p className="text-[13px] text-muted-foreground mb-6">
            Sign in to your account to continue
          </p>
          {unsaved && (
            <p role="status" className="text-[13px] text-warning bg-warning/10 border border-warning/30 rounded-xl px-4 py-3 mb-4">
              {unsaved}
            </p>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Username */}
            <div className="space-y-2">
              <label htmlFor="login-username" className={cn("text-[12px] font-medium transition-colors", focused === "user" ? "text-primary" : "text-muted-foreground")}>
                Username
              </label>
              <div className={cn("relative rounded-xl border transition-all", focused === "user" ? "border-primary/50 ring-2 ring-ring/20" : "border-border")}>
                <input id="login-username" type="text" value={username} onChange={(e) => setUsername(e.target.value)}
                  onFocus={() => setFocused("user")} onBlur={() => setFocused(null)}
                  placeholder="Enter your username"
                  autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="username"
                  className="w-full h-11 px-4 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none" />
              </div>
            </div>

            {/* Password */}
            <div className="space-y-2">
              <label htmlFor="login-password" className={cn("text-[12px] font-medium transition-colors", focused === "pass" ? "text-primary" : "text-muted-foreground")}>
                Password
              </label>
              <div className={cn("relative rounded-xl border transition-all", focused === "pass" ? "border-primary/50 ring-2 ring-ring/20" : "border-border")}>
                <input id="login-password" type={showPw ? "text" : "password"} value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onFocus={() => setFocused("pass")} onBlur={() => setFocused(null)}
                  placeholder="Enter your password"
                  className="w-full h-11 px-4 pr-11 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none" />
                <button type="button" onClick={() => setShowPw(!showPw)} aria-label={showPw ? "Hide password" : "Show password"}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors">
                  {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {/* Error */}
            {error && (
              <motion.div
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                className="text-[13px] text-destructive bg-destructive/10 border border-destructive/20 rounded-xl px-4 py-3"
              >
                {error}
              </motion.div>
            )}

            {/* Submit */}
            <button type="submit" disabled={loading}
              className={cn("premium-btn-primary w-full h-12 text-[14px] font-semibold group", loading && "opacity-70")}>
              {loading ? (
                <><Loader2 className="w-4 h-4 animate-spin" /> Signing in...</>
              ) : (
                <>Sign In <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" /></>
              )}
            </button>
          </form>

          {/* Divider */}
          <div className="flex items-center gap-3 my-6">
            <div className="flex-1 h-px bg-border" />
            <span className="text-[11px] text-muted-foreground">SECURED BY</span>
            <div className="flex-1 h-px bg-border" />
          </div>

          <div className="flex items-center justify-center gap-6">
            {/* No "2FA Ready" or "GDPR" (D-33): there is no two-step sign-in. */}
            <span className="text-[10px] text-muted-foreground font-medium tracking-wider uppercase">256-bit SSL</span>
          </div>
        </motion.div>

        <motion.p variants={fadeUp} className="text-center text-[11px] text-muted-foreground mt-8">
          © {new Date().getFullYear()} GST Billing Pro Suite · v2.0
        </motion.p>
      </motion.div>
    </div>
  );
}
