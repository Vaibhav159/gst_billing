"""No secret reaches an error report (review of D-24: I1, then I-1).

A server error while someone changes their password (Neon dropping the connection in user.save(), say) sent Sentry
the request body, both passwords in it, and the view's new_password variable: production's send_default_pii=False
keeps out IPs, cookies and the signed-in user, not bodies or frame variables. Then the frames below the change path:
a drop at the UPDATE sent the new hash, at the fresh pair's INSERT a working refresh token, at sign-in's user lookup
the typed password, at a renewal's INSERT the new refresh token, all as variables of Django's and SimpleJWT's frames.

Sentry is set up here exactly as production_settings sets it up, with a transport that keeps the event in this
process: nothing is sent. A dropped connection is the database cursor refusing one statement, as psycopg does when
Neon drops (Django's own cursor wrapper, so it runs the same on SQLite and Postgres). Each event must still report the
error and its stack, and carry no password, no hash, no token and no request body.
"""

import json
import re
from unittest import mock

import sentry_sdk
from django.contrib.auth.models import User
from django.core.cache import cache
from django.db.backends.utils import CursorWrapper
from django.db.utils import OperationalError
from django.test import TestCase
from django.urls import reverse
from rest_framework.test import APIClient
from rest_framework_simplejwt.utils import get_md5_hash_password
from sentry_sdk.transport import Transport

from billing.tests.test_base import load_production_settings

KEPT = []
OLD, NEW = "Ledger-Lamp-42", "Teak-Drawer-77"
DROPPED = "server closed the connection unexpectedly"
JWT = re.compile(r"eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")


class _KeptHere(Transport):
    def capture_envelope(self, envelope):
        KEPT.append(envelope)


class ErrorReportPasswordsTest(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        with mock.patch("sentry_sdk.init") as init:
            load_production_settings(SENTRY_DSN="https://key@o0.ingest.example.invalid/1")
        KEPT.clear()
        sentry_sdk.init(**init.call_args.kwargs, transport=_KeptHere)
        # Back to a client that sends nothing, for the rest of the suite.
        self.addCleanup(sentry_sdk.init)
        self.asha = User.objects.create_user(username="asha", password=OLD)
        self.old_hash = self.asha.password
        self.sent = {}

    def sign_in(self):
        r = APIClient().post(reverse("token_obtain_pair"), {"username": "asha", "password": OLD}, format="json")
        self.assertEqual(r.status_code, 200)
        return r.data

    def device(self, access):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {access}")
        return client

    def drop_at(self, statement):
        """The database refuses the first statement starting `statement`, as a dropped connection does; its parameters
        are kept here, to look for in the event."""
        execute = CursorWrapper._execute

        def dropping(cursor, sql, params, *rest):
            if statement not in self.sent and sql.lstrip().upper().startswith(statement.upper()):
                self.sent[statement] = list(params or [])
                raise OperationalError(DROPPED)
            return execute(cursor, sql, params, *rest)

        return mock.patch.object(CursorWrapper, "_execute", dropping)

    def sent_value(self, statement, looks_like):
        return next(p for p in self.sent[statement] if isinstance(p, str) and looks_like(p))

    def assertReportedWithoutSecrets(self, secrets, where):
        sentry_sdk.flush()
        events = [item.payload.json for envelope in KEPT for item in envelope.items if item.payload.json]
        text = json.dumps(events)
        self.assertIn(DROPPED, text, "the error itself is reported")
        frames = [f for e in events for x in e.get("exception", {}).get("values", [])
                  for f in x.get("stacktrace", {}).get("frames", [])]
        self.assertTrue([f for f in frames if f.get("filename", "").endswith(where)], f"its stack, through {where}")
        for name, secret in secrets.items():
            self.assertNotIn(secret, text, name)
        self.assertEqual(JWT.findall(text), [], "no token")
        # max_request_body_size="never" leaves the body out, an empty string marked as removed by the settings.
        self.assertEqual([e["request"]["data"] for e in events if e.get("request", {}).get("data")], [], "no request body")

    def test_a_server_error_during_a_password_change_reports_neither_password(self):
        client = APIClient()
        client.force_authenticate(user=self.asha)
        change = {"current_password": OLD, "new_password": NEW}
        with mock.patch.object(User, "save", side_effect=RuntimeError(DROPPED)), self.assertRaises(RuntimeError):
            client.patch(reverse("profile"), change, format="json")
        self.assertReportedWithoutSecrets({"current password": OLD, "new password": NEW}, "billing/api/views.py")

    def test_a_drop_at_the_password_update_reports_no_hash(self):
        here = self.sign_in()
        with self.drop_at('UPDATE "auth_user"'), self.assertRaises(OperationalError):
            self.device(here["access"]).patch(reverse("profile"), {"current_password": OLD, "new_password": NEW},
                                              format="json")
        algorithm = self.old_hash.split("$")[0] + "$"
        new_hash = self.sent_value('UPDATE "auth_user"', lambda p: p.startswith(algorithm) and p != self.old_hash)
        self.assertReportedWithoutSecrets({"current password": OLD, "new password": NEW, "new hash": new_hash,
                                           "old hash": self.old_hash}, "billing/api/views.py")

    def test_a_drop_at_the_fresh_pairs_insert_reports_no_token(self):
        here = self.sign_in()
        with self.drop_at('INSERT INTO "token_blacklist_outstandingtoken"'), self.assertRaises(OperationalError):
            self.device(here["access"]).patch(reverse("profile"), {"current_password": OLD, "new_password": NEW},
                                              format="json")
        fresh = self.sent_value('INSERT INTO "token_blacklist_outstandingtoken"', lambda p: p.startswith("eyJ"))
        self.assertReportedWithoutSecrets({"current password": OLD, "new password": NEW, "fresh refresh token": fresh},
                                          "billing/api/views.py")

    def test_a_drop_at_sign_ins_user_lookup_reports_no_typed_password(self):
        with self.drop_at('SELECT "auth_user"'), self.assertRaises(OperationalError):
            APIClient().post(reverse("token_obtain_pair"), {"username": "asha", "password": OLD}, format="json")
        self.assertReportedWithoutSecrets({"typed password": OLD, "stored hash": self.old_hash},
                                          "rest_framework_simplejwt/serializers.py")

    def test_a_drop_at_a_renewals_insert_reports_no_token_and_no_mark(self):
        here = self.sign_in()
        with self.drop_at('INSERT INTO "token_blacklist_outstandingtoken"'), self.assertRaises(OperationalError):
            APIClient().post(reverse("token_refresh"), {"refresh": here["refresh"]}, format="json")
        renewed = self.sent_value('INSERT INTO "token_blacklist_outstandingtoken"', lambda p: p.startswith("eyJ"))
        self.assertReportedWithoutSecrets({"refresh token sent": here["refresh"], "new refresh token": renewed,
                                           "mark": get_md5_hash_password(self.old_hash)},
                                          "rest_framework_simplejwt/serializers.py")
