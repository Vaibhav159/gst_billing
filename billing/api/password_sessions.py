"""A password change signs the person out on their other devices (D-24, the owner's ruling of 7 Nov 2026).

Two parts, so that the deploy itself signs out only a device that hasn't renewed since 18 Aug (the last point):

- Every token issued at sign-in carries the password it was issued under (SimpleJWT's ``REVOKE_TOKEN_CLAIM``: an MD5
  of the stored password hash), and renewals copy it. A token whose mark no longer matches is refused at its next
  request and can't be renewed. SimpleJWT's own ``CHECK_REVOKE_TOKEN`` stays off: it refuses tokens without the mark
  too, and every session from before this change has none, so it would sign everyone out at once. Those are let
  through, and their next renewal (within 12 h) comes back marked (review, M-1), so the unmarked ones drain.
- A person whose password sign-in is off (the Django admin's "Disabled", ``set_unusable_password()``) has no session
  at all: that saves no new password, so nothing is swept, but every token is refused.
- Whenever a new password is saved, however it was set (Profile, the users page, the Django admin, manage.py
  changepassword), every refresh token the person holds is blacklisted, in the same transaction as the save, so no
  session, marked or not, renews. Django calls each password validator's ``password_changed()`` after it saves a new
  password; SignOutOtherSessions is listed with the validators for that reason only, and checks nothing. The Django
  admin's form and changepassword saved in autocommit, so billing wraps both (R4, M1).
- A refresh token with no mark and no row to blacklist (signed in before 18 Aug 2026, when the blacklist app came, and
  not renewed since) renews nothing, as no change could reach it: such a device signs in once (R4, M1).

The device that made the change gets a fresh pair (``auth.fresh_tokens``). A rehash of the password (Django raising
its hashing work after an upgrade, at the next sign-in) changes the stored hash too, and signs that person's other
devices out once.

Imported by DRF while it loads its views, so nothing here may import rest_framework.views (or generics) at the top.
"""

from django.utils import timezone
from rest_framework.exceptions import AuthenticationFailed
from rest_framework_simplejwt.authentication import JWTAuthentication
from rest_framework_simplejwt.settings import api_settings as jwt_settings
from rest_framework_simplejwt.utils import get_md5_hash_password

PASSWORD_CHANGED = "Your password was changed. Sign in again with the new one."
SIGN_IN_AGAIN = "This sign-in is from before an update and can't be renewed. Sign in again."


def stamp(token, user):
    """Mark a new token with the password it is issued under."""
    token[jwt_settings.REVOKE_TOKEN_CLAIM] = get_md5_hash_password(user.password)
    return token


def issued_under_current_password(token, user):
    """True unless the token's mark names an earlier password; a token without one is from before the mark existed."""
    if not user.has_usable_password():
        # Password sign-in turned off (the Django admin's "Disabled"): no session goes on, marked or not (M-1).
        return False
    mark = token.get(jwt_settings.REVOKE_TOKEN_CLAIM)
    return mark is None or mark == get_md5_hash_password(user.password)


class PasswordBoundJWTAuthentication(JWTAuthentication):
    """SimpleJWT's check, then: a token issued under an earlier password is refused."""

    def get_user(self, validated_token):
        user = super().get_user(validated_token)
        if not issued_under_current_password(validated_token, user):
            raise AuthenticationFailed(PASSWORD_CHANGED, code="password_changed")
        return user


def end_sessions(user):
    """Blacklist every refresh token the person holds: none of their sessions renews. A new password does it, and the
    users page's Deactivate and Activate (R4, S6), in their transactions."""
    from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken, OutstandingToken

    # Only tokens still live, and only their ids (review): nothing flushes expired ones, so this read every token
    # the person ever held, the JWT text included, and blacklisted long-dead ones.
    held = OutstandingToken.objects.filter(
        user=user, blacklistedtoken__isnull=True, expires_at__gt=timezone.now()
    ).only("pk")
    BlacklistedToken.objects.bulk_create([BlacklistedToken(token=t) for t in held], ignore_conflicts=True)


class SignOutOtherSessions:
    """Not a check on the password: its ``password_changed()`` blacklists every refresh token the person holds."""

    def validate(self, password, user=None):
        return None

    def password_changed(self, password, user=None):
        if user is None or user.pk is None:
            return
        end_sessions(user)

    def get_help_text(self):
        # Shown only in the Django admin's password forms, where it is often someone else's password (review).
        return "Saving a new password signs the person out of the app on every device."
