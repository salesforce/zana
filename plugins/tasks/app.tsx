import './styles';
import { definePluginApp } from "./compat/app";
import {
  TASK_DRAFTS_ACTION,
  TASK_DRAFTS_TITLE,
  TaskDraftDirectiveCard,
  TaskDraftsPanel,
} from "./drafts/panel.js";
import { TasksPanel } from "./shell/panel.js";
import { TasksSidebarAccessory } from "./shell/sidebar-accessory.js";
import { TaskDirectiveCard, TaskEmbedPanel } from "./views/embed/index.js";

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "tasks",
    title: "Tasks",
    icon: "ListTodo",
    path: "tasks",
    component: TasksPanel,
    experimental_sidebarAccessory: TasksSidebarAccessory,

  });
  app.slots.threadPanelAction({
    id: "task",
    title: "Task",
    icon: "ListTodo",
    component: (props) => <div className="bb-tasks" style={{ height: "100%" }}><TaskEmbedPanel {...props} /></div>,
  });
  app.slots.messageDirective({ id: "task", component: (props) => <div className="bb-tasks"><TaskDirectiveCard {...props} /></div> });
  app.slots.threadPanelAction({
    id: TASK_DRAFTS_ACTION,
    title: TASK_DRAFTS_TITLE,
    icon: "ListTodo",
    layout: "flush",
    component: TaskDraftsPanel,
  });
  app.slots.messageDirective({
    id: "task-draft",
    hideInAssistant: true,
    component: (props) => <div className="bb-tasks"><TaskDraftDirectiveCard {...props} /></div>,
  });
});
