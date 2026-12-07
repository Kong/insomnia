import { useLocalStorage } from 'react-use';

import type { ResponsePluginEntry } from '../../konnect/response-diagnostics';
import { AnalyticsEvent } from '../analytics';

export const KONNECT_PLUGINS_PANE_HIDDEN_KEY = 'konnect-plugins-pane-hidden';

/**
 * Visibility state for the Konnect response plugins pane. The HTTP and WebSocket
 * response panes share one stored preference, so hiding the pane hides it in both.
 */
export function useKonnectPluginsPane(entries: ResponsePluginEntry[]) {
  const [storedHidden, setStoredHidden] = useLocalStorage<boolean>(KONNECT_PLUGINS_PANE_HIDDEN_KEY, false);
  const available = entries.length > 0;
  const hidden = storedHidden === true;
  const show = available && !hidden;
  const setVisibility = (nextHidden: boolean) => {
    window.main.trackAnalyticsEvent({
      event: AnalyticsEvent.konnectPluginsPaneToggled,
      properties: { hidden: nextHidden },
    });
    setStoredHidden(nextHidden);
  };
  return { available, hidden, show, setVisibility };
}
