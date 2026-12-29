/**
 * How many open challans have been with the buyer more than a week, for the Challans tab's badge: one small request
 * when the Invoices page opens (an open challan dated eight days ago or earlier), never again on a timer.
 */
import { challansApi, useLoaded } from "@/hooks/useDocuments";
import { todayLocal } from "@/utils/localDate";
import { addDays, signedIn } from "./documentWords";

export function useChallansOverAWeek(): number {
  const { data } = useLoaded(
    () => challansApi.list({ status: "open", date_to: addDays(todayLocal(), -8), page_size: 1 }),
    [],
    signedIn(),
  );
  return data?.count ?? 0;
}
