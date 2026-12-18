type EventHandler = (...args: any[]) => void;

export const OAUTH2_AUTHORIZATION_STATUS_CHANGE = 'OAUTH2_AUTHORIZATION_STATUS_CHANGE';
// This event is emitted when remote cloud sync file is changed, including project, workspace creation, deletion and update.
export const CLOUD_SYNC_FILE_CHANGE = 'CLOUD_SYNC_FILE_CHANGE';
// Lets the Konnect settings modal start a sync without being handed a callback by whichever
// sidebar variant happens to be rendered (they're mutually exclusive routes).
export const KONNECT_SYNC_TRIGGER = 'KONNECT_SYNC_TRIGGER';
// This event is emitted when the Konnect Personal Access Token (PAT) changes.
export const KONNECT_AUTH_CHANGE = 'KONNECT_AUTH_CHANGE';
// Asks the current workspace to open its environments edit modal (the picker's manage
// dialog) with an environment preselected. Emitted from editors whose "open variable
// source" action targets a collection environment of the workspace they belong to.
export const OPEN_ENVIRONMENTS_MODAL = 'OPEN_ENVIRONMENTS_MODAL';
// Emitted with the organization id after a Git project is shared with, or cloned from, the organization.
export const DISCOVERABLE_GIT_PROJECTS_CHANGE = 'DISCOVERABLE_GIT_PROJECTS_CHANGE';

type UIEventType =
  | 'CLOSE_TAB'
  | 'CHANGE_ACTIVE_ENV'
  | typeof CLOUD_SYNC_FILE_CHANGE
  | typeof OAUTH2_AUTHORIZATION_STATUS_CHANGE
  | typeof KONNECT_SYNC_TRIGGER
  | typeof OPEN_ENVIRONMENTS_MODAL
  | typeof KONNECT_AUTH_CHANGE
  | typeof DISCOVERABLE_GIT_PROJECTS_CHANGE;
class EventBus {
  private events: Record<UIEventType, EventHandler[]> = {
    CLOSE_TAB: [],
    CHANGE_ACTIVE_ENV: [],
    [CLOUD_SYNC_FILE_CHANGE]: [],
    [OAUTH2_AUTHORIZATION_STATUS_CHANGE]: [],
    [KONNECT_SYNC_TRIGGER]: [],
    [OPEN_ENVIRONMENTS_MODAL]: [],
    [KONNECT_AUTH_CHANGE]: [],
    [DISCOVERABLE_GIT_PROJECTS_CHANGE]: [],
  };

  // Subscribe to event, returns unsubscribe function
  on(event: UIEventType, handler: EventHandler): () => void {
    if (!this.events[event]) {
      this.events[event] = [];
    }
    this.events[event].push(handler);
    return () => this.off(event, handler);
  }

  // Unsubscribe from event
  off(event: UIEventType, handler: EventHandler): void {
    if (!this.events[event]) {
      return;
    }
    this.events[event] = this.events[event].filter(h => h !== handler);
  }

  // emit event
  emit(event: UIEventType, ...args: any[]): void {
    if (!this.events[event]) {
      return;
    }
    this.events[event].forEach(handler => handler(...args));
  }
}

const uiEventBus = new EventBus();
export default uiEventBus;
