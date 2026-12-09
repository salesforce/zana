import { definePluginApp } from '@zana-ai/zcc-plugin-sdk/app';
import { DemoCockpit } from './Cockpit.js';
import { cockpitName } from './config.js';

export default definePluginApp(app => {
  app.slots.navPanel({ id: 'main', title: cockpitName, icon: 'LayoutDashboard',
    component: ({ viewProfile }) => <DemoCockpit viewId={viewProfile?.id} /> });
});
