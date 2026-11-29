"""Throttled JWT endpoints.

The token endpoints are the only unauthenticated POST surface, and production
had no throttling at all — three rapid wrong-password attempts were accepted
without so much as a header (verified live, 19 Aug 2026). Scoped rates keyed
by client IP; in production the throttle state lives in Redis (shared across
gunicorn workers), locally in locmem (per-process, still effective for a
single runserver).
"""

import hashlib
import logging

from django.contrib.auth import get_user_model
from rest_framework.exceptions import AuthenticationFailed
from rest_framework.settings import api_settings
from rest_framework.throttling import ScopedRateThrottle
from rest_framework_simplejwt.serializers import TokenRefreshSerializer
from rest_framework_simplejwt.settings import api_settings as jwt_settings
from rest_framework_simplejwt.token_blacklist.models import OutstandingToken
from rest_framework_simplejwt.views import TokenBlacklistView, TokenObtainPairView, TokenRefreshView

from .password_sessions import PASSWORD_CHANGED, SIGN_IN_AGAIN, issued_under_current_password, stamp
from .serializers import CustomTokenObtainPairSerializer

logger = logging.getLogger(__name__)


class DynamicScopedRateThrottle(ScopedRateThrottle):
    """ScopedRateThrottle that reads its rates at request time.

    SimpleRateThrottle binds THROTTLE_RATES = api_settings.DEFAULT_THROTTLE_RATES
    as a class attribute when rest_framework.throttling is first imported, so a
    settings change after that (override_settings in tests, any runtime reload)
    is invisible to it — which made the throttle tests pass or fail depending
    on which test file imported DRF first. A property makes the lookup live.
    """

    @property
    def THROTTLE_RATES(self):
        return api_settings.DEFAULT_THROTTLE_RATES


class LoginRateThrottle(DynamicScopedRateThrottle):
    """Login attempts per client address, or per username when the proxies
    in front didn't say who the client is.

    Production counts two proxies (NUM_PROXIES: Cosmos, then nginx), each
    adding an X-Forwarded-For hop, and DRF keys on the hop the first one
    added. With fewer hops than proxies the edge didn't add the client, and
    DRF would key every request on the edge's own address: one bucket for
    everybody, so ten bad logins from anyone would lock every user out.
    Keying on the username keeps guessing limited per account instead.
    """

    _warned = False

    def get_cache_key(self, request, view):
        num_proxies = api_settings.NUM_PROXIES
        hops = [h for h in request.META.get("HTTP_X_FORWARDED_FOR", "").split(",") if h.strip()]
        if not num_proxies or len(hops) >= num_proxies:
            return super().get_cache_key(request, view)
        if not LoginRateThrottle._warned:
            LoginRateThrottle._warned = True
            logger.warning(
                "X-Forwarded-For has %d hop(s) but NUM_PROXIES is %d: the edge isn't adding "
                "the client's address, so the login throttle keys on the username.",
                len(hops), num_proxies,
            )
        data = request.data if hasattr(request.data, "get") else {}
        username = str(data.get("username") or "").strip().lower()
        ident = "user-" + hashlib.sha256(username.encode()).hexdigest()[:32]
        return self.cache_format % {"scope": self.scope, "ident": ident}


class ThrottledTokenObtainPairView(TokenObtainPairView):
    serializer_class = CustomTokenObtainPairSerializer
    throttle_classes = [LoginRateThrottle]
    throttle_scope = "login"


class PasswordBoundTokenRefreshSerializer(TokenRefreshSerializer):
    """A refresh token issued under an earlier password renews nothing (D-24), however the password was changed."""

    def validate(self, attrs):
        refresh = self.token_class(attrs["refresh"])
        user_id = refresh.payload.get(jwt_settings.USER_ID_CLAIM)
        user = get_user_model().objects.filter(**{jwt_settings.USER_ID_FIELD: user_id}).first()
        if user is None:
            # Deleted in the Django admin: SimpleJWT's own lookup below raised, a 500, and the browser kept the tokens
            # (review "wave", X1). Refused, in the words SimpleJWT's access check uses.
            raise AuthenticationFailed("User not found", code="user_not_found")
        if not issued_under_current_password(refresh, user):
            raise AuthenticationFailed(PASSWORD_CHANGED, code="password_changed")
        unmarked = refresh.get(jwt_settings.REVOKE_TOKEN_CLAIM) is None
        if unmarked and not OutstandingToken.objects.filter(jti=refresh[jwt_settings.JTI_CLAIM]).exists():
            # Signed in before 18 Aug, when the blacklist app came (11629dc9): with no row no sweep reaches it, and
            # with no mark the check above lets it through, so its renewal took the new password's mark (R4, M1).
            raise AuthenticationFailed(SIGN_IN_AGAIN, code="token_not_valid")
        data = super().validate(attrs)
        if unmarked and "refresh" in data:
            # A session from before the mark leaves its renewal marked (review of D-24, M-1): unmarked, it renewed
            # unmarked for as long as it was used. The mark is the password as read before the checks, so a change
            # landing during this renewal still ends the pair it gets.
            renewed = stamp(self.token_class(data["refresh"], verify=False), user)
            data = {"access": str(renewed.access_token), "refresh": str(renewed)}
        return data


class ThrottledTokenRefreshView(TokenRefreshView):
    serializer_class = PasswordBoundTokenRefreshSerializer
    throttle_classes = [DynamicScopedRateThrottle]
    throttle_scope = "token_refresh"


class ThrottledTokenBlacklistView(TokenBlacklistView):
    """Sign out (R4, S2), throttled as renewal is. Under DRF's default throttles the anonymous rate (100 a day per
    address in production) covered it, and past that the browser's Sign out ended nothing on the server: the refresh
    token renewed for 30 days (review "wave", W7)."""

    throttle_classes = [DynamicScopedRateThrottle]
    throttle_scope = "token_refresh"


def fresh_tokens(user):
    """A new pair, as a sign-in gives, for the device that changed the person's password: the others are over (D-24)."""
    refresh = CustomTokenObtainPairSerializer.get_token(user)
    return {"access": str(refresh.access_token), "refresh": str(refresh)}
