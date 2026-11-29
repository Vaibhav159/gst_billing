"""Django's changepassword, all or nothing (R4, M1).

Saving a new password blacklists the person's refresh tokens (billing.api.password_sessions). Django's command saved in
autocommit, so a sweep that failed left the new password set and the sessions going. manage.py runs this one because
billing is listed before django.contrib.auth.
"""

from django.contrib.auth.management.commands import changepassword
from django.db import transaction


class Command(changepassword.Command):
    def handle(self, *args, **options):
        with transaction.atomic(using=options["database"]):
            return super().handle(*args, **options)
