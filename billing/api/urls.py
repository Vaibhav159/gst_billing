from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .auth import ThrottledTokenBlacklistView, ThrottledTokenObtainPairView, ThrottledTokenRefreshView
from .documents import BillDraftViewSet, CreditNoteViewSet, DeliveryChallanViewSet
from .gstin_lookup import GstinLookupView
from .inward_bills import (
    InwardBillDetailView,
    InwardBillExtractView,
    InwardBillListCreateView,
    InwardCaptureDetailView,
    InwardCaptureListCreateView,
)
from .media import SignedMediaView
from .preferences import PreferencesView
from .reconciliation import ReconciliationView
from .search import QuickSearchView
from .views import (
    AIInvoiceCreateView,
    AIInvoiceOnFileView,
    AIInvoiceProcessingView,
    AuditLogViewSet,
    BulkInvoiceImportView,
    BusinessViewSet,
    CSVImportView,
    CustomerViewSet,
    FiledPeriodViewSet,
    InvoiceViewSet,
    ITCReclaimLedgerView,
    LineItemViewSet,
    ProductViewSet,
    ProfileView,
    UserManagementView,
)

router = DefaultRouter()
router.register(r"businesses", BusinessViewSet)
router.register(r"customers", CustomerViewSet)
router.register(r"invoices", InvoiceViewSet)
router.register(r"line-items", LineItemViewSet)
router.register(r"products", ProductViewSet)
router.register(r"audit-logs", AuditLogViewSet)
router.register(r"filed-periods", FiledPeriodViewSet)
router.register(r"bill-drafts", BillDraftViewSet)
router.register(r"delivery-challans", DeliveryChallanViewSet)
router.register(r"credit-notes", CreditNoteViewSet)

urlpatterns = [
    # Explicit paths BEFORE router to avoid router's <pk> catching them
    path("invoices/bulk-import/", BulkInvoiceImportView.as_view(), name="bulk-invoice-import"),
    path("csv/import/", CSVImportView.as_view(), name="csv-import"),
    # Inward Bills module (explicit paths BEFORE router)
    path("inward-bills/", InwardBillListCreateView.as_view(), name="inward-bill-list"),
    path("inward-bills/extract/", InwardBillExtractView.as_view(), name="inward-bill-extract"),
    path("inward-captures/", InwardCaptureListCreateView.as_view(), name="inward-capture-list"),
    path("inward-captures/<int:pk>/", InwardCaptureDetailView.as_view(), name="inward-capture-detail"),
    path("search/quick/", QuickSearchView.as_view(), name="quick-search"),
    path("reconciliation/", ReconciliationView.as_view(), name="reconciliation"),
    path("inward-bills/<int:pk>/", InwardBillDetailView.as_view(), name="inward-bill-detail"),
    path("", include(router.urls)),
    path(
        "ai/invoice/process/",
        AIInvoiceProcessingView.as_view(),
        name="ai-invoice-process",
    ),
    path("ai/invoice/create/", AIInvoiceCreateView.as_view(), name="ai-invoice-create"),
    # Whether a read bill is on file, with no read and nothing written (walkthrough W-17).
    path("ai/invoice/on-file/", AIInvoiceOnFileView.as_view(), name="ai-invoice-on-file"),
    path(
        "invoices/<int:invoice_id>/line-items/",
        LineItemViewSet.as_view({"get": "list", "post": "create"}),
        name="invoice-line-items",
    ),
    # ITC Reclaim Ledger (ECRRS opening balance, per business)
    path(
        "itc-ledger/<int:business_id>/",
        ITCReclaimLedgerView.as_view(),
        name="itc-reclaim-ledger",
    ),
    # Profile & User Management
    # GSTIN validation + taxpayer autofill (see billing/gstin.py)
    path("gstin/<str:gstin>/", GstinLookupView.as_view(), name="gstin-lookup"),
    path("profile/", ProfileView.as_view(), name="profile"),
    path("users/", UserManagementView.as_view(), name="user-management"),
    path("preferences/", PreferencesView.as_view(), name="preferences"),
    path("media/<path:subpath>", SignedMediaView.as_view(), name="signed-media"),
    # JWT Authentication endpoints
    path("token/", ThrottledTokenObtainPairView.as_view(), name="token_obtain_pair"),
    path("token/refresh/", ThrottledTokenRefreshView.as_view(), name="token_refresh"),
    # Sign out, on the server too (R4, S2): the refresh token sent is blacklisted, so a copy of it renews nothing.
    path("token/blacklist/", ThrottledTokenBlacklistView.as_view(), name="token_blacklist"),
]
