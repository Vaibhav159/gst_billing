"""A password change signs the person out on their other devices (D-24, the owner's ruling of 7 Nov).

Whoever changes it (the person on Profile, an admin on the users page, the Django admin), the person's other sessions
stop at their next request, since their tokens carry the password they were issued under, and none of them can renew:
every refresh token the person holds is blacklisted. A session from before this change has tokens without that mark:
it is let through, so the deploy signs nobody out, and its next renewal comes back marked (review, M-1); a change
before then stops it at that renewal, 12 h at most.
The device that made the change keeps going: with the new pair the answer carries when it was the person's own change;
an admin's own session isn't touched when they set someone else's.
"""

import base64
import io
import json
from datetime import timedelta
from unittest import mock

from django.conf import settings
from django.contrib.auth.hashers import PBKDF2PasswordHasher
from django.contrib.auth.models import Group, User
from django.core.cache import cache
from django.core.management import call_command
from django.db import connection
from django.db.backends.utils import CursorWrapper
from django.db.utils import OperationalError
from django.test import TestCase, TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken, OutstandingToken
from rest_framework_simplejwt.tokens import RefreshToken

from billing.api.password_sessions import PasswordBoundJWTAuthentication
from billing.tests.test_base import load_production_settings

OLD, NEW = "Ledger-Lamp-42", "Teak-Drawer-77"


def sign_in(username, password=OLD):
    """A device: the pair the sign-in page is given."""
    r = APIClient().post(reverse("token_obtain_pair"), {"username": username, "password": password}, format="json")
    assert r.status_code == 200, getattr(r, "data", None)
    return r.data


def device(access):
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {access}")
    return client


def works(access):
    return device(access).get(reverse("profile")).status_code == 200


def renew(refresh):
    return APIClient().post(reverse("token_refresh"), {"refresh": refresh}, format="json")


def renews(refresh):
    return renew(refresh).status_code == 200


def marked(token):
    """Whether a token carries the password it was issued under."""
    part = token.split(".")[1]
    return "hash_password" in json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))


def dropping_at(table, verb="INSERT"):
    """The database refuses the first `verb` statement on `table`, as a dropped connection does (Django's own cursor
    wrapper, so SQLite and Postgres alike)."""
    execute, dropped = CursorWrapper._execute, []

    def dropping(cursor, sql, params, *rest):
        if not dropped and sql.lstrip().upper().startswith(verb) and f'"{table}"' in sql:
            dropped.append(sql)
            raise OperationalError("server closed the connection unexpectedly")
        return execute(cursor, sql, params, *rest)

    return mock.patch.object(CursorWrapper, "_execute", dropping)


def from_before_the_mark(user):
    """A session signed in before the deploy: SimpleJWT's own pair, with no mark."""
    refresh = RefreshToken.for_user(user)
    return {"access": str(refresh.access_token), "refresh": str(refresh)}


def from_before_the_blacklist_app(user, issued_days_ago=100):
    """A refresh token from before 18 Aug 2026 (11629dc9 added the blacklist app), never renewed: 180 days, no mark, and
    no OutstandingToken row, which SimpleJWT's for_user() writes and nothing wrote then (R4, M1)."""
    token = RefreshToken()
    token["user_id"] = user.pk
    issued = timezone.now() - timedelta(days=issued_days_ago)
    token.set_iat(at_time=issued)
    token.set_exp(from_time=issued, lifetime=timedelta(days=180))
    assert not OutstandingToken.objects.filter(jti=token["jti"]).exists()
    return str(token)


class PasswordChangeEndsOtherSessionsTests(TestCase):
    def setUp(self):
        # These sign in through the real sign-in page, which CI's Postgres settings throttle at 10 a minute; the
        # history lives in the cache.
        cache.clear()
        self.addCleanup(cache.clear)
        for name in ("admin", "editor", "viewer"):
            Group.objects.get_or_create(name=name)
        self.asha = User.objects.create_user(username="asha", password=OLD)
        self.asha.groups.add(Group.objects.get(name="editor"))
        self.boss = User.objects.create_user(username="boss", password=OLD)
        self.boss.groups.add(Group.objects.get(name="admin"))

    def test_your_own_change_ends_your_other_devices_and_this_one_goes_on_with_a_new_pair(self):
        phone, laptop = sign_in("asha"), sign_in("asha")
        r = device(laptop["access"]).patch(reverse("profile"), {"current_password": OLD, "new_password": NEW}, format="json")
        self.assertEqual(r.status_code, 200, getattr(r, "data", None))
        # The phone stops at its next request, and can't renew.
        self.assertFalse(works(phone["access"]))
        self.assertFalse(renews(phone["refresh"]))
        # The laptop goes on with the pair the answer carries; the one it had is over too.
        self.assertTrue(works(r.data["access"]))
        self.assertFalse(works(laptop["access"]))
        self.assertFalse(renews(laptop["refresh"]))
        self.assertTrue(renews(r.data["refresh"]))
        # That pair carries the mark (R4, S1): unmarked, a later change made elsewhere would leave its access token
        # working for up to 12 h.
        self.assertTrue(marked(r.data["access"]))
        self.assertTrue(marked(r.data["refresh"]))
        later = device(sign_in("boss")["access"]).patch(
            reverse("user-management"), {"user_id": self.asha.id, "password": "Third-Lamp-99"}, format="json"
        )
        self.assertEqual(later.status_code, 200, getattr(later, "data", None))
        self.assertFalse(works(r.data["access"]), "refused at once, not at its next renewal")

    def test_an_admin_setting_a_password_ends_that_persons_sessions_and_not_the_admins(self):
        boss_laptop, asha_phone = sign_in("boss"), sign_in("asha")
        r = device(boss_laptop["access"]).patch(
            reverse("user-management"), {"user_id": self.asha.id, "password": NEW}, format="json"
        )
        self.assertEqual(r.status_code, 200, getattr(r, "data", None))
        self.assertNotIn("access", r.data)
        self.assertFalse(works(asha_phone["access"]))
        self.assertFalse(renews(asha_phone["refresh"]))
        self.assertTrue(works(boss_laptop["access"]))
        self.assertTrue(renews(boss_laptop["refresh"]))
        self.assertTrue(works(sign_in("asha", NEW)["access"]))

    def test_an_admins_own_password_isnt_set_on_the_users_page_and_nothing_ends(self):
        # Your own goes through Profile, with the current one (review of D-24).
        boss_laptop, boss_phone = sign_in("boss"), sign_in("boss")
        r = device(boss_laptop["access"]).patch(
            reverse("user-management"), {"user_id": self.boss.id, "password": NEW}, format="json"
        )
        self.assertEqual(r.status_code, 400, getattr(r, "data", None))
        for pair in (boss_laptop, boss_phone):
            self.assertTrue(works(pair["access"]))
            self.assertTrue(renews(pair["refresh"]))

    def test_a_change_made_anywhere_else_ends_the_sessions_too(self):
        # The Django admin's password form and manage.py changepassword do just this.
        phone = sign_in("asha")
        self.asha.set_password(NEW)
        self.asha.save()
        self.assertFalse(works(phone["access"]))
        self.assertFalse(renews(phone["refresh"]))

    def test_no_route_calls_a_token_from_before_the_change_good(self):
        # R4, S3: SimpleJWT's token/verify/ answered 200 for it, as it checks no mark. Nothing called it; it's gone.
        phone = sign_in("asha")
        self.asha.set_password(NEW)
        self.asha.save()
        self.assertFalse(works(phone["access"]))
        r = APIClient().post("/api/token/verify/", {"token": phone["access"]}, format="json")
        self.assertEqual(r.status_code, 404)

    def test_a_session_from_before_this_change_is_let_through_until_its_next_renewal(self):
        old = RefreshToken.for_user(self.asha)
        self.assertNotIn("hash_password", old.payload)
        self.assertTrue(works(str(old.access_token)))
        self.asha.set_password(NEW)
        self.asha.save()
        # No mark to check: it works until it runs out (12 h at most), then it can't renew.
        self.assertTrue(works(str(old.access_token)))
        self.assertFalse(renews(str(old)))

    def test_a_refused_change_ends_nothing(self):
        owner = User.objects.create_user(username="owner", password=OLD, is_superuser=True, is_staff=True)
        asha_phone, boss_laptop, owner_phone = sign_in("asha"), sign_in("boss"), sign_in("owner")
        refused = (
            (asha_phone, "profile", {"current_password": "Wrong-Lamp-42", "new_password": NEW}, 400),
            (asha_phone, "profile", {"current_password": OLD, "new_password": "12345678"}, 400),
            (boss_laptop, "user-management", {"user_id": self.asha.id, "password": "12345678"}, 400),
            # Only the owner changes the owner's password (D-03).
            (boss_laptop, "user-management", {"user_id": owner.id, "password": NEW}, 403),
        )
        for by, url, data, status in refused:
            r = device(by["access"]).patch(reverse(url), data, format="json")
            self.assertEqual(r.status_code, status, (url, data, getattr(r, "data", None)))
        for pair in (asha_phone, owner_phone):
            self.assertTrue(works(pair["access"]))
            self.assertTrue(renews(pair["refresh"]))

    def test_production_checks_the_same(self):
        prod = load_production_settings()
        self.assertEqual(
            list(prod.REST_FRAMEWORK["DEFAULT_AUTHENTICATION_CLASSES"]),
            list(settings.REST_FRAMEWORK["DEFAULT_AUTHENTICATION_CLASSES"]),
        )
        self.assertIn(
            "billing.api.password_sessions.PasswordBoundJWTAuthentication",
            settings.REST_FRAMEWORK["DEFAULT_AUTHENTICATION_CLASSES"],
        )
        for validators in (prod.AUTH_PASSWORD_VALIDATORS, settings.AUTH_PASSWORD_VALIDATORS):
            self.assertIn({"NAME": "billing.api.password_sessions.SignOutOtherSessions"}, validators)
        # manage.py runs the first app's changepassword: billing's, all or nothing (R4, M1).
        for apps in (prod.INSTALLED_APPS, settings.INSTALLED_APPS):
            self.assertLess(apps.index("billing"), apps.index("django.contrib.auth"))


class SessionsFromBeforeTheMarkTests(TestCase):
    """Review of D-24, M-1: an unmarked session renewed unmarked, so the 12 hours never drained; turning a person's
    password sign-in off (the Django admin's "Disabled") ended none of them; and a renewal racing a change kept one going.
    """

    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.asha = User.objects.create_user(username="asha", password=OLD)
        self.asha.groups.add(Group.objects.get_or_create(name="editor")[0])

    def change(self):
        self.asha.set_password(NEW)
        self.asha.save()

    def test_an_unmarked_sessions_renewal_comes_back_marked_and_then_dies_with_a_change(self):
        renewed = renew(from_before_the_mark(self.asha)["refresh"]).data
        self.assertTrue(marked(renewed["refresh"]))
        self.assertTrue(marked(renewed["access"]))
        self.assertTrue(works(renewed["access"]))
        self.change()
        self.assertFalse(works(renewed["access"]))
        self.assertFalse(renews(renewed["refresh"]))

    def test_a_renewal_racing_a_change_cant_outlive_it(self):
        # The change lands while the renewal is between its checks and storing the new token.
        for where in ("blacklist", "outstand"):
            self.asha.set_password(OLD)
            self.asha.save()
            raced = []
            original = getattr(RefreshToken, where)

            def change_lands_first(token, *a, original=original, raced=raced, where=where, **kw):
                if not raced:
                    raced.append(where)
                    self.change()
                return original(token, *a, **kw)

            with mock.patch.object(RefreshToken, where, change_lands_first):
                r = renew(from_before_the_mark(self.asha)["refresh"])
            self.assertEqual((r.status_code, raced), (200, [where]))
            self.assertFalse(works(r.data["access"]), where)
            self.assertFalse(renews(r.data["refresh"]), where)

    def test_turning_password_sign_in_off_ends_marked_and_unmarked_sessions(self):
        # What the Django admin's "Password-based authentication: Disabled" does: no new password, so no sweep.
        signed_in, before = sign_in("asha"), from_before_the_mark(self.asha)
        self.asha.set_unusable_password()
        self.asha.save()
        for pair in (signed_in, before):
            self.assertFalse(works(pair["access"]))
            self.assertFalse(renews(pair["refresh"]))

    def test_the_stored_copy_of_a_sign_in_token_renews_into_a_marked_pair(self):
        # SimpleJWT stores each token before the sign-in adds its claims: the table holds an unmarked copy.
        row = OutstandingToken.objects.get(user=self.asha, jti=RefreshToken(sign_in("asha")["refresh"])["jti"])
        self.assertFalse(marked(row.token))
        renewed = renew(row.token).data
        self.assertTrue(marked(renewed["refresh"]))
        self.change()
        self.assertFalse(works(renewed["access"]))
        self.assertFalse(renews(renewed["refresh"]))


class SessionsFromBeforeTheBlacklistAppTests(TestCase):
    """R4, M1: a phone signed in before 18 Aug and unused since holds a refresh token with no OutstandingToken row, so no
    sweep reaches it, and no mark, so the mark check let it through: a change anywhere left it renewing, marked with the
    new password. It renews nothing now; such a device signs in once."""

    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        for name in ("admin", "editor", "viewer"):
            Group.objects.get_or_create(name=name)
        self.asha = User.objects.create_user(username="asha", password=OLD)
        self.asha.groups.add(Group.objects.get(name="editor"))
        self.boss = User.objects.create_user(username="boss", password=OLD)
        self.boss.groups.add(Group.objects.get(name="admin"))

    def test_a_dormant_one_renews_nothing_after_a_change_made_anywhere(self):
        def on_profile():
            return device(sign_in("asha")["access"]).patch(
                reverse("profile"), {"current_password": OLD, "new_password": NEW}, format="json")

        def on_the_users_page():
            return device(sign_in("boss")["access"]).patch(
                reverse("user-management"), {"user_id": self.asha.pk, "password": NEW}, format="json")

        def anywhere_else():
            # The Django admin's password form and manage.py changepassword.
            self.asha.set_password(NEW)
            self.asha.save()

        for change in (on_profile, on_the_users_page, anywhere_else):
            with self.subTest(change.__name__):
                self.asha.set_password(OLD)
                self.asha.save()
                dormant = from_before_the_blacklist_app(self.asha)
                r = change()
                self.assertEqual(getattr(r, "status_code", 200), 200, getattr(r, "data", None))
                self.assertEqual(renew(dormant).status_code, 401)

    def test_with_no_change_it_signs_in_once_too(self):
        # With no row no change could end it, so it isn't renewed at all: the phone signs in again.
        self.assertEqual(renew(from_before_the_blacklist_app(self.asha)).status_code, 401)
        self.assertTrue(renews(from_before_the_mark(self.asha)["refresh"]), "one with its row renews as before")


class AllOrNothingTests(TransactionTestCase):
    """Review of D-24, S-1: a failure after the save left the password changed and every session ended, this device's
    included, while the page said "Could not change the password". In autocommit, as production runs."""

    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        for name in ("admin", "editor", "viewer"):
            Group.objects.get_or_create(name=name)
        self.asha = User.objects.create_user(username="asha", password=OLD)
        self.asha.groups.add(Group.objects.get(name="editor"))
        self.boss = User.objects.create_user(username="boss", password=OLD)
        self.boss.groups.add(Group.objects.get(name="admin"))

    def assertNothingChanged(self, *pairs, role="editor"):
        asha = User.objects.get(pk=self.asha.pk)
        self.assertTrue(asha.check_password(OLD))
        self.assertEqual([g.name for g in asha.groups.all()], [role])
        for pair in pairs:
            self.assertTrue(works(pair["access"]))
            self.assertTrue(renews(pair["refresh"]))

    def test_a_failure_making_the_fresh_pair_leaves_the_old_password_and_every_session(self):
        phone, laptop = sign_in("asha"), sign_in("asha")
        with dropping_at("token_blacklist_outstandingtoken"), self.assertRaises(OperationalError):
            device(laptop["access"]).patch(reverse("profile"), {"current_password": OLD, "new_password": NEW},
                                           format="json")
        self.assertNothingChanged(phone, laptop)

    def test_a_failure_ending_the_sessions_on_the_users_page_sets_nothing(self):
        phone, boss = sign_in("asha"), sign_in("boss")
        with dropping_at("token_blacklist_blacklistedtoken"), self.assertRaises(OperationalError):
            device(boss["access"]).patch(reverse("user-management"),
                                         {"user_id": self.asha.pk, "role": "viewer", "password": NEW}, format="json")
        self.assertNothingChanged(phone)

    def test_a_failure_ending_the_sessions_at_deactivate_leaves_the_account_on(self):
        # R4, S6: the sweep is in the deactivation's transaction.
        phone, boss = sign_in("asha"), sign_in("boss")
        with dropping_at("token_blacklist_blacklistedtoken"), self.assertRaises(OperationalError):
            device(boss["access"]).patch(reverse("user-management"), {"user_id": self.asha.pk, "is_active": False},
                                         format="json")
        self.assertTrue(User.objects.get(pk=self.asha.pk).is_active)
        self.assertNothingChanged(phone)

    def test_a_failure_ending_the_sessions_in_the_django_admin_puts_the_old_password_back(self):
        # R4, M1 (b): its password form saved in autocommit, so the new password stayed set with nothing swept, and an
        # unmarked session renewed into the new password's mark.
        phone = from_before_the_mark(self.asha)
        owner = User.objects.create_user(username="owner", password=OLD, is_superuser=True, is_staff=True)
        self.client.force_login(owner)
        url = reverse("admin:auth_user_password_change", args=[self.asha.pk])
        form = {"usable_password": "true", "password1": NEW, "password2": NEW}
        with dropping_at("token_blacklist_blacklistedtoken"), self.assertRaises(OperationalError):
            self.client.post(url, form)
        self.assertNothingChanged(phone)
        self.assertEqual(self.client.post(url, form).status_code, 302)
        self.assertTrue(User.objects.get(pk=self.asha.pk).check_password(NEW))
        self.assertFalse(renews(phone["refresh"]))

    def test_a_failure_ending_the_sessions_at_the_django_admins_active_box_leaves_the_account_on(self):
        # Review "wave", W4: the sweep is in the change view's transaction.
        phone = sign_in("asha")
        owner = User.objects.create_user(username="owner", password=OLD, is_superuser=True, is_staff=True)
        self.client.force_login(owner)
        url = reverse("admin:auth_user_change", args=[self.asha.pk])
        with dropping_at("token_blacklist_blacklistedtoken"), self.assertRaises(OperationalError):
            self.client.post(url, django_admin_user_form(self.asha, active=False))
        self.assertTrue(User.objects.get(pk=self.asha.pk).is_active)
        self.assertNothingChanged(phone)

    def test_a_failure_ending_the_sessions_in_changepassword_puts_the_old_password_back(self):
        # manage.py changepassword (R4, M1 b): the same, through billing's command.
        phone = from_before_the_mark(self.asha)
        with mock.patch("getpass.getpass", return_value=NEW):
            with dropping_at("token_blacklist_blacklistedtoken"), self.assertRaises(OperationalError):
                call_command("changepassword", "asha", stdout=io.StringIO())
            self.assertNothingChanged(phone)
            call_command("changepassword", "asha", stdout=io.StringIO())
        self.assertTrue(User.objects.get(pk=self.asha.pk).check_password(NEW))
        self.assertFalse(renews(phone["refresh"]))


class SavesOnlyWhatChangedTests(TestCase):
    """Review of D-24, S-2: Profile's save wrote every column as loaded when the request was signed in, so a name saved
    on the phone across the laptop's password change wrote the old password back, and the laptop, told it stays signed
    in, was refused at its next request; the same save could undo a deactivation made meanwhile."""

    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.asha = User.objects.create_user(username="asha", password=OLD, first_name="Asha")
        self.asha.groups.add(Group.objects.get_or_create(name="editor")[0])

    def name_save_while(self, meanwhile):
        """The phone saves a name; `meanwhile` lands just after its request is signed in."""
        phone = sign_in("asha")
        original, landed = PasswordBoundJWTAuthentication.get_user, []

        def signed_in_then_meanwhile(auth, token):
            user = original(auth, token)
            if not landed:
                landed.append(None)  # once: a request `meanwhile` makes is signed in as usual
                landed[0] = meanwhile()
            return user

        with mock.patch.object(PasswordBoundJWTAuthentication, "get_user", signed_in_then_meanwhile):
            r = device(phone["access"]).patch(reverse("profile"), {"first_name": "Asha R"}, format="json")
        self.assertEqual(r.status_code, 200)
        self.asha.refresh_from_db()
        self.assertEqual(self.asha.first_name, "Asha R")
        return landed[0]

    def test_a_name_saved_across_a_password_change_keeps_the_new_password(self):
        laptop = sign_in("asha")

        def laptop_changes_it():
            r = device(laptop["access"]).patch(reverse("profile"), {"current_password": OLD, "new_password": NEW},
                                               format="json")
            self.assertEqual(r.status_code, 200)
            return r.data

        fresh = self.name_save_while(laptop_changes_it)
        self.assertTrue(self.asha.check_password(NEW))
        self.assertFalse(self.asha.check_password(OLD))
        self.assertTrue(works(fresh["access"]))

    def test_a_name_saved_across_a_deactivation_keeps_the_person_deactivated(self):
        self.name_save_while(lambda: User.objects.filter(pk=self.asha.pk).update(is_active=False))
        self.assertFalse(self.asha.is_active)


class TheDjangoAdminsWordsTests(TestCase):
    def test_its_password_forms_say_what_saving_a_new_one_does(self):
        # Review of D-24, S-4: the help text shows only in the Django admin's password forms, where an owner sets
        # someone else's: "Changing your password signs you out on your other devices" was wrong there.
        from django.contrib.auth.forms import AdminPasswordChangeForm, AdminUserCreationForm

        asha = User.objects.create_user(username="asha", password=OLD)
        words = "Saving a new password signs the person out of the app on every device."
        self.assertIn(words, str(AdminPasswordChangeForm(asha).fields["password1"].help_text))
        self.assertIn(words, str(AdminUserCreationForm().fields["password1"].help_text))


class TheSweepTests(TestCase):
    """Review of D-24, S-5: the sweep read every token the person ever held, the JWT text included (nothing flushes
    expired ones), and blacklisted long-dead ones."""

    def test_a_change_blacklists_the_live_tokens_in_one_read_of_their_ids_and_one_insert(self):
        asha = User.objects.create_user(username="asha", password=OLD)
        live = RefreshToken.for_user(asha)
        dead = RefreshToken.for_user(asha)
        OutstandingToken.objects.filter(jti=dead["jti"]).update(expires_at=timezone.now() - timedelta(days=1))
        with CaptureQueriesContext(connection) as queries:
            asha.set_password(NEW)
            asha.save()
        sweep = [q["sql"] for q in queries.captured_queries if "token_blacklist_" in q["sql"]]
        self.assertEqual(len(sweep), 2, sweep)
        read, insert = sweep
        self.assertTrue(read.upper().startswith("SELECT"), read)
        self.assertIn('"expires_at" >', read.split("WHERE", 1)[1], "only tokens still live")
        self.assertNotIn('"token_blacklist_outstandingtoken"."token"', read, "only the ids are read")
        self.assertIn("token_blacklist_blacklistedtoken", insert)
        blacklisted = set(BlacklistedToken.objects.values_list("token__jti", flat=True))
        self.assertEqual(blacklisted, {live["jti"]})


class LighterPBKDF2(PBKDF2PasswordHasher):
    """What a Django upgrade raising its hashing work does: the next sign-in hashes the stored password again."""

    iterations = 1000


class EachCheckOnItsOwnTests(TestCase):
    """Review of D-24, S-6: two of the sign-out's parts had no test of their own, the other part masking them."""

    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.asha = User.objects.create_user(username="asha", password=OLD)
        self.asha.groups.add(Group.objects.get_or_create(name="editor")[0])

    def test_a_renewal_is_refused_by_its_mark_alone_when_nothing_was_swept(self):
        # A rehash at another sign-in changes the stored hash but saves no new password: nothing is swept, and only
        # the renewal's own check of the mark stops the phone.
        phone = sign_in("asha")
        with override_settings(PASSWORD_HASHERS=["billing.tests.test_password_sessions.LighterPBKDF2",
                                                 "django.contrib.auth.hashers.MD5PasswordHasher"]):
            sign_in("asha")
            self.assertEqual(OutstandingToken.objects.filter(blacklistedtoken__isnull=False).count(), 0)
            self.assertEqual(renew(phone["refresh"]).status_code, 401)

    def test_the_sweep_reaches_every_session_from_before_the_mark(self):
        # Without a mark only the sweep can stop a session: every one of them, not the first.
        before = [from_before_the_mark(self.asha) for _ in range(3)]
        self.asha.set_password(NEW)
        self.asha.save()
        self.assertEqual([renews(pair["refresh"]) for pair in before], [False, False, False])


class SignOutTests(TestCase):
    """R4, S2: Sign out only cleared the browser, and its refresh token renewed on the server for 30 days, so a copy of
    it (taken from the counter PC, say) went on after "Sign out". The browser sends it to be blacklisted now."""

    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.asha = User.objects.create_user(username="asha", password=OLD)

    def test_signing_out_ends_that_session_on_the_server_and_no_other(self):
        counter_pc, phone = sign_in("asha"), sign_in("asha")
        r = APIClient().post(reverse("token_blacklist"), {"refresh": counter_pc["refresh"]}, format="json")
        self.assertEqual(r.status_code, 200, getattr(r, "data", None))
        self.assertFalse(renews(counter_pc["refresh"]))
        self.assertTrue(works(phone["access"]))
        self.assertTrue(renews(phone["refresh"]))


class DeactivationEndsSessionsTests(TestCase):
    """R4, S6: Deactivate ended no session, it only refused them while the account was off, so Activate brought every
    one back: the stolen phone an account was turned off for was signed in again. Its access token, refused while the
    account is off, works again for what is left of its 12 hours, as nothing marks it; it can't renew."""

    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        for name in ("admin", "editor", "viewer"):
            Group.objects.get_or_create(name=name)
        self.asha = User.objects.create_user(username="asha", password=OLD)
        self.asha.groups.add(Group.objects.get(name="editor"))
        self.boss = User.objects.create_user(username="boss", password=OLD)
        self.boss.groups.add(Group.objects.get(name="admin"))
        self.admin = device(sign_in("boss")["access"])

    def status(self, **data):
        r = self.admin.patch(reverse("user-management"), {"user_id": self.asha.pk, **data}, format="json")
        self.assertEqual(r.status_code, 200, getattr(r, "data", None))

    def test_activate_brings_back_no_session_deactivate_stopped(self):
        phone = sign_in("asha")
        self.status(is_active=False)
        self.assertFalse(works(phone["access"]))
        self.status(is_active=True)
        self.assertFalse(renews(phone["refresh"]))
        self.assertTrue(works(sign_in("asha")["access"]), "signed in afresh")

    def test_activating_an_account_turned_off_before_this_ends_its_old_sessions_too(self):
        phone = sign_in("asha")
        User.objects.filter(pk=self.asha.pk).update(is_active=False)  # as a deactivation before this fix left it
        self.status(is_active=True)
        self.assertFalse(renews(phone["refresh"]))

    def test_a_change_that_leaves_the_account_on_ends_nothing(self):
        phone = sign_in("asha")
        self.status(role="viewer", is_active=True)
        self.assertTrue(works(phone["access"]))
        self.assertTrue(renews(phone["refresh"]))


def django_admin_user_form(user, active, first_name=""):
    """The Django admin's change form for a person, as it posts it with Save pressed."""
    joined = timezone.localtime(user.date_joined)
    data = {
        "username": user.username, "first_name": first_name, "last_name": "", "email": "",
        "date_joined_0": joined.strftime("%Y-%m-%d"), "date_joined_1": joined.strftime("%H:%M:%S"),
        "groups": [g.pk for g in user.groups.all()], "_save": "Save",
    }
    if active:
        data["is_active"] = "on"
    return data


class TheDjangoAdminsActiveBoxTests(TestCase):
    """S6's twin (review "wave", W4): the Django admin's user form has an Active box, and its save ended no session, so
    unticked and ticked again it brought the stolen phone an account was turned off for back, as Deactivate and
    Activate on the users page did before S6."""

    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.asha = User.objects.create_user(username="asha", password=OLD)
        self.asha.groups.add(Group.objects.get_or_create(name="editor")[0])
        owner = User.objects.create_user(username="owner", password=OLD, is_superuser=True, is_staff=True)
        self.client.force_login(owner)

    def save(self, active, first_name=""):
        r = self.client.post(reverse("admin:auth_user_change", args=[self.asha.pk]),
                             django_admin_user_form(self.asha, active, first_name=first_name))
        self.assertEqual(r.status_code, 302, r.content.decode()[:2000])
        self.asha.refresh_from_db()

    def test_unticked_then_ticked_again_the_old_session_stays_over(self):
        phone = sign_in("asha")
        self.save(active=False)
        self.assertFalse(self.asha.is_active)
        self.assertFalse(works(phone["access"]))
        self.save(active=True)
        self.assertTrue(self.asha.is_active)
        self.assertFalse(renews(phone["refresh"]))
        self.assertTrue(works(sign_in("asha")["access"]), "signed in afresh")

    def test_a_save_that_leaves_the_box_as_it_was_ends_nothing(self):
        phone = sign_in("asha")
        self.save(active=True, first_name="Asha")
        self.assertEqual(self.asha.first_name, "Asha")
        self.assertTrue(works(phone["access"]))
        self.assertTrue(renews(phone["refresh"]))


class DeletedPersonTests(TestCase):
    """Review "wave", X1: a person deleted in the Django admin made their device's renewal a server error (SimpleJWT's
    objects.get, after this check let a missing person through), not a refusal: the browser kept the tokens, and every
    page errored."""

    def test_their_device_is_refused_and_signed_out(self):
        asha = User.objects.create_user(username="asha", password=OLD)
        phone = sign_in("asha")
        asha.delete()
        r = APIClient(raise_request_exception=False).post(reverse("token_refresh"), {"refresh": phone["refresh"]},
                                                          format="json")
        self.assertEqual((r.status_code, r.data["detail"]), (401, "User not found"))
        self.assertFalse(works(phone["access"]))
