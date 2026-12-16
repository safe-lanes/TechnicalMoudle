import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/toaster";
import { Switch, Route, useLocation } from "wouter";
import { AuthProvider } from "@/contexts/AuthContext";
import { UIRoleProvider } from "@/contexts/UIRoleContext";
import { ViewModeGate } from "@/components/ViewModeGate";
import { ChangeRequestProvider } from "@/contexts/ChangeRequestContext";
import { ChangeModeProvider } from "@/contexts/ChangeModeContext";
import { VesselProvider } from "@/contexts/VesselContext";
import { OfflineProvider } from "@/contexts/OfflineContext";
import { MarkerProvider } from "@/contexts/MarkerContext";
import { PermissionsProvider, ProtectedRoute } from "@/contexts/PermissionsContext";
import { TechnicalModule } from "./pages/TechnicalModule";
import Alerts from "./pages/admin/Alerts";
import TestE2E from "./pages/TestE2E";
import DefectFormWizard from "./pages/defects/DefectFormWizard";
import WorkOrderFormPage from "./pages/pms/WorkOrderFormPage";
import JobsFormPage from "./pages/pms/JobsFormPage";
import AnomaliesPage from "./pages/pms/AnomaliesPage";
import BulkUpdateSpares from "./pages/spares/BulkUpdateSpares";
import BulkUpdateStores from "./pages/stores/BulkUpdateStores";

import NotFound from "./pages/not-found";
import { ChatButton } from "./components/chat/ChatButton";

function ScaledStandalonePage({
  children,
  fixedHeight = false,
}: {
  children: React.ReactNode;
  fixedHeight?: boolean;
}) {
  return (
    <div
      className={
        fixedHeight
          ? "h-screen w-full flex flex-col overflow-hidden bg-gray-50"
          : "min-h-screen w-full flex flex-col bg-gray-50"
      }
    >
      <div className="flex-1 min-h-0 flex flex-col" style={{ zoom: 0.8 }}>
        {children}
      </div>
    </div>
  );
}

function App() {
  return (
    <MarkerProvider>
      {/* QueryClientProvider must wrap AuthProvider/UIRoleProvider — both resolve
          the view mode via a shared TanStack query (Task #324). */}
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <UIRoleProvider>
            <ViewModeGate>
            <PermissionsProvider>
            <VesselProvider>
              <OfflineProvider>
                <ChangeRequestProvider>
                  <ChangeModeProvider>
                    <TooltipProvider>
            <div className="min-h-screen bg-gray-50">
              <Switch>
                <Route path="/" component={TechnicalModule} />
                <Route path="/pms" component={TechnicalModule} />
                <Route path="/pms/maintenance-records/:componentId" component={TechnicalModule} />
                
                {/* Anomalies page - standalone, no TechnicalModule layout */}
                <Route path="/pms/anomalies">
                  {() => <ProtectedRoute><ScaledStandalonePage fixedHeight><AnomaliesPage /></ScaledStandalonePage></ProtectedRoute>}
                </Route>
                
                {/* Work Order form routes - standalone, no TechnicalModule layout */}
                <Route path="/pms/work-order/new/:componentId">
                  {() => <ProtectedRoute><ScaledStandalonePage><WorkOrderFormPage mode="new" /></ScaledStandalonePage></ProtectedRoute>}
                </Route>
                <Route path="/pms/work-order/unplanned/new">
                  {() => <ProtectedRoute><ScaledStandalonePage><WorkOrderFormPage mode="unplanned-create" /></ScaledStandalonePage></ProtectedRoute>}
                </Route>
                {/* key={id}: approval-queue advance navigates id→id on the SAME route —
                    without a key React reuses the mounted form and local state (remarks,
                    justification, execution fields) would leak across work orders. */}
                <Route path="/pms/work-order/:id">
                  {(params) => <ProtectedRoute><ScaledStandalonePage><WorkOrderFormPage key={params.id} mode="execution" /></ScaledStandalonePage></ProtectedRoute>}
                </Route>
                
                {/* Jobs Form route - standalone, no TechnicalModule layout */}
                <Route path="/pms/job/:id">
                  {() => <ProtectedRoute><ScaledStandalonePage><JobsFormPage /></ScaledStandalonePage></ProtectedRoute>}
                </Route>
                
                <Route path="/pms/modify-pms/jobs" component={TechnicalModule} />
                <Route path="/pms/:subpage" component={TechnicalModule} />
                <Route path="/spares" component={TechnicalModule} />
                <Route path="/spares/bulk-update">
                  {() => <ProtectedRoute><ScaledStandalonePage fixedHeight><BulkUpdateSpares /></ScaledStandalonePage></ProtectedRoute>}
                </Route>
                <Route path="/stores" component={TechnicalModule} />
                <Route path="/stores/bulk-update">
                  {() => <ProtectedRoute><ScaledStandalonePage fixedHeight><BulkUpdateStores /></ScaledStandalonePage></ProtectedRoute>}
                </Route>
                <Route path="/reports" component={TechnicalModule} />
                
                {/* Defect form routes - standalone, no TechnicalModule layout */}
                <Route path="/defects/new">
                  {() => <ProtectedRoute><ScaledStandalonePage><DefectFormWizard mode="new" /></ScaledStandalonePage></ProtectedRoute>}
                </Route>
                <Route path="/defects/edit/:id">
                  {() => <ProtectedRoute><ScaledStandalonePage><DefectFormWizard mode="edit" /></ScaledStandalonePage></ProtectedRoute>}
                </Route>
                <Route path="/defects/view/:id">
                  {() => <ProtectedRoute><ScaledStandalonePage><DefectFormWizard mode="view" /></ScaledStandalonePage></ProtectedRoute>}
                </Route>
                <Route path="/defects/close/:id">
                  {() => <ProtectedRoute><ScaledStandalonePage><DefectFormWizard mode="edit" initialStep={3} /></ScaledStandalonePage></ProtectedRoute>}
                </Route>
                
                {/* Other defects routes - with TechnicalModule layout */}
                <Route path="/defects" component={TechnicalModule} />
                <Route path="/defects/:subpage" component={TechnicalModule} />
                
                <Route path="/admin" component={TechnicalModule} />
                <Route path="/admin/fleet-component-editor/:id?" component={TechnicalModule} />
                <Route path="/admin/:subpage" component={TechnicalModule} />
                
                <Route path="/cert-surveys" component={TechnicalModule} />
                <Route path="/cert-surveys/:subpage" component={TechnicalModule} />

                {/* Purchasing — Shipskart SSO embed (handled inside TechnicalModule) */}
                <Route path="/purchasing" component={TechnicalModule} />
                {/* My Files: the shared file module (handled inside TechnicalModule) */}
                <Route path="/my-files" component={TechnicalModule} />

                {/* ====== NOON REPORT MODULE ROUTES — START (remove to disable) ====== */}
                <Route path="/noon-report" component={TechnicalModule} />
                <Route path="/noon-report/entry/:id" component={TechnicalModule} />
                <Route path="/noon-report/:subpage" component={TechnicalModule} />
                {/* ====== NOON REPORT MODULE ROUTES — END ====== */}
                
                <Route path="/test-e2e" component={TestE2E} />
                <Route component={NotFound} />
              </Switch>
            </div>
              <ChatButton />
              <Toaster />
                    </TooltipProvider>
                  </ChangeModeProvider>
                </ChangeRequestProvider>
              </OfflineProvider>
            </VesselProvider>
          </PermissionsProvider>
            </ViewModeGate>
          </UIRoleProvider>
        </AuthProvider>
      </QueryClientProvider>
    </MarkerProvider>
  );
}

export default App;