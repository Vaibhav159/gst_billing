/**
 * QR Verify looks up the exact bill the code names (B-19). It searched for the number, took 5 results, and called the
 * first with that exact number "Verified", from any firm and any year: KIRAN's #12 of 7 Aug 2025 came back as MEERA's
 * #12 of 20 May 2026, and a real #5 was "Not Found" among the 141 bills whose numbers contain a 5.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import QRScanner from "./QRScanner";
import { invoiceQrText } from "@/utils/printDocument";

const { scan, asked, held, stops, firms, bills, bill, reset } = vi.hoisted(() => {
  const names: Record<number, string> = { 14: "KIRAN GOLD HOUSE", 15: "MEERA JEWELS", 16: "KIRAN SILVER" };
  const bill = (id: number, invoice_number: string, business: number, invoice_date: string, total_amount: string, customer_name: string) => ({
    id, invoice_number, business, business_name: names[business], invoice_date,
    total_amount, customer_name, customer: 7, type_of_invoice: "outward", line_item_count: 1, total_tax: "0",
  });
  const fixture = {
    // The code the camera reads, and whether the browser gives the page a camera.
    // firmsFail: how many firms requests fail before one is answered.
    scan: { text: "", camera: "ok" as "ok" | "denied", starts: 0, offline: false, hold: false, firmsFail: 0, holdStop: false },
    asked: [] as string[],
    // While scan.hold is on, bill lookups wait here until a test lets them go.
    held: [] as Array<{ url: string; go: () => void }>,
    // While scan.holdStop is on, the camera takes its time to stop: each stop waits here until a test lets it go.
    stops: [] as Array<() => void>,
    firms: [
      { id: 14, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" },
      { id: 15, name: "MEERA JEWELS", gst_number: "08AABCM1234C1Z5" },
    ],
    // Newest first, as the server lists them.
    bills: [
      bill(950, "12", 14, "2026-06-01", "5000.00", "LATER BUYER"),
      bill(901, "12", 15, "2026-05-20", "670.37", "MEERA BUYER"),
      ...["145", "135", "125", "115", "105"].map((n, i) => bill(800 - i, n, 14, "2025-09-01", "100.00", "SOMEONE")),
      bill(402, "12", 14, "2025-08-07", "156401.26", "VIKRAM SINGH"),
      bill(301, "5", 14, "2025-04-10", "1000.00", "FIRST BUYER"),
    ],
  };
  // A test may add firms and bills; each starts from these.
  const kept = { firms: [...fixture.firms], bills: [...fixture.bills] };
  const reset = () => {
    fixture.firms.splice(0, fixture.firms.length, ...kept.firms);
    fixture.bills.splice(0, fixture.bills.length, ...kept.bills);
  };
  return { ...fixture, bill, reset };
});

// The camera reads the code the test holds, unless the browser gives the page no camera.
vi.mock("html5-qrcode", () => ({
  Html5Qrcode: class {
    start(_camera: unknown, _config: unknown, onScan: (text: string) => void) {
      scan.starts += 1;
      if (scan.camera === "denied") return Promise.reject(new Error("NotAllowedError: Permission denied"));
      setTimeout(() => onScan(scan.text), 0);
      return Promise.resolve();
    }
    stop() { return scan.holdStop ? new Promise<void>((resolve) => stops.push(resolve)) : Promise.resolve(); }
    clear() {}
  },
}));
// The server's list filters: ?search= finds part of a number, ?invoice_number= the whole of it (UX8).
vi.mock("@/utils/api", () => {
  const answer = (url: string) => {
    if (scan.offline) return Promise.reject(new Error("Network Error"));
    if (url.startsWith("businesses/")) {
      if (scan.firmsFail > 0) { scan.firmsFail -= 1; return Promise.reject(new Error("Network Error")); }
      return Promise.resolve({ data: { count: firms.length, next: null, results: firms } });
    }
    const q = new URL(url, "http://server/").searchParams;
    let rows = bills;
    if (q.get("search")) rows = rows.filter((b) => b.invoice_number.includes(q.get("search")!));
    if (q.get("invoice_number")) rows = rows.filter((b) => b.invoice_number === q.get("invoice_number"));
    if (q.get("business_id")) rows = rows.filter((b) => String(b.business) === q.get("business_id"));
    if (q.get("start_date") && q.get("end_date")) {
      rows = rows.filter((b) => b.invoice_date >= q.get("start_date")! && b.invoice_date <= q.get("end_date")!);
    }
    return Promise.resolve({ data: { count: rows.length, next: null, results: rows.slice(0, Number(q.get("page_size") || 15)) } });
  };
  return {
    default: {
      get: (url: string) => {
        asked.push(url);
        if (!scan.hold || !url.startsWith("invoices/")) return answer(url);
        return new Promise((resolve, reject) => held.push({ url, go: () => answer(url).then(resolve, reject) }));
      },
    },
  };
});

beforeEach(() => {
  asked.length = 0; held.length = 0; stops.length = 0;
  scan.camera = "ok"; scan.starts = 0; scan.offline = false; scan.hold = false; scan.firmsFail = 0; scan.holdStop = false;
  reset();
});

async function scanCode(text: string) {
  scan.text = text;
  render(<MemoryRouter><QRScanner /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: /Start Scanner/ }));
}
const verified = () => screen.findByText("Invoice Verified", {}, { timeout: 3000 });
const notFound = () => screen.findByText("Invoice Not Found", {}, { timeout: 3000 });

describe("QR Verify (B-19)", () => {
  it("finds the bill of the firm whose GSTIN the code carries, on the code's date", async () => {
    await scanCode("12|08AAGPL3375F1ZO|2025-08-07|156401.26");
    await verified();
    expect(screen.getByText("VIKRAM SINGH")).toBeInTheDocument();
    expect(screen.queryByText("MEERA BUYER")).toBeNull();
    const lookup = new URL(asked.find((u) => u.startsWith("invoices/"))!, "http://server/").searchParams;
    expect(Object.fromEntries(["invoice_number", "business_id", "start_date", "end_date"].map((k) => [k, lookup.get(k)])))
      .toEqual({ invoice_number: "12", business_id: "14", start_date: "2025-08-07", end_date: "2025-08-07" });
  });

  it("finds a real bill whose number many others contain", async () => {
    await scanCode("5|08AAGPL3375F1ZO|2025-04-10|1000");
    await verified();
    expect(screen.getByText("FIRST BUYER")).toBeInTheDocument();
  });

  it("finds nothing for a GSTIN that isn't one of our firms'", async () => {
    await scanCode("12|27AAACR5055K1Z7|2025-08-07|156401.26");
    await notFound();
    expect(screen.queryByText("Invoice Verified")).toBeNull();
  });

  it("lists the bills to pick from when the code fits several, and verifies the one picked", async () => {
    await scanCode("12");
    expect(await screen.findByText(/3 invoices numbered 12/, {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByText("Invoice Verified")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /MEERA JEWELS/ }));
    await verified();
    expect(screen.getByText("MEERA BUYER")).toBeInTheDocument();
  });

  it("reads an old Bulk PDF code, which names the firm, by the firm's name", async () => {
    await scanCode(JSON.stringify({ inv: "12", biz: "KIRAN GOLD HOUSE", total: 156401.26 }));
    expect(await screen.findByText(/2 invoices numbered 12/, {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /KIRAN GOLD HOUSE/ })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /MEERA JEWELS/ })).toBeNull();
  });
});

describe("QR Verify with no camera (B-40)", () => {
  // It left a black box: no words, no buttons, no way to type the number.
  it("says the camera is unavailable, and verifies a bill number typed instead", async () => {
    scan.camera = "denied";
    await scanCode("");
    expect(await screen.findByText("Camera unavailable")).toBeInTheDocument();
    expect(screen.getByText("Allow the camera for this site, or type the bill number.")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Bill number" }), { target: { value: " 5 " } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    await verified();
    expect(screen.getByText("FIRST BUYER")).toBeInTheDocument();
    const lookup = new URL(asked.find((u) => u.startsWith("invoices/"))!, "http://server/").searchParams;
    expect([lookup.get("invoice_number"), lookup.get("business_id"), lookup.get("start_date")]).toEqual(["5", null, null]);
  });

  it("lists the bills when a typed number fits several", async () => {
    scan.camera = "denied";
    await scanCode("");
    fireEvent.change(await screen.findByRole("textbox", { name: "Bill number" }), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByText(/3 invoices numbered 12/, {}, { timeout: 3000 })).toBeInTheDocument();
  });

  it("tries the camera again with Try again", async () => {
    scan.camera = "denied";
    await scanCode("12|08AAGPL3375F1ZO|2025-08-07|156401.26");
    await screen.findByText("Camera unavailable");
    scan.camera = "ok";
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(scan.starts).toBe(2));
    await verified();
    expect(screen.getByText("VIKRAM SINGH")).toBeInTheDocument();
    expect(screen.queryByText("Camera unavailable")).toBeNull();
  });
});

describe("QR Verify's words for a typed number (review of B-40, S4)", () => {
  // Under the no-camera panel the help said to click Start Scanner, which the panel hides; a typed number was
  // "Scanned", and several bills of it were put down to "the code".
  it("speak of the number typed, and of the button on screen", async () => {
    scan.camera = "denied";
    await scanCode("");
    await screen.findByText("Camera unavailable");
    expect(screen.getByText('Click "Try again" to activate your camera')).toBeInTheDocument();
    expect(screen.queryByText(/Start Scanner/)).toBeNull();
    const box = screen.getByRole("textbox", { name: "Bill number" });
    fireEvent.change(box, { target: { value: "999" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    await notFound();
    expect(screen.getByText("Invoice #")).toBeInTheDocument();
    expect(screen.queryByText("Scanned Invoice #")).toBeNull();
    fireEvent.change(box, { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByText(/3 invoices numbered 12/, {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText("Pick the one on the paper.")).toBeInTheDocument();
    expect(screen.queryByText(/The code doesn't say/)).toBeNull();
  });
});

describe("QR Verify reads the code every print makes (B-40)", () => {
  it("finds the bill from invoiceQrText's number, GSTIN, date and total", async () => {
    await scanCode(invoiceQrText({ invoiceNumber: "12", invoice_date: "2025-08-07", total: 156401.26 }, { gst_number: "08AAGPL3375F1ZO" }));
    await verified();
    expect(screen.getByText("VIKRAM SINGH")).toBeInTheDocument();
  });
});

describe("QR Verify for two firms on one GSTIN (review of B-19, M4)", () => {
  it("lists the bill of each firm with that GSTIN, and no other firm's", async () => {
    firms.push({ id: 16, name: "KIRAN SILVER", gst_number: "08AAGPL3375F1ZO" });
    bills.push(bill(403, "12", 16, "2025-08-07", "2400.00", "SILVER BUYER"), bill(404, "12", 15, "2025-08-07", "990.00", "MEERA BUYER"));
    await scanCode("12|08AAGPL3375F1ZO|2025-08-07|156401.26");
    expect(await screen.findByText(/2 invoices numbered 12/, {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /KIRAN GOLD HOUSE/ })).toHaveTextContent("VIKRAM SINGH");
    expect(screen.getByRole("button", { name: /KIRAN SILVER/ })).toHaveTextContent("SILVER BUYER");
    expect(screen.queryByRole("button", { name: /MEERA JEWELS/ })).toBeNull();
  });
});

describe("QR Verify's firms (review of B-19, S1)", () => {
  // Each scan asked for every firm again, a request that sums each firm's bills and reads its signature.
  it("are asked for once a visit, however many codes are scanned", async () => {
    await scanCode("12|08AAGPL3375F1ZO|2025-08-07|156401.26");
    await verified();
    fireEvent.click(screen.getByRole("button", { name: /Scan Again/ }));
    await waitFor(() => expect(asked.filter((u) => u.startsWith("invoices/"))).toHaveLength(2));
    await verified();
    expect(asked.filter((u) => u.startsWith("businesses/"))).toHaveLength(1);
  });

  // A failed request was kept for the visit, and every later scan then failed with it.
  it("are asked for again after a failed request", async () => {
    scan.firmsFail = 1;
    await scanCode("12|08AAGPL3375F1ZO|2025-08-07|156401.26");
    expect(await screen.findByText("Couldn't check the bill", {}, { timeout: 3000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Scan Again/ }));
    await verified();
    expect(screen.getByText("VIKRAM SINGH")).toBeInTheDocument();
    expect(asked.filter((u) => u.startsWith("businesses/"))).toHaveLength(2);
  });
});

describe("QR Verify with no connection (review of B-19, S5)", () => {
  // A genuine bill read "Invoice Not Found" whenever the request failed.
  it("says it couldn't check the bill, not that there is none", async () => {
    scan.offline = true;
    await scanCode("12|08AAGPL3375F1ZO|2025-08-07|156401.26");
    expect(await screen.findByText("Couldn't check the bill", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText("Check the connection and try again.")).toBeInTheDocument();
    expect(screen.queryByText("Invoice Not Found")).toBeNull();
    expect(screen.getByRole("button", { name: /Scan Again/ })).toBeInTheDocument();
  });
});

describe("Stop Scanner (review of B-40, m2)", () => {
  // It left the box black with no words or buttons, the dead end B-40 fixed for a camera failure.
  it("leaves a way to start again", async () => {
    await scanCode(""); // the camera starts and reads nothing
    fireEvent.click(await screen.findByRole("button", { name: /Stop Scanner/ }));
    expect(await screen.findByRole("button", { name: /Start Scanner/ })).toBeInTheDocument();
    expect(screen.getByText("How it works")).toBeInTheDocument();
  });
});

describe("A bill number typed in small letters (review of B-40, m3)", () => {
  // The number is matched exactly, as the server matches: "kgh/2026-27/12", or a phone's "Kgh/…", was "Not Found".
  it("is looked up in capitals when it finds nothing as typed", async () => {
    bills.push(bill(410, "KGH/2026-27/12", 14, "2025-08-07", "156401.26", "PREFIX BUYER"));
    scan.camera = "denied";
    await scanCode("");
    const box = await screen.findByRole("textbox", { name: "Bill number" });
    expect(box).toHaveAttribute("autocapitalize", "characters");
    expect(box).toHaveAttribute("autocorrect", "off");
    expect(box).toHaveAttribute("spellcheck", "false");
    fireEvent.change(box, { target: { value: "kgh/2026-27/12" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    await verified();
    expect(screen.getByText("PREFIX BUYER")).toBeInTheDocument();
  });

  it("isn't asked for again when it has no small letters", async () => {
    scan.camera = "denied";
    await scanCode("");
    fireEvent.change(await screen.findByRole("textbox", { name: "Bill number" }), { target: { value: "999" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    await notFound();
    expect(asked.filter((u) => u.startsWith("invoices/"))).toHaveLength(1);
  });
});

describe("Two bill numbers typed one after the other (review of B-40, S3)", () => {
  // "12" verified, corrected to "5" and verified again: when 12's answer came last, the box said 5 and the card
  // "3 invoices numbered 12".
  it("show the answer for the number typed last", async () => {
    scan.camera = "denied";
    await scanCode("");
    const box = await screen.findByRole("textbox", { name: "Bill number" });
    scan.hold = true;
    for (const n of ["12", "5"]) {
      fireEvent.change(box, { target: { value: n } });
      fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    }
    await waitFor(() => expect(held).toHaveLength(2));
    held[1].go();
    await verified();
    held[0].go();
    await new Promise((r) => setTimeout(r, 1000));
    expect(screen.queryByText(/invoices numbered 12/)).toBeNull();
    expect(screen.getByText("FIRST BUYER")).toBeInTheDocument();
  });
});

describe("A lookup still on its way when the camera starts or stops (review of B-40, F2)", () => {
  // R1's probe. A typed number's "Invoice Verified" landed under the camera started after it, with Stop Scanner and
  // Scan Again both showing: it read as if a scan had verified the bill.
  it("isn't shown under the camera started after it", async () => {
    scan.camera = "denied";
    await scanCode("");
    const box = await screen.findByRole("textbox", { name: "Bill number" });
    scan.hold = true;
    fireEvent.change(box, { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    await waitFor(() => expect(held).toHaveLength(1));
    // She gives up waiting and allows the camera.
    scan.camera = "ok";
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(scan.starts).toBe(2));
    expect(await screen.findByRole("button", { name: /Stop Scanner/ })).toBeInTheDocument();
    held[0].go();
    await new Promise((r) => setTimeout(r, 500));
    expect(screen.queryByText("Invoice Verified")).toBeNull();
    expect(screen.queryByRole("button", { name: /Scan Again/ })).toBeNull();
  });

  // The camera takes a moment to stop after it reads a code, and Stop Scanner shows meanwhile: pressed then, it went
  // back to the start, and the code's bill came up after.
  it("isn't shown after Stop Scanner", async () => {
    scan.hold = true;
    scan.holdStop = true;
    await scanCode("5|08AAGPL3375F1ZO|2025-04-10|1000");
    await waitFor(() => expect(held).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /Stop Scanner/ }));
    held[0].go();
    for (const stop of stops) stop();
    await new Promise((r) => setTimeout(r, 500));
    expect(screen.queryByText("Invoice Verified")).toBeNull();
    expect(screen.getByRole("button", { name: /Start Scanner/ })).toBeInTheDocument();
  });
});
