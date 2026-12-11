import type { Settings, UserSession } from 'insomnia-data';
import { useRouteLoaderData } from 'react-router';

// What the root loader returns. `settings` is only the initial snapshot that `useSettings` falls back to.
export interface RootLoaderData {
  settings: Settings;
  userSession: UserSession;
}

// Settings have been removed from the root loader data return type to force reading them with `useSettings` instead.
export const useRootLoaderData = () => {
  return useRouteLoaderData('root') as Omit<RootLoaderData, 'settings'> | undefined;
};
