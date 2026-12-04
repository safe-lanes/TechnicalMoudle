// Test-only entry point, bundled by scripts/verify-defect-offline-uuid.mjs.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';
import { queryClient } from '@/lib/queryClient';
import DefectsLogWithTabs from '@/pages/defects/DefectsLogWithTabs';
import DefectsCoC from '@/pages/defects/DefectsCoC';
import DefectFormWizard from '@/pages/defects/DefectFormWizard';

const params = new URLSearchParams(location.search);
const screen = params.get('screen');
const mode = params.get('mode') || 'new';
const close = () => { window.fixtureClosed = true; };
window.fixtureEvents = [];
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      {screen === 'log' ? <DefectsLogWithTabs /> :
        screen === 'coc' ? <DefectsCoC /> :
          <DefectFormWizard
            mode={mode === 'view' ? 'view' : mode === 'new' ? 'new' : 'edit'}
            defect={mode === 'new' ? undefined : window.fixtureDefect}
            initialStep={mode === 'close' ? 3 : 1}
            onBack={close}
            onCompleted={close}
          />}
    </TooltipProvider>
  </QueryClientProvider>,
);
