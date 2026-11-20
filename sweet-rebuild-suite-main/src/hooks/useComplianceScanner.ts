import { useEffect, useRef } from "react";
import { logger } from "@/utils/logger";
import api from "@/utils/api";
import { pushNotification } from "@/hooks/useNotifications";
import { currentFY } from "@/utils/mockData";
import { todayLocal } from "@/utils/localDate";
import { signedInHere, USER_KEYS, writeUserKey } from "@/utils/userStorage";
import { challanFlag } from "@/utils/challanAge";
import type { DjangoChallan, PaginatedResponse } from "@/types/api";

/**
 * Open delivery challans whose pieces have been with the buyer over a week
 * (buyers decide within one), and those past six months, when a bill is due
 * (s.31(7)). Once a day, beside the ITC scan: no timer.
 */
export async function scanChallans(today: string): Promise<void> {
  const res = await api.get<PaginatedResponse<DjangoChallan>>("delivery-challans/?status=open&page_size=500");
  const flags = (res.data?.results || []).map((c) => challanFlag(c.challan_date, c.due_date, today, c.status === "open"));
  const late = flags.filter((f) => f !== "none").length;
  const due = flags.filter((f) => f === "due").length;
  if (late > 0) {
    pushNotification({
      stableId: `challans-late-${today}`,
      type: "warning",
      title: `${late} challan${late === 1 ? "" : "s"} with a buyer over a week`,
      message: "Mark the pieces that came back, or bill the kept ones. Open Invoices → Challans.",
    });
  }
  if (due > 0) {
    pushNotification({
      stableId: `challans-due-${today}`,
      type: "error",
      title: `${due} challan${due === 1 ? "" : "s"} past six months`,
      message: "A bill is due now for pieces not back (Sec 31(7)). Open Invoices → Challans.",
    });
  }
}

/**
 * On-demand GST compliance scanner.
 *
 * Hits the gst_summary endpoint once per session (per-day stable IDs make
 * notifications dedup themselves across reloads), turns the result into
 * actionable notifications:
 *
 *   - itc-aging-urgent-{YYYY-MM-DD}   — N invoices ≤ 60 days from Sec 16(4)
 *                                       cutoff (ITC will be forfeit if not
 *                                       claimed)
 *   - itc-aging-expired-{YYYY-MM-DD}  — N invoices already past cutoff
 *
 * (A "GSTR-1 vs 3B mismatch" alert used to sit here. Its variance compared
 * the same sales with themselves, so it could never fire: M29.)
 *
 * The scanner skips silently when:
 *   - user is logged out
 *   - already ran today (gst_compliance_scan_date in localStorage)
 *
 * It runs against the *current* FY. Cross-FY checks are a follow-up — most
 * compliance signals are FY-bound anyway (Sec 16(4) cutoff lives in next FY's
 * Nov 30, but the relevant *invoices* are in the current FY).
 */
export function useComplianceScanner() {
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;

    if (!localStorage.getItem("gst_access_token")) return;

    const today = todayLocal();
    // Done for the person it ran for, not someone who signed in meanwhile (review of G7, round 2).
    const owner = signedInHere();
    const lastScan = localStorage.getItem(USER_KEYS.complianceScan);
    if (lastScan === today) return;

    const fyStart = parseInt(currentFY.split("-")[0], 10);
    const params = new URLSearchParams({
      start_date: `${fyStart}-04-01`,
      end_date: `${fyStart + 1}-03-31`,
    });

    type Bucket = { count?: number; tax?: number };
    const itc = api.get<{ itc_aging?: { buckets?: { fresh?: Bucket; expired?: Bucket } } }>(`invoices/gst_summary/?${params.toString()}`)
      .then((res) => {
        const data = res.data || {};
        const aging = data.itc_aging?.buckets || {};

        // ITC aging — urgent (≤60 days)
        const urgentCount = aging.fresh?.count || 0;
        if (urgentCount > 0) {
          pushNotification({
            stableId: `itc-aging-urgent-${today}`,
            type: "warning",
            title: `${urgentCount} invoice${urgentCount === 1 ? "" : "s"} near Sec 16(4) cutoff`,
            message: `ITC worth ₹${(aging.fresh?.tax || 0).toLocaleString("en-IN")} will be forfeit within 60 days if not claimed. Open GST → ITC Aging.`,
          });
        }

        // ITC aging — already expired
        const expiredCount = aging.expired?.count || 0;
        if (expiredCount > 0) {
          pushNotification({
            stableId: `itc-aging-expired-${today}`,
            type: "error",
            title: `${expiredCount} invoice${expiredCount === 1 ? "" : "s"} past ITC cutoff`,
            message: `ITC of ₹${(aging.expired?.tax || 0).toLocaleString("en-IN")} is forfeit per Sec 16(4). Review in GST → ITC Aging.`,
          });
        }
      });
    // The challan reminders run beside it, not after it: a failed or slow GST summary left the bell without them that
    // day (R2-F18). The day is done only when both ran; one that failed is tried again on the next load.
    void Promise.allSettled([itc, scanChallans(today)]).then((ran) => {
      const failed = ran.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      failed.forEach((r) => logger.warn("Compliance scan failed", r.reason));
      if (!failed.length) writeUserKey(USER_KEYS.complianceScan, today, owner);
    });
  }, []);
}
