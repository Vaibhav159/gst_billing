/**
 * The challan made under a key (the re-walk's RW-2): New delivery challan looks a sent challan's copy up by its key. The
 * server matches the key exactly and answers its paginated list; a key not of its shape is never asked, and an answer
 * that isn't one key's (a server that doesn't look keys up answers the whole list) is no answer.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { challansApi, draftsApi } from "./useDocuments";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/utils/api", () => ({ default: { get } }));

afterEach(() => get.mockReset());

const KEY = "0b6f3c1e-2222-4222-8222-222222222222";
const page = (results: unknown[]) => ({ data: { count: results.length, next: null, previous: null, results } });

describe("challansApi.findByKey", () => {
  it("asks for the key, with a time limit, and gives the challan on file", async () => {
    get.mockResolvedValue(page([{ id: 31, challan_number: "DC/2026-27/15" }]));
    await expect(challansApi.findByKey(KEY)).resolves.toEqual({ id: 31, challan_number: "DC/2026-27/15" });
    expect(get).toHaveBeenCalledWith(`delivery-challans/?intent_key=${KEY}`, { timeout: 20000 });
  });

  it("gives null when none is on file", async () => {
    get.mockResolvedValue(page([]));
    await expect(challansApi.findByKey(KEY)).resolves.toBeNull();
  });

  it("doesn't ask for a key not of the server's shape", async () => {
    await expect(challansApi.findByKey("not a key!")).resolves.toBeNull();
    await expect(challansApi.findByKey("")).resolves.toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it("throws for an answer that isn't one key's: the whole list, or no list", async () => {
    get.mockResolvedValueOnce(page([{ id: 31 }, { id: 32 }]));
    await expect(challansApi.findByKey(KEY)).rejects.toThrow("The server couldn't look the challan's key up.");
    get.mockResolvedValueOnce({ data: "<html>Bad Gateway</html>" });
    await expect(challansApi.findByKey(KEY)).rejects.toThrow("The server couldn't look the challan's key up.");
  });

  it("throws when the server couldn't be asked", async () => {
    get.mockRejectedValue(Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }));
    await expect(challansApi.findByKey(KEY)).rejects.toThrow("Network Error");
  });
});

// The root fix's P5: a device copy whose Save draft went unanswered is looked up among the drafts by its key.
describe("draftsApi.findByKey", () => {
  it("asks for the key, with a time limit, and gives the draft on file, or null", async () => {
    get.mockResolvedValueOnce({ data: [{ id: 9, label: "LOCAL BUYER" }] });
    await expect(draftsApi.findByKey(KEY)).resolves.toEqual({ id: 9, label: "LOCAL BUYER" });
    expect(get).toHaveBeenCalledWith(`bill-drafts/?intent_key=${KEY}`, { timeout: 20000 });
    get.mockResolvedValueOnce({ data: [] });
    await expect(draftsApi.findByKey(KEY)).resolves.toBeNull();
  });

  it("doesn't ask for a key not of the server's shape, and throws for an answer that isn't one key's", async () => {
    await expect(draftsApi.findByKey("not a key!")).resolves.toBeNull();
    expect(get).not.toHaveBeenCalled();
    get.mockResolvedValueOnce({ data: [{ id: 9 }, { id: 10 }] });
    await expect(draftsApi.findByKey(KEY)).rejects.toThrow("The server couldn't look the draft's key up.");
  });
});
