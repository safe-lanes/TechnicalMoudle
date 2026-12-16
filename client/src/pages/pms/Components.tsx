import React, { useState, useEffect, useCallback, useRef } from "react";
import { isVisibleMaintenanceHistory } from "@shared/workOrders/maintenanceHistoryVisibility";
import { Search, ChevronRight, ChevronDown, ChevronUp, ChevronLeft, Edit2, FileText, ArrowLeft, Plus, Check, Package, X, AlertCircle, CheckCircle, HelpCircle, File, FileImage, FileCheck, Upload, Download, Lock, Wrench, User, ClipboardList, MessageSquare, MapPin, Pencil, Expand, Minimize2, GripVertical, Trash2, Eye, Loader2, Paperclip, FileSpreadsheet, Image as ImageIcon } from "lucide-react";
import * as XLSX from "xlsx";
import { Marker } from "@/components/Marker";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { useVessel } from "@/contexts/VesselContext";
import { useAuth } from "@/contexts/AuthContext";
import { useResolvedUserName } from "@/hooks/useResolvedUserName";
import { useUIRole } from "@/contexts/UIRoleContext";
import { usePermissions } from "@/contexts/PermissionsContext";
import { AdminOnly } from "@/components/RoleGuard";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import ComponentRegisterForm from "@/components/ComponentRegisterForm";
import ComponentRegisterFormCR from "@/components/ComponentRegisterFormCR";
import AddEditComponentForm from "@/components/AddEditComponentForm";
import ComponentRegisterAddEdit from "@/components/ComponentRegisterAddEdit";
import WOAgGridTable from "@/components/WOAgGridTable";
import ComponentDefectsSection, {
  ComponentDefectsHeaderBadges,
  COMPONENT_DETAIL_GRID_SETTINGS,
  useComponentDefects,
} from "./ComponentDefectsSection";
import type { ColDef } from "ag-grid-community";
import { ReviewChangesDrawer } from "@/components/ReviewChangesDrawer";
import { ReplaceRotationalItemDialog } from "@/components/ReplaceRotationalItemDialog";
import StampSelect from "@/components/StampSelect";
import { useChangeRequest } from "@/contexts/ChangeRequestContext";
import { useChangeMode } from "@/contexts/ChangeModeContext";
import { useLocation } from "wouter";
import {
  EMPTY_DEPARTMENT_SELECTION,
  getDepartmentItemSelectionValue,
  getDepartmentListMessage,
  getDepartmentSelectionValue,
  getDepartmentValueFromSelection,
  includeCurrentDepartmentOption,
  useDepartmentOptions,
  useMasterListOptions,
} from "@/hooks/useDepartments";
import { filterComponentTree, getEffectiveComponentDepartment } from "@/lib/componentTreeFilters";
import { useToast } from "@/hooks/use-toast";
import { useSyncInstanceInfo } from "@/hooks/useSyncInstanceInfo";
import { beginUploadScanFeedback, hasCleanFileScan } from "@/lib/uploadScanFeedback";
import { useModifyMode } from "@/hooks/useModifyMode";
import { FEATURES } from '@/config/features';
import { useQuery, useMutation } from '@tanstack/react-query';
import { queryClient, apiRequest } from '@/lib/queryClient';
import { ModifyFieldWrapper } from "@/components/modify/ModifyFieldWrapper";
import { ModifyStickyFooter } from "@/components/modify/ModifyStickyFooter";
import { useVessels } from "@/hooks/useVessels";
import { parseDate } from "@/lib/dateUtils";
import { formatComponentDate, formatComponentChangeValue } from "@/lib/componentDatePresentation";
import { ComponentDateInput } from "@/components/pms/ComponentDateInput";
import ClassRegulatorySection from "@/components/pms/ClassRegulatorySection";
import { isClassComponent } from "@shared/classRegulatory";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { WorkOrderViewerSheet } from "@/components/WorkOrderViewerSheet";
import { componentErrorDescription, componentResponseError, downloadComponentDocument } from "@/lib/componentErrorFeedback";
import { ComponentLoadErrors } from "@/components/ComponentLoadErrors";

interface ComponentNode {
  id: string;
  code: string;
  name: string;
  actualId?: string; // The actual database UUID for API calls
  vesselCode?: string;
  vesselId?: string;
  children?: ComponentNode[];
  isExpanded?: boolean;
  critical?: boolean;
  [key: string]: any; // Allow additional properties from component data
}

const COMPONENT_VIEW_STATE_VERSION = 1;
const COMPONENT_VIEW_STATE_KEY_PREFIX = "pms-components-view-state:";
const DEFAULT_COMPONENT_SECTIONS = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"];

interface ComponentViewState {
  version: number;
  selectedComponentCode: string | null;
  selectedComponentId: string | null;
  expandedNodeIds: string[];
  expandedSectionIds: string[];
  searchTerm: string;
  criticalFilter: string;
  departmentFilter?: string;
  treeScrollTop?: number;
}

const getComponentViewStateKey = (vesselId: string) =>
  `${COMPONENT_VIEW_STATE_KEY_PREFIX}${vesselId}`;

const findComponentNode = (
  nodes: ComponentNode[],
  predicate: (node: ComponentNode) => boolean,
): ComponentNode | null => {
  for (const node of nodes) {
    if (predicate(node)) return node;
    if (node.children) {
      const found = findComponentNode(node.children, predicate);
      if (found) return found;
    }
  }
  return null;
};

const collectComponentNodeIds = (nodes: ComponentNode[], ids = new Set<string>()) => {
  nodes.forEach(node => {
    ids.add(node.id);
    if (node.children) collectComponentNodeIds(node.children, ids);
  });
  return ids;
};


const ComponentInformationSection: React.FC<{ isExpanded: boolean; selectedComponent: ComponentNode | null; isModifyMode?: boolean; onDataChange?: (data: any) => void; previewChanges?: any[]; isPreviewMode?: boolean }> = ({ isExpanded, selectedComponent, isModifyMode = false, onDataChange, previewChanges = [], isPreviewMode = false }) => {
  const { isChangeRequestMode } = useChangeRequest();
  const { isChangeMode: contextChangeMode, collectDiff } = useChangeMode();
  const { isSailAdmin, isExternal } = useUIRole();
  const { vessels } = useVessel();
  const {
    options: departmentOptions,
    isLoading: departmentsLoading,
    error: departmentsError,
  } = useDepartmentOptions(isModifyMode);
  // isModifyMode prop controls inline editing behavior
  // contextChangeMode (from useChangeMode) is the secure way to enable non-admin visibility
  // For visibility gates, use contextChangeMode; for edit behavior, use isModifyMode
  const isChangeMode = isModifyMode; // For editing behavior (inline inputs)
  const isChangeModeForVisibility = contextChangeMode; // For role-bypass visibility (secure)

  // Helper function to check if a field has changes in preview mode
  const hasPreviewChange = (fieldName: string) => {
    if (!isPreviewMode || !previewChanges) return false;
    return previewChanges.some(change => 
      change.field === fieldName || change.fieldName === fieldName ||
      change.field === `componentInfo.${fieldName}` || change.fieldName === `componentInfo.${fieldName}`
    );
  };

  // Helper function to get the new value from preview changes
  const getPreviewValue = (fieldName: string) => {
    if (!isPreviewMode || !previewChanges) return null;
    const change = previewChanges.find(change => 
      change.field === fieldName || change.fieldName === fieldName ||
      change.field === `componentInfo.${fieldName}` || change.fieldName === `componentInfo.${fieldName}`
    );
    return change ? (change.newValue || change.currentValue) : null;
  };

  const { items: componentCategoryItems, error: categoryError } = useMasterListOptions('componentCategory');

  const deriveComponentCategory = (codeOrId: string): string => {
    if (!codeOrId) return '';
    const firstChar = codeOrId.includes('.') ? codeOrId.split('.')[0].charAt(0) : codeOrId.charAt(0);
    const mlItem = componentCategoryItems.find(item => item.listKey === firstChar && item.isActive);
    if (mlItem) return mlItem.listValue;
    return '';
  };

  const componentCategory = selectedComponent ? deriveComponentCategory(selectedComponent.id) : '';

  // Component data - uses selected component code or defaults (empty until populated from Excel)
  const [componentData, setComponentData] = useState({
    fleetEquipmentCode: "",
    fleetEquipmentName: "",
    parentComponent: "",
    componentCode: "",
    componentName: "",
    componentCategory: "",
    maker: "",
    makerCode: "",
    model: "",
    modelCode: "",
    serialNo: "",
    drawingNo: "",
    location: "",
    critical: "",
    conditionBased: "",
    rotationalItem: "",
    currentStamp: "",
    installationDate: "",
    commissionedDate: "",
    rating: "",
    eqptSystemDept: "",
    notes: "",
    runningHours: "",
    isActive: "",
    vesselCode: "",
    isParent: "",
    // Legacy fields kept for compatibility
    classItem: "",
    modelNumber: "",
    department: "",
    noOfUnits: "",
    dimensionsSize: ""
  });
  const departmentSelectOptions = includeCurrentDepartmentOption(
    departmentOptions,
    componentData.eqptSystemDept,
  );
  const departmentSelectionValue = getDepartmentSelectionValue(
    componentData.eqptSystemDept,
    departmentOptions,
  );
  const departmentListMessage = getDepartmentListMessage(
    departmentOptions,
    departmentsLoading,
    departmentsError,
  );
  const vesselName = vessels.find(v => v.id === componentData.vesselCode || v.code === componentData.vesselCode)?.name || "";
  
  // Track original component data for modify mode
  const [originalComponentData, setOriginalComponentData] = useState<typeof componentData | null>(null);

  // Rotational item replacement dialog (visible only when Rotational Item = Yes)
  const [showReplaceDialog, setShowReplaceDialog] = useState(false);
  
  // Update component data when selected component changes
  useEffect(() => {
    if (selectedComponent) {
      // Populate from selectedComponent data (now includes all fields from spread operator)
      const comp = selectedComponent as any;
      
      // Helper to normalize boolean/string to "Yes"/"No"/""
      const toBoolString = (val: any) => {
        if (val === true || (typeof val === 'string' && val.toLowerCase() === 'yes')) return "Yes";
        if (val === false || (typeof val === 'string' && val.toLowerCase() === 'no')) return "No";
        return "";
      };
      
      const newData = {
        fleetEquipmentCode: comp.fleetEquipmentCode || "",
        fleetEquipmentName: comp.fleetEquipmentName || "",
        parentComponent: comp.parentId || "",
        componentCode: selectedComponent.code,
        componentName: comp.name || selectedComponent.name || "",
        componentCategory: comp.componentCategory || comp.category || deriveComponentCategory(selectedComponent.id),
        maker: comp.maker || "",
        makerCode: comp.makerCode || "",
        model: comp.model || "",
        modelCode: comp.modelCode || "",
        serialNo: comp.serialNo || "",
        drawingNo: comp.drawingNo || "",
        location: comp.location || "",
        critical: toBoolString(comp.critical),
        conditionBased: toBoolString(comp.conditionBased),
        rotationalItem: toBoolString(comp.rotationalItem) || "No",
        currentStamp: comp.currentStamp || "",
        installationDate: comp.installationDate || "",
        commissionedDate: comp.commissionedDate || "",
        rating: comp.rating || "",
        eqptSystemDept: comp.eqptSystemDept || comp.deptCategory || comp.department || "",
        notes: comp.notes || "",
        runningHours: comp.runningHours || comp.currentCumulativeRH || "",
        isActive: toBoolString(comp.isActive !== undefined ? comp.isActive : true),
        vesselCode: comp.vesselCode || "",
        isParent: toBoolString(comp.isParent),
        // Legacy fields
        classItem: toBoolString(comp.classItem),
        modelNumber: comp.modelNumber || "",
        department: comp.department || comp.deptCategory || "",
        noOfUnits: comp.noOfUnits || "",
        dimensionsSize: comp.dimensionsSize || ""
      };
      setComponentData(newData);
      
      // Store original data for modify mode
      if (isModifyMode || isChangeMode) {
        setOriginalComponentData(newData);
      }
      
      // Reset changed fields when switching components
      setChangedFields(new Set());
    }
  }, [selectedComponent, isModifyMode, isChangeMode]);

  // Capture original component data when change mode is activated on an already-loaded component
  useEffect(() => {
    if ((isChangeMode || isModifyMode) && componentData.componentCode && !originalComponentData) {
      // Change mode was activated while a component was already selected - capture current data as original
      setOriginalComponentData({ ...componentData });
    }
  }, [isChangeMode, isModifyMode, componentData, originalComponentData]);

  const prevCompCodeRef = useRef<string>('');
  const masterListLoadedRef = useRef<boolean>(false);

  // Auto-update componentCategory when componentCode changes, category is empty,
  // or master list items arrive for the first time (reconciliation)
  useEffect(() => {
    if (!componentData.componentCode || componentCategoryItems.length === 0) return;
    const codeChanged = prevCompCodeRef.current !== '' && prevCompCodeRef.current !== componentData.componentCode;
    const categoryEmpty = !componentData.componentCategory;
    const masterListJustLoaded = !masterListLoadedRef.current;
    if (codeChanged || categoryEmpty || masterListJustLoaded) {
      const derivedCategory = deriveComponentCategory(componentData.componentCode);
      if (derivedCategory) {
        setComponentData(prev => {
          if (prev.componentCategory && !categoryEmpty && !codeChanged && masterListJustLoaded) {
            const currentIsValid = componentCategoryItems.some(item => item.listValue === prev.componentCategory && item.isActive);
            if (currentIsValid) return prev;
          }
          return { ...prev, componentCategory: derivedCategory };
        });
      }
    }
    prevCompCodeRef.current = componentData.componentCode;
    masterListLoadedRef.current = true;
  }, [componentData.componentCode, componentCategoryItems]);
  
  // Track which fields have been changed
  const [changedFields, setChangedFields] = useState<Set<string>>(new Set());
  
  const handleFieldChange = (fieldName: string, value: string) => {
    if (!isChangeMode && !isModifyMode) return;
    
    // Get the original value from originalComponentData (the snapshot before any edits)
    // This ensures oldValue reflects the persisted value, not the currently edited value
    const originalValue = originalComponentData 
      ? originalComponentData[fieldName as keyof typeof originalComponentData] 
      : null;
    
    setComponentData(prev => ({ ...prev, [fieldName]: value }));
    
    // Component change tracking is handled through onDataChange callback
    
    // Track the change - compare new value against original persisted value
    if (value !== originalValue) {
      setChangedFields(prev => new Set(prev).add(fieldName));
      if (isModifyMode && collectDiff) {
        // Pass the original persisted value (from snapshotBeforeJson equivalent), not the current form value
        collectDiff(`componentInfo.${fieldName}`, originalValue, value);
      }
    } else {
      setChangedFields(prev => {
        const newSet = new Set(prev);
        newSet.delete(fieldName);
        return newSet;
      });
    }
    
    // Notify parent component of changes
    if (onDataChange) {
      onDataChange({ ...componentData, [fieldName]: value });
    }
  };

  const handleDepartmentSelection = (selection: string) => {
    const value = getDepartmentValueFromSelection(selection, departmentOptions);
    if (value !== undefined) {
      handleFieldChange('eqptSystemDept', value);
    }
  };

  return (
    <div className="space-y-4">
      <ComponentLoadErrors failures={[["Component Categories", categoryError]]} />
      {selectedComponent && (
        <ReplaceRotationalItemDialog
          open={showReplaceDialog}
          onOpenChange={setShowReplaceDialog}
          componentCuuid={(selectedComponent as any).actualId || (selectedComponent as any).cuuid || ""}
          componentName={componentData.componentName}
          currentStamp={componentData.currentStamp}
          vesselId={(selectedComponent as any).vesselId || ""}
          onSwapped={() => {
            queryClient.invalidateQueries({ queryKey: [`/technical/api/components/${(selectedComponent as any).vesselId}`] });
          }}
        />
      )}
      {/* Auto-flowing grid for component fields - visible fields fill gaps automatically */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {(isSailAdmin || isExternal || isChangeModeForVisibility || isChangeRequestMode) && (
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.5"><Marker id="B7.A.5" /> Parent Component Code</label>
          {isChangeMode ? (
            <input
              type="text"
              value={componentData.parentComponent}
              onChange={(e) => handleFieldChange('parentComponent', e.target.value)}
              className={`text-sm w-full px-2 py-1 border rounded ${
                changedFields.has('parentComponent') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
              }`}
              data-testid="B7.A.6"
            />
          ) : (
            <div className="text-sm text-gray-900" data-testid="B7.A.6">
              <Marker id="B7.A.6" /> {componentData.parentComponent}
            </div>
          )}
        </div>
        )}
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.7"><Marker id="B7.A.7" /> Component Code</label>
          <div className="text-sm text-gray-900" data-testid="B7.A.8">
            <Marker id="B7.A.8" /> {componentData.componentCode}
          </div>
        </div>
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.9"><Marker id="B7.A.9" /> Component Name</label>
          {isChangeMode ? (
            <input
              type="text"
              value={componentData.componentName}
              onChange={(e) => handleFieldChange('componentName', e.target.value)}
              className={`text-sm w-full px-2 py-1 border rounded ${
                changedFields.has('componentName') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
              }`}
              data-testid="B7.A.10"
            />
          ) : (
            <div className="text-sm text-gray-900" data-testid="B7.A.10">
              <Marker id="B7.A.10" /> {componentData.componentName}
            </div>
          )}
        </div>
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.11"><Marker id="B7.A.11" /> Component Category</label>
          <div className="text-sm text-gray-900" data-testid="B7.A.12">
            <Marker id="B7.A.12" /> {componentData.componentCategory}
          </div>
        </div>
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.13"><Marker id="B7.A.13" /> Maker</label>
          {isChangeMode ? (
            <input
              type="text"
              value={componentData.maker}
              onChange={(e) => handleFieldChange('maker', e.target.value)}
              className={`text-sm w-full px-2 py-1 border rounded ${
                changedFields.has('maker') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
              }`}
              data-testid="B7.A.14"
            />
          ) : (
            <div className="text-sm text-gray-900" data-testid="B7.A.14">
              <Marker id="B7.A.14" /> {componentData.maker}
            </div>
          )}
        </div>
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.17"><Marker id="B7.A.17" /> Model</label>
          {isChangeMode ? (
            <input
              type="text"
              value={componentData.model}
              onChange={(e) => handleFieldChange('model', e.target.value)}
              className={`text-sm w-full px-2 py-1 border rounded ${
                changedFields.has('model') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
              }`}
              data-testid="B7.A.18"
            />
          ) : (
            <div className="text-sm text-gray-900" data-testid="B7.A.18">
              <Marker id="B7.A.18" /> {componentData.model}
            </div>
          )}
        </div>
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.23"><Marker id="B7.A.23" /> Drawing No</label>
          {isChangeMode ? (
            <input
              type="text"
              value={componentData.drawingNo}
              onChange={(e) => handleFieldChange('drawingNo', e.target.value)}
              className={`text-sm w-full px-2 py-1 border rounded ${
                changedFields.has('drawingNo') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
              }`}
              data-testid="B7.A.24"
            />
          ) : (
            <div className="text-sm text-gray-900" data-testid="B7.A.24">
              <Marker id="B7.A.24" /> {componentData.drawingNo}
            </div>
          )}
        </div>
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.25"><Marker id="B7.A.25" /> Location</label>
          {isChangeMode ? (
            <input
              type="text"
              value={componentData.location}
              onChange={(e) => handleFieldChange('location', e.target.value)}
              className={`text-sm w-full px-2 py-1 border rounded ${
                changedFields.has('location') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
              }`}
              data-testid="B7.A.26"
            />
          ) : (
            <div className="text-sm text-gray-900" data-testid="B7.A.26">
              <Marker id="B7.A.26" /> {componentData.location}
            </div>
          )}
        </div>
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.27"><Marker id="B7.A.27" /> Criticality</label>
          {isChangeMode ? (
            <select
              value={componentData.critical}
              onChange={(e) => handleFieldChange('critical', e.target.value)}
              className={`text-sm w-full px-2 py-1 border rounded ${
                changedFields.has('critical') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
              }`}
              data-testid="B7.A.28"
            >
              <option value="">Select</option>
              <option value="Yes">Yes</option>
              <option value="No">No</option>
            </select>
          ) : (
            <div className="text-sm text-gray-900" data-testid="B7.A.28">
              <Marker id="B7.A.28" /> <span className={`px-2 py-1 rounded-full text-xs font-medium ${
                componentData.critical === "Yes" 
                  ? "bg-red-100 text-red-800" 
                  : "bg-gray-100 text-gray-800"
              }`}>
                {componentData.critical}
              </span>
            </div>
          )}
        </div>
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.29"><Marker id="B7.A.29" /> Condition Based</label>
          {isChangeMode ? (
            <select
              value={componentData.conditionBased}
              onChange={(e) => handleFieldChange('conditionBased', e.target.value)}
              className={`text-sm w-full px-2 py-1 border rounded ${
                changedFields.has('conditionBased') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
              }`}
              data-testid="B7.A.30"
            >
              <option value="">Select</option>
              <option value="Yes">Yes</option>
              <option value="No">No</option>
            </select>
          ) : (
            <div className="text-sm text-gray-900" data-testid="B7.A.30">
              <Marker id="B7.A.30" /> <span className={`px-2 py-1 rounded-full text-xs font-medium ${
                componentData.conditionBased === "Yes" 
                  ? "bg-blue-100 text-blue-800" 
                  : "bg-gray-100 text-gray-800"
              }`}>
                {componentData.conditionBased}
              </span>
            </div>
          )}
        </div>
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`}>Rotational Item</label>
          {isChangeMode ? (
            <select
              value={componentData.rotationalItem || "No"}
              onChange={(e) => {
                handleFieldChange('rotationalItem', e.target.value);
                if (e.target.value !== "Yes") handleFieldChange('currentStamp', "");
              }}
              className={`text-sm w-full px-2 py-1 border rounded ${
                changedFields.has('rotationalItem') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
              }`}
              data-testid="select-rotational-item"
            >
              <option value="No">No</option>
              <option value="Yes">Yes</option>
            </select>
          ) : (
            <div className="text-sm text-gray-900" data-testid="text-rotational-item">
              <span className={`px-2 py-1 rounded-full text-xs font-medium ${
                componentData.rotationalItem === "Yes"
                  ? "bg-purple-100 text-purple-800"
                  : "bg-gray-100 text-gray-800"
              }`}>
                {componentData.rotationalItem || "No"}
              </span>
            </div>
          )}
        </div>
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`}>Stamp</label>
          {isChangeMode ? (
            <StampSelect
              vesselId={(selectedComponent as any)?.vesselId || ""}
              value={componentData.currentStamp}
              onChange={(stamp) => handleFieldChange('currentStamp', stamp)}
              disabled={componentData.rotationalItem !== "Yes"}
              currentStamp={(selectedComponent as any)?.currentStamp || undefined}
              className={`text-sm w-full px-2 py-1 border rounded ${
                changedFields.has('currentStamp') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
              } disabled:bg-gray-100 disabled:text-gray-400`}
              testId="input-stamp"
            />
          ) : (
            <div className="text-sm text-gray-900 flex items-center gap-2" data-testid="text-stamp">
              <span>{componentData.rotationalItem === "Yes" ? (componentData.currentStamp || "-") : "-"}</span>
              {componentData.rotationalItem === "Yes" && selectedComponent && (
                <button
                  type="button"
                  onClick={() => setShowReplaceDialog(true)}
                  className="text-xs px-2 py-0.5 rounded border border-[#52BAF3] text-[#52BAF3] hover:bg-blue-50"
                  data-testid="button-replace-rotational-item"
                >
                  Replace
                </button>
              )}
            </div>
          )}
        </div>
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.31"><Marker id="B7.A.31" /> Installation Date</label>
          {isChangeMode ? (
            <ComponentDateInput
              value={componentData.installationDate}
              onChange={(value) => handleFieldChange('installationDate', value)}
              className={`text-sm w-full px-2 py-1 border rounded ${
                changedFields.has('installationDate') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
              }`}
              data-testid="B7.A.32"
            />
          ) : (
            <div className="text-sm text-gray-900" data-testid="B7.A.32">
              <Marker id="B7.A.32" /> {formatComponentDate(componentData.installationDate, "")}
            </div>
          )}
        </div>
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.33"><Marker id="B7.A.33" /> Commissioned Date</label>
          {isChangeMode ? (
            <ComponentDateInput
              value={componentData.commissionedDate}
              onChange={(value) => handleFieldChange('commissionedDate', value)}
              className={`text-sm w-full px-2 py-1 border rounded ${
                changedFields.has('commissionedDate') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
              }`}
              data-testid="B7.A.34"
            />
          ) : (
            <div className="text-sm text-gray-900" data-testid="B7.A.34">
              <Marker id="B7.A.34" /> {formatComponentDate(componentData.commissionedDate, "")}
            </div>
          )}
        </div>
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.35"><Marker id="B7.A.35" /> Rating</label>
          {isChangeMode ? (
            <input
              type="text"
              value={componentData.rating}
              onChange={(e) => handleFieldChange('rating', e.target.value)}
              className={`text-sm w-full px-2 py-1 border rounded ${
                changedFields.has('rating') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
              }`}
              data-testid="B7.A.36"
            />
          ) : (
            <div className="text-sm text-gray-900" data-testid="B7.A.36">
              <Marker id="B7.A.36" /> {componentData.rating}
            </div>
          )}
        </div>
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.37"><Marker id="B7.A.37" /> Equipment / System Department</label>
          {isChangeMode ? (
            <Select
              value={departmentSelectionValue}
              onValueChange={handleDepartmentSelection}
            >
              <SelectTrigger
                className={`h-9 w-full ${
                changedFields.has('eqptSystemDept') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
                }`}
                data-testid="B7.A.38"
              >
                <SelectValue placeholder="Select department" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={EMPTY_DEPARTMENT_SELECTION}>No department</SelectItem>
                {departmentSelectOptions.map(option => (
                  <SelectItem
                    key={`${option.currentOnly ? 'current' : 'active'}-${option.value}`}
                    value={getDepartmentItemSelectionValue(option)}
                    disabled={option.currentOnly}
                  >
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <div className="text-sm text-gray-900" data-testid="B7.A.38">
              <Marker id="B7.A.38" /> {componentData.eqptSystemDept}
            </div>
          )}
          {isChangeMode && departmentListMessage && (
            <p className="mt-1 text-xs text-muted-foreground" role="status">
              {departmentListMessage}
            </p>
          )}
        </div>
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.39"><Marker id="B7.A.39" /> Class Item</label>
          {isChangeMode ? (
            <select
              value={componentData.classItem}
              onChange={(e) => handleFieldChange('classItem', e.target.value)}
              className={`text-sm w-full px-2 py-1 border rounded ${
                changedFields.has('classItem') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
              }`}
              data-testid="B7.A.40"
            >
              <option value="">Select</option>
              <option value="Yes">Yes</option>
              <option value="No">No</option>
            </select>
          ) : (
            <div className="text-sm text-gray-900" data-testid="B7.A.40">
              <Marker id="B7.A.40" /> <span className={`px-2 py-1 rounded-full text-xs font-medium ${
                componentData.classItem === "Yes" 
                  ? "bg-blue-100 text-blue-800" 
                  : "bg-gray-100 text-gray-800"
              }`}>
                {componentData.classItem}
              </span>
            </div>
          )}
        </div>
        <div>
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.41"><Marker id="B7.A.41" /> Serial No.</label>
          {isChangeMode ? (
            <input
              type="text"
              value={componentData.serialNo}
              onChange={(e) => handleFieldChange('serialNo', e.target.value)}
              className={`text-sm w-full px-2 py-1 border rounded ${
                changedFields.has('serialNo') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
              }`}
              data-testid="B7.A.42"
            />
          ) : (
            <div className="text-sm text-gray-900" data-testid="B7.A.42">
              <Marker id="B7.A.42" /> {componentData.serialNo}
            </div>
          )}
        </div>
        {/* Notes / Technical Information follows Class Item and Serial No. */}
        <div className="sm:col-span-2 lg:col-span-1 xl:col-span-2">
          <label className={`text-xs font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'} block mb-1`} data-testid="B7.A.47"><Marker id="B7.A.47" /> Notes / Technical Information</label>
          {isChangeMode ? (
            <textarea
              value={componentData.notes}
              onChange={(e) => handleFieldChange('notes', e.target.value)}
              className={`text-sm w-full px-2 py-1 border rounded ${
                changedFields.has('notes') ? 'text-red-600 border-red-300' : 'text-[#52BAF3] border-[#52BAF3]'
              }`}
              rows={3}
              data-testid="B7.A.48"
            />
          ) : (
            <div className="text-sm text-gray-900 whitespace-pre-wrap" data-testid="B7.A.48">
              <Marker id="B7.A.48" /> {componentData.notes}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

const FleetComponentInformationSection: React.FC<{ selectedComponent: ComponentNode | null; isModifyMode?: boolean; onDataChange?: (data: any) => void }> = ({ selectedComponent, isModifyMode = false, onDataChange }) => {
  const { vessels } = useVessel();
  const { isSailAdmin, isExternal } = useUIRole();
  const { isChangeRequestMode } = useChangeRequest();
  const { isChangeMode } = useChangeMode();
  const canViewFleetMasterFields = isSailAdmin || isExternal || isChangeRequestMode || isChangeMode;
  const [data, setData] = useState<Record<string, string>>({});
  const toYesNo = (value: unknown, defaultValue = "No") => {
    if (value === true || String(value).toLowerCase() === "yes") return "Yes";
    if (value === false || String(value).toLowerCase() === "no") return "No";
    return defaultValue;
  };
  const updateField = (key: string, value: string) => {
    const next = { ...data, [key]: value };
    setData(next);
    const { vesselName: _displayOnlyVesselName, ...editableData } = next;
    onDataChange?.(editableData);
  };
  useEffect(() => {
    const c: any = selectedComponent || {};
    setData({
      fleetEquipmentCode: c.fleetEquipmentCode || "", fleetEquipmentName: c.fleetEquipmentName || "",
      makerCode: c.makerCode || "", modelCode: c.modelCode || "",
      isActive: toYesNo(c.isActive, "Yes"), isParent: toYesNo(c.isParent),
      vesselName: vessels.find(v => v.id === (c.vesselId || c.vesselCode) || v.code === (c.vesselId || c.vesselCode))?.name || "",
    });
  }, [selectedComponent, vessels]);
  const field = (key: string, label: string, testId: string, options?: { restricted?: boolean; readOnly?: boolean }) => {
    if (options?.restricted && !canViewFleetMasterFields) return null;
    return (
    <div key={key}>
      <label className="text-xs font-medium text-gray-600 block mb-1">{label}</label>
      {isModifyMode && key !== "vesselName" ? key === "isActive" || key === "isParent" ? <select className="text-sm w-full px-2 py-1 border rounded text-[#52BAF3] border-[#52BAF3]" value={data[key] || "No"} onChange={e => updateField(key, e.target.value)} data-testid={testId}><option value="Yes">Yes</option><option value="No">No</option></select> : <input readOnly={options?.readOnly} className={`text-sm w-full px-2 py-1 border rounded ${options?.readOnly ? "bg-gray-50 text-gray-700 cursor-not-allowed border-gray-300" : "text-[#52BAF3] border-[#52BAF3]"}`} value={data[key] || ""} onChange={e => updateField(key, e.target.value)} data-testid={testId} /> : <div className="text-sm text-gray-900" data-testid={testId}>{data[key] || "—"}</div>}
    </div>
    );
  };
  return <div className="space-y-4">
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
      {field("fleetEquipmentCode", "Fleet Equipment Code", "B7.B.1", { restricted: true })}
      {field("fleetEquipmentName", "Fleet Component Name", "B7.B.2", { restricted: true })}
      {field("makerCode", "Maker Code", "B7.B.3", { restricted: true, readOnly: true })}
      {field("modelCode", "Model Code", "B7.B.4", { restricted: true })}
      {field("isActive", "Is Active", "B7.B.6")}
      {field("isParent", "Is Parent", "B7.B.7", { restricted: true })}
      {field("vesselName", "Vessel Name", "B7.B.8", { restricted: true })}
    </div>
  </div>;
};

const RunningHoursConditionSection: React.FC<{ selectedComponent: ComponentNode | null }> = ({ selectedComponent }) => {
  const { isChangeRequestMode } = useChangeRequest();
  const { isModifyMode } = useModifyMode();
  
  // Fetch running hours data for the selected component
  const { data: runningHoursData, error: rhLoadError } = useQuery<any>({
    queryKey: [`/technical/api/running-hours/${selectedComponent?.id}`],
    enabled: !!selectedComponent?.id,
  });
  
  // Get the latest running hours update
  const latestUpdate = Array.isArray(runningHoursData) && runningHoursData.length > 0 
    ? runningHoursData[0] 
    : (runningHoursData && typeof runningHoursData === 'object' ? runningHoursData : null);
  
  // Components show their OWN RH value (maintained independently)
  // For INHERITED components, use rhCurrentInheritedCached which is vessel-isolated
  const getDisplayRH = (comp: any) => {
    const isInherited = comp?.rhCounterType === 'INHERITED';
    if (isInherited) {
      return comp?.rhCurrentInheritedCached || comp?.currentCumulativeRH || comp?.runningHours || "0";
    }
    return comp?.currentCumulativeRH || comp?.runningHours || "0";
  };
  
  // Get RH counter type display
  const getRHCounterType = (comp: any) => {
    return comp?.rhCounterType || 'NONE';
  };
  
  // Get RH counter source
  const getRHCounterSource = (comp: any) => {
    const type = getRHCounterType(comp);
    if (type === 'MASTER') return 'Self';
    if (type === 'INHERITED') return comp?.rhCounterSource || 'Parent Component';
    return '—';
  };
  
  // Get last updated date
  const getLastUpdated = (comp: any) => {
    return formatComponentDate(comp?.lastUpdated || latestUpdate?.dateUpdatedLocal || latestUpdate?.updatedAt);
  };

  const runningHoursColumnDefs = React.useMemo<ColDef[]>(() => {
    const header = (label: string, marker: string, testId: string) => () => (
      <span className="flex items-center" data-testid={testId}>
        <Marker id={marker} /> {label}
      </span>
    );

    return [
      {
        headerName: 'RH Counter Type',
        field: 'counterType',
        minWidth: 180,
        flex: 1,
        headerComponent: header('RH Counter Type', 'B7.B.1', 'B7.B.1'),
        cellRenderer: ({ value }: any) => (
          <span data-testid="B7.B.5"><Marker id="B7.B.5" /> {value}</span>
        ),
        tooltipField: 'counterType',
      },
      {
        headerName: 'RH Counter Source',
        field: 'counterSource',
        minWidth: 180,
        flex: 1,
        headerComponent: header('RH Counter Source', 'B7.B.2', 'B7.B.2'),
        cellRenderer: ({ value }: any) => (
          <span data-testid="B7.B.6"><Marker id="B7.B.6" /> {value}</span>
        ),
        tooltipField: 'counterSource',
      },
      {
        headerName: 'Running Hours',
        field: 'runningHours',
        minWidth: 160,
        flex: 1,
        headerComponent: header('Running Hours', 'B7.B.3', 'B7.B.3'),
        cellRenderer: ({ value }: any) => (
          <span className="font-semibold" data-testid="B7.B.7"><Marker id="B7.B.7" /> {value}</span>
        ),
        tooltipField: 'runningHours',
      },
      {
        headerName: 'Last Updated',
        field: 'lastUpdated',
        minWidth: 170,
        flex: 1,
        headerComponent: header('Last Updated', 'B7.B.4', 'B7.B.4'),
        cellRenderer: ({ value }: any) => (
          <span data-testid="B7.B.8"><Marker id="B7.B.8" /> {value}</span>
        ),
        tooltipField: 'lastUpdated',
      },
    ];
  }, []);
  
  if (!selectedComponent) {
    return <div className="text-sm text-gray-500">Select a component to view running hours</div>;
  };
  
  const rhCounterType = getRHCounterType(selectedComponent);
  const runningHoursRow = [{
    id: selectedComponent.actualId || selectedComponent.id || selectedComponent.code,
    counterType: rhCounterType === 'MASTER' ? 'Master'
      : rhCounterType === 'INHERITED' ? 'Inherited'
      : 'Not RH Driven',
    counterSource: getRHCounterSource(selectedComponent),
    runningHours: getDisplayRH(selectedComponent),
    lastUpdated: getLastUpdated(selectedComponent),
  }];
  
  return (
    <div className="space-y-4">
      <ComponentLoadErrors failures={[["Running Hours", rhLoadError]]} />
      <WOAgGridTable
        columnDefs={runningHoursColumnDefs}
        rowData={runningHoursRow}
        domLayout="autoHeight"
        height="auto"
        rowHeight={44}
        headerHeight={44}
        testId="component-running-hours-grid"
        getRowId={({ data }) => String(data.id)}
      />
    </div>
  );
};

const hasTrackingValue = (value: unknown): boolean =>
  value !== null && value !== undefined && value !== '';

const formatRunningHours = (value: unknown): string => {
  if (!hasTrackingValue(value)) return '—';

  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return '—';

  return `${Number.isInteger(numericValue) ? numericValue : numericValue.toFixed(2)} RH`;
};

const getJobFrequencyDisplay = (job: any): string =>
  job.maintenanceBasis === 'Running Hours'
    ? `${job.intervalRunningHour || 0} RH`
    : job.maintenanceBasis === 'Dual Frequency'
      ? `${job.frequencyValue} ${job.frequencyUnit} / ${job.intervalRunningHour || 0} RH`
      : `${job.frequencyValue} ${job.frequencyUnit}`;

const getJobNextDueDateDisplay = (job: any): string => {
  if (job.maintenanceBasis === 'Running Hours') {
    return job.rhEstimatedDueDate ? formatComponentDate(job.rhEstimatedDueDate) : 'Not available';
  }
  if (job.maintenanceBasis === 'Dual Frequency') {
    const calendar = parseDate(job.nextDueDate);
    const rh = parseDate(job.rhEstimatedDueDate);
    if (!calendar && !rh) return 'Not available';
    if (!calendar) return formatComponentDate(job.rhEstimatedDueDate);
    if (!rh) return formatComponentDate(job.nextDueDate);
    return formatComponentDate(calendar <= rh ? job.nextDueDate : job.rhEstimatedDueDate);
  }
  return formatComponentDate(job.nextDueDate);
};

const isJobNextDueDateExpected = (job: any): boolean => {
  if (job.maintenanceBasis === 'Running Hours') {
    return Boolean(job.rhEstimatedDueDate);
  }
  if (job.maintenanceBasis !== 'Dual Frequency') return false;

  const calendar = parseDate(job.nextDueDate);
  const rh = parseDate(job.rhEstimatedDueDate);
  if (!rh) return false;
  if (!calendar) return true;
  return rh < calendar;
};

const getJobNextDueDateTooltip = (job: any, displayedValue: string): string => {
  if (job.maintenanceBasis === 'Running Hours') {
    if (!job.rhEstimatedDueDate) return 'Not available — insufficient valid RH history';
    return `${displayedValue} (estimated from ${Number(job.rhAveragePerDay).toFixed(2)} RH/day)`;
  }
  if (job.maintenanceBasis !== 'Dual Frequency') return displayedValue;

  const calendar = parseDate(job.nextDueDate);
  const rh = parseDate(job.rhEstimatedDueDate);
  if (!calendar && !rh) return 'Not available — insufficient calendar and RH history';
  const calendarText = calendar ? formatComponentDate(job.nextDueDate) : 'Not available';
  const rhText = rh ? formatComponentDate(job.rhEstimatedDueDate) : 'Not available';
  const basis = calendar && rh && calendar.getTime() === rh.getTime()
    ? 'Calendar + RH'
    : !calendar
      ? 'Running Hours'
      : !rh || calendar < rh
        ? 'Calendar'
        : 'Running Hours';
  return `${displayedValue} (${basis} first) • Calendar: ${calendarText} • Estimated RH: ${rhText}`;
};

const getJobNextDueHourDisplay = (job: any): string => {
  const isRunningHoursBased =
    job.maintenanceBasis === 'Running Hours' ||
    job.maintenanceBasis === 'Dual Frequency';
  if (!isRunningHoursBased) return '—';
  if (hasTrackingValue(job.nextDueRH)) return formatRunningHours(job.nextDueRH);
  if (!hasTrackingValue(job.lastDoneRH) || !hasTrackingValue(job.intervalRunningHour)) return '—';

  const lastDoneRH = Number(job.lastDoneRH);
  const intervalRunningHour = Number(job.intervalRunningHour);
  return Number.isFinite(lastDoneRH) && Number.isFinite(intervalRunningHour)
    ? formatRunningHours(lastDoneRH + intervalRunningHour)
    : '—';
};

const JobActionCell: React.FC<{
  job: any;
  toast: any;
  activeComponentCode: string;
}> = ({ job, toast, activeComponentCode }) => {
  const [showReasonDialog, setShowReasonDialog] = useState(false);

  const generateWOMutation = useMutation({
    mutationFn: async (reason: 'Planning' | 'Breakdown' | 'Other') => {
      const response = await fetch(`/technical/api/jobs/${job.id}/generate-wo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Pass activeComponentCode to ensure work order is created with correct component context
        body: JSON.stringify({ reason, activeComponentCode })
      });
      
      if (!response.ok) {
        const errorData = await response.clone().json().catch(() => ({}));
        if (errorData?.blockingWorkOrder) {
          const err: any = new Error('PLANNED_WO_EXISTS');
          err.isPlannedWOBlock = true;
          throw err;
        }
        throw await componentResponseError(response);
      }
      
      return response.json();
    },
    onSuccess: (data: any) => {
      toast({
        title: "Work Order Created",
        description: `Work order ${data.workOrderNo} has been created successfully.`
      });
      queryClient.invalidateQueries({ queryKey: ['/technical/api/work-orders'] });
      // Invalidate all jobs queries (matching any vesselId parameter)
      queryClient.invalidateQueries({ predicate: (query) => 
        typeof query.queryKey[0] === 'string' && query.queryKey[0].startsWith('/technical/api/jobs')
      });
      setShowReasonDialog(false);
    },
    onError: (error: any) => {
      if (error.isPlannedWOBlock) {
        toast({
          title: "Work Order Already Planned",
          description: "Please complete the existing planned Work Order from the WO section before proceeding.",
          variant: "destructive"
        });
      } else {
        toast({
          title: /inactive/i.test(error.message || "") ? "Work Order Creation Blocked" : "Work Order Creation Failed",
          description: componentErrorDescription(error, "The work order could not be created. Try again."),
          variant: "destructive"
        });
      }
      setShowReasonDialog(false);
    }
  });

  const handleGenerateWO = (reason: 'Planning' | 'Breakdown' | 'Other') => {
    generateWOMutation.mutate(reason);
  };

  const isInactive = job.isActive === false;
  return (
    <>
      {!isInactive && (
        <Button
          size="sm"
          variant="outline"
          onClick={(event) => {
            event.stopPropagation();
            setShowReasonDialog(true);
          }}
          disabled={generateWOMutation.isPending}
          className="text-xs h-8"
          data-testid={`btn-generate-wo-${job.jobNo}`}
        >
          {generateWOMutation.isPending ? 'Generating...' : 'Generate WO'}
        </Button>
      )}
      
      <Dialog open={showReasonDialog} onOpenChange={setShowReasonDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Generate Work Order</DialogTitle>
          </DialogHeader>
          <div className="py-4">
            <p className="text-sm text-gray-600 mb-4">
              Select the reason for generating this work order on-demand:
            </p>
            <div className="flex flex-col gap-2">
              <Button 
                onClick={() => handleGenerateWO('Planning')} 
                disabled={generateWOMutation.isPending}
                variant="outline"
                className="justify-start"
              >
                Planning - Scheduled ahead of time
              </Button>
              <Button 
                onClick={() => handleGenerateWO('Breakdown')} 
                disabled={generateWOMutation.isPending}
                variant="outline"
                className="justify-start"
              >
                Breakdown - Emergency repair needed
              </Button>
              <Button 
                onClick={() => handleGenerateWO('Other')} 
                disabled={generateWOMutation.isPending}
                variant="outline"
                className="justify-start"
              >
                Other - Custom reason
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
};

const WorkOrdersSection: React.FC<{ componentCode: string; componentName: string; componentId?: string; isComponentActive?: boolean }> = ({ componentCode, componentName, componentId, isComponentActive }) => {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const { vesselId } = useVessel();
  const { isSailAdmin, isClientAdmin, isTechSuperintendent, isVessel, isHeadOfDept, isExternal } = useUIRole();
  const { isChangeRequestMode } = useChangeRequest();
  const { isChangeMode } = useChangeMode();
  
  // Pagination state
  const [isTableExpanded, setIsTableExpanded] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const COLLAPSED_ROWS = 2;
  const ROWS_PER_PAGE = 10;
  
  // Fetch jobs filtered by vesselId at the database level
  const { data: allJobs = [], isLoading, error: jobsLoadError } = useQuery<any[]>({
    queryKey: [`/technical/api/jobs?vesselId=${vesselId}`],
    enabled: !!vesselId,
  });
  
  const jobs = allJobs.filter(job => {
    const linkedCodes: string[] = job.linkedComponentCodes || [];
    const allJobCodes = job.componentCode ? [...linkedCodes, job.componentCode] : linkedCodes;
    if (!allJobCodes.includes(componentCode)) return false;
    if ((isVessel || isHeadOfDept) && !isExternal && job.isActive === false) return false;
    return true;
  }).sort((a, b) => (a.isActive === false ? 1 : 0) - (b.isActive === false ? 1 : 0));
  
  // Calculate visible jobs based on expand state and pagination
  const totalJobs = jobs.length;
  const totalPages = Math.ceil(totalJobs / ROWS_PER_PAGE);
  const visibleJobs = isTableExpanded 
    ? jobs.slice((currentPage - 1) * ROWS_PER_PAGE, currentPage * ROWS_PER_PAGE)
    : jobs.slice(0, COLLAPSED_ROWS);
  
  // Check URL parameter to navigate to job page when returning from Maintenance Records
  React.useEffect(() => {
    // Only run when data has loaded (not loading)
    if (isLoading) return;
    
    const urlParams = new URLSearchParams(window.location.search);
    const openJobId = urlParams.get('openJobId');
    
    if (openJobId) {
      // Find the job and navigate to the Jobs Form page
      const jobToOpen = allJobs.find((job: any) => job.id === openJobId);
      if (jobToOpen) {
        setLocation(`/pms/job/${jobToOpen.id}`);
      }
      
      // Always clean up the openJobId parameter after data has loaded
      urlParams.delete('openJobId');
      const newSearch = urlParams.toString();
      const newUrl = newSearch ? `${window.location.pathname}?${newSearch}` : window.location.pathname;
      window.history.replaceState({}, '', newUrl);
    }
  }, [allJobs, isLoading, setLocation]);
  
  // Generate template code for existing data
  const generateTemplateCode = (componentCode: string, taskType: string, basis: string, frequency: number, unit?: string) => {
    const taskCodes: Record<string, string> = {
      "Inspection": "INS",
      "Overhaul": "OH",
      "Service": "SRV",
      "Testing": "TST"
    };
    
    let freqTag = "";
    if (basis === "Calendar" && frequency && unit) {
      const unitCode = unit[0].toUpperCase();
      freqTag = `${unitCode}${frequency}`;
    } else if (basis === "Running Hours" && frequency) {
      freqTag = `RH${frequency}`;
    }
    
    const taskCode = taskCodes[taskType] || "";
    return `WO-${componentCode}-${taskCode}${freqTag}`.toUpperCase();
  };

  const handleAddWorkOrder = () => {
    const params = new URLSearchParams({ mode: 'template', componentName });
    if (componentId) params.set('componentCuuid', componentId);
    setLocation(`/pms/work-order/new/${componentCode}?${params.toString()}`);
  };

  const handleRowClick = (job: any) => {
    // Navigate to Jobs Form page with activeComponentCode context
    // This ensures when a job is viewed from a specific component, that component context is preserved
    setLocation(`/pms/job/${job.id}?activeComponentCode=${encodeURIComponent(componentCode)}`);
  };

  const jobColumnDefs = React.useMemo<ColDef[]>(() => {
    const header = (label: string, marker: string, testId: string) => () => (
      <span className="flex items-center" data-testid={testId}>
        <Marker id={marker} /> {label}
      </span>
    );

    return [
      {
        headerName: 'Job Code',
        field: 'jobNo',
        minWidth: 125,
        flex: 0.8,
        headerComponent: header('Job Code', 'B7.C.3', 'B7.C.3'),
        tooltipField: 'jobNo',
      },
      {
        headerName: 'Job Title',
        field: 'jobTitle',
        minWidth: 220,
        flex: 1.8,
        headerComponent: header('Job Title', 'B7.C.4', 'B7.C.4'),
        valueGetter: ({ data }) =>
          `${data?.jobTitle || '—'}${data?.isActive === false && (isSailAdmin || isClientAdmin || isExternal) ? ' (Inactive)' : ''}`,
        tooltipValueGetter: ({ value }) => value,
      },
      {
        headerName: 'Frequency',
        minWidth: 155,
        flex: 1.1,
        headerComponent: header('Frequency', 'B7.C.5', 'B7.C.5'),
        valueGetter: ({ data }) => data ? getJobFrequencyDisplay(data) : '—',
        tooltipValueGetter: ({ value }) => value,
      },
      {
        headerName: 'Last Done Date',
        minWidth: 145,
        flex: 1,
        headerComponent: header('Last Done Date', 'B7.C.6', 'B7.C.6'),
        valueGetter: ({ data }) => data ? formatComponentDate(data.lastDoneDate) : '—',
        tooltipValueGetter: ({ value }) => value,
      },
      {
        headerName: 'Last Done Hour',
        minWidth: 145,
        flex: 1,
        headerComponent: header('Last Done Hour', 'B7.C.7', 'B7.C.7'),
        valueGetter: ({ data }) => data ? formatRunningHours(data.lastDoneRH) : '—',
        tooltipValueGetter: ({ value }) => value,
      },
      {
        headerName: 'Next Due Date',
        minWidth: 145,
        flex: 1,
        headerComponent: header('Next Due Date', 'B7.C.8', 'B7.C.8'),
        valueGetter: ({ data }) => data ? getJobNextDueDateDisplay(data) : '—',
        tooltipValueGetter: ({ data, value }) =>
          data ? getJobNextDueDateTooltip(data, value) : value,
        cellRenderer: ({ data, value }: any) => data ? (
          <div className="flex items-center gap-2">
            <span>{value}</span>
            {isJobNextDueDateExpected(data) && (
              <span
                className="inline-flex items-center rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 whitespace-nowrap"
                data-testid={`badge-expected-next-due-date-${data.juuid || data.id}`}
              >
                Expected
              </span>
            )}
          </div>
        ) : '—',
      },
      {
        headerName: 'Next Due Hour',
        minWidth: 145,
        flex: 1,
        headerComponent: header('Next Due Hour', 'B7.C.9', 'B7.C.9'),
        valueGetter: ({ data }) => data ? getJobNextDueHourDisplay(data) : '—',
        tooltipValueGetter: ({ value }) => value,
      },
      {
        headerName: 'Action',
        minWidth: 145,
        maxWidth: 190,
        flex: 0.9,
        sortable: false,
        filter: false,
        resizable: true,
        headerComponent: header('Action', 'B7.C.10', 'B7.C.10'),
        cellRenderer: ({ data }: any) => data ? (
          <JobActionCell
            job={data}
            toast={toast}
            activeComponentCode={componentCode}
          />
        ) : null,
      },
    ];
  }, [componentCode, isClientAdmin, isExternal, isSailAdmin, toast]);

  if (jobsLoadError) return <ComponentLoadErrors failures={[["Jobs", jobsLoadError]]} />;
  return (
    <>
      <div>
        {(isSailAdmin || isClientAdmin || isTechSuperintendent || isExternal || isChangeMode || isChangeRequestMode) && isComponentActive !== false && (
        <div className="flex justify-end mb-3">
          <Button
            onClick={handleAddWorkOrder}
            size="sm"
            className="bg-[#0ea5e9] hover:bg-[#0284c7] text-white"
            data-testid="B7.C.2"
          >
            <Marker id="B7.C.2" /> <Plus className="h-4 w-4 mr-1" />
            Add Job
          </Button>
        </div>
        )}
        <WOAgGridTable
          columnDefs={jobColumnDefs}
          rowData={visibleJobs}
          loading={isLoading}
          {...COMPONENT_DETAIL_GRID_SETTINGS}
          noRowsMessage="No jobs found for this component"
          testId="component-jobs-grid"
          getRowId={({ data }) => data.juuid || data.id}
          getRowClass={() => 'cursor-pointer'}
          getRowStyle={({ data }) =>
            data?.isActive === false && (isSailAdmin || isClientAdmin || isExternal)
              ? { color: '#9ca3af', opacity: 0.65, backgroundColor: '#f9fafb' }
              : undefined
          }
          onRowClicked={({ data, event }) => {
            const target = event?.target as HTMLElement | null;
            if (target?.closest('button, [role="dialog"]')) return;
            if (data) handleRowClick(data);
          }}
        />
        
        {/* Expand/Collapse and Pagination Controls */}
        {totalJobs > COLLAPSED_ROWS && (
          <div className="flex items-center justify-between mt-3 pt-3 border-t border-gray-100">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setIsTableExpanded(!isTableExpanded);
                setCurrentPage(1);
              }}
              className="text-xs text-blue-600 hover:text-blue-800"
              data-testid="btn-expand-jobs"
            >
              {isTableExpanded ? (
                <>
                  <Minimize2 className="h-3 w-3 mr-1" />
                  Collapse ({totalJobs} total)
                </>
              ) : (
                <>
                  <Expand className="h-3 w-3 mr-1" />
                  Show All ({totalJobs} jobs)
                </>
              )}
            </Button>
            
            {isTableExpanded && totalPages > 1 && (
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  data-testid="btn-prev-page-jobs"
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span className="text-xs text-gray-600">
                  Page {currentPage} of {totalPages}
                </span>
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  data-testid="btn-next-page-jobs"
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
};

const MaintenanceHistorySection: React.FC<{ selectedComponent: ComponentNode | null }> = ({ selectedComponent }) => {
  const [selectedRecord, setSelectedRecord] = useState<any | null>(null);
  
  // Pagination state
  const [isTableExpanded, setIsTableExpanded] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const COLLAPSED_ROWS = 2;
  const ROWS_PER_PAGE = 10;
  
  // Fetch maintenance history for the selected component
  // NOTE: Must use actualId (database UUID) not id (tree node code) for API calls
  // Only enable query when actualId exists (real component nodes, not category nodes)
  const componentDbId = selectedComponent?.actualId;
  const { data: maintenanceHistory = [], isLoading, error: historyLoadError } = useQuery<any[]>({
    queryKey: [`/technical/api/component-maintenance-history/${componentDbId}`],
    select: rows => rows.filter(isVisibleMaintenanceHistory),
    enabled: !!componentDbId,
  });
  
  // Calculate visible records based on expand state and pagination
  const totalRecords = maintenanceHistory.length;
  const totalPages = Math.ceil(totalRecords / ROWS_PER_PAGE);
  const visibleRecords = isTableExpanded 
    ? maintenanceHistory.slice((currentPage - 1) * ROWS_PER_PAGE, currentPage * ROWS_PER_PAGE)
    : maintenanceHistory.slice(0, COLLAPSED_ROWS);

  const maintenanceColumnDefs = React.useMemo<ColDef[]>(() => {
    const header = (label: string, marker: string, testId: string) => () => (
      <span className="flex items-center" data-testid={testId}>
        <Marker id={marker} /> {label}
      </span>
    );

    return [
      {
        headerName: 'WO No',
        field: 'workOrderNo',
        minWidth: 140,
        flex: 0.9,
        headerComponent: header('WO No', 'B7.D.4', 'B7.D.4'),
        cellClass: 'font-medium',
        tooltipField: 'workOrderNo',
      },
      {
        headerName: 'Job Title',
        field: 'jobTitle',
        minWidth: 220,
        flex: 1.7,
        headerComponent: header('Job Title', 'B7.D.5', 'B7.D.5'),
        tooltipField: 'jobTitle',
      },
      {
        headerName: 'Type',
        field: 'maintenanceType',
        minWidth: 130,
        flex: 0.9,
        headerComponent: header('Type', 'B7.D.6', 'B7.D.6'),
        tooltipField: 'maintenanceType',
      },
      {
        headerName: 'Date Completed',
        field: 'dateCompleted',
        valueFormatter: ({ value }) => formatComponentDate(value, ""),
        minWidth: 155,
        flex: 1,
        headerComponent: header('Date Completed', 'B7.D.7', 'B7.D.7'),
        tooltipValueGetter: ({ value }) => formatComponentDate(value, ""),
      },
      {
        headerName: 'Running Hours',
        field: 'runningHoursAtCompletion',
        minWidth: 145,
        flex: 0.9,
        headerComponent: header('Running Hours', 'B7.D.8', 'B7.D.8'),
        valueFormatter: ({ value }) => value || '-',
      },
      {
        headerName: 'Performed By',
        field: 'performedBy',
        minWidth: 155,
        flex: 1,
        headerComponent: header('Performed By', 'B7.D.9', 'B7.D.9'),
        tooltipField: 'performedBy',
      },
      {
        headerName: 'Approved By',
        field: 'approvedBy',
        minWidth: 155,
        flex: 1,
        headerComponent: header('Approved By', 'B7.D.10', 'B7.D.10'),
        valueFormatter: ({ value }) => value || '-',
        tooltipField: 'approvedBy',
      },
      {
        headerName: 'Status',
        field: 'status',
        minWidth: 130,
        flex: 0.8,
        headerComponent: header('Status', 'B7.D.11', 'B7.D.11'),
        cellRenderer: ({ value }: any) => (
          <span className="px-3 py-1 rounded-full text-xs font-medium bg-green-100 text-green-800">
            {value}
          </span>
        ),
        tooltipField: 'status',
      },
    ];
  }, []);

  if (!selectedComponent) {
    return <div className="text-sm text-gray-500">Select a component to view maintenance history</div>;
  }
  if (historyLoadError) return <ComponentLoadErrors failures={[["Maintenance History", historyLoadError]]} />;
  
  return (
    <div className="space-y-4">
      {maintenanceHistory.length > 0 && (
        <div className="flex items-center justify-between mb-4">
          <div className="text-sm text-gray-600" data-testid="B7.D.2">
            <Marker id="B7.D.2" /> <span className="font-semibold">{maintenanceHistory.length}</span> maintenance record(s) found
          </div>
          <div className="text-xs text-gray-500 italic" data-testid="B7.D.3">
            <Marker id="B7.D.3" /> Records are immutable and cannot be edited or deleted
          </div>
        </div>
      )}
      
      <div>
        <WOAgGridTable
          columnDefs={maintenanceColumnDefs}
          rowData={visibleRecords}
          loading={isLoading}
          domLayout="autoHeight"
          height="auto"
          rowHeight={48}
          headerHeight={44}
          noRowsMessage="No maintenance history records found for this component — records are created when work orders are approved and completed"
          testId="component-maintenance-history-grid"
          getRowId={({ data }) => String(data.workOrderId || data.workOrderNo)}
          getRowClass={() => 'cursor-pointer'}
          onRowClicked={({ data }) => {
            if (data) setSelectedRecord(data);
          }}
        />
        
        {/* Expand/Collapse and Pagination Controls */}
        {totalRecords > COLLAPSED_ROWS && (
          <div className="flex items-center justify-between mt-3 pt-3 border-t border-gray-100">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setIsTableExpanded(!isTableExpanded);
                setCurrentPage(1);
              }}
              className="text-xs text-blue-600 hover:text-blue-800"
              data-testid="btn-expand-history"
            >
              {isTableExpanded ? (
                <>
                  <Minimize2 className="h-3 w-3 mr-1" />
                  Collapse ({totalRecords} total)
                </>
              ) : (
                <>
                  <Expand className="h-3 w-3 mr-1" />
                  Show All ({totalRecords} records)
                </>
              )}
            </Button>
            
            {isTableExpanded && totalPages > 1 && (
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  data-testid="btn-prev-page-history"
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span className="text-xs text-gray-600">
                  Page {currentPage} of {totalPages}
                </span>
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  data-testid="btn-next-page-history"
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
      
      {/* Instruction hint */}
      {maintenanceHistory.length > 0 && (
        <div className="mt-4 p-3 bg-blue-50 border border-blue-200 rounded text-xs text-blue-700" data-testid="B7.D.20">
          <Marker id="B7.D.20" /> Click on a record to view full details including work description, spares used, and remarks
        </div>
      )}

      {/* Work Order Viewer Sheet - shows full completed work order form */}
      <WorkOrderViewerSheet
        workOrderId={selectedRecord?.workOrderId || null}
        open={!!selectedRecord}
        onOpenChange={(open) => !open && setSelectedRecord(null)}
      />
    </div>
  );
};

interface SpareWithInventoryData {
  spare: any;
  robTotal: number;
  stockStatus: "OK" | "At Min";
  locations: Array<{
    locationId: number;
    locationName: string;
    qty: number;
  }>;
  linkedComponents: Array<{
    componentId: string;
    componentCode: string;
    componentName: string;
  }>;
}

const SparesSection: React.FC<{ selectedComponent: ComponentNode | null }> = ({ selectedComponent }) => {
  const { isModifyMode } = useModifyMode();
  const [spareDetailsOpen, setSpareDetailsOpen] = useState(false);
  const [selectedSpareDetails, setSelectedSpareDetails] = useState<SpareWithInventoryData | null>(null);
  const { options: spareCategoryOptions } = useMasterListOptions('spareCategory');
  
  // Pagination state
  const [isTableExpanded, setIsTableExpanded] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const COLLAPSED_ROWS = 2;
  const ROWS_PER_PAGE = 10;
  
  const vesselId = selectedComponent?.vesselId || selectedComponent?.vesselCode || 'V001';
  
  const { data: vesselComponents = [], error: vesselComponentsError } = useQuery<any[]>({
    queryKey: [`/technical/api/components/${vesselId}`],
    enabled: !!vesselId,
  });
  
  const getActualComponentId = (code: string): string | undefined => {
    const comp = vesselComponents.find((c: any) => (c.componentCode || c.code) === code);
    return comp?.id;
  };
  
  const selectedActualId = selectedComponent ? getActualComponentId(selectedComponent.code) : undefined;
  const selectedComponentCode = selectedComponent?.code;
  
  const { data: sparesWithInventory = [], isLoading: sparesLoading, error: sparesLoadError } = useQuery<SpareWithInventoryData[]>({
    queryKey: ['/technical/api/inventory/spares-by-component-code', vesselId, selectedComponentCode],
    queryFn: async () => {
      if (!vesselId || !selectedComponentCode) return [];
      const res = await fetch(`/technical/api/inventory/spares-by-component-code/${vesselId}/${encodeURIComponent(selectedComponentCode)}`);
      if (!res.ok) throw await componentResponseError(res);
      const json = await res.json();
      return json.data || [];
    },
    enabled: !!vesselId && !!selectedComponentCode,
  });
  
  const handleViewSpareDetails = (spareData: SpareWithInventoryData) => {
    setSelectedSpareDetails(spareData);
    setSpareDetailsOpen(true);
  };
  
  const getStockStatusBadge = (status: string) => {
    if (status === "At Min") {
      return <span className="px-3 py-1 rounded-full text-xs font-medium bg-yellow-100 text-yellow-800">At Min</span>;
    }
    return <span className="px-3 py-1 rounded-full text-xs font-medium bg-green-100 text-green-800">OK</span>;
  };
  
  const getComponentDisplay = (linkedComponents: SpareWithInventoryData['linkedComponents']): string => {
    if (linkedComponents.length === 0) return '-';
    if (linkedComponents.length === 1) return linkedComponents[0].componentName || linkedComponents[0].componentCode;
    return 'Multi-linked';
  };
  
  const [originalSpares] = useState<any[]>([]);
  
  const handleFieldChange = (index: number, field: string, value: string) => {
  };
  
  // Calculate visible spares based on expand state and pagination
  const totalSpares = sparesWithInventory.length;
  const totalPages = Math.ceil(totalSpares / ROWS_PER_PAGE);
  const visibleSpares = isTableExpanded 
    ? sparesWithInventory.slice((currentPage - 1) * ROWS_PER_PAGE, currentPage * ROWS_PER_PAGE)
    : sparesWithInventory.slice(0, COLLAPSED_ROWS);

  const spareColumnDefs = React.useMemo<ColDef[]>(() => {
    const header = (label: string, marker?: string, testId?: string) => () => (
      <span className="flex items-center" data-testid={testId}>
        {marker && <Marker id={marker} />} {label}
      </span>
    );
    const firstRowMarker = (rowIndex: number | null, marker: string) =>
      rowIndex === 0 ? <Marker id={marker} /> : null;

    const columns: ColDef[] = [
      {
        headerName: 'Part Code',
        minWidth: 145,
        flex: 1,
        headerComponent: header('Part Code', 'B7.E.2', 'B7.E.2'),
        valueGetter: ({ data }) => data?.spare?.partCode || '—',
        cellRenderer: ({ value, node }: any) => (
          <span className="text-blue-600 hover:underline">
            {firstRowMarker(node.rowIndex, 'B7.E.10')}{value}
          </span>
        ),
        tooltipValueGetter: ({ value }) => value,
      },
      {
        headerName: 'Part Name',
        minWidth: 220,
        flex: 1.6,
        headerComponent: header('Part Name', 'B7.E.3', 'B7.E.3'),
        valueGetter: ({ data }) => data?.spare?.partName || '—',
        cellRenderer: ({ value, node }: any) => (
          <span>{firstRowMarker(node.rowIndex, 'B7.E.11')}{value}</span>
        ),
        tooltipValueGetter: ({ value }) => value,
      },
      {
        headerName: 'Component',
        minWidth: 170,
        flex: 1.2,
        headerComponent: header('Component'),
        cellRenderer: ({ data }: any) =>
          data?.linkedComponents?.length > 1 ? (
            <span className="px-2 py-1 rounded text-xs font-medium bg-purple-100 text-purple-800">
              Multi-linked
            </span>
          ) : getComponentDisplay(data?.linkedComponents || []),
        tooltipValueGetter: ({ data }) => getComponentDisplay(data?.linkedComponents || []),
      },
      {
        headerName: 'Part Number',
        minWidth: 150,
        flex: 1,
        headerComponent: header('Part Number'),
        valueGetter: ({ data }) => data?.spare?.partNumber || '-',
        tooltipValueGetter: ({ value }) => value,
      },
      {
        headerName: 'Critical',
        minWidth: 120,
        flex: 0.8,
        headerComponent: header('Critical', 'B7.E.4', 'B7.E.4'),
        cellRenderer: ({ data, node }: any) => {
          const spare = data?.spare || {};
          const isCritical =
            spare.critical === 'Critical' ||
            spare.critical === 'Yes' ||
            spare.criticality === 'Yes';
          return (
            <span className="flex items-center">
              {firstRowMarker(node.rowIndex, 'B7.E.12')}
              {isCritical && (
                <span className="px-3 py-1 rounded-full text-xs font-medium bg-red-100 text-red-800 border border-red-300">
                  Critical
                </span>
              )}
            </span>
          );
        },
      },
      {
        headerName: 'Spare Category',
        minWidth: 150,
        flex: 0.9,
        headerComponent: header('Spare Category'),
        valueGetter: ({ data }) => {
          const category = data?.spare?.spareCategory || '';
          return spareCategoryOptions.find(option => option.value === category)?.label || category || '—';
        },
      },
      {
        headerName: 'ROB',
        minWidth: 100,
        flex: 0.65,
        headerComponent: header('ROB', 'B7.E.5', 'B7.E.5'),
        field: 'robTotal',
        cellRenderer: ({ value, node }: any) => (
          <span className="font-medium">{firstRowMarker(node.rowIndex, 'B7.E.13')}{value}</span>
        ),
      },
      {
        headerName: 'Min',
        minWidth: 100,
        flex: 0.65,
        headerComponent: header('Min', 'B7.E.6', 'B7.E.6'),
        valueGetter: ({ data }) => data?.spare?.min || 0,
        cellRenderer: ({ value, node }: any) => (
          <span>{firstRowMarker(node.rowIndex, 'B7.E.14')}{value}</span>
        ),
      },
      {
        headerName: 'Optimum Qty',
        minWidth: 115,
        flex: 0.7,
        headerComponent: header('Optimum Qty'),
        valueGetter: ({ data }) => data?.spare?.optimumQty ?? '—',
      },
      {
        headerName: 'Stock',
        minWidth: 120,
        flex: 0.8,
        headerComponent: header('Stock', 'B7.E.7', 'B7.E.7'),
        field: 'stockStatus',
        cellRenderer: ({ value, node }: any) => (
          <span className="flex items-center">
            {firstRowMarker(node.rowIndex, 'B7.E.15')}
            {getStockStatusBadge(value)}
          </span>
        ),
      },
      {
        headerName: 'Location',
        minWidth: 145,
        flex: 0.9,
        sortable: false,
        filter: false,
        headerComponent: header('Location', 'B7.E.8', 'B7.E.8'),
        cellRenderer: ({ data, node }: any) => (
          <span className="flex items-center">
            {firstRowMarker(node.rowIndex, 'B7.E.16')}
            <Popover>
              <PopoverTrigger asChild>
                <button
                  className="flex items-center gap-1 text-blue-600 hover:text-blue-800 hover:underline cursor-pointer"
                  data-testid={`location-popup-trigger-${node.rowIndex}`}
                >
                  <MapPin className="h-3.5 w-3.5" />
                  <span>View ({data.locations.length})</span>
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-72 p-0" align="start">
                <div className="p-3 border-b bg-gray-50">
                  <h4 className="font-semibold text-sm text-gray-800">Storage Locations</h4>
                </div>
                <div className="p-3 space-y-3">
                  {data.locations.length === 0 ? (
                    <div className="text-sm text-gray-500 text-center py-2">No locations assigned</div>
                  ) : data.locations.map((loc: any, locIdx: number) => (
                    <div key={loc.locationId} className={`flex items-center justify-between p-2 rounded-lg border ${locIdx === 0 ? 'bg-blue-50 border-blue-100' : 'bg-green-50 border-green-100'}`}>
                      <div className="flex items-center gap-2">
                        <div className={`w-2 h-2 rounded-full ${locIdx === 0 ? 'bg-blue-500' : 'bg-green-500'}`}></div>
                        <span className="text-sm font-medium text-gray-700">{loc.locationName}</span>
                      </div>
                      <div className="text-right">
                        <span className="text-sm font-bold text-gray-900">{loc.qty}</span>
                        <span className="text-xs text-gray-500 ml-1">units</span>
                      </div>
                    </div>
                  ))}
                  <div className="pt-2 border-t text-xs text-gray-500">
                    Total ROB: <span className="font-semibold text-gray-700">{data.robTotal}</span> units
                  </div>
                </div>
              </PopoverContent>
            </Popover>
          </span>
        ),
      },
      {
        headerName: 'Rotation',
        minWidth: 120,
        flex: 0.8,
        headerComponent: header('Rotation'),
        cellRenderer: ({ data }: any) => (
          <span className={`px-2 py-1 rounded-full text-xs font-medium ${
            data?.spare?.isRotationItem
              ? 'bg-blue-100 text-blue-800'
              : 'bg-gray-100 text-gray-600'
          }`}>
            {data?.spare?.isRotationItem ? 'Yes' : 'No'}
          </span>
        ),
      },
    ];

    if (FEATURES.IHM) {
      columns.push({
        headerName: 'IHM',
        minWidth: 95,
        flex: 0.6,
        headerComponent: header('IHM', 'B7.E.9', 'B7.E.9'),
        cellRenderer: ({ data, node }: any) => {
          const spare = data?.spare || {};
          return (
            <span className="flex items-center">
              {firstRowMarker(node.rowIndex, 'B7.E.17')}
              {(spare.ihmPresence === 'YES' || spare.ihm === 'Yes') ? (
                <span title="IHM Present"><AlertCircle className="h-4 w-4 text-red-500" /></span>
              ) : (spare.ihmPresence === 'NO' || spare.ihm === 'No') ? (
                <span title="No IHM"><CheckCircle className="h-4 w-4 text-green-500" /></span>
              ) : (
                <span title="IHM Unknown"><HelpCircle className="h-4 w-4 text-gray-400" /></span>
              )}
            </span>
          );
        },
      });
    }

    columns.push({
      headerName: 'Actions',
      minWidth: 110,
      maxWidth: 140,
      flex: 0.7,
      sortable: false,
      filter: false,
      headerComponent: header('Actions'),
      cellRenderer: ({ data }: any) => (
        <Button
          variant="ghost"
          size="sm"
          onClick={(event) => {
            event.stopPropagation();
            handleViewSpareDetails(data);
          }}
          data-testid={`view-spare-details-${data.spare.id}`}
        >
          <FileText className="h-4 w-4" />
        </Button>
      ),
    });

    return columns;
  }, [spareCategoryOptions]);
  
  if (!selectedComponent) {
    return <div className="text-sm text-gray-500">Select a component to view associated spares</div>;
  }
  if (sparesLoadError || vesselComponentsError) return <ComponentLoadErrors failures={[["Spares", sparesLoadError], ["Component Register", vesselComponentsError]]} />;
  
  return (
    <div>
      <WOAgGridTable
        columnDefs={spareColumnDefs}
        rowData={visibleSpares}
        loading={sparesLoading}
        domLayout="autoHeight"
        height="auto"
        rowHeight={48}
        headerHeight={44}
        noRowsMessage="No spare parts linked to this component — navigate to the Spares module to manage inventory"
        testId="component-spares-grid"
        getRowId={({ data }) => String(data.spare.id || data.spare.suuid || data.spare.partCode)}
        getRowClass={() => 'cursor-pointer'}
        onRowClicked={({ data, event }) => {
          const target = event?.target as HTMLElement | null;
          if (target?.closest('button, [role=\"dialog\"]')) return;
          if (data) handleViewSpareDetails(data);
        }}
      />
      
      {/* Expand/Collapse and Pagination Controls */}
      {totalSpares > COLLAPSED_ROWS && (
        <div className="flex items-center justify-between mt-3 pt-3 border-t border-gray-100">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setIsTableExpanded(!isTableExpanded);
              setCurrentPage(1);
            }}
            className="text-xs text-blue-600 hover:text-blue-800"
            data-testid="btn-expand-spares"
          >
            {isTableExpanded ? (
              <>
                <Minimize2 className="h-3 w-3 mr-1" />
                Collapse ({totalSpares} total)
              </>
            ) : (
              <>
                <Expand className="h-3 w-3 mr-1" />
                Show All ({totalSpares} spares)
              </>
            )}
          </Button>
          
          {isTableExpanded && totalPages > 1 && (
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="icon"
                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                data-testid="btn-prev-page-spares"
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="text-xs text-gray-600">
                Page {currentPage} of {totalPages}
              </span>
              <Button
                variant="outline"
                size="icon"
                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                data-testid="btn-next-page-spares"
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          )}
        </div>
      )}
      {/* Spare Details Dialog (E1) */}
      <Dialog open={spareDetailsOpen} onOpenChange={setSpareDetailsOpen}>
        <DialogContent className="sm:max-w-[700px] max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Package className="h-5 w-5" />
              Spare Part Details
              {selectedSpareDetails && selectedSpareDetails.linkedComponents.length > 1 && (
                <span className="ml-2 px-2 py-1 rounded text-xs font-medium bg-purple-100 text-purple-800">Multi-linked</span>
              )}
            </DialogTitle>
          </DialogHeader>
          {selectedSpareDetails && (
            <div className="space-y-6 pt-4">
              {/* Basic Information */}
              <div className="space-y-4">
                <h4 className="text-sm font-semibold text-gray-700 border-b pb-2">Basic Information</h4>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label className="text-xs text-gray-500">Part Code</Label>
                    <p className="text-sm font-medium" data-testid="spare-details-part-code">{selectedSpareDetails.spare.partCode}</p>
                  </div>
                  <div>
                    <Label className="text-xs text-gray-500">Part Name</Label>
                    <p className="text-sm font-medium" data-testid="spare-details-part-name">{selectedSpareDetails.spare.partName}</p>
                  </div>
                  <div>
                    <Label className="text-xs text-gray-500">Part Number</Label>
                    <p className="text-sm font-medium" data-testid="spare-details-part-number">{selectedSpareDetails.spare.partNumber || '-'}</p>
                  </div>
                  <div>
                    <Label className="text-xs text-gray-500">Spare Category</Label>
                    <p className="text-sm font-medium" data-testid="spare-details-category">
                      {spareCategoryOptions.find(option => option.value === selectedSpareDetails.spare.spareCategory)?.label || selectedSpareDetails.spare.spareCategory || '-'}
                    </p>
                  </div>
                  <div>
                    <Label className="text-xs text-gray-500">Optimum Qty</Label>
                    <p className="text-sm font-medium" data-testid="spare-details-optimum-qty">
                      {selectedSpareDetails.spare.optimumQty ?? '-'}
                    </p>
                  </div>
                  <div>
                    <Label className="text-xs text-gray-500">Unit</Label>
                    <p className="text-sm font-medium">{selectedSpareDetails.spare.unit || '-'}</p>
                  </div>
                  <div>
                    <Label className="text-xs text-gray-500">Maker</Label>
                    <p className="text-sm font-medium">{selectedSpareDetails.spare.maker || '-'}</p>
                  </div>
                  <div>
                    <Label className="text-xs text-gray-500">Maker Reference</Label>
                    <p className="text-sm font-medium">{selectedSpareDetails.spare.makerReference || '-'}</p>
                  </div>
                  <div>
                    <Label className="text-xs text-gray-500">Drawing Number</Label>
                    <p className="text-sm font-medium">{selectedSpareDetails.spare.drawingNo || '-'}</p>
                  </div>
                  <div>
                    <Label className="text-xs text-gray-500">Critical</Label>
                    <p className="text-sm font-medium">
                      {(selectedSpareDetails.spare.critical === 'Critical' || selectedSpareDetails.spare.critical === 'Yes' || selectedSpareDetails.spare.criticality === 'Yes') ? (
                        <span className="px-2 py-1 rounded text-xs font-medium bg-red-100 text-red-800">Critical</span>
                      ) : (
                        'No'
                      )}
                    </p>
                  </div>
                  <div>
                    <Label className="text-xs text-gray-500">Rotation Item</Label>
                    <p className="text-sm font-medium">
                      <span className={`px-2 py-1 rounded text-xs font-medium ${
                        selectedSpareDetails.spare.isRotationItem
                          ? 'bg-blue-100 text-blue-800'
                          : 'bg-gray-100 text-gray-600'
                      }`} data-testid="spare-details-rotation-item">
                        {selectedSpareDetails.spare.isRotationItem ? 'Yes' : 'No'}
                      </span>
                    </p>
                  </div>
                </div>
              </div>

              {/* Linked Components */}
              <div className="space-y-3">
                <h4 className="text-sm font-semibold text-gray-700 border-b pb-2">Linked Components ({selectedSpareDetails.linkedComponents.length})</h4>
                {selectedSpareDetails.linkedComponents.length === 0 ? (
                  <p className="text-sm text-gray-500">No components linked</p>
                ) : (
                  <div className="space-y-2">
                    {selectedSpareDetails.linkedComponents.map((comp, idx) => (
                      <div key={comp.componentId} className="flex items-center justify-between p-2 bg-gray-50 rounded border">
                        <div>
                          <span className="text-sm font-medium">{comp.componentName || comp.componentCode}</span>
                          <span className="ml-2 text-xs text-gray-500">{comp.componentCode}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Stock & Inventory */}
              <div className="space-y-3">
                <h4 className="text-sm font-semibold text-gray-700 border-b pb-2">Stock & Inventory</h4>
                <div className="grid grid-cols-3 gap-4">
                  <div className="p-3 bg-blue-50 rounded-lg text-center">
                    <p className="text-2xl font-bold text-blue-800">{selectedSpareDetails.robTotal}</p>
                    <p className="text-xs text-blue-600">Total ROB</p>
                  </div>
                  <div className="p-3 bg-gray-50 rounded-lg text-center">
                    <p className="text-2xl font-bold text-gray-800">{selectedSpareDetails.spare.min || 0}</p>
                    <p className="text-xs text-gray-600">Minimum Level</p>
                  </div>
                  <div className="p-3 rounded-lg text-center" style={{ backgroundColor: selectedSpareDetails.stockStatus === 'OK' ? '#dcfce7' : '#fef9c3' }}>
                    <p className="text-lg font-bold" style={{ color: selectedSpareDetails.stockStatus === 'OK' ? '#166534' : '#854d0e' }}>{selectedSpareDetails.stockStatus}</p>
                    <p className="text-xs" style={{ color: selectedSpareDetails.stockStatus === 'OK' ? '#15803d' : '#a16207' }}>Stock Status</p>
                  </div>
                </div>

                {/* Location Breakdown */}
                <div className="mt-4">
                  <h5 className="text-xs font-medium text-gray-600 mb-2">Stock by Location</h5>
                  {selectedSpareDetails.locations.length === 0 ? (
                    <p className="text-sm text-gray-500">No location stock data available</p>
                  ) : (
                    <div className="space-y-2">
                      {selectedSpareDetails.locations.map((loc, idx) => (
                        <div key={loc.locationId} className={`flex items-center justify-between p-2 rounded border ${idx === 0 ? 'bg-blue-50 border-blue-200' : 'bg-green-50 border-green-200'}`}>
                          <div className="flex items-center gap-2">
                            <MapPin className="h-4 w-4 text-gray-500" />
                            <span className="text-sm font-medium">{loc.locationName}</span>
                          </div>
                          <span className="text-sm font-bold">{loc.qty} units</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Additional Info */}
              {FEATURES.IHM && (selectedSpareDetails.spare.ihmPresence || selectedSpareDetails.spare.ihm) && (
                <div className="space-y-3">
                  <h4 className="text-sm font-semibold text-gray-700 border-b pb-2">IHM Information</h4>
                  <div className="flex items-center gap-2 p-3 rounded-lg bg-gray-50">
                    {(selectedSpareDetails.spare.ihmPresence === 'YES' || selectedSpareDetails.spare.ihm === 'Yes') ? (
                      <>
                        <AlertCircle className="h-5 w-5 text-red-500" />
                        <span className="text-sm text-red-700">This spare contains hazardous materials (IHM)</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle className="h-5 w-5 text-green-500" />
                        <span className="text-sm text-green-700">No hazardous materials (IHM compliant)</span>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* Remarks */}
              {selectedSpareDetails.spare.remarks && (
                <div className="space-y-3">
                  <h4 className="text-sm font-semibold text-gray-700 border-b pb-2">Remarks</h4>
                  <p className="text-sm text-gray-700 bg-gray-50 p-3 rounded">{selectedSpareDetails.spare.remarks}</p>
                </div>
              )}

              <div className="flex justify-end pt-4 border-t">
                <Button variant="outline" onClick={() => setSpareDetailsOpen(false)} data-testid="close-spare-details">
                  Close
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

const DrawingsAndManualsSection: React.FC<{ selectedComponent: ComponentNode | null }> = ({ selectedComponent }) => {
  const { canViewDocument, canDownloadDocument } = useAuth();
  const { toast } = useToast();
  const { isShip } = useSyncInstanceInfo();
  const { canEdit } = usePermissions();
  const canUpload = canEdit("pms-components");

  const MAX_FILES_PER_TYPE = 5;
  const [uploadingDocType, setUploadingDocType] = useState<string | null>(null);
  const [activeDocId, setActiveDocId] = useState<number | null>(null);
  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  useEffect(() => {
    if (activeDocId === null) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('[data-doc-popup]')) {
        setActiveDocId(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [activeDocId]);

  const documentTypes = [
    { id: "1", type: "Equipment Drawing", fileType: "Drawing" },
    { id: "2", type: "Maintenance Manual", fileType: "Manual" },
    { id: "3", type: "Installation Guide", fileType: "Manual" },
    { id: "4", type: "Trouble shooting Guide", fileType: "Manual" },
  ];

  const { data: documents = [], isLoading, refetch: refetchDocuments, error: documentsLoadError } = useQuery<any[]>({
    queryKey: ['/technical/api/component-documents', selectedComponent?.actualId],
    queryFn: async () => {
      if (!selectedComponent?.actualId) return [];
      const response = await fetch(`/technical/api/component-documents/${selectedComponent.actualId}`, {
        credentials: 'include',
      });
      if (!response.ok) {
        throw await componentResponseError(response);
      }
      return response.json();
    },
    enabled: !!selectedComponent?.actualId,
  });

  const viewableDocuments = documents.filter((doc: any) => canViewDocument(doc));

  const getDocumentsForType = (typeName: string): any[] =>
    viewableDocuments.filter(
      (doc: any) =>
        doc.notes?.toLowerCase() === typeName.toLowerCase()
    );

  const handleUploadClick = (docType: string) => {
    fileInputRefs.current[docType]?.click();
  };

  const handleFileSelected = async (
    event: React.ChangeEvent<HTMLInputElement>,
    docType: string,
    fileType: string
  ) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;
    if (!selectedComponent?.actualId) {
      toast({ title: "Document Upload Failed", description: "Select a component before uploading documents.", variant: "destructive" });
      return;
    }

    const existingDocs = getDocumentsForType(docType);
    const slotsAvailable = MAX_FILES_PER_TYPE - existingDocs.length;
    if (slotsAvailable <= 0) {
      toast({
        title: "Document Upload Blocked",
        description: `Maximum ${MAX_FILES_PER_TYPE} documents for ${docType}. Delete an existing document first.`,
        variant: "destructive",
      });
      event.target.value = '';
      return;
    }

    const validTypes = [
      'application/pdf',
      'image/jpeg',
      'image/jpg',
      'image/png',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/msword',
    ];
    const maxSize = 25 * 1024 * 1024;

    const validFiles: File[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!validTypes.includes(file.type)) {
        toast({
          title: "Document Upload Failed",
          description: `"${file.name}" was skipped. Upload a PDF, Word (.doc or .docx), JPEG, or PNG file.`,
          variant: "destructive",
        });
        continue;
      }
      if (file.size > maxSize) {
        toast({
          title: "Document Upload Failed",
          description: `"${file.name}" exceeds 25 MB and was skipped. Choose a smaller file.`,
          variant: "destructive",
        });
        continue;
      }
      validFiles.push(file);
    }

    if (validFiles.length === 0) {
      event.target.value = '';
      return;
    }

    const filesToUpload = validFiles.slice(0, slotsAvailable);
    if (validFiles.length > slotsAvailable) {
      toast({
        title: "Document Upload — Some Files Skipped",
        description: `Only ${slotsAvailable} slot(s) remaining for ${docType}. ${validFiles.length - slotsAvailable} file(s) were not uploaded.`,
        variant: "destructive",
      });
    }

    setUploadingDocType(docType);
    let successCount = 0;
    let failCount = 0;
    let cleanCount = 0;
    try {
      for (const file of filesToUpload) {
        const feedback = beginUploadScanFeedback(toast, isShip, file.name);
        try {
          const formData = new FormData();
          formData.append('file', file);
          formData.append('componentId', selectedComponent.actualId);
          formData.append('componentCode', selectedComponent.code);
          formData.append('vesselCode', selectedComponent.vesselCode || selectedComponent.vesselId || '');
          formData.append('fileName', `${docType} - ${file.name}`);
          formData.append('fileType', fileType);
          formData.append('version', '1.0');
          formData.append('canShipView', 'true');
          formData.append('canShipDownload', 'true');
          formData.append('notes', docType);

          const response = await fetch('/technical/api/component-documents', {
            method: 'POST',
            credentials: 'include',
            body: formData,
          });

          if (!response.ok) {
            throw await componentResponseError(response);
          }
          feedback.complete(response);
          if (hasCleanFileScan(response)) cleanCount++;
          successCount++;
        } catch (err: any) {
          failCount++;
          toast({
            title: "Document Upload Failed",
            description: `"${file.name}": ${componentErrorDescription(err, "The document could not be uploaded. Try again.")}`,
            variant: "destructive",
          });
        } finally { feedback.dismiss(); }
      }

      if (successCount > 0) {
        if (cleanCount !== successCount) toast({
          title: "Documents Uploaded",
          description: `${successCount} file(s) uploaded successfully for ${docType}.`,
        });
        refetchDocuments();
      }
    } finally {
      setUploadingDocType(null);
      if (event.target) {
        event.target.value = '';
      }
    }
  };

  const handleViewDocument = async (docId: number) => {
    try {
      await downloadComponentDocument(`/technical/api/component-documents/${docId}/download`);
    } catch (error) {
      toast({
        title: "Document Open Failed",
        description: `${documents.find(doc => doc.id === docId)?.fileName || "Document"}: ${componentErrorDescription(error, "The document could not be opened. Refresh the document list and try again.")}`,
        variant: "destructive",
      });
    }
  };

  const handleDeleteDocument = async (docId: number, docName: string) => {
    if (!confirm(`Are you sure you want to delete "${docName}"?`)) return;
    try {
      const response = await fetch(`/technical/api/component-documents/${docId}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (!response.ok) throw await componentResponseError(response);
      toast({ title: "Document Deleted", description: `${docName} has been deleted.` });
      refetchDocuments();
    } catch (error: any) {
      toast({ title: "Document Deletion Failed", description: `${docName}: ${componentErrorDescription(error, "The document could not be deleted. Try again.")}`, variant: "destructive" });
    }
  };

  const formatFileSize = (bytes: number): string => {
    if (!bytes) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const getFileIcon = (fileName: string) => {
    const ext = fileName.split('.').pop()?.toLowerCase() || '';
    if (['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp'].includes(ext)) return <ImageIcon className="h-5 w-5" />;
    if (['pdf'].includes(ext)) return <FileText className="h-5 w-5" />;
    if (['xls', 'xlsx'].includes(ext)) return <FileSpreadsheet className="h-5 w-5" />;
    return <Paperclip className="h-5 w-5" />;
  };

  if (!selectedComponent) {
    return <div className="text-sm text-gray-500">Select a component to view documents</div>;
  }

  if (isLoading) {
    return <div className="text-sm text-gray-500">Loading documents...</div>;
  }
  if (documentsLoadError) return <ComponentLoadErrors failures={[["Documents", documentsLoadError]]} />;

  return (
    <div className="space-y-1">
      {documentTypes.map((docType) => {
        const existingDocs = getDocumentsForType(docType.type);
        const isUploading = uploadingDocType === docType.type;
        const canAddMore = existingDocs.length < MAX_FILES_PER_TYPE;
        return (
          <div key={docType.id} className="flex items-center py-3 border-b border-gray-100" data-testid={`row-document-${docType.id}`}>
            <span className="text-sm text-gray-700 shrink-0 w-[180px]">{docType.type}</span>
            <div className="flex items-center gap-1 flex-1 min-w-0 justify-end mr-2 flex-wrap">
              {existingDocs.map((doc: any) => (
                <div
                  key={doc.id}
                  className="relative"
                  data-doc-popup
                  data-testid={`doc-icon-${doc.id}`}
                  onClick={(e) => { e.stopPropagation(); setActiveDocId(activeDocId === doc.id ? null : doc.id); }}
                >
                  <div className={`p-1.5 rounded border cursor-pointer transition-colors ${activeDocId === doc.id ? 'bg-blue-50 border-blue-300 text-blue-600' : 'border-gray-200 bg-gray-50 text-gray-500 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-600'}`}>
                    {getFileIcon(doc.fileName)}
                  </div>
                  {activeDocId === doc.id && (
                    <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 flex flex-col items-start bg-white rounded-lg shadow-lg border border-gray-200 p-2 z-50 min-w-[180px]" data-doc-popup>
                      <span className="text-xs text-gray-700 font-medium truncate max-w-[170px] mb-1" title={doc.fileName}>{doc.fileName}</span>
                      <span className="text-[10px] text-gray-400 mb-2">{formatFileSize(doc.fileSize)}</span>
                      <div className="flex items-center gap-1 w-full">
                        <Button variant="outline" size="sm" className="h-7 text-xs flex-1" onClick={(e) => { e.stopPropagation(); handleViewDocument(doc.id); }} data-testid={`btn-view-document-${doc.id}`}>
                          <Eye className="h-3.5 w-3.5 mr-1" /> Preview
                        </Button>
                        {canUpload && (
                          <Button variant="outline" size="sm" className="h-7 text-xs text-red-500 hover:text-red-700 hover:border-red-300" onClick={(e) => { e.stopPropagation(); handleDeleteDocument(doc.id, doc.fileName); }} data-testid={`btn-delete-document-${doc.id}`}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {canUpload && canAddMore && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleUploadClick(docType.type)}
                    disabled={uploadingDocType !== null}
                    data-testid={`btn-upload-document-${docType.id}`}
                  >
                    {isUploading ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Upload className="h-4 w-4 mr-1" />}
                    Upload
                  </Button>
                  <input
                    type="file"
                    ref={(el) => { fileInputRefs.current[docType.type] = el; }}
                    onChange={(e) => handleFileSelected(e, docType.type, docType.fileType)}
                    className="hidden"
                    multiple
                    accept=".pdf,.doc,.docx,.jpg,.jpeg,.png"
                  />
                </>
              )}
              <span className="text-xs text-gray-400">{existingDocs.length}/{MAX_FILES_PER_TYPE}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
};

const RequisitionsSection: React.FC<{ selectedComponent: ComponentNode | null }> = ({ selectedComponent }) => {
  // Fetch requisitions for the selected component
  const { data: requisitions = [], isLoading, error: requisitionsLoadError } = useQuery<any[]>({
    queryKey: [`/technical/api/component-requisitions/${selectedComponent?.id}`],
    enabled: !!selectedComponent?.id,
  });
  
  if (!selectedComponent) {
    return <div className="text-sm text-gray-500">Select a component to view requisitions</div>;
  }
  
  if (isLoading) {
    return <div className="text-sm text-gray-500">Loading requisitions...</div>;
  }
  if (requisitionsLoadError) return <ComponentLoadErrors failures={[["Requisitions", requisitionsLoadError]]} />;
  
  if (requisitions.length === 0) {
    return (
      <div className="text-center py-8">
        <div className="text-gray-400 text-sm">
          Feature coming soon
        </div>
      </div>
    );
  }
  
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between mb-4">
        <div className="text-sm text-gray-600">
          <span className="font-semibold">{requisitions.length}</span> requisition(s)
        </div>
      </div>
      
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-200">
              <th className="text-left py-2 px-3 font-medium text-gray-600">Req. No</th>
              <th className="text-left py-2 px-3 font-medium text-gray-600">Item/Service</th>
              <th className="text-left py-2 px-3 font-medium text-gray-600">Qty</th>
              <th className="text-left py-2 px-3 font-medium text-gray-600">Raised On</th>
              <th className="text-left py-2 px-3 font-medium text-gray-600">Priority</th>
              <th className="text-left py-2 px-3 font-medium text-gray-600">Status</th>
            </tr>
          </thead>
          <tbody>
            {requisitions.map((req, index) => (
              <tr key={index} className="border-b border-gray-100">
                <td className="py-3 px-3 text-gray-900 font-medium">{req.requisitionNo}</td>
                <td className="py-3 px-3 text-gray-900">{req.itemOrService}</td>
                <td className="py-3 px-3 text-gray-900">{req.quantity} {req.uom}</td>
                <td className="py-3 px-3 text-gray-900">{formatComponentDate(req.raisedOn, "")}</td>
                <td className="py-3 px-3">
                  <span className={`px-2 py-1 rounded-full text-xs font-medium ${
                    req.priority === 'Urgent' ? 'bg-red-100 text-red-800' : 'bg-gray-100 text-gray-800'
                  }`}>
                    {req.priority}
                  </span>
                </td>
                <td className="py-3 px-3">
                  <span className={`px-2 py-1 rounded-full text-xs font-medium ${
                    req.status === 'Delivered On Board' ? 'bg-green-100 text-green-800' :
                    req.status === 'PO Raised' ? 'bg-blue-100 text-blue-800' :
                    req.status === 'Draft' ? 'bg-gray-100 text-gray-800' :
                    'bg-yellow-100 text-yellow-800'
                  }`}>
                    {req.status}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

const Components: React.FC = () => {
  const [searchTerm, setSearchTerm] = useState("");
  const [criticalFilter, setCriticalFilter] = useState("all");
  const [departmentFilter, setDepartmentFilter] = useState("all");
  const [selectedComponent, setSelectedComponent] = useState<ComponentNode | null>(null);
  const [expandedNodes, setExpandedNodes] = useState<Set<string>>(new Set());
  const [expandedSections, setExpandedSections] = useState<Set<string>>(new Set(DEFAULT_COMPONENT_SECTIONS));
  const [isComponentFormOpen, setIsComponentFormOpen] = useState(false);
  const [editingComponentId, setEditingComponentId] = useState<string | null>(null);
  const [editingComponentCode, setEditingComponentCode] = useState<string | null>(null);
  const [showReviewDrawer, setShowReviewDrawer] = useState(false);
  const [showModifySubmitFooter, setShowModifySubmitFooter] = useState(false);
  const [isEditMode, setIsEditMode] = useState(false);
  const [editTreeData, setEditTreeData] = useState<ComponentNode[]>([]);
  const [dragSourceCode, setDragSourceCode] = useState<string | null>(null);
  const [dragSourceParent, setDragSourceParent] = useState<string | null | undefined>(null);
  const [dragOverCode, setDragOverCode] = useState<string | null>(null);
  const [isSavingSortOrder, setIsSavingSortOrder] = useState(false);
  const [modifiedComponentData, setModifiedComponentData] = useState<any>(null);
  const [originalComponentData, setOriginalComponentData] = useState<any>(null);
  const [showAddEditFullPage, setShowAddEditFullPage] = useState(false);
  
  // Preview changes mode state
  const [isPreviewMode, setIsPreviewMode] = useState(false);
  const [changeRequestData, setChangeRequestData] = useState<any>(null);
  const [previewChanges, setPreviewChanges] = useState<any[]>([]);
  
  const { isChangeRequestMode, exitChangeRequestMode } = useChangeRequest();
  const { isChangeMode, changeRequestTitle, changeRequestCategory, setOriginalSnapshot, collectDiff, getDiffs, reset } = useChangeMode();
  const [location, setLocation] = useLocation();
  const { toast } = useToast();
  const { vesselId, setVesselId, pickerVessels, myVesselsEmpty } = useVessel();
  const { data: vessels = [] } = useVessels();
  const { options: departmentMasterOptions, items: departmentMasterItems } = useMasterListOptions('department');
  const { isSailAdmin, isClientAdmin, isVessel, isHeadOfDept, isExternal } = useUIRole();
  const { isOfficeUser } = useAuth();
  const { resolvedUserName } = useResolvedUserName();
  const { canViewMenu, canCreate: canCreatePerm, canEdit: canEditPerm, canDelete: canDeletePerm } = usePermissions();
  const canCreateComponent = canCreatePerm("pms-components");
  const canEditComponent = canEditPerm("pms-components");
  const canDeleteComponent = canDeletePerm("pms-components");
  const canViewDefects = canViewMenu("defects-active");

  const selectedComponentDbId = selectedComponent?.actualId || selectedComponent?.id || null;
  const {
    data: componentDefects = [],
    isLoading: isLoadingComponentDefects,
    error: componentDefectsError,
  } = useComponentDefects(vesselId, selectedComponentDbId, canViewDefects);
  
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [validationErrorDialogOpen, setValidationErrorDialogOpen] = useState(false);
  const [validationErrorMessage, setValidationErrorMessage] = useState('');
  const [validationErrorTitle, setValidationErrorTitle] = useState('Component Deletion Blocked');
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const componentTreeScrollRef = useRef<HTMLDivElement>(null);
  const hydratedViewStateVesselRef = useRef<string | null>(null);
  const pendingTreeScrollTopRef = useRef<number | null>(null);
  
  const prevVesselIdRef = React.useRef(vesselId);
  React.useEffect(() => {
    if (prevVesselIdRef.current !== vesselId) {
      setSelectedComponent(null);
      setExpandedNodes(new Set());
      setExpandedSections(new Set(DEFAULT_COMPONENT_SECTIONS));
      setSearchTerm("");
      setCriticalFilter("all");
      setDepartmentFilter("all");
      setEditingComponentId(null);
      setEditingComponentCode(null);
      setShowAddEditFullPage(false);
      setShowReviewDrawer(false);
      hydratedViewStateVesselRef.current = null;
      pendingTreeScrollTopRef.current = null;
      prevVesselIdRef.current = vesselId;
    }
  }, [vesselId]);
  
  // Fetch components from API and build tree
  const { data: fetchedComponents = [], isLoading: isLoadingComponents, error: registerLoadError } = useQuery<any[]>({
    queryKey: [`/technical/api/components/${vesselId}`],
    enabled: !!vesselId && vesselId !== 'all' && vesselId !== 'my',
  });
  
  const deleteMutation = useMutation({
    mutationFn: async ({ componentId }: { componentId: string }) => {
      const response = await fetch(`/technical/api/components/${componentId}`, {
        method: 'DELETE',
      });
      const data = await response.clone().json().catch(() => ({}));
      if (!response.ok) {
        const error: any = await componentResponseError(response);
        error.code = data?.code;
        error.activeChildrenCount = data?.activeChildrenCount;
        error.activeJobsCount = data?.activeJobsCount;
        error.linkedSparesCount = data?.linkedSparesCount;
        throw error;
      }
      return data;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: [`/technical/api/components/${vesselId}`] });
      setDeleteDialogOpen(false);
      setPendingDeleteId(null);
      setSelectedComponent(null);
      toast({
        title: "Component deleted",
        description: data.message || "The component has been deleted and retained for audit history.",
      });
    },
    onError: (error: any) => {
      setDeleteDialogOpen(false);
      let message = componentErrorDescription(error, "The component could not be deleted. Refresh the register and try again.");
      if (error.code === 'ACTIVE_CHILDREN') {
        message = `This component has ${error.activeChildrenCount ?? ''} active child component(s). Please deactivate the child components first before deleting this component.`;
      } else if (error.code === 'ACTIVE_JOBS') {
        message = `This component cannot be deleted because it has ${error.activeJobsCount ?? ''} active Job(s) linked to it. Please deactivate or delete all linked Jobs first.`;
      } else if (error.code === 'ACTIVE_SPARES' || error.code === 'LINKED_SPARES') {
        message = `This component cannot be deleted because it has ${error.linkedSparesCount ?? ''} active Spare(s) linked to it. Please deactivate or delete all linked Spares first.`;
      }
      setValidationErrorMessage(message);
      setValidationErrorTitle(['ACTIVE_CHILDREN', 'ACTIVE_JOBS', 'ACTIVE_SPARES', 'LINKED_SPARES'].includes(error.code)
        ? "Component Deletion Blocked" : "Component Deletion Failed");
      setValidationErrorDialogOpen(true);
    },
  });

  const handleDeleteComponent = () => {
    if (!selectedComponent?.actualId) return;
    setPendingDeleteId(selectedComponent.actualId);
    setDeleteDialogOpen(true);
  };

  const confirmDelete = () => {
    if (!pendingDeleteId) return;
    deleteMutation.mutate({ componentId: pendingDeleteId });
  };

  const handleExportComponents = useCallback(() => {
    if (registerLoadError) {
      toast({ title: "Component Export Failed", description: componentErrorDescription(registerLoadError, "The component register could not be loaded. Refresh and try exporting again."), variant: "destructive" });
      return;
    }
    try {
    if (!fetchedComponents || fetchedComponents.length === 0) {
      toast({ title: "Component Export Failed", description: "There are no components to export for the current selection.", variant: "destructive" });
      return;
    }

    const toBoolYesNo = (val: any): string => {
      if (val == null || val === '') return '';
      if (typeof val === 'boolean') return val ? 'Yes' : 'No';
      const s = String(val).toLowerCase().trim();
      if (s === 'true' || s === 'yes' || s === '1') return 'Yes';
      if (s === 'false' || s === 'no' || s === '0') return 'No';
      return String(val);
    };

    const idToCodeMap = new Map<string, string>();
    fetchedComponents.forEach((comp: any) => {
      const code = comp.componentCode || comp.code || '';
      if (comp.id || comp.cuuid) {
        idToCodeMap.set(comp.id || comp.cuuid, code);
      }
    });

    const resolveParentCode = (comp: any): string => {
      const parentRef = comp.parentId || comp.parentComponent || '';
      if (!parentRef) return '';
      if (idToCodeMap.has(parentRef)) return idToCodeMap.get(parentRef) || parentRef;
      return parentRef;
    };

    const exportData = fetchedComponents.map((comp: any) => ({
      'Fleet Equipment Code': comp.fleetEquipmentCode || '',
      'Fleet Equipment Name': comp.fleetEquipmentName || '',
      'Parent Component Code': resolveParentCode(comp),
      'Component Code': comp.componentCode || comp.code || '',
      'Component Name': comp.name || comp.componentName || '',
      'Component Category': comp.componentCategory || comp.category || '',
      'Maker': comp.maker || '',
      'Maker Code': comp.makerCode || '',
      'Model': comp.model || '',
      'Model Code': comp.modelCode || '',
      'Serial No': comp.serialNo || '',
      'Drawing No': comp.drawingNo || '',
      'Location': comp.location || '',
      'Criticality': toBoolYesNo(comp.critical),
      'Condition Based': toBoolYesNo(comp.conditionBased),
      'Installation Date': comp.installationDate || '',
      'Commissioned Date': comp.commissionedDate || '',
      'Rating': comp.rating || '',
      'Equipment / System Department': comp.eqptSystemDept || comp.deptCategory || comp.department || '',
      'Class item': comp.classItem || '',
      'IS Active': toBoolYesNo(comp.isActive),
      'Vessel Code': comp.vesselCode || '',
      'IS Parent': toBoolYesNo(comp.isParent),
      'Notes': comp.notes || '',
      'RH Counter Type': comp.rhCounterType || '',
      'RH Counter Source': comp.rhCounterSource || '',
      'Running Hours': comp.runningHours || comp.currentCumulativeRH || '',
      'Last Updated': comp.lastUpdated || comp.updatedAt || '',
    }));

    const ws = XLSX.utils.json_to_sheet(exportData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Vessel_Component');

    const timestamp = new Date().toISOString().slice(0, 10);
    const filename = `components_export_${timestamp}.xlsx`;
    XLSX.writeFile(wb, filename);

    toast({ title: "Export Successful", description: `Exported ${exportData.length} components to ${filename}` });
    } catch (error) {
      toast({ title: "Component Export Failed", description: componentErrorDescription(error, "The component export file could not be created. Try again."), variant: "destructive" });
    }
  }, [fetchedComponents, registerLoadError, toast]);

  // Build component tree from fetched data
  const componentTreeData = React.useMemo(() => {
    console.log('[TREE] Building tree from', fetchedComponents.length, 'components');
    
    // Create a fresh clone of fetched components to avoid mutating React Query cache
    const clonedComponents = fetchedComponents.map(comp => ({ ...comp }));
    
    // Start with the 8 hardcoded main categories (specification-compliant names)
    const mainCategories: ComponentNode[] = [
      { id: "1", code: "1", name: "1 Ship General", children: [] },
      { id: "2", code: "2", name: "2 Hull", children: [] },
      { id: "3", code: "3", name: "3 Equipment for Cargo", children: [] },
      { id: "4", code: "4", name: "4 Ship's Equipment", children: [] },
      { id: "5", code: "5", name: "5 Equipment for Crew & Passengers", children: [] },
      { id: "6", code: "6", name: "6 Machinery Main Components", children: [] },
      { id: "7", code: "7", name: "7 Systems for Machinery Main Components", children: [] },
      { id: "8", code: "8", name: "8 Ship Common Systems", children: [] }
    ];
    
    if (!clonedComponents || clonedComponents.length === 0) {
      return mainCategories;
    }
    
    // Build a map for quick lookup
    const componentMap = new Map<string, ComponentNode>();
    
    // First, add all main categories to the map
    mainCategories.forEach(cat => {
      componentMap.set(cat.code, cat);
    });
    
    // Convert fetched components to ComponentNode format and add to map
    // Skip main categories (1-8) as they're already in the map from hardcoded mainCategories
    clonedComponents.forEach((comp: any) => {
      const code = comp.componentCode || comp.id;
      // Skip if this is a main category (single digit 1-8) - already in map
      if (code.match(/^[1-8]$/)) {
        return;
      }
      const node: ComponentNode = {
        ...comp,  // Include all component data FIRST
        id: code,  // Override with componentCode for tree display
        code: code,  // Override with componentCode
        actualId: comp.cuuid || comp.id,  // Preserve the actual database UUID (cuuid) for API calls
        name: comp.name,
        critical: comp.critical === "Yes" || comp.critical === true,  // Normalize to boolean
        children: []
      };
      componentMap.set(node.code, node);
    });
    
    // Build parent-child relationships
    clonedComponents.forEach((comp: any) => {
      const code = comp.componentCode || comp.id;
      const node = componentMap.get(code);
      
      if (!node) return;
      
      let placed = false;
      
      if (comp.parentId) {
        // Has explicit parent ID - use it
        // First try parentId as componentCode
        let parent = componentMap.get(comp.parentId);
        
        // If not found, parentId might be a storage ID - search by matching componentCode
        if (!parent) {
          // Search for component whose code matches parentId OR whose original id matches parentId
          const parentComp = clonedComponents.find((c: any) => 
            c.id === comp.parentId || c.componentCode === comp.parentId
          );
          if (parentComp) {
            parent = componentMap.get(parentComp.componentCode || parentComp.id);
          }
          if (!parent) {
            console.log(`⚠️ Parent not found for component ${code}, parentId: ${comp.parentId}`);
          }
        }
        
        if (parent) {
          if (!parent.children) {
            parent.children = [];
          }
          parent.children.push(node);
          placed = true;
        }
        // If parent not found, fall through to category-based placement
      }
      
      if (!placed) {
        // No parent ID - determine category from code prefix
        let categoryCode = code.split('.')[0];
        
        // If the code prefix isn't a valid category (1-8), try the first character
        if (!componentMap.get(categoryCode) || !categoryCode.match(/^[1-8]$/)) {
          const firstChar = code.charAt(0);
          if (firstChar.match(/^[1-8]$/)) {
            categoryCode = firstChar;
          } else {
            // Fallback to "8 Ship Common Systems" for codes that don't match any category
            categoryCode = "8";
          }
        }
        
        const category = componentMap.get(categoryCode);
        if (category && categoryCode !== code) {
          // Only add if it's not the category itself
          if (!category.children) {
            category.children = [];
          }
          category.children.push(node);
        }
      }
    });
    
    const sortChildrenAscending = (nodes: ComponentNode[]) => {
      nodes.forEach(node => {
        if (node.children && node.children.length > 0) {
          node.children.sort((a, b) => {
            const aSortOrder = (a as any).sortOrder ?? 0;
            const bSortOrder = (b as any).sortOrder ?? 0;
            if (aSortOrder !== bSortOrder) return aSortOrder - bSortOrder;
            const aCode = a.code || '';
            const bCode = b.code || '';
            const aNum = parseFloat(aCode);
            const bNum = parseFloat(bCode);
            if (!isNaN(aNum) && !isNaN(bNum)) {
              return aNum - bNum;
            }
            return aCode.localeCompare(bCode);
          });
          sortChildrenAscending(node.children);
        }
      });
    };
    
    sortChildrenAscending(mainCategories);
    
    return mainCategories;
  }, [fetchedComponents]);

  const departmentFilterOptions = React.useMemo(() => {
    const options = [...departmentMasterOptions];
    const knownValues = new Set(options.map(option => option.value));

    for (const component of fetchedComponents) {
      const value = getEffectiveComponentDepartment(component);
      if (!value || knownValues.has(value)) continue;
      const masterListItem = departmentMasterItems.find(item => item.listKey === value);
      options.push({
        value,
        label: masterListItem?.listValue || value,
      });
      knownValues.add(value);
    }

    return options;
  }, [departmentMasterOptions, departmentMasterItems, fetchedComponents]);

  // Filter the browsing tree; edit mode still starts from the complete hierarchy.
  const filteredComponentTree = React.useMemo(() => {
    return filterComponentTree(componentTreeData, {
      searchTerm,
      criticalFilter,
      departmentFilter,
      hideInactive: (isVessel || isHeadOfDept) && !isExternal,
    });
  }, [componentTreeData, searchTerm, criticalFilter, departmentFilter, isVessel, isHeadOfDept, isExternal]);

  const persistComponentViewState = useCallback(() => {
    if (
      !vesselId ||
      vesselId === "all" ||
      vesselId === "my" ||
      hydratedViewStateVesselRef.current !== vesselId
    ) {
      return;
    }

    const viewState: ComponentViewState = {
      version: COMPONENT_VIEW_STATE_VERSION,
      selectedComponentCode: selectedComponent?.code || null,
      selectedComponentId: selectedComponent?.actualId || selectedComponent?.id || null,
      expandedNodeIds: Array.from(expandedNodes),
      expandedSectionIds: Array.from(expandedSections),
      searchTerm,
      criticalFilter,
      departmentFilter,
      treeScrollTop: componentTreeScrollRef.current?.scrollTop || 0,
    };

    try {
      sessionStorage.setItem(
        getComponentViewStateKey(vesselId),
        JSON.stringify(viewState),
      );
    } catch {
      // Browser storage can be unavailable or full; the page should still work.
    }
  }, [
    vesselId,
    selectedComponent,
    expandedNodes,
    expandedSections,
    searchTerm,
    criticalFilter,
    departmentFilter,
  ]);

  // Restore the last Component Register view after fresh vessel data is available.
  // Targeted navigation (for example, from a dashboard drill-down) intentionally wins.
  useEffect(() => {
    if (
      !vesselId ||
      vesselId === "all" ||
      vesselId === "my" ||
      isLoadingComponents ||
      componentTreeData.length === 0 ||
      hydratedViewStateVesselRef.current === vesselId
    ) {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    let hasExplicitTarget = false;
    try {
      hasExplicitTarget =
        !!sessionStorage.getItem("targetComponentCode") ||
        !!params.get("componentId") ||
        (params.get("previewChanges") === "1" && !!params.get("targetId"));
    } catch {
      // Treat unavailable storage as having no target flag.
    }

    if (hasExplicitTarget) {
      hydratedViewStateVesselRef.current = vesselId;
      return;
    }

    let savedState: ComponentViewState | null = null;
    try {
      const raw = sessionStorage.getItem(getComponentViewStateKey(vesselId));
      if (raw) {
        const parsed = JSON.parse(raw);
        if (
          parsed &&
          parsed.version === COMPONENT_VIEW_STATE_VERSION &&
          Array.isArray(parsed.expandedNodeIds) &&
          Array.isArray(parsed.expandedSectionIds) &&
          typeof parsed.searchTerm === "string" &&
          typeof parsed.criticalFilter === "string" &&
          (parsed.departmentFilter === undefined || typeof parsed.departmentFilter === "string")
        ) {
          savedState = parsed as ComponentViewState;
        }
      }
    } catch {
      savedState = null;
    }

    if (!savedState) {
      hydratedViewStateVesselRef.current = vesselId;
      return;
    }

    const validNodeIds = collectComponentNodeIds(componentTreeData);
    const validExpandedNodeIds = savedState.expandedNodeIds.filter(id =>
      typeof id === "string" && validNodeIds.has(id),
    );
    const selectedNode = findComponentNode(componentTreeData, node =>
      (!!savedState?.selectedComponentCode &&
        node.code === savedState.selectedComponentCode) ||
      (!!savedState?.selectedComponentId &&
        (node.actualId === savedState.selectedComponentId ||
          node.id === savedState.selectedComponentId)),
    );

    setSearchTerm(savedState.searchTerm);
    setCriticalFilter(savedState.criticalFilter);
    setDepartmentFilter(savedState.departmentFilter || "all");
    setExpandedNodes(new Set(validExpandedNodeIds));
    setExpandedSections(new Set(savedState.expandedSectionIds.filter(section =>
      typeof section === "string" && /^[A-J]$/.test(section),
    )));
    setSelectedComponent(selectedNode);

    if (typeof savedState.treeScrollTop === "number" && savedState.treeScrollTop >= 0) {
      pendingTreeScrollTopRef.current = savedState.treeScrollTop;
    }
    hydratedViewStateVesselRef.current = vesselId;
  }, [vesselId, isLoadingComponents, componentTreeData]);

  // Restore vessel, component selection, and expanded section when returning from Defects
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const paramVesselId = params.get("vesselId");
    const paramComponentId = params.get("componentId");
    const paramSection = params.get("section");
    if (!paramComponentId && !paramVesselId && !paramSection) return;

    if (paramVesselId && paramVesselId !== vesselId) {
      setVesselId(paramVesselId);
      return;
    }

    if (isLoadingComponents || componentTreeData.length === 0) return;

    if (paramComponentId) {
      const findPathToComponent = (
        nodes: ComponentNode[],
        targetId: string,
        ancestors: string[] = []
      ): { node: ComponentNode; ancestors: string[] } | null => {
        for (const node of nodes) {
          if (node.actualId === targetId || node.id === targetId || node.code === targetId) {
            return { node, ancestors };
          }
          if (node.children?.length) {
            const found = findPathToComponent(node.children, targetId, [...ancestors, node.id]);
            if (found) return found;
          }
        }
        return null;
      };

      const match = findPathToComponent(componentTreeData, paramComponentId);
      if (match) {
        setSelectedComponent(match.node);
        if (match.ancestors.length > 0) {
          setExpandedNodes(prev => {
            const next = new Set(prev);
            match.ancestors.forEach(id => next.add(id));
            return next;
          });
        }
      }
    }

    if (paramSection && /^[A-J]$/.test(paramSection)) {
      setExpandedSections(prev => {
        const next = new Set(prev);
        next.add(paramSection);
        return next;
      });
    }

    hydratedViewStateVesselRef.current = vesselId;
    window.history.replaceState({}, "", window.location.pathname);
  }, [vesselId, isLoadingComponents, componentTreeData, setVesselId]);

  // Rebind the selection to refreshed saved data (including approved Class Item changes).
  useEffect(() => {
    if (isLoadingComponents) return;
    setSelectedComponent(previous => {
      if (!previous) return previous;
      return findComponentNode(componentTreeData, node =>
        previous.actualId ? node.actualId === previous.actualId : node.id === previous.id);
    });
  }, [componentTreeData, isLoadingComponents]);

  // Persist after each view change, once the current vessel has been hydrated.
  useEffect(() => {
    persistComponentViewState();
  }, [persistComponentViewState]);

  // Apply the saved tree scroll position after restored filters/expansion state render.
  useEffect(() => {
    if (
      !vesselId ||
      pendingTreeScrollTopRef.current === null ||
      hydratedViewStateVesselRef.current !== vesselId
    ) {
      return;
    }

    const scrollTop = pendingTreeScrollTopRef.current;
    pendingTreeScrollTopRef.current = null;
    const frame = window.requestAnimationFrame(() => {
      if (componentTreeScrollRef.current) {
        componentTreeScrollRef.current.scrollTop = scrollTop;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [vesselId, searchTerm, criticalFilter, departmentFilter, expandedNodes, selectedComponent, filteredComponentTree]);

  // Helper function to find component by ID
  const findComponentById = (id: string): ComponentNode | null => {
    const searchInTree = (nodes: ComponentNode[]): ComponentNode | null => {
      for (const node of nodes) {
        if (node.id === id || node.code === id) {
          return node;
        }
        if (node.children) {
          const found = searchInTree(node.children);
          if (found) return found;
        }
      }
      return null;
    };
    return searchInTree(componentTreeData);
  };
  
  const urlParams = new URLSearchParams(window.location.search);
  const isModifyMode = urlParams.get('modify') === '1' && canEditComponent;

  // Check for preview changes mode and load change request data
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const previewMode = params.get('previewChanges') === '1';
    const changeRequestId = params.get('changeRequestId');
    const targetId = params.get('targetId');
    
    if (previewMode && changeRequestId) {
      setIsPreviewMode(true);
      
      // Fetch the change request data
      fetch(`/technical/api/change-requests/${changeRequestId}`)
        .then(async res => {
          if (!res.ok) throw await componentResponseError(res);
          return res.json();
        })
        .then(data => {
          setChangeRequestData(data);
          if (data.proposedChangesJson) {
            setPreviewChanges(Array.isArray(data.proposedChangesJson) ? data.proposedChangesJson : []);
          }
          
          // Auto-select the target component if provided
          if (targetId && data.targetType === 'component') {
            const component = findComponentById(targetId);
            if (component) {
              setSelectedComponent(component);
              // Expand the path to show the component
              const expandPath = (componentCode: string) => {
                const parts = componentCode.split('.');
                const newExpanded = new Set(expandedNodes);
                for (let i = 0; i < parts.length - 1; i++) {
                  newExpanded.add(parts.slice(0, i + 1).join('.'));
                }
                setExpandedNodes(newExpanded);
              };
              expandPath(component.code);
            }
          }
        })
        .catch(err => {
          console.error('Failed to load change request data:', err);
          toast({
            title: "Change Request Load Failed",
            description: componentErrorDescription(err, "The change request could not be loaded. Refresh and try again."),
            variant: "destructive"
          });
        });
    } else {
      setIsPreviewMode(false);
      setChangeRequestData(null);
      setPreviewChanges([]);
    }
  }, [location]);
  
  // Handle change mode - capture original snapshot when component data is fully loaded
  useEffect(() => {
    if (isChangeMode && selectedComponent && originalComponentData) {
      // Set the original snapshot for change tracking using the fully-loaded component data
      const snapshot = {
        id: selectedComponent.id,
        displayKey: selectedComponent.code,
        displayName: selectedComponent.name,
        displayPath: `${selectedComponent.code} ${selectedComponent.name}`,
        componentCode: originalComponentData.componentCode,
        name: originalComponentData.componentName,
        maker: originalComponentData.maker,
        makerCode: originalComponentData.makerCode,
        model: originalComponentData.model,
        modelCode: originalComponentData.modelCode,
        serialNo: originalComponentData.serialNo,
        drawingNo: originalComponentData.drawingNo,
        category: originalComponentData.componentCategory,
        deptCategory: originalComponentData.eqptSystemDept,
        location: originalComponentData.location,
        critical: originalComponentData.critical,
        classItem: originalComponentData.classItem,
        conditionBased: originalComponentData.conditionBased,
        rotationalItem: (originalComponentData as any).rotationalItem,
        currentStamp: (originalComponentData as any).currentStamp,
        commissionedDate: originalComponentData.commissionedDate,
        installationDate: originalComponentData.installationDate,
        rating: originalComponentData.rating,
        fleetEquipmentCode: originalComponentData.fleetEquipmentCode,
        fleetEquipmentName: originalComponentData.fleetEquipmentName,
        parentComponent: originalComponentData.parentComponent,
        vesselCode: originalComponentData.vesselCode,
        isParent: originalComponentData.isParent,
        isActive: originalComponentData.isActive,
        runningHours: originalComponentData.runningHours,
        notes: originalComponentData.notes
      };
      setOriginalSnapshot(snapshot);
    }
  }, [isChangeMode, selectedComponent, originalComponentData]);
  
  // Initialize modify mode from URL parameter
  useEffect(() => {
    if (isModifyMode) {
      setShowModifySubmitFooter(true);
      // Apply modify mode styles to the body
      document.body.classList.add('modify-mode');
    }
    return () => {
      document.body.classList.remove('modify-mode');
    };
  }, [isModifyMode]);
  
  // Check if we should open the Add/Edit Component form
  useEffect(() => {
    const shouldOpenForm = sessionStorage.getItem('openComponentForm');
    
    if (shouldOpenForm === 'true') {
      setIsComponentFormOpen(true);
      sessionStorage.removeItem('openComponentForm');
    }
  }, []);
  
  // Handle target component navigation - find and select a specific component, expanding its parent chain
  useEffect(() => {
    const targetComponentCode = sessionStorage.getItem('targetComponentCode');
    
    // Only proceed if we have a target and data is loaded
    if (!targetComponentCode || fetchedComponents.length === 0 || componentTreeData.length === 0) {
      return;
    }
    
    // Find the target component in the tree
    const findComponent = (nodes: ComponentNode[]): ComponentNode | null => {
      for (const node of nodes) {
        if (node.code === targetComponentCode) {
          return node;
        }
        if (node.children) {
          const found = findComponent(node.children);
          if (found) return found;
        }
      }
      return null;
    };
    
    const targetComponent = findComponent(componentTreeData);
    
    // Clear the session storage flag immediately to prevent repeated attempts
    sessionStorage.removeItem('targetComponentCode');
    
    if (targetComponent) {
      setSelectedComponent(targetComponent);
      
      // Build the parent chain by traversing parentId relationships
      const buildParentChain = (targetCode: string): string[] => {
        const nodesToExpand: string[] = [];
        
        // Find the target component in fetched data to get its parentId
        const targetData = fetchedComponents.find((c: any) => 
          c.componentCode === targetCode || c.id === targetCode
        );
        
        if (!targetData) {
          // Fallback: extract root category from first character of code
          const rootCategory = targetCode.charAt(0);
          if (rootCategory && rootCategory.match(/^[1-8]$/)) {
            nodesToExpand.push(rootCategory);
          }
          return nodesToExpand;
        }
        
        // Walk up the parent chain
        let currentData = targetData;
        while (currentData) {
          const currentCode = currentData.componentCode || currentData.id;
          nodesToExpand.push(currentCode);
          
          if (currentData.parentId) {
            // Find parent by parentId (which stores parent's componentCode)
            const parentData = fetchedComponents.find((c: any) => 
              c.componentCode === currentData.parentId || c.id === currentData.parentId
            );
            currentData = parentData;
          } else {
            // No more parents - add the root category (first digit 1-8)
            const rootCategory = currentCode.charAt(0);
            if (rootCategory && rootCategory.match(/^[1-8]$/) && !nodesToExpand.includes(rootCategory)) {
              nodesToExpand.push(rootCategory);
            }
            break;
          }
        }
        
        return nodesToExpand;
      };
      
      const parentChain = buildParentChain(targetComponentCode);
      setExpandedNodes(new Set(parentChain));
    }
  }, [fetchedComponents, componentTreeData]);

  const handleBackToModifyPMS = () => {
    exitChangeRequestMode();
    reset();
    window.history.back();
  };
  
  const handleCancelChangeMode = () => {
    reset();
    window.history.back();
  };

  const collectAllNodeIds = (nodes: ComponentNode[]): string[] => {
    const ids: string[] = [];
    const traverse = (nodeList: ComponentNode[]) => {
      for (const node of nodeList) {
        if (node.children && node.children.length > 0) {
          ids.push(node.id);
          traverse(node.children);
        }
      }
    };
    traverse(nodes);
    return ids;
  };

  const findNodeById = (nodes: ComponentNode[], id: string): ComponentNode | null => {
    for (const node of nodes) {
      if (node.id === id) return node;
      if (node.children) {
        const found = findNodeById(node.children, id);
        if (found) return found;
      }
    }
    return null;
  };

  const handleExpandSelected = () => {
    if (!selectedComponent) {
      toast({
        title: "No Selection",
        description: "Select a component to expand.",
      });
      return;
    }
    const activeTree = isEditMode ? editTreeData : filteredComponentTree;
    const targetNode = findNodeById(activeTree, selectedComponent.id);
    if (!targetNode) return;
    const codesToExpand = collectAllNodeIds([targetNode]);
    codesToExpand.push(targetNode.id);
    setExpandedNodes(prev => {
      const newSet = new Set(prev);
      codesToExpand.forEach(c => newSet.add(c));
      return newSet;
    });
  };

  const handleCollapseSelected = () => {
    if (!selectedComponent) {
      setExpandedNodes(new Set());
      return;
    }
    const activeTree = isEditMode ? editTreeData : filteredComponentTree;
    const targetNode = findNodeById(activeTree, selectedComponent.id);
    if (!targetNode) {
      setExpandedNodes(new Set());
      return;
    }
    const codesToCollapse = collectAllNodeIds([targetNode]);
    codesToCollapse.push(targetNode.id);
    setExpandedNodes(prev => {
      const newSet = new Set(prev);
      codesToCollapse.forEach(c => newSet.delete(c));
      return newSet;
    });
  };

  const toggleNode = (nodeId: string) => {
    setExpandedNodes(prev => {
      const newSet = new Set(prev);
      if (newSet.has(nodeId)) {
        newSet.delete(nodeId);
      } else {
        newSet.add(nodeId);
      }
      return newSet;
    });
  };

  const deepCloneTree = (nodes: ComponentNode[]): ComponentNode[] => {
    return nodes.map(node => ({
      ...node,
      children: node.children ? deepCloneTree(node.children) : [],
    }));
  };

  const handleEnterEditMode = () => {
    setEditTreeData(deepCloneTree(componentTreeData));
    setIsEditMode(true);
  };

  const handleCancelEditMode = () => {
    setEditTreeData([]);
    setIsEditMode(false);
    setDragSourceCode(null);
    setDragSourceParent(null);
    setDragOverCode(null);
  };

  const getParentCode = (nodes: ComponentNode[], targetCode: string, parentCode: string | null = null): string | null | undefined => {
    for (const node of nodes) {
      if (node.id === targetCode) return parentCode;
      if (node.children) {
        const found = getParentCode(node.children, targetCode, node.id);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  };

  const isDescendantOf = (nodes: ComponentNode[], ancestorCode: string, targetCode: string): boolean => {
    const findNode = (list: ComponentNode[], code: string): ComponentNode | null => {
      for (const n of list) {
        if (n.id === code) return n;
        if (n.children) {
          const found = findNode(n.children, code);
          if (found) return found;
        }
      }
      return null;
    };
    const ancestor = findNode(nodes, ancestorCode);
    if (!ancestor) return false;
    const checkDescendants = (node: ComponentNode): boolean => {
      if (!node.children) return false;
      for (const child of node.children) {
        if (child.id === targetCode) return true;
        if (checkDescendants(child)) return true;
      }
      return false;
    };
    return checkDescendants(ancestor);
  };

  const removeNodeFromTree = (nodes: ComponentNode[], code: string): { tree: ComponentNode[]; removed: ComponentNode | null } => {
    let removed: ComponentNode | null = null;
    const filter = (list: ComponentNode[]): ComponentNode[] => {
      return list.reduce<ComponentNode[]>((acc, node) => {
        if (node.id === code) {
          removed = node;
          return acc;
        }
        acc.push({
          ...node,
          children: node.children ? filter(node.children) : [],
        });
        return acc;
      }, []);
    };
    return { tree: filter(nodes), removed };
  };

  const insertNodeAfterTarget = (nodes: ComponentNode[], targetCode: string, nodeToInsert: ComponentNode): ComponentNode[] => {
    return nodes.map(node => {
      if (node.id === targetCode) {
        return {
          ...node,
          children: [...(node.children || []), nodeToInsert],
        };
      }
      return {
        ...node,
        children: node.children ? insertNodeAfterTarget(node.children, targetCode, nodeToInsert) : [],
      };
    });
  };

  const handleDragStart = (e: React.DragEvent, code: string) => {
    const parentCode = getParentCode(editTreeData, code) ?? null;
    setDragSourceCode(code);
    setDragSourceParent(parentCode);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", code);
  };

  const handleDragOver = (e: React.DragEvent, code: string) => {
    e.preventDefault();
    if (dragSourceCode === code) return;
    if (dragSourceCode && isDescendantOf(editTreeData, dragSourceCode, code)) return;
    setDragOverCode(code);
    e.dataTransfer.dropEffect = "move";
  };

  const handleDrop = (e: React.DragEvent, targetCode: string) => {
    e.preventDefault();
    setDragOverCode(null);
    if (!dragSourceCode || dragSourceCode === targetCode) return;

    if (isDescendantOf(editTreeData, dragSourceCode, targetCode)) {
      toast({
        title: "Invalid Move",
        description: "A component cannot be moved beneath one of its descendants. Choose a different parent.",
        variant: "destructive",
      });
      setDragSourceCode(null);
      setDragSourceParent(null);
      return;
    }

    const sourceParent = getParentCode(editTreeData, dragSourceCode) ?? null;
    const targetParent = getParentCode(editTreeData, targetCode) ?? null;

    if (sourceParent === targetParent) {
      setEditTreeData(prev => {
        const reorderSiblings = (nodes: ComponentNode[], sCode: string, tCode: string, pCode: string | null): ComponentNode[] => {
          if (!pCode) {
            const sourceIndex = nodes.findIndex(n => n.id === sCode);
            const targetIndex = nodes.findIndex(n => n.id === tCode);
            if (sourceIndex !== -1 && targetIndex !== -1) {
              const newNodes = [...nodes];
              const [moved] = newNodes.splice(sourceIndex, 1);
              newNodes.splice(targetIndex, 0, moved);
              return newNodes;
            }
            return nodes;
          }
          return nodes.map(node => {
            if (node.id === pCode) {
              const children = node.children || [];
              const sourceIndex = children.findIndex(n => n.id === sCode);
              const targetIndex = children.findIndex(n => n.id === tCode);
              if (sourceIndex !== -1 && targetIndex !== -1) {
                const newChildren = [...children];
                const [moved] = newChildren.splice(sourceIndex, 1);
                newChildren.splice(targetIndex, 0, moved);
                return { ...node, children: newChildren };
              }
              return node;
            }
            return {
              ...node,
              children: node.children ? reorderSiblings(node.children, sCode, tCode, pCode) : node.children || [],
            };
          });
        };
        return reorderSiblings(prev, dragSourceCode!, targetCode, sourceParent);
      });
    } else {
      setEditTreeData(prev => {
        const { tree, removed } = removeNodeFromTree(prev, dragSourceCode!);
        if (!removed) return prev;
        return insertNodeAfterTarget(tree, targetCode, removed);
      });
      setExpandedNodes(prev => {
        const newSet = new Set(prev);
        newSet.add(targetCode);
        return newSet;
      });
    }

    setDragSourceCode(null);
    setDragSourceParent(null);
  };

  const handleDragEnd = () => {
    setDragSourceCode(null);
    setDragSourceParent(null);
    setDragOverCode(null);
  };

  const collectSortUpdates = (nodes: ComponentNode[]): { id: string; sortOrder: number }[] => {
    const updates: { id: string; sortOrder: number }[] = [];
    nodes.forEach((node, index) => {
      if (node.actualId) {
        updates.push({ id: node.actualId, sortOrder: index + 1 });
      }
      if (node.children && node.children.length > 0) {
        updates.push(...collectSortUpdates(node.children));
      }
    });
    return updates;
  };

  const collectReparents = (editNodes: ComponentNode[], origNodes: ComponentNode[], parentCode: string | null = null): { id: string; newParentCode: string }[] => {
    const reparents: { id: string; newParentCode: string }[] = [];
    const origParentMap = new Map<string, string | null>();
    const buildOrigMap = (nodes: ComponentNode[], pCode: string | null) => {
      for (const node of nodes) {
        if (node.actualId) {
          origParentMap.set(node.id, pCode);
        }
        if (node.children) buildOrigMap(node.children, node.id);
      }
    };
    buildOrigMap(origNodes, null);

    const checkEdited = (nodes: ComponentNode[], pCode: string | null) => {
      for (const node of nodes) {
        if (node.actualId) {
          const origParent = origParentMap.get(node.id);
          if (origParent !== pCode && pCode !== null) {
            reparents.push({ id: node.actualId, newParentCode: pCode });
          }
        }
        if (node.children) checkEdited(node.children, node.id);
      }
    };
    checkEdited(editNodes, parentCode);
    return reparents;
  };

  const handleSaveEditMode = async () => {
    setIsSavingSortOrder(true);
    try {
      const updates = collectSortUpdates(editTreeData);
      const reparents = collectReparents(editTreeData, componentTreeData);
      await apiRequest("POST", "/technical/api/components/sort-order", { updates, reparents });
      queryClient.invalidateQueries({ queryKey: [`/technical/api/components/${vesselId}`] });
      setIsEditMode(false);
      setEditTreeData([]);
      toast({
        title: "Success",
        description: reparents.length > 0
          ? `Sort order saved — ${reparents.length} component(s) moved to new parent`
          : "Sort order saved successfully",
      });
    } catch (error: any) {
      toast({
        title: "Component Order Save Failed",
        description: componentErrorDescription(error, "The component order could not be saved. Refresh the register and try again."),
        variant: "destructive",
      });
    } finally {
      setIsSavingSortOrder(false);
    }
  };

  const toggleSection = (sectionId: string) => {
    setExpandedSections(prev => {
      const newSet = new Set(prev);
      if (newSet.has(sectionId)) {
        newSet.delete(sectionId);
      } else {
        newSet.add(sectionId);
      }
      return newSet;
    });
  };

  const renderComponentTree = (nodes: ComponentNode[], level: number = 0) => {
    const getTreeNodeMarker = (nodeLevel: number) => {
      if (nodeLevel === 0) return "B6.1";
      if (nodeLevel === 1) return "B6.2";
      if (nodeLevel === 2) return "B6.3";
      return "B6.4";
    };

    return nodes.map((node) => {
      const hasChildren = node.children && node.children.length > 0;
      const isExpanded = expandedNodes.has(node.id);
      const isSelected = selectedComponent?.id === node.id;
      const isDragOver = dragOverCode === node.id;
      const isCrossLevelDrop = isDragOver && dragSourceCode && (getParentCode(editTreeData, dragSourceCode) ?? null) !== (getParentCode(editTreeData, node.id) ?? null);
      const markerLevel = getTreeNodeMarker(level);

      return (
        <div key={node.id} data-testid={markerLevel}>
          <div
            className={`flex items-center px-3 py-2 cursor-pointer hover:bg-gray-50 border-b border-gray-100 ${
              isSelected ? "bg-blue-50" : ""
            }${isDragOver ? (isCrossLevelDrop ? " bg-green-50 border-l-4 border-l-green-500 border-b-2 border-b-green-400" : " bg-blue-100 border-t-2 border-t-blue-400") : ""}`}
            style={{ paddingLeft: `${level * 20 + (isEditMode ? 4 : 12)}px` }}
            onClick={() => {
              if (isEditMode) return;
              setSelectedComponent(node);
              if (hasChildren) {
                toggleNode(node.id);
              }
              if (isChangeRequestMode) {
                setIsComponentFormOpen(true);
              }
            }}
            draggable={isEditMode && !!node.actualId}
            onDragStart={isEditMode && node.actualId ? (e) => handleDragStart(e, node.id) : undefined}
            onDragOver={isEditMode ? (e) => handleDragOver(e, node.id) : undefined}
            onDrop={isEditMode ? (e) => handleDrop(e, node.id) : undefined}
            onDragEnd={isEditMode ? handleDragEnd : undefined}
          >
            {isEditMode && node.actualId && (
              <GripVertical className="h-4 w-4 text-gray-400 mr-1 flex-shrink-0 cursor-grab" data-testid={`drag-handle-${node.code}`} />
            )}
            <Marker id={markerLevel} />
            <button
              className="mr-2 flex-shrink-0"
              onClick={(e) => {
                e.stopPropagation();
                if (hasChildren) {
                  toggleNode(node.id);
                }
              }}
            >
              {hasChildren ? (
                isExpanded ? (
                  <ChevronDown className="h-4 w-4 text-gray-600" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-gray-600" />
                )
              ) : (
                <ChevronRight className="h-4 w-4 text-gray-400" />
              )}
            </button>
            <span className={`text-sm ${(node as any).isActive === false ? 'text-gray-400 opacity-60' : 'text-gray-700'}`}>
              {node.name.startsWith(node.code + " ") ? node.name : `${node.code} ${node.name}`}
              {(node as any).isActive === false && <span className="ml-1 text-xs text-gray-400">(Inactive)</span>}
            </span>
          </div>
          {hasChildren && isExpanded && (
            <div>{renderComponentTree(node.children!, level + 1)}</div>
          )}
        </div>
      );
    });
  };

  const isClassItem = isClassComponent(selectedComponent?.classItem);

  const formSections = [
    { id: "A", title: "Component Information", marker: "B7.A" },
    { id: "B", title: "Fleet Component Information", marker: "B7.B" },
    { id: "C", title: "Running Hours & Condition Monitoring", marker: "B7.C" },
    { id: "D", title: "Jobs", marker: "B7.D" },
    { id: "E", title: "Maintenance History", marker: "B7.E" },
    { id: "F", title: "Spares", marker: "B7.F.1" },
    { id: "G", title: "Defects", marker: "B7.G.Defects" },
    { id: "H", title: "Drawings & Manuals", marker: "B7.G" },
    { id: "I", title: "Classification & Regulatory Data", marker: "B7.H" },
    { id: "J", title: "Requisitions", marker: "B7.I" }
  ].filter(section => {
    if (section.id === "G" && !canViewDefects) return false;
    if (section.id === "I" && !isClassItem) return false;
    return true;
  });

  // Build proposed changes from tracked modifications
  const buildProposedChanges = () => {
    const changes: any[] = [];
    
    // Use Change Mode Context diffs which properly track all field changes
    const diffs = getDiffs();
    
    if (diffs.length > 0) {
      diffs.forEach(diff => {
        changes.push({
          field: diff.path,
          oldValue: diff.oldVal || '',
          newValue: diff.newVal || ''
        });
      });
    }
    
    return changes;
  };

  // Handle Submit for modify mode
  const handleModifySubmit = async () => {
    if (!selectedComponent) {
      toast({
        title: "Change Request Submission Failed",
        description: "Select a component before submitting a change request.",
        variant: "destructive"
      });
      return;
    }

    // Prevent change requests for hardcoded main categories (1-8)
    // These are organizational placeholders, not actual stored components
    const mainCategoryIds = ["1", "2", "3", "4", "5", "6", "7", "8"];
    if (mainCategoryIds.includes(selectedComponent.id)) {
      toast({
        title: "Cannot modify main category",
        description: "Main categories are organizational placeholders. Please create sub-components to add editable items.",
        variant: "destructive"
      });
      return;
    }

    // Build the proposed changes from actual modifications
    const proposedChanges = buildProposedChanges();
    
    if (proposedChanges.length === 0) {
      toast({
        title: "No changes detected",
        description: "Make a change before submitting the request.",
        variant: "destructive"
      });
      return;
    }

    // Create proper change request structure matching the schema
    // Use actual component data from selectedComponent (which has all fields via spread operator)
    const comp = selectedComponent as any;
    const changeRequest = {
      vesselId: vesselId,  // Required field - use global vessel context
      category: 'components',  // Required field
      title: `Modify Component: ${selectedComponent.code} ${selectedComponent.name}`,  // Required field
      reason: 'Component modification request',  // Required field
      requestedByUserId: resolvedUserName,  // Real logged-in user
      targetType: 'component',
      targetId: selectedComponent.actualId || selectedComponent.id,  // Use actual database ID
      snapshotBeforeJson: {
        displayKey: selectedComponent.code,
        displayName: selectedComponent.name,
        displayPath: `${selectedComponent.code} ${selectedComponent.name}`,
        fields: {
          id: selectedComponent.actualId || selectedComponent.id,  // Use actual database ID
          code: comp.componentCode || selectedComponent.code,
          name: comp.name || selectedComponent.name,
          fleetEquipmentCode: comp.fleetEquipmentCode || "",
          fleetEquipmentName: comp.fleetEquipmentName || "",
          parentComponent: comp.parentId || "",
          componentCode: comp.componentCode || "",
          componentName: comp.name || "",
          componentCategory: comp.componentCategory || comp.category || "",
          maker: comp.maker || "",
          makerCode: comp.makerCode || "",
          model: comp.model || "",
          modelCode: comp.modelCode || "",
          serialNo: comp.serialNo || "",
          drawingNo: comp.drawingNo || "",
          location: comp.location || "",
          critical: comp.critical === true || comp.critical === "Yes" ? "Yes" : (comp.critical === false || comp.critical === "No" ? "No" : ""),
          conditionBased: comp.conditionBased === true || comp.conditionBased === "Yes" ? "Yes" : (comp.conditionBased === false || comp.conditionBased === "No" ? "No" : ""),
          rotationalItem: comp.rotationalItem === true || comp.rotationalItem === "Yes" ? "Yes" : "No",
          currentStamp: comp.currentStamp || "",
          installationDate: comp.installationDate || "",
          commissionedDate: comp.commissionedDate || "",
          rating: comp.rating || "",
          eqptSystemDept: comp.eqptSystemDept || comp.deptCategory || comp.department || "",
          notes: comp.notes || "",
          runningHours: comp.runningHours || comp.currentCumulativeRH || "",
          isActive: comp.isActive !== undefined ? (comp.isActive ? "Yes" : "No") : "",
          vesselCode: comp.vesselCode || "",
          isParent: comp.isParent !== undefined ? (comp.isParent ? "Yes" : "No") : "",
          classItem: comp.classItem === true || comp.classItem === "Yes" ? "Yes" : (comp.classItem === false || comp.classItem === "No" ? "No" : ""),
          noOfUnits: comp.noOfUnits || "",
          dimensionsSize: comp.dimensionsSize || ""
        }
      },
      proposedChangesJson: proposedChanges,  // Now populated with actual changes
      status: 'submitted'  // Submit directly as submitted for review
    };

    try {
      const response = await fetch('/technical/api/change-requests', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(changeRequest),
      });

      if (response.ok) {
        toast({
          title: "Change request submitted",
          description: "Your change request has been submitted for approval. Navigate to Modify PMS to track its status.",
        });
        // Navigate back to Modify PMS
        setLocation('/pms/modify-pms');
      } else {
        throw await componentResponseError(response);
      }
    } catch (error) {
      console.error('Submission error:', error);
      toast({
        title: "Change Request Submission Failed",
        description: componentErrorDescription(error, "The change request could not be submitted. Check your changes and try again."),
        variant: "destructive"
      });
    }
  };

  if (showAddEditFullPage) {
    return (
      <ComponentRegisterAddEdit
        onBack={() => {
          setShowAddEditFullPage(false);
          setEditingComponentId(null);
          setEditingComponentCode(null);
        }}
        componentId={editingComponentId}
        componentCode={editingComponentCode}
        parentComponent={!editingComponentId && selectedComponent ? {
          code: selectedComponent.code,
          id: selectedComponent.actualId || selectedComponent.id,
          name: selectedComponent.name
        } : undefined}
      />
    );
  }

  return (
    <div className={`flex h-full min-h-0 flex-col ${isModifyMode ? '' : isChangeMode ? 'bg-orange-50' : isChangeRequestMode ? 'bg-[#52baf3]' : ''}`}>
      <ComponentLoadErrors failures={[["Component Register", registerLoadError]]} />
      {/* Header - Fixed */}
      <div className="flex-shrink-0 space-y-4 pb-4">
        {/* Change Mode Banner */}
        {isChangeMode && (
          <div className="p-4 bg-amber-50 border-b-2 border-amber-200">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div>
                  <h3 className="font-semibold text-amber-900">
                    You are proposing changes to this record
                  </h3>
                  <p className="text-sm text-amber-700">
                    {changeRequestTitle ? `Change Request: ${changeRequestTitle}` : 'Edited fields will be tracked and submitted for approval'}
                  </p>
                </div>
              </div>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  onClick={handleCancelChangeMode}
                >
                  Cancel
                </Button>
                <Button
                  className="bg-amber-600 hover:bg-amber-700 text-white"
                  onClick={() => setShowReviewDrawer(true)}
                  disabled={getDiffs().length === 0}
                >
                  Review & Submit
                </Button>
              </div>
            </div>
          </div>
        )}
        
        {/* Header with SubModule Title */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            {isChangeRequestMode && (
              <Button
                variant="ghost"
                onClick={handleBackToModifyPMS}
                className="text-white hover:bg-white/20"
              >
                <ArrowLeft className="h-4 w-4 mr-2" />
                Back to Modify PMS
              </Button>
            )}
            <h1 className={`text-2xl font-bold ${isChangeRequestMode ? 'text-white' : 'text-gray-800'}`} data-testid="B1">
              <Marker id="B1" /> Components {isChangeMode ? '- Edit Mode' : isChangeRequestMode ? '- Change Request Mode' : ''}
            </h1>
          </div>
          <div className="flex items-center gap-2">
            {!isChangeRequestMode && !isChangeMode && (
              <Button
                variant="outline"
                size="sm"
                className="text-xs text-[#8798ad] border-[#e1e8ed]"
                onClick={handleExportComponents}
                disabled={!fetchedComponents || fetchedComponents.length === 0}
                data-testid="button-export-components"
              >
                <Download className="h-3.5 w-3.5 mr-1" />
                Export
              </Button>
            )}
            {isOfficeUser && !isChangeRequestMode && !isChangeMode && canCreateComponent && (
              <Button 
                className="bg-[#5dc86f] hover:bg-[#4db85f] text-white"
                size="sm"
                onClick={() => {
                  setEditingComponentId(null);
                  setEditingComponentCode(null);
                  setShowAddEditFullPage(true);
                }}
                data-testid="B5"
              >
                <Marker id="B5" /> <Plus className="h-4 w-4 mr-1" /> Add Component
              </Button>
            )}
          </div>
        </div>
        
        {/* Filters Row */}
        <div className="flex items-center gap-3 flex-wrap">
          {(isOfficeUser || isChangeMode || isChangeRequestMode) && (
          <div className="flex items-center gap-2" data-testid="B2">
            <Marker id="B2" />
            <span className={`text-sm font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'}`}>Vessel:</span>
            <Select value={(vesselId === 'all' || vesselId === 'my') ? '' : vesselId} onValueChange={setVesselId}>
              <SelectTrigger className="w-[200px] h-8 rounded-md bg-white border-gray-300 text-sm text-gray-700 shadow-sm">
                <SelectValue placeholder="Choose vessel" />
              </SelectTrigger>
              <SelectContent>
                {myVesselsEmpty ? (
                  <div className="px-2 py-1.5 text-sm text-gray-500" data-testid="select-no-assigned-vessels">
                    No assigned vessels
                  </div>
                ) : (
                  pickerVessels.map(vessel => (
                    <SelectItem key={vessel.id} value={vessel.id}>
                      {vessel.name}
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
          </div>
          )}

          <div className="relative w-72" data-testid="B4">
            <Marker id="B4" />
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 h-4 w-4" />
            <Input
              placeholder="Search by Name, SFI Code, Fleet Equipment Code, Maker, or Se..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-10 h-8 rounded-md bg-white border-gray-300 text-sm text-gray-700 placeholder:text-gray-500 shadow-sm"
            />
          </div>

          <div className="flex items-center gap-2" data-testid="B3">
            <Marker id="B3" />
            <span className={`text-sm font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'}`}>Critical Item:</span>
            <Select value={criticalFilter} onValueChange={setCriticalFilter}>
              <SelectTrigger className="w-[140px] h-8 rounded-md bg-white border-gray-300 text-sm text-gray-700 shadow-sm">
                <SelectValue placeholder="All Items" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Items</SelectItem>
                <SelectItem value="critical">Critical Only</SelectItem>
                <SelectItem value="non-critical">Non-Critical</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2" data-testid="component-department-filter">
            <span className={`text-sm font-medium ${isChangeRequestMode ? 'text-white' : 'text-gray-600'}`}>Department:</span>
            <Select value={departmentFilter} onValueChange={setDepartmentFilter}>
              <SelectTrigger className="w-[170px] h-8 rounded-md bg-white border-gray-300 text-sm text-gray-700 shadow-sm">
                <SelectValue placeholder="All Departments" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Departments</SelectItem>
                {departmentFilterOptions.map(option => (
                  <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button
            variant="outline"
            className="h-8 rounded-md bg-white border-gray-300 text-sm font-normal text-gray-700 shadow-sm hover:bg-gray-50 hover:text-gray-900"
            onClick={() => {
              setSearchTerm("");
              setCriticalFilter("all");
              setDepartmentFilter("all");
            }}
            data-testid="button-clear-filters-components"
          >
            Clear
          </Button>
        </div>
      </div>

      {/* Main Content Area - Scrollable panels */}
      <div className="flex-1 overflow-hidden min-h-0">
        <div
          className="grid gap-6 h-full min-h-0 overflow-hidden"
          style={{ gridTemplateColumns: 'minmax(0, 3fr) minmax(0, 7fr)' }}
        >
        {/* Left Panel - Component Tree (30%) */}
        <div className="min-w-0 min-h-0 overflow-hidden" data-testid="B6">
          <div className="bg-white rounded-lg shadow-sm h-full min-h-0 overflow-hidden flex flex-col">
            <div className="flex-shrink-0 bg-[#52baf3] text-white px-4 py-2 font-semibold text-sm flex items-center justify-between gap-2 rounded-t-lg">
              <div className="flex items-center gap-2">
                <Marker id="B6" /> COMPONENTS
              </div>
              <div className="flex items-center gap-1">
                {isEditMode ? (
                  <>
                    <button
                      onClick={handleSaveEditMode}
                      disabled={isSavingSortOrder}
                      className="flex items-center gap-1 px-2 py-0.5 text-xs rounded hover:bg-white/20 transition-colors"
                      data-testid="button-save-sort-order"
                    >
                      <Check className="h-3 w-3" />
                      {isSavingSortOrder ? "Saving..." : "Save"}
                    </button>
                    <button
                      onClick={handleCancelEditMode}
                      disabled={isSavingSortOrder}
                      className="flex items-center gap-1 px-2 py-0.5 text-xs rounded hover:bg-white/20 transition-colors"
                      data-testid="button-cancel-sort-order"
                    >
                      <X className="h-3 w-3" />
                      Cancel
                    </button>
                  </>
                ) : (
                  <>
                    {!isVessel && !isHeadOfDept && canEditComponent && (
                    <button
                      onClick={handleEnterEditMode}
                      className="flex items-center gap-1 px-2 py-0.5 text-xs rounded hover:bg-white/20 transition-colors"
                      data-testid="button-edit-components"
                    >
                      <Pencil className="h-3 w-3" />
                      Edit
                    </button>
                    )}
                    <button
                      onClick={handleExpandSelected}
                      className="flex items-center gap-1 px-2 py-0.5 text-xs rounded hover:bg-white/20 transition-colors"
                      data-testid="button-expand-all-components"
                    >
                      <Expand className="h-3 w-3" />
                      Expand
                    </button>
                    <button
                      onClick={handleCollapseSelected}
                      className="flex items-center gap-1 px-2 py-0.5 text-xs rounded hover:bg-white/20 transition-colors"
                      data-testid="button-collapse-all-components"
                    >
                      <Minimize2 className="h-3 w-3" />
                      Collapse
                    </button>
                  </>
                )}
              </div>
            </div>
            <div
              ref={componentTreeScrollRef}
              className="flex-1 min-h-0 overflow-auto"
              onScroll={persistComponentViewState}
            >
              <div>
                {renderComponentTree(isEditMode ? editTreeData : filteredComponentTree)}
              </div>
            </div>
          </div>
        </div>

        {/* Right Panel - Component Details Form (70%) */}
        <div className="min-w-0 min-h-0 overflow-hidden" data-testid="B7">
          {selectedComponent ? (
            <div className="bg-white rounded-lg shadow-sm h-full min-h-0 overflow-hidden flex flex-col">
              <div className="p-4 border-b-2 border-[#52baf3] flex-shrink-0">
                <Marker id="B7" />
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-semibold text-[#15569e]" data-testid="B7.1">
                    <Marker id="B7.1" /> {selectedComponent.code} {selectedComponent.name}
                  </h3>
                  {isOfficeUser && !isChangeRequestMode && !isChangeMode && (canEditComponent || canDeleteComponent) && (
                    <div className="flex items-center gap-2">
                      {canEditComponent && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-[#52baf3] border-[#52baf3] hover:bg-[#52baf3] hover:text-white"
                        onClick={() => {
                          setEditingComponentId(selectedComponent.actualId || selectedComponent.id);
                          setEditingComponentCode(selectedComponent.code);
                          setShowAddEditFullPage(true);
                        }}
                        data-testid="B7.2"
                      >
                        <Marker id="B7.2" /> <Edit2 className="h-4 w-4 mr-1" />
                        Edit Component
                      </Button>
                      )}
                      {canDeleteComponent && selectedComponent.actualId && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="text-red-500 border-red-300 hover:bg-red-50 hover:text-red-700"
                          onClick={handleDeleteComponent}
                          disabled={deleteMutation.isPending}
                          data-testid="btn-delete-component"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  )}
                </div>
                
                {/* Preview Mode Banner */}
                {isPreviewMode && changeRequestData && (
                  <div className="mt-3 p-3 bg-blue-50 border border-blue-200 rounded-lg">
                    <div className="flex items-center gap-3">
                      <div className="w-2 h-2 bg-blue-500 rounded-full animate-pulse"></div>
                      <div className="flex-1">
                        <h4 className="font-medium text-blue-900 text-sm">Viewing Change Request Preview</h4>
                        <p className="text-xs text-blue-700">
                          {changeRequestData.title} - Changed fields are highlighted in <span className="text-red-600 font-medium">red</span>
                        </p>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setLocation('/pms/modify-pms')}
                        className="text-blue-700 border-blue-300 text-xs px-2 py-1 h-7"
                      >
                        <ArrowLeft className="w-3 h-3 mr-1" />
                        Back
                      </Button>
                    </div>
                  </div>
                )}
              </div>
              <div className="flex-1 min-h-0 overflow-auto p-4">
                <div className="space-y-2">
                  {formSections.map((section) => {
                    const isExpanded = expandedSections.has(section.id);
                    
                    return (
                      <Card key={section.id} className="rounded-sm border border-gray-200" data-testid={section.marker}>
                        <CardHeader 
                          className="py-3 cursor-pointer hover:bg-gray-50"
                          onClick={() => toggleSection(section.id)}
                        >
                          <div className="flex items-center justify-between">
                            <CardTitle className="text-sm font-medium text-[#16569e] flex items-center gap-2">
                              <Marker id={section.marker} /> {section.id}. {section.title}
                              {section.id === "G" && selectedComponentDbId && (
                                <ComponentDefectsHeaderBadges
                                  defects={componentDefects}
                                  isLoading={isLoadingComponentDefects}
                                />
                              )}
                            </CardTitle>
                            <span data-testid="B7.3">
                              <Marker id="B7.3" />
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4" />
                              ) : (
                                <ChevronRight className="h-4 w-4" />
                              )}
                            </span>
                          </div>
                        </CardHeader>
                        {isExpanded && (
                          <CardContent className="pt-4 border-t border-gray-100">
                            {section.id === "A" ? (
                            <ComponentInformationSection 
                              isExpanded={isExpanded} 
                              selectedComponent={selectedComponent}
                              isModifyMode={isModifyMode || isPreviewMode}
                              isPreviewMode={isPreviewMode}
                              previewChanges={previewChanges}
                              onDataChange={(data) => {
                                // Update modified component data for change tracking
                                if (isModifyMode) {
                                  setModifiedComponentData(data);
                                }
                                if (!originalComponentData && data) {
                                  setOriginalComponentData(JSON.parse(JSON.stringify(data)));
                                }
                              }}
                            />
                          ) : section.id === "B" ? (
                            <FleetComponentInformationSection
                              selectedComponent={selectedComponent}
                              isModifyMode={isModifyMode || isPreviewMode}
                              onDataChange={(data) => {
                                if (isModifyMode) setModifiedComponentData((prev: any) => ({ ...(prev || {}), ...data }));
                              }}
                            />
                          ) : section.id === "C" ? (
                            <RunningHoursConditionSection selectedComponent={selectedComponent} />
                          ) : section.id === "D" ? (
                            <WorkOrdersSection 
                              componentCode={selectedComponent?.code || ""} 
                              componentName={selectedComponent?.name || ""} 
                              componentId={selectedComponent?.actualId}
                              isComponentActive={selectedComponent?.isActive}
                            />
                          ) : section.id === "E" ? (
                            <MaintenanceHistorySection selectedComponent={selectedComponent} />
                          ) : section.id === "F" ? (
                            <SparesSection selectedComponent={selectedComponent} />
                          ) : section.id === "G" ? (
                            <ComponentDefectsSection
                              vesselId={vesselId}
                              componentId={selectedComponentDbId || ""}
                              componentCode={selectedComponent?.code || ""}
                              defects={componentDefects}
                              isLoading={isLoadingComponentDefects}
                              error={componentDefectsError}
                            />
                          ) : section.id === "H" ? (
                            <DrawingsAndManualsSection selectedComponent={selectedComponent} />
                          ) : section.id === "I" ? (
                            <ClassRegulatorySection
                              componentId={selectedComponent?.actualId || selectedComponent?.id}
                              classItem={isClassItem}
                            />
                          ) : section.id === "J" ? (
                            <RequisitionsSection selectedComponent={selectedComponent} />
                          ) : (
                            <p className="text-sm text-gray-500">
                              {section.title} content will be added here
                            </p>
                          )}
                          </CardContent>
                        )}
                      </Card>
                    );
                  })}
                </div>
                
                {/* Submit Changes Button - Only shown in modify mode */}
                {isModifyMode && modifiedComponentData && (
                  <div className="mt-6 pb-4">
                    <button
                      onClick={() => {
                        // Create change request with modified data
                        const changedFields: any = {};
                        if (originalComponentData && modifiedComponentData) {
                          Object.keys(modifiedComponentData).forEach(key => {
                            if (modifiedComponentData[key] !== originalComponentData[key]) {
                              changedFields[key] = {
                                old: originalComponentData[key],
                                new: modifiedComponentData[key]
                              };
                            }
                          });
                        }
                        
                        if (Object.keys(changedFields).length > 0) {
                          // Show review drawer with changes
                          setShowReviewDrawer(true);
                        } else {
                          toast({
                            title: "No Changes",
                            description: "No fields have been modified",
                          });
                        }
                      }}
                      className="w-full bg-[#15569e] text-white py-3 px-4 rounded-lg font-medium hover:bg-[#0d3d6e] transition-colors"
                      disabled={!modifiedComponentData}
                    >
                      Submit Changes
                    </button>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="bg-white rounded-lg shadow-sm h-full flex items-center justify-center">
              <p className="text-gray-500">Select a component to view details</p>
            </div>
          )}
        </div>
        </div>
      </div>

      {/* Component Register Form */}
      {/* Use CR form when in change request mode, AddEditComponentForm otherwise */}
      {isChangeRequestMode ? (
        <ComponentRegisterFormCR
          isOpen={isComponentFormOpen}
          onClose={() => {
            setIsComponentFormOpen(false);
            if (isChangeRequestMode) {
              exitChangeRequestMode();
              reset();
              setLocation("/pms/modify-pms");
            }
          }}
          selectedComponent={selectedComponent}
        />
      ) : (
        <AddEditComponentForm 
          isOpen={isComponentFormOpen}
          onClose={() => {
            setIsComponentFormOpen(false);
            setEditingComponentId(null);
            setEditingComponentCode(null);
            // If in change mode and closing without submitting, go back to ModifyPMS
            if (isChangeMode) {
              exitChangeRequestMode();
              reset();
              setLocation("/pms/modify-pms");
            }
          }}
          componentId={editingComponentId}
          parentComponent={!editingComponentId && selectedComponent ? { 
            code: selectedComponent.code, 
            id: selectedComponent.actualId || selectedComponent.id, 
            name: selectedComponent.name 
          } : undefined}
        />
      )}

      {/* Review Changes Drawer */}
      {(isChangeMode || isModifyMode) && selectedComponent && (
        <ReviewChangesDrawer
          isOpen={showReviewDrawer}
          onClose={() => setShowReviewDrawer(false)}
          targetType="component"
          targetId={selectedComponent.actualId || selectedComponent.id}
          formatValue={formatComponentChangeValue}
        />
      )}
      
      {/* Sticky Footer for Modify Mode */}
      {isModifyMode && showModifySubmitFooter && (
        <div className="fixed bottom-0 left-0 right-0 bg-white border-t-2 border-gray-200 shadow-lg z-50">
          <div className="container mx-auto px-6 py-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <span className="text-sm font-medium text-gray-700">
                  {selectedComponent 
                    ? `Selected: ${selectedComponent.code} ${selectedComponent.name}`
                    : 'Select a component to modify'}
                </span>
                {selectedComponent && (
                  <span className="text-xs text-gray-500">
                    • Make your changes then click Submit
                  </span>
                )}
              </div>
              <div className="flex gap-3">
                <Button
                  variant="outline"
                  onClick={() => {
                    setShowModifySubmitFooter(false);
                    setLocation('/pms/modify-pms');
                  }}
                >
                  Cancel
                </Button>
                <Button
                  className="bg-[#52BAF3] hover:bg-[#40a8e0] text-white"
                  onClick={handleModifySubmit}
                  disabled={!selectedComponent}
                >
                  Submit Change Request
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete Component</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-gray-600" data-testid="text-delete-confirm-message">
            Are you sure you want to delete this component? It will be hidden from normal Office and Vessel Component views and cannot be restored through normal editing. Existing Work Orders and maintenance history will be retained.
          </p>
          <div className="flex justify-end gap-2 mt-4">
            <Button
              variant="outline"
              onClick={() => { setDeleteDialogOpen(false); setPendingDeleteId(null); }}
              data-testid="btn-delete-cancel"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => confirmDelete()}
              disabled={deleteMutation.isPending}
              data-testid="btn-delete-confirm"
            >
              {deleteMutation.isPending ? "Deleting..." : "Delete"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={validationErrorDialogOpen} onOpenChange={setValidationErrorDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-600">
              <AlertCircle className="h-5 w-5" />
              {validationErrorTitle}
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-gray-600" data-testid="text-validation-error-message">
            {validationErrorMessage}
          </p>
          <div className="flex justify-end mt-4">
            <Button
              variant="outline"
              onClick={() => { setValidationErrorDialogOpen(false); setPendingDeleteId(null); }}
              data-testid="btn-validation-error-ok"
            >
              OK
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Components;