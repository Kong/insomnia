import { useEffect, useState } from 'react';

import { useRootLoaderData } from '~/ui/hooks/use-root-loader-data';

export type PaneDirection = 'horizontal' | 'vertical';

/**
 * Pane split direction used by the workspace debug views: forced vertical by
 * settings, otherwise vertical below the narrow-layout breakpoint.
 */
export const usePaneDirection = (): PaneDirection => {
  const { settings } = useRootLoaderData()!;
  const [direction, setDirection] = useState<PaneDirection>(() =>
    settings.forceVerticalLayout || window.matchMedia('(max-width: 880px)').matches ? 'vertical' : 'horizontal',
  );

  useEffect(() => {
    if (settings.forceVerticalLayout) {
      setDirection('vertical');
      return;
    }
    const mediaQuery = window.matchMedia('(max-width: 880px)');
    setDirection(mediaQuery.matches ? 'vertical' : 'horizontal');

    const handleChange = (event: MediaQueryListEvent) => {
      setDirection(event.matches ? 'vertical' : 'horizontal');
    };
    mediaQuery.addEventListener('change', handleChange);

    return () => {
      mediaQuery.removeEventListener('change', handleChange);
    };
  }, [settings.forceVerticalLayout]);

  return direction;
};
