"""AI import reads a line's GST rate as its full rate (A-01, Critical).

A gold bill showing "CGST 1.5% + SGST 1.5%" was read as 0.015 and booked half its 3% input credit. 1.5% is itself a
legal slab, so the rate check let it pass. The bill's own tax heads, read beside the lines, tell the two apart.
"""

from django.test import SimpleTestCase

from billing.utils import AIInvoiceProcessor


def prompt():
    # As the reader takes it: the prompt's lines wrap where its source does.
    return " ".join(AIInvoiceProcessor._build_prompt([]).split())


def line(rate, gst, quantity=1, name="Gold Ornament"):
    return {"product_name": name, "quantity": quantity, "rate": rate, "gst_tax_rate": gst}


class FullRateTest(SimpleTestCase):
    def _read(self, lines, cgst=0, sgst=0, igst=0):
        out = AIInvoiceProcessor._convert_to_dict(
            {"line_items": lines, "cgst_total": cgst, "sgst_total": sgst, "igst_total": igst})
        return [li["gst_tax_rate"] for li in out["line_items"]]

    def test_a_rate_read_at_half_the_bills_cgst_and_sgst_is_doubled(self):
        # Rs 60,000 of gold at 3%: CGST 900 + SGST 900, read as 1.5%.
        self.assertEqual(self._read([line(6000, 0.015, quantity=10)], cgst=900, sgst=900), [0.03])

    def test_a_true_one_and_a_half_percent_stays(self):
        self.assertEqual(self._read([line(60000, 0.015, name="Stone")], cgst=450, sgst=450), [0.015])

    def test_every_line_read_at_half_is_doubled(self):
        self.assertEqual(self._read([line(6000, 0.015, quantity=10), line(10000, 0.09, name="Hallmarking")],
                                    cgst=1800, sgst=1800), [0.03, 0.18])

    def test_some_lines_read_at_half_are_left_for_the_review(self):
        # The lines' tax is neither the bill's nor half of it: which line is wrong is for a person to see.
        self.assertEqual(self._read([line(6000, 0.015, quantity=10), line(10000, 0.18, name="Hallmarking")],
                                    cgst=1800, sgst=1800), [0.015, 0.18])

    def test_an_igst_bill_is_left(self):
        self.assertEqual(self._read([line(6000, 0.015, quantity=10)], igst=1800), [0.015])
        # Showing IGST beside CGST and SGST, the bill is beyond reading this way.
        self.assertEqual(self._read([line(6000, 0.015, quantity=10)], cgst=900, sgst=900, igst=1800), [0.015])

    def test_a_doubled_rate_off_the_slabs_is_left(self):
        # 1.25% doubled is 2.5%, no slab.
        self.assertEqual(self._read([line(10000, 0.0125)], cgst=125, sgst=125), [0.0125])

    def test_one_doubled_rate_off_the_slabs_leaves_them_all(self):
        # All or none: 1.5% doubled is a slab, 1.25% doubled isn't, so neither is doubled. Nothing pinned it (full
        # review of PR 2, R1-M7): with one doubled, the card and the API were handed 2.5%.
        self.assertEqual(self._read([line(60000, 0.015), line(10000, 0.0125, name="Stone")], cgst=1025, sgst=1025),
                         [0.015, 0.0125])

    def test_a_line_with_no_rate_leaves_them_all(self):
        self.assertEqual(self._read([line(6000, 0.015, quantity=10), line(100, None, name="Box")], cgst=900, sgst=900),
                         [0.015, None])

    def test_a_bill_too_small_to_tell_is_left(self):
        # Its tax, 90 paise, is within a rupee of both the read tax and twice it.
        self.assertEqual(self._read([line(60, 0.015)], cgst=0.45, sgst=0.45), [0.015])

    def test_a_true_one_and_a_half_percent_line_beside_half_read_gold_isnt_doubled(self):
        # A ruby (HSN 7103) at a real 1.5% beside gold read at half its 3%: within half a percent of the bill's tax,
        # both were doubled, and the ruby took 3% (review of P2-G1, M2a). Off by more than a rupee, both are left.
        self.assertEqual(self._read([line(500000, 0.015), line(4000, 0.015, name="Ruby")], cgst=7530, sgst=7530),
                         [0.015, 0.015])

    def test_the_half_is_to_a_rupee(self):
        self.assertEqual(self._read([line(60000, 0.015)], cgst=900.45, sgst=900.45), [0.03])
        self.assertEqual(self._read([line(60000, 0.015)], cgst=900.75, sgst=900.75), [0.015])

    def test_a_bill_showing_cgst_without_sgst_is_left(self):
        # Its SGST unread, half the tax looked like all of it: left for the review, which flags the pair (M2c).
        self.assertEqual(self._read([line(60000, 0.015)], cgst=1800), [0.015])
        self.assertEqual(self._read([line(60000, 0.015)], cgst=1200, sgst=600), [0.015])
        # Rs 1.50 apart: their sum is twice the read tax, but the pair isn't alike (review of P2-G1, N5).
        self.assertEqual(self._read([line(60000, 0.015)], cgst=899.25, sgst=900.75), [0.015])

    def test_a_rate_read_as_a_percent_is_doubled_as_its_fraction(self):
        # 1.5 for 1.5%, as the reader sometimes gives it (M2d).
        self.assertEqual(self._read([line(60000, 1.5)], cgst=900, sgst=900), [0.03])

    def test_the_prompt_asks_for_the_full_rate(self):
        self.assertIn("A bill showing CGST 1.5% and SGST 1.5% is 0.03, not 0.015.", prompt())


class TaxRowsTest(SimpleTestCase):
    """A-06: on the app's own Tally-style bills, the CGST and SGST rows were read as goods. Bill #26 (Rs 30,015.24)
    came back as "Silver Utensils", "CGST" and "SGST", each 273.086 at Rs 106.71: three times the bill."""

    def _names(self, *names):
        out = AIInvoiceProcessor._convert_to_dict({"line_items": [line(106.71, 0.03, quantity=273.086, name=n) for n in names]})
        return [li["product_name"] for li in out["line_items"]]

    def test_tax_round_off_and_total_rows_are_not_goods(self):
        self.assertEqual(self._names("Silver Utensils", "CGST", "SGST @ 1.5%", "Output IGST", "UTGST 9%", "Cess",
                                     "Round Off", "Less: Rounded Off", "Rounding", "Total", "Sub Total", "Grand Total",
                                     "Taxable Value"), ["Silver Utensils"])

    def test_a_product_named_with_such_a_word_stays(self):
        self.assertEqual(self._names("Totally Gold Ring", "Rounded Bangle", "Gold Chain (CGST extra)"),
                         ["Totally Gold Ring", "Rounded Bangle", "Gold Chain (CGST extra)"])

    def test_round_diamonds_are_goods(self):
        # The diamond shape, with or without its size: dropped, a purchase lost the line's credit (review of P2-G1, M3).
        self.assertEqual(self._names("Round 0.30-0.39", "Round 1.01", "Round (0.50)", "ROUND"),
                         ["Round 0.30-0.39", "Round 1.01", "Round (0.50)", "ROUND"])

    def test_more_tax_rounding_and_total_rows_are_not_goods(self):
        self.assertEqual(self._names("Gold Bar", "Round-off", "Round Off (+/-)", "Rounded Off (+)", "GST @ 3%",
                                     "Central Tax", "State Tax", "Integrated Tax", "SGST Output", "Total Amount",
                                     "Total GST", "Grand Total ₹", "Net Amount"), ["Gold Bar"])

    def test_still_more_tax_and_total_rows_are_not_goods(self):
        # As bills print them (review of P2-G1, S-b).
        self.assertEqual(self._names("Gold Bar", "CGST Amount", "SGST Amt", "Tax Amount", "Total Tax Amount", "Invoice Total",
                                     "Total Invoice Value", "Round Off Amount", "TCS", "TCS @ 0.1%", "GST 18% Output",
                                     "Compensation Cess", "C.G.S.T.", "S.G.S.T. 1.5%"), ["Gold Bar"])

    def test_the_last_ways_bills_name_tax_rows_are_not_goods(self):
        self.assertEqual(self._names("Gold Bar", "Integrated GST", "Central GST", "State GST @ 9%", "U.T.G.S.T.", "Taxes",
                                     "Tax Total", "TDS", "TDS @ 1%"), ["Gold Bar"])

    def test_a_long_garbled_name_is_read_at_once(self):
        # Each repeated "Rs." or "Amt." doubled the time the rule took, as "rs." or as "rs" then "." (review of P2-G1,
        # N6): 2 s at 22, minutes at 30, the worker held all the while.
        import time

        names = ("CGST " + "Rs." * 22 + " x", "Tax " + "Amt." * 22 + " x")
        start = time.monotonic()
        self.assertEqual(self._names(*names), list(names))
        self.assertLess(time.monotonic() - start, 0.5)

    def test_a_long_run_of_spaces_is_read_at_once(self):
        # Three unbounded runs of spaces met after "Less", and a failing name was tried at every split of them: 267 s
        # for 5,000 spaces (review of P2-G1, N7).
        import time

        names = ("Less" + " " * 1000 + "x", "Rs" + " " * 1000 + "total x")
        start = time.monotonic()
        self.assertEqual(self._names(*names), list(names))
        self.assertLess(time.monotonic() - start, 0.5)
        self.assertEqual(self._names("Gold Bar", "Less :   Round   Off", "CGST    @  1.5%"), ["Gold Bar"])

    def test_goods_named_beside_such_words_stay(self):
        self.assertEqual(self._names("Tax Free Gold", "Total Gold", "Net Weight Silver", "Cess Kada"),
                         ["Tax Free Gold", "Total Gold", "Net Weight Silver", "Cess Kada"])

    def test_the_reading_says_what_it_left_out(self):
        out = AIInvoiceProcessor._convert_to_dict({"line_items": [line(100, 0.03, name=n) for n in ("Silver", "CGST", "SGST")]})
        self.assertEqual(out["left_out"], ["CGST", "SGST"])

    def test_a_product_name_read_as_a_number_is_text(self):
        # A number crashed the rule, and the whole read was a 500 (review of P2-G1, S3).
        out = AIInvoiceProcessor._convert_to_dict({"line_items": [line(100, 0.03, name=916)]})
        self.assertEqual(out["line_items"][0]["product_name"], "916")

    def test_the_prompt_asks_for_the_total_as_printed(self):
        # A-06's check and A-40's stored total read the printed grand total (review of P2-G1, S4).
        self.assertIn("`total_amount` is the bill's grand total as printed, its round-off included.", prompt())

    def test_the_prompt_says_to_leave_them_out(self):
        self.assertIn("Never a row of tax (CGST, SGST, IGST, cess), round-off or total", prompt())


class ReadUnitTest(SimpleTestCase):
    """A-15: the reader had no unit, and every AI line was stored in grams: "1.150 ct" of diamond as 1.150 gms."""

    def test_the_reading_keeps_the_unit_printed(self):
        out = AIInvoiceProcessor._convert_to_dict({"line_items": [{**line(50000, 0.0025, name="Diamond"), "unit": "Cts"}]})
        self.assertEqual(out["line_items"][0]["unit"], "Cts")

    def test_the_prompt_asks_for_it(self):
        self.assertIn("`unit` for each line is its unit as printed", prompt())


class ReadGstinTest(SimpleTestCase):
    def test_a_gstin_read_with_spaces_is_read_without_them(self):
        # "08WWUF P9975S1ZN": the firm wasn't found, and the party's was refused at create (review of P2-G2, S6).
        out = AIInvoiceProcessor._convert_to_dict({"line_items": [], "buyer_gst_number": "08wwuf p9975s1zn",
                                                   "seller_gst_number": " 08JAIPU 0000B1Z4", "customer_gst_number": "08JAIPU 0000 B1Z4"})
        self.assertEqual((out["buyer_gst_number"], out["seller_gst_number"], out["customer_gst_number"]),
                         ("08WWUFP9975S1ZN", "08JAIPU0000B1Z4", "08JAIPU0000B1Z4"))

