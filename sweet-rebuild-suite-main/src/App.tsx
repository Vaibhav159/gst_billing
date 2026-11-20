import { lazy, Suspense } from "react";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createBrowserRouter, createRoutesFromElements, RouterProvider, Route, Navigate, Outlet } from "react-router-dom";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { AuthProvider } from "@/contexts/AuthContext";
import ProtectedRoute from "@/components/ProtectedRoute";
import AppLayout from "@/components/AppLayout";
import ErrorBoundary, { RouteErrorCard } from "@/components/ErrorBoundary";
import KeyboardShortcuts from "@/components/KeyboardShortcuts";
import CommandPalette from "@/components/CommandPalette";
import { Loader2 } from "lucide-react";

// Route-level code-splitting. Before this change every page (30+) was in
// a single 5.6 MB main bundle, so the user paid the full download cost
// on the first request. With React.lazy each page becomes its own chunk
// that loads only when the route is visited — Dashboard streams in
// fast, and heavy pages (BatchPrint pulling pdf-lib, QRScanner pulling
// qrcode, BulkPDF pulling jszip) only download their vendor deps when
// the user navigates there. Login is NOT lazy — it's the most common
// first page after a token expires and we don't want a loader flash on
// the auth screen.
import LoginPage from "@/pages/Login";

const Dashboard = lazy(() => import("@/pages/Dashboard"));
const ChallanDetail = lazy(() => import("@/pages/ChallanDetail"));
const CreditNoteForm = lazy(() => import("@/pages/CreditNoteForm"));
const CreditNoteDetail = lazy(() => import("@/pages/CreditNoteDetail"));
const DocumentPrint = lazy(() => import("@/pages/DocumentPrint"));
const PracticePrint = lazy(() => import("@/pages/PracticePrint"));
const CustomerList = lazy(() => import("@/pages/CustomerList"));
const CustomerDetail = lazy(() => import("@/pages/CustomerDetail"));
const CustomerStatement = lazy(() => import("@/pages/CustomerStatement"));
const CustomerForm = lazy(() => import("@/pages/CustomerForm"));
const ImportPage = lazy(() => import("@/pages/ImportPage"));
const BusinessList = lazy(() => import("@/pages/BusinessList"));
const BusinessDetail = lazy(() => import("@/pages/BusinessDetail"));
const BusinessForm = lazy(() => import("@/pages/BusinessForm"));
const InvoiceList = lazy(() => import("@/pages/InvoiceList"));
const InvoiceDetail = lazy(() => import("@/pages/InvoiceDetail"));
const InvoicePrintTally = lazy(() => import("@/pages/InvoicePrintTally"));
const InvoiceForm = lazy(() => import("@/pages/InvoiceForm"));
const AIInvoiceImport = lazy(() => import("@/pages/AIInvoiceImport"));
const InwardBills = lazy(() => import("@/pages/InwardBills"));
const InwardBillAdd = lazy(() => import("@/pages/InwardBillAdd"));
const CaptureBill = lazy(() => import("@/pages/CaptureBill"));
const InwardBillDetail = lazy(() => import("@/pages/InwardBillDetail"));
const UserManagement = lazy(() => import("@/pages/UserManagement"));
const ImportPreview = lazy(() => import("@/pages/ImportPreview"));
const ImportReview = lazy(() => import("@/pages/ImportReview"));
const BulkPDF = lazy(() => import("@/pages/BulkPDF"));
const QRScanner = lazy(() => import("@/pages/QRScanner"));
const BatchPrint = lazy(() => import("@/pages/BatchPrint"));
const ProductList = lazy(() => import("@/pages/ProductList"));
const ProductDetail = lazy(() => import("@/pages/ProductDetail"));
const ProductForm = lazy(() => import("@/pages/ProductForm"));
const Reports = lazy(() => import("@/pages/Reports"));
const GSTSummary = lazy(() => import("@/pages/GSTSummary"));
const Backup = lazy(() => import("@/pages/Backup"));
const Settings = lazy(() => import("@/pages/Settings"));
const AuditLog = lazy(() => import("@/pages/AuditLog"));
const Profile = lazy(() => import("@/pages/Profile"));
const NotFound = lazy(() => import("./pages/NotFound"));


/** Single fallback for all lazy routes. Centred spinner keeps the layout
 *  height stable so the sidebar/topnav don't reflow during the chunk
 *  fetch. ~100ms on a warm cache, ~300-500ms on first navigation. */
function RouteFallback() {
  return (
    <div className="flex items-center justify-center min-h-[60vh]">
      <Loader2 className="w-6 h-6 animate-spin text-primary" />
    </div>
  );
}

/** What every route shares: the shortcuts, the command palette and the
 *  lazy-route spinner. Page errors land in the same card as before. */
function RootShell() {
  return (
    <>
      <KeyboardShortcuts />
      <CommandPalette />
      <ErrorBoundary>
        <Suspense fallback={<RouteFallback />}>
          <Outlet />
        </Suspense>
      </ErrorBoundary>
    </>
  );
}

/* A data router, not <BrowserRouter>: only a data router can hold a
   navigation while a form has unsaved changes (useBlocker), the browser's
   Back included (B-03). Created once, outside React. */
const router = createBrowserRouter(createRoutesFromElements(
  <Route element={<RootShell />} errorElement={<RouteErrorCard />}>
    <Route path="/login" element={<LoginPage />} />

    {/* Invoice print — Tally format is default */}
    <Route path="/billing/invoice/:id/print" element={
      <ProtectedRoute><InvoicePrintTally /></ProtectedRoute>
    } />
    {/* The classic layout is gone (Tally's is the one bill layout); its old links open the print page. */}
    <Route path="/billing/invoice/:id/print-classic" element={<Navigate to="../print" relative="path" replace />} />
    {/* A delivery challan's and a credit note's print (F3's kinds). */}
    <Route path="/billing/challan/:id/print" element={
      <ProtectedRoute><DocumentPrint kind="challan" /></ProtectedRoute>
    } />
    <Route path="/billing/credit-note/:id/print" element={
      <ProtectedRoute><DocumentPrint kind="credit_note" /></ProtectedRoute>
    } />
    {/* A practice bill's print, from this device's store. */}
    <Route path="/billing/practice/:number/print" element={
      <ProtectedRoute><PracticePrint /></ProtectedRoute>
    } />
    <Route path="/billing/batch-print" element={
      <ProtectedRoute><BatchPrint /></ProtectedRoute>
    } />

    {/* Main app layout */}
    <Route element={<ProtectedRoute><AppLayout /></ProtectedRoute>}>
      <Route path="/" element={<Dashboard />} />

      {/* Customers */}
      <Route path="/billing/customer/list" element={<CustomerList />} />
      <Route path="/billing/customer/new" element={<CustomerForm />} />
      <Route path="/billing/customer/edit/:id" element={<CustomerForm />} />
      <Route path="/billing/customer/import" element={<ImportPage type="customer" />} />
      <Route path="/billing/customer/:id" element={<CustomerDetail />} />
      <Route path="/billing/customer/:id/statement" element={<CustomerStatement />} />

      {/* Businesses */}
      <Route path="/billing/business/list" element={<BusinessList />} />
      <Route path="/billing/business/new" element={<BusinessForm />} />
      <Route path="/billing/business/edit/:id" element={<BusinessForm />} />
      <Route path="/billing/business/:id" element={<BusinessDetail />} />

      {/* Invoices */}
      <Route path="/billing/invoice/list" element={<InvoiceList />} />
      <Route path="/billing/invoice/add" element={<InvoiceForm mode="create" />} />
      <Route path="/billing/invoice/edit/:id" element={<InvoiceForm mode="edit" />} />
      <Route path="/billing/invoice/import" element={<ImportPage type="invoice" />} />
      <Route path="/billing/invoice/ai-import" element={<AIInvoiceImport />} />
      {/* Delivery challans and credit notes (the features lane). */}
      <Route path="/billing/challan/new" element={<InvoiceForm mode="create" kind="challan" />} />
      <Route path="/billing/challan/edit/:id" element={<InvoiceForm mode="edit" kind="challan" />} />
      <Route path="/billing/challan/:id" element={<ChallanDetail />} />
      {/* Practice bills: on this device only (utils/practiceStore). */}
      <Route path="/billing/practice" element={<InvoiceForm mode="create" kind="practice" />} />
      <Route path="/billing/invoice/:id/credit-note" element={<CreditNoteForm />} />
      <Route path="/billing/credit-note/:id" element={<CreditNoteDetail />} />

      {/* Inward Bills (purchase register + capture) */}
      <Route path="/billing/inward-bills" element={<InwardBills />} />
      <Route path="/billing/inward-bills/add" element={<InwardBillAdd />} />
      <Route path="/billing/inward-bills/capture" element={<CaptureBill />} />
      <Route path="/billing/inward-bills/:id" element={<InwardBillDetail />} />

      <Route path="/billing/import/review" element={<ImportReview />} />
      <Route path="/billing/import/preview" element={<ImportPreview />} />
      {/* Multi-segment pretty URL:
            /billing/invoice/{bizSlug}/{fy}/{number}
          e.g. /billing/invoice/pyarchand-ratanlal/2025-26/040
          Falls through to the single-segment route below for
          legacy id-based or number-only links. */}
      <Route path="/billing/invoice/:bizSlug/:fy/:slug" element={<InvoiceDetail />} />
      <Route path="/billing/invoice/:id" element={<InvoiceDetail />} />
      <Route path="/billing/bulk-pdf" element={<BulkPDF />} />
      <Route path="/billing/qr-scanner" element={<QRScanner />} />

      {/* Products */}
      <Route path="/billing/product/list" element={<ProductList />} />
      <Route path="/billing/product/new" element={<ProductForm />} />
      <Route path="/billing/product/edit/:id" element={<ProductForm />} />
      <Route path="/billing/product/import" element={<ImportPage type="product" />} />
      <Route path="/billing/product/:id" element={<ProductDetail />} />

      {/* Reports, GST, Backup */}
      <Route path="/billing/reports" element={<Reports />} />
      <Route path="/billing/gst-summary" element={<GSTSummary />} />
      <Route path="/billing/backup" element={<Backup />} />
      <Route path="/billing/settings" element={<Settings />} />
      <Route path="/billing/audit-log" element={<AuditLog />} />
      <Route path="/billing/users" element={<UserManagement />} />
      {/* Old gstr-export route — merged into /gst-summary as a tab */}
      <Route path="/billing/gstr-export" element={<Navigate to="/billing/gst-summary?tab=gstr1" replace />} />
      <Route path="/billing/profile" element={<Profile />} />
    </Route>

    <Route path="/billing" element={<Navigate to="/" replace />} />
    <Route path="*" element={<NotFound />} />
  </Route>
));

const App = () => (
  <ErrorBoundary>
      <ThemeProvider>
        <AuthProvider>
          <TooltipProvider>
            <Toaster />
            <Sonner />
            {/* react-router 7 wraps every navigation in React.startTransition by
                default; v6 didn't. Under it the old page stayed mounted while the
                next page's code loaded: no RouteFallback spinner, a blank screen
                after login, and InvoiceDetail's URL rewrite could land on top of
                /print. Off, navigation behaves as it did on v6. */}
            <RouterProvider router={router} useTransitions={false} />
          </TooltipProvider>
        </AuthProvider>
      </ThemeProvider>
  </ErrorBoundary>
);

export default App;
