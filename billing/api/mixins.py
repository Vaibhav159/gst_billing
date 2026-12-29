import logging

from django.db.models import ProtectedError
from rest_framework import status
from rest_framework.response import Response

from billing.models import AuditLog

logger = logging.getLogger(__name__)

EXCLUDED_FIELDS = {"updated_at", "created_at", "id", "workspace_id"}


class AuditLogMixin:
    """
    Mixin for ModelViewSets that automatically logs create/update/delete
    operations to the AuditLog model with undo support.
    """

    audit_entity: str = ""

    def get_entity_name(self, instance) -> str:
        return str(instance)

    def _field_value(self, instance, field):
        """
        Return the snapshot value for one model field.

        For FK fields, return the FK column value (the ID), not the related
        instance's __str__ — otherwise undo can't restore the relation. e.g.
        for `business`, we want `business_id`'s integer, not "LODHA JEWELLERS".
        """
        if field.is_relation and field.many_to_one:
            return getattr(instance, field.attname, None)  # e.g. business_id
        return getattr(instance, field.name, None)

    def _snapshot(self, instance) -> dict:
        data = {}
        for field in instance._meta.concrete_fields:
            if field.name not in EXCLUDED_FIELDS:
                value = self._field_value(instance, field)
                data[field.name] = str(value) if value is not None else None
        return data

    def _full_snapshot(self, instance) -> dict:
        """Full snapshot including all fields for undo."""
        data = {}
        for field in instance._meta.concrete_fields:
            value = self._field_value(instance, field)
            data[field.name] = str(value) if value is not None else None
        return data

    def audit_extra(self, instance) -> dict:
        """What else an update's entry keeps for its undo, under keys no field has."""
        return {}

    def _compute_changes(self, old_snapshot: dict, new_snapshot: dict) -> dict:
        changes = {}
        for key in old_snapshot:
            old_val = old_snapshot.get(key)
            new_val = new_snapshot.get(key)
            if old_val != new_val:
                changes[key] = {"old": old_val, "new": new_val}
        return changes

    def _log(self, action, instance, user, changes=None, details="", snapshot=None):
        try:
            AuditLog.objects.create(
                action=action,
                entity=self.audit_entity,
                entity_id=instance.pk,
                entity_name=self.get_entity_name(instance),
                user=user if user and user.is_authenticated else None,
                details=details,
                changes=changes,
                snapshot=snapshot,
            )
        except Exception:
            logger.exception("Failed to write audit log entry")

    def perform_create(self, serializer):
        super().perform_create(serializer)
        instance = serializer.instance
        self._log("created", instance, self.request.user,
                  snapshot=self._full_snapshot(instance))

    def perform_update(self, serializer):
        # serializer.instance is already loaded by the viewset (one DB hit).
        # Snapshot it BEFORE save (still has old values), then save, then snapshot
        # again (serializer.save() updates instance in-place).
        # Saves: 1 redundant get_object() + 1 refresh_from_db() vs the old impl.
        instance = serializer.instance
        old_snapshot = self._snapshot(instance)
        full_old = self._full_snapshot(instance)
        super().perform_update(serializer)
        # serializer.instance is mutated in place by save() — read fresh values directly
        new_snapshot = self._snapshot(serializer.instance)
        changes = self._compute_changes(old_snapshot, new_snapshot)
        if changes:
            changed_fields = ", ".join(changes.keys())
            details = f"Updated {changed_fields}"
            self._log(
                "updated", serializer.instance, self.request.user,
                changes=changes, details=details, snapshot={**full_old, **self.audit_extra(serializer.instance)},
            )

    def perform_destroy(self, instance):
        entity_name = self.get_entity_name(instance)
        entity_id = instance.pk
        full_snapshot = self._full_snapshot(instance)
        user = self.request.user
        super().perform_destroy(instance)
        try:
            AuditLog.objects.create(
                action="deleted",
                entity=self.audit_entity,
                entity_id=entity_id,
                entity_name=entity_name,
                user=user if user and user.is_authenticated else None,
                details=f"Deleted {self.audit_entity}: {entity_name}",
                snapshot=full_snapshot,
            )
        except Exception:
            logger.exception("Failed to write audit log entry for delete")


class ProtectedDeleteMixin:
    """Turn a PROTECT refusal into a 409 the UI can explain, not a 500."""

    def destroy(self, request, *args, **kwargs):
        try:
            return super().destroy(request, *args, **kwargs)
        except ProtectedError as e:
            from billing.models import CreditNote, DeliveryChallan

            # Challans and credit notes name a party and a firm too: said by name.
            objects = list(e.protected_objects)
            documents = [o for o in objects if isinstance(o, (DeliveryChallan, CreditNote))]
            if documents:
                challans = sum(isinstance(o, DeliveryChallan) for o in documents)
                notes = len(documents) - challans
                named = " and ".join(part for part in (
                    f"{challans} delivery challan(s)" if challans else "",
                    f"{notes} credit note(s)" if notes else "") if part)
                bills = len({getattr(o, "invoice_id", o.pk) for o in objects if o not in documents})
                also = f"{bills} invoice(s) and " if bills else ""
                return Response({"error": f"Cannot delete: {also}{named} still reference this record.",
                                 "protected": len(objects)}, status=status.HTTP_409_CONFLICT)
            # Invoices, and since H6 invoice lines: count the invoices either way.
            n = len({getattr(o, "invoice_id", o.pk) for o in e.protected_objects})
            if all(hasattr(o, "invoice_id") for o in e.protected_objects):
                # Only lines: their invoices belong to someone else now.
                message = (f"Cannot delete: lines on {n} invoice(s) of other parties still name this record. "
                           "An administrator re-points them with manage.py fix_line_customers.")
            else:
                message = f"Cannot delete: {n} invoice(s) still reference this record. Reassign or delete them first."
            return Response({"error": message, "protected": n}, status=status.HTTP_409_CONFLICT)
