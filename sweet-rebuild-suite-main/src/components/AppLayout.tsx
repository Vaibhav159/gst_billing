import { useState, useEffect } from "react";
import { useLocation } from "react-router-dom";
import TopNavbar from "./TopNavbar";
import AnimatedOutlet from "./AnimatedOutlet";
import { currentFY } from "@/utils/mockData";
import OfflineBanner from "./OfflineBanner";
import { useIsMobile } from "@/hooks/use-mobile";
import MobileHeader from "./mobile/MobileHeader";
import MobileBottomNav from "./mobile/MobileBottomNav";
import EasyHeader from "./mobile/easy/EasyHeader";
import EasyBottomNav from "./mobile/easy/EasyBottomNav";
import { MobileModeProvider, useMobileMode } from "@/contexts/MobileModeContext";
import SkipToContent from "./SkipToContent";
import ErrorBoundary from "./ErrorBoundary";
import { useComplianceScanner } from "@/hooks/useComplianceScanner";

export const FYContext = { selectedFY: currentFY };

function AppLayoutInner() {
  const location = useLocation();
  const [selectedFY, setSelectedFY] = useState(() => {
    return localStorage.getItem('gst_selected_fy') || currentFY;
  });

  useEffect(() => {
    localStorage.setItem('gst_selected_fy', selectedFY);
  }, [selectedFY]);

  const isMobile = useIsMobile();
  const { mobileMode } = useMobileMode();
  FYContext.selectedFY = selectedFY;

  // Scan for actionable GST compliance signals once per day and surface them
  // through the existing notification bell. Skips silently when offline /
  // logged out / already ran today.
  useComplianceScanner();

  const isEasy = isMobile && mobileMode === "easy";

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <SkipToContent />
      <OfflineBanner />
      {isMobile ? (
        isEasy ? (
          <EasyHeader selectedFY={selectedFY} onFYChange={setSelectedFY} />
        ) : (
          <MobileHeader selectedFY={selectedFY} onFYChange={setSelectedFY} />
        )
      ) : (
        <TopNavbar selectedFY={selectedFY} onFYChange={setSelectedFY} />
      )}
      {/* No overflow here: the window scrolls, so the header above and the
          side columns and save bars inside can stick (`sticky`). */}
      <main id="main-content" className={`flex-1 ${isMobile ? "pb-20" : ""}`}>
        {/* Keyed by path so a crash on one page doesn't brick every page after
            it — without the key the boundary held its error state across
            navigation and only "Reload App" recovered. */}
        <ErrorBoundary key={location.pathname}>
          <div className="max-w-[1440px] mx-auto">
            <AnimatedOutlet context={{ selectedFY, setSelectedFY }} />
          </div>
        </ErrorBoundary>
      </main>
      {isMobile && (isEasy ? <EasyBottomNav /> : <MobileBottomNav />)}
    </div>
  );
}

export default function AppLayout() {
  return (
    <MobileModeProvider>
      <AppLayoutInner />
    </MobileModeProvider>
  );
}
