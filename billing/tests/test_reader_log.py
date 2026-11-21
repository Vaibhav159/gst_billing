"""NEW 12 of the audit rerun: a bill read whose reply isn't JSON logged up to 300 characters of it, at WARNING, which
production keeps. The reply leads with the parties' names and GSTINs, against PR 2's "an import's log holds the file's
name, size and counts only". The log now says how long the reply was and where its JSON failed, and no text of it."""

from django.test import SimpleTestCase

from billing.utils import AIInvoiceProcessingError, AIInvoiceProcessor

NAME, GSTIN = "KIRAN GOLD HOUSE", "08VRHFA2322D1ZI"


class ReplyLogTest(SimpleTestCase):
    def _logged(self, reply):
        with self.assertLogs("billing", level="DEBUG") as logs, self.assertRaises(AIInvoiceProcessingError):
            AIInvoiceProcessor._parse_json_response(reply)
        return logs.output

    def test_a_reply_with_no_json_logs_its_length_only(self):
        reply = f"Sorry, I can't read the total. Seller: {NAME}, GSTIN {GSTIN}."
        output = self._logged(reply)
        self.assertFalse(any(NAME in line or GSTIN in line or "Seller" in line for line in output), output)
        self.assertTrue(any(f"({len(reply)} characters)" in line for line in output), output)

    def test_a_reply_whose_json_breaks_logs_where_and_its_length_only(self):
        broken = f'{{"seller_name": "{NAME}", "seller_gst_number": "{GSTIN}", "total_amount": }}'
        output = self._logged(f"```json\n{broken}\n```")
        self.assertFalse(any(NAME in line or GSTIN in line or "seller" in line for line in output), output)
        # The value missing before the closing brace, the reply's last character once its fence is off.
        self.assertTrue(any(f"Expecting value at character {len(broken) - 1} of {len(broken)}" in line for line in output),
                        output)
