import { useState, useCallback } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import BulkDataImport from "../admin/BulkDataImport";
import Alerts from "../admin/Alerts";
import Forms from "@/components/admin/Forms";
import Admin4Dashboard from "../admin/Admin4Dashboard";
import { Marker } from "@/components/Marker";
import { useUIRole } from "@/contexts/UIRoleContext";
import { cn } from "@/lib/utils";
import { useAdminUrlState } from "@/hooks/useAdminUrlState";

import { FORMS_MASTER_VISIBLE } from "@/lib/formsMasterVisibility";
import { useSyncInstanceInfo } from "@/hooks/useSyncInstanceInfo";
export default function PMSAdmin() {
  const { uiRole, isSailAdmin, isClientAdmin, isExternal, isVessel } = useUIRole();
  const { isShip } = useSyncInstanceInfo();
  // Forms Master (form library, mig 198): every Office user on the office installation (Jeevan, 2-Dec-2026;
  // Access Control can narrow it later). They get the Master Data tab with the Forms Master only.
  const officeFormsMaster = !isShip && !isVessel && !isExternal;
  const showBulkDataImp = isSailAdmin || isClientAdmin || isExternal;
  const showFormsTab = false;
  // Non-admin users get only the Forms Master catalogue, not the existing masters.
  const showMasterData = FORMS_MASTER_VISIBLE ? !isExternal : (isSailAdmin || officeFormsMaster);
  const [requestedTab, setActiveTab] = useAdminUrlState<string>(
    "tab", "", ["", "bulk-data-imp", "alerts", "forms", "admin-4"], true,
  );
  const defaultTab = showBulkDataImp ? "bulk-data-imp" : "alerts";
  const activeTab = isExternal ? "bulk-data-imp"
    : requestedTab === "admin-4" && !showMasterData ? defaultTab
    : requestedTab === "bulk-data-imp" && !showBulkDataImp ? defaultTab
    : requestedTab || defaultTab;
  const [isSubViewActive, setIsSubViewActive] = useState(false);

  const handleSubViewChange = useCallback((isSubView: boolean) => {
    setIsSubViewActive(isSubView);
  }, []);

  // Resolve permissions before rendering; never replace restored state during role hydration.
  if (!uiRole) return <div role="status">Loading Admin…</div>;

  const getPageTitle = () => {
    switch (activeTab) {
      case "bulk-data-imp":
        return "Bulk Data Import";
      case "alerts":
        return "Alert Configuration";
      case "forms":
        return "Forms";
      case "admin-4":
        return "Master Data";
      default:
        return "Admin";
    }
  };

  const hideHeader = activeTab === "admin-4" && isSubViewActive;

  return (
    <div className="h-full min-h-0 flex flex-col">
      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full flex-1 min-h-0 flex flex-col">
        {!hideHeader && (
          <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] items-center gap-3 flex-shrink-0">
            <h1 className="text-2xl font-bold text-black dark:text-white shrink-0" data-testid="I4.QL.3.1">
              <Marker id="I4.QL.3.1" />{getPageTitle()}
            </h1>
            
            <TabsList className="bg-gray-100 justify-self-center">
              {showBulkDataImp && (
                <TabsTrigger 
                  value="bulk-data-imp" 
                  className={cn(
                    "px-4",
                    activeTab === "bulk-data-imp" && "bg-[#52baf3] text-white data-[state=active]:bg-[#52baf3] data-[state=active]:text-white"
                  )}
                  data-testid="I4.QL.3.2"
                >
                  <Marker id="I4.QL.3.2" />
                  Bulk Data Imp
                </TabsTrigger>
              )}
              {!isExternal && (
                <TabsTrigger 
                  value="alerts" 
                  className={cn(
                    "px-4",
                    activeTab === "alerts" && "bg-[#52baf3] text-white data-[state=active]:bg-[#52baf3] data-[state=active]:text-white"
                  )}
                  data-testid="I4.QL.3.3"
                >
                  <Marker id="I4.QL.3.3" />
                  Alerts
                </TabsTrigger>
              )}
              {showFormsTab && !isExternal && (
                <TabsTrigger 
                  value="forms" 
                  className={cn(
                    "px-4",
                    activeTab === "forms" && "bg-[#52baf3] text-white data-[state=active]:bg-[#52baf3] data-[state=active]:text-white"
                  )}
                  data-testid="I4.QL.3.4"
                >
                  <Marker id="I4.QL.3.4" />
                  Forms
                </TabsTrigger>
              )}
              {showMasterData && (
                <TabsTrigger 
                  value="admin-4" 
                  className={cn(
                    "px-4",
                    activeTab === "admin-4" && "bg-[#52baf3] text-white data-[state=active]:bg-[#52baf3] data-[state=active]:text-white"
                  )}
                  data-testid="I4.QL.3.5"
                >
                  <Marker id="I4.QL.3.5" />
                  Master Data
                </TabsTrigger>
              )}
            </TabsList>

            <div className="hidden md:block" aria-hidden="true" />
          </div>
        )}

        <TabsContent value="bulk-data-imp" className="mt-6 flex-1 min-h-0 flex flex-col data-[state=inactive]:hidden">
          <BulkDataImport />
        </TabsContent>

        {!isExternal && (
          <TabsContent value="alerts" className="mt-6 flex-1 min-h-0 data-[state=inactive]:hidden">
            <Alerts />
          </TabsContent>
        )}

        {!isExternal && (
          <TabsContent value="forms" className="mt-6 flex-1 min-h-0 data-[state=inactive]:hidden">
            <Forms />
          </TabsContent>
        )}

        {showMasterData && (
          <TabsContent value="admin-4" className={`${hideHeader ? "mt-0" : "mt-6"} flex-1 min-h-0 flex flex-col data-[state=inactive]:hidden`}>
            <Admin4Dashboard onSubViewChange={handleSubViewChange} formsMasterOnly={!isSailAdmin} />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
