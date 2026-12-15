/**
 * @vitest-environment jsdom
 */
import React, { act, type FC } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ServerDataCacheProvider, serverQueryClient } from '~/ui/context/app/server-data-context';
import { useServerQuery } from '~/ui/hooks/use-query';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// TanStack batches observer notifications with setTimeout(0); let them land before asserting.
const flush = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));

describe('useServerQuery', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    // The provider shares a module-level client, so drop this test's cache entries before the next.
    serverQueryClient.clear();
  });

  const renderConsumers = async (queryFn: () => Promise<string>, initialData?: string) => {
    const Consumer: FC = () => {
      const { data } = useServerQuery({
        queryKey: ['use-query-test'],
        queryFn,
        // A local seed (e.g. localStorage) is marked stale so the first mount still fetches.
        ...(initialData === undefined ? {} : { initialData, initialDataUpdatedAt: 0 }),
      });
      return <span data-testid="value">{data}</span>;
    };

    // Re-rendering the same tree keeps the provider (and its query client) mounted, so each extra
    // consumer is a new observer mounting on an existing query.
    let count = 1;
    const render = async () => {
      await act(async () => {
        root.render(
          <ServerDataCacheProvider>
            {Array.from({ length: count }, (_, i) => (
              <Consumer key={i} />
            ))}
          </ServerDataCacheProvider>,
        );
      });
      await flush();
    };

    await render();

    return {
      addConsumer: async () => {
        count += 1;
        await render();
      },
      values: () => Array.from(container.querySelectorAll('[data-testid="value"]'), el => el.textContent),
    };
  };

  it('fetches once on first mount even when seeded with initialData', async () => {
    const queryFn = vi.fn(async () => 'server');
    const { values } = await renderConsumers(queryFn, 'seed');

    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(values()).toEqual(['server']);
  });

  it('does not refetch when more consumers of a fresh query mount', async () => {
    const queryFn = vi.fn(async () => 'server');
    const { addConsumer, values } = await renderConsumers(queryFn, 'seed');

    await addConsumer();
    await addConsumer();

    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(values()).toEqual(['server', 'server', 'server']);
  });

  it('does not refetch when more consumers mount for a query without initialData', async () => {
    const queryFn = vi.fn(async () => 'server');
    const { addConsumer } = await renderConsumers(queryFn);

    await addConsumer();

    expect(queryFn).toHaveBeenCalledTimes(1);
  });
});
