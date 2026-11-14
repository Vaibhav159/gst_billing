"""Changing your own password from Profile (D-24): nobody could, short of an admin setting it for them.

The current password is asked for, so a session left open on the shop counter can't take the account, and the new
one goes through AUTH_PASSWORD_VALIDATORS as the users page's does.
"""

from django.contrib.auth.hashers import PBKDF2PasswordHasher
from django.contrib.auth.models import Group, User
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIClient


class LighterPBKDF2(PBKDF2PasswordHasher):
    """What a Django upgrade raising its hashing work does to a stored hash: Django wants it hashed again."""

    iterations = 1000


# The stored hash (MD5 under the test settings, PBKDF2 under CI's) is now one Django would hash again on a check.
UPGRADED = [
    "billing.tests.test_profile_password.LighterPBKDF2",
    "django.contrib.auth.hashers.MD5PasswordHasher",
]


class ProfilePasswordTests(TestCase):
    def setUp(self):
        # One test signs in through the throttled sign-in page (10 a minute under CI's Postgres settings).
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = User.objects.create_user(username="asha", password="Ledger-Lamp-42", first_name="Asha")
        self.user.groups.add(Group.objects.get_or_create(name="viewer")[0])
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)
        self.url = reverse("profile")

    def change(self, **data):
        return self.client.patch(self.url, data, format="json")

    def assertPasswordIs(self, password):
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password(password))

    def test_anyone_changes_their_own_password_with_the_current_one(self):
        # A viewer too: Profile is every signed-in person's own.
        r = self.change(current_password="Ledger-Lamp-42", new_password="Teak-Drawer-77")
        self.assertEqual(r.status_code, 200, getattr(r, "data", None))
        self.assertPasswordIs("Teak-Drawer-77")
        self.assertFalse(self.user.check_password("Ledger-Lamp-42"))

    def test_a_wrong_or_missing_current_password_changes_nothing(self):
        for data in (
            {"current_password": "Wrong-Lamp-42", "new_password": "Teak-Drawer-77"},
            {"new_password": "Teak-Drawer-77"},
            {"current_password": "", "new_password": "Teak-Drawer-77"},
        ):
            r = self.change(**data)
            self.assertEqual(r.status_code, 400, data)
            self.assertEqual(r.data["error"], "Your current password isn't right.")
        self.assertPasswordIs("Ledger-Lamp-42")

    def test_the_new_password_goes_through_the_validators(self):
        for weak, words in (("12345678", "entirely numeric"), ("password", "too common"), ("Tk-77", "too short"), ("", "too short")):
            r = self.change(current_password="Ledger-Lamp-42", new_password=weak)
            self.assertEqual(r.status_code, 400, weak)
            self.assertIn(words, r.data["error"], weak)
        self.assertPasswordIs("Ledger-Lamp-42")

    def test_a_password_like_the_persons_own_name_is_refused(self):
        # The validators see whose password it is (review of D-24).
        lakshya = User.objects.create_user(username="lakshyajain", password="Ledger-Lamp-42")
        self.client.force_authenticate(user=lakshya)
        r = self.change(current_password="Ledger-Lamp-42", new_password="Lakshyajain1")
        self.assertEqual(r.status_code, 400)
        self.assertIn("too similar to the username", r.data["error"])

    def test_the_current_password_is_checked_before_the_new_one(self):
        # A wrong current password says only that, whatever the new one (review of D-24).
        r = self.change(current_password="Wrong-Lamp-42", new_password="12345678")
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.data["error"], "Your current password isn't right.")

    def test_a_refused_new_password_signs_no_device_out_when_the_stored_hash_is_due_a_rehash(self):
        # Review of D-24, S-3: the current-password check rehashed and saved the stored hash, so a refused change
        # still left this device's tokens with a stale mark: signed out at its next click, though nothing changed.
        tokens = APIClient().post(reverse("token_obtain_pair"), {"username": "asha", "password": "Ledger-Lamp-42"}, format="json")
        session = APIClient()
        session.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens.data['access']}")
        with override_settings(PASSWORD_HASHERS=UPGRADED):
            r = session.patch(self.url, {"current_password": "Ledger-Lamp-42", "new_password": "12345678"}, format="json")
            self.assertEqual(r.status_code, 400)
            self.assertEqual(session.get(self.url).status_code, 200)
            renewed = APIClient().post(reverse("token_refresh"), {"refresh": tokens.data["refresh"]}, format="json")
            self.assertEqual(renewed.status_code, 200)
        self.assertPasswordIs("Ledger-Lamp-42")

    def test_a_refused_password_leaves_the_name_as_it_was(self):
        r = self.change(first_name="Asha R", current_password="Wrong-Lamp-42", new_password="Teak-Drawer-77")
        self.assertEqual(r.status_code, 400)
        self.user.refresh_from_db()
        self.assertEqual(self.user.first_name, "Asha")

    def test_the_name_and_email_save_as_before_without_a_password(self):
        r = self.change(first_name="Asha", last_name="Mehta", email="asha@example.com")
        self.assertEqual(r.status_code, 200, getattr(r, "data", None))
        self.user.refresh_from_db()
        self.assertEqual((self.user.get_full_name(), self.user.email), ("Asha Mehta", "asha@example.com"))
        self.assertPasswordIs("Ledger-Lamp-42")

    def test_the_device_that_changed_it_stays_signed_in_with_the_pair_the_answer_carries(self):
        # The change ends every session the person has, this one's tokens included (test_password_sessions); the
        # answer carries a fresh pair, so no signing in again here.
        tokens = APIClient().post(reverse("token_obtain_pair"), {"username": "asha", "password": "Ledger-Lamp-42"}, format="json")
        self.assertEqual(tokens.status_code, 200, getattr(tokens, "data", None))
        session = APIClient()
        session.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens.data['access']}")
        r = session.patch(self.url, {"current_password": "Ledger-Lamp-42", "new_password": "Teak-Drawer-77"}, format="json")
        self.assertEqual(r.status_code, 200, getattr(r, "data", None))
        session.credentials(HTTP_AUTHORIZATION=f"Bearer {r.data['access']}")
        self.assertEqual(session.get(self.url).status_code, 200)
        renewed = APIClient().post(reverse("token_refresh"), {"refresh": r.data["refresh"]}, format="json")
        self.assertEqual(renewed.status_code, 200, getattr(renewed, "data", None))

    def test_a_change_of_name_alone_carries_no_new_pair(self):
        r = self.change(first_name="Asha")
        self.assertEqual(r.status_code, 200)
        self.assertNotIn("access", r.data)
