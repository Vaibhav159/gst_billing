import { fetchAllPages, type Customer } from "@/hooks/useDataStore";

/**
 * Every customer, for an export that names each bill's buyer: the store loads the first 1,000, and a buyer past them
 * lost the PAN a CA looks for on large cash sales (review of G6). No request when the store has them all.
 */
export async function everyCustomer(loaded: Customer[], hasMore: boolean): Promise<Customer[]> {
  return hasMore ? fetchAllPages<Customer>("customers/?page_size=1000") : loaded;
}
