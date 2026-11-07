from django.urls import NoReverseMatch, reverse

from billing.tests.test_base import BaseAPITestCase


class RetiredReportEndpointTest(BaseAPITestCase):
    """api/reports/generate/ is retired (P1-c): no page, script or doc called it, and its every-firm Excel had drifted
    from the CA Excel the app makes (no round-off, no place of supply)."""

    def test_the_url_answers_404(self):
        period = {"start_date": "2026-04-01", "end_date": "2026-04-30", "invoice_type": "both"}
        for method in ("get", "post"):
            with self.subTest(method=method):
                response = getattr(self.client, method)("/api/reports/generate/", period, format="json")
                self.assertEqual(response.status_code, 404)

    def test_its_url_name_is_gone(self):
        with self.assertRaises(NoReverseMatch):
            reverse("generate-report")
