/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ExampleEditorContext, type ExampleEditorContextValue } from '~/ui/context/example-editor-context';
import type { ExampleTryResult } from '~/ui/hooks/use-example-try-it';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// The components under test rely on the automatic JSX runtime, which this test
// environment does not provide; expose React for their classic transform.
(globalThis as { React?: typeof React }).React = React;

const testState = vi.hoisted(() => ({
  viewerMounts: 0,
  showError: vi.fn(),
}));

// vi.mock factories are hoisted above static imports, so a static React import
// would still be uninitialized when the factory runs.
vi.mock('react-aria-components', async () => {
  const React = await import('react');
  const wrap =
    (tag: string) =>
    ({ children }: { children?: React.ReactNode }) =>
      React.createElement(tag, null, children);
  return {
    Tabs: wrap('div'),
    TabList: wrap('div'),
    Tab: wrap('div'),
    TabPanel: wrap('div'),
    Button: ({ children, onPress }: { children?: React.ReactNode; onPress?: () => void }) =>
      React.createElement('button', { onClick: onPress }, children),
  };
});

vi.mock('~/ui/components/.client/codemirror/code-editor', () => ({ CodeEditor: () => null }));
vi.mock('~/ui/components/base/dropdown', () => ({
  Dropdown: ({ children, triggerButton }: { children?: React.ReactNode; triggerButton?: React.ReactNode }) => (
    <div>
      {triggerButton}
      {children}
    </div>
  ),
  DropdownItem: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ItemContent: () => null,
}));
vi.mock('~/ui/components/examples/example-response-headers-editor', () => ({
  ExampleResponseHeadersEditor: () => null,
}));
vi.mock('~/ui/components/modals', () => ({ showError: testState.showError }));
vi.mock('~/ui/components/panes/pane', () => ({
  Pane: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  PaneBody: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  PaneHeader: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('~/ui/components/panes/placeholder-response-pane', () => ({
  PlaceholderResponsePane: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('~/ui/components/response-timer', () => ({ ResponseTimer: () => null }));
vi.mock('~/ui/components/tags/size-tag', () => ({ SizeTag: () => null }));
vi.mock('~/ui/components/tags/status-tag', () => ({ StatusTag: () => null }));
vi.mock('~/ui/components/tags/time-tag', () => ({ TimeTag: () => null }));
vi.mock('~/ui/components/viewers/response-headers-viewer', () => ({ ResponseHeadersViewer: () => null }));
vi.mock('~/ui/components/viewers/response-timeline-viewer', () => ({ ResponseTimelineViewer: () => null }));
vi.mock('~/network/cancellation.renderer', () => ({ cancelRequestById: vi.fn() }));
vi.mock('~/ui/hooks/use-execution-state', () => ({ useExecutionState: () => ({ steps: [] }) }));
vi.mock('~/ui/hooks/use-root-loader-data', () => ({
  useRootLoaderData: () => ({
    settings: { disableHtmlPreviewJs: false, disableResponsePreviewLinks: false, editorFontSize: 12 },
  }),
}));
vi.mock('~/ui/utils/example-telemetry', () => ({ trackExampleResponseApplied: vi.fn() }));

// The real viewer latches its body in state from the first mount; the mock does
// too, so only a remount can change what it shows. The factory is hoisted, hence
// the dynamic import.
vi.mock('~/ui/components/viewers/response-viewer', async () => {
  const React = await import('react');
  return {
    ResponseViewer: ({ responseId }: { responseId: string }) => {
      const [latchedResponseId] = React.useState(() => {
        testState.viewerMounts += 1;
        return responseId;
      });
      return React.createElement('div', { 'data-testid': 'viewer' }, latchedResponseId);
    },
  };
});

import { ExampleResponsePane } from './example-response-pane';

const result = (id: string, body: string): ExampleTryResult =>
  ({
    response: {
      _id: id,
      statusCode: 200,
      statusMessage: 'OK',
      headers: [],
      bodyBuffer: new TextEncoder().encode(body),
      bytesContent: body.length,
      bytesRead: body.length,
    },
    timeline: [],
  }) as unknown as ExampleTryResult;

const contextValue: ExampleEditorContextValue = {
  exampleId: 'ex_a',
  description: '',
  request: {} as ExampleEditorContextValue['request'],
  response: { statusCode: 200, statusMessage: 'OK', headers: [], body: '' } as ExampleEditorContextValue['response'],
  patchExample: vi.fn(),
  patchExampleRequest: vi.fn(),
  patchExampleResponse: vi.fn(),
};

const renderPane = (tryItResult: ExampleTryResult) => (
  <ExampleEditorContext.Provider value={contextValue}>
    <ExampleResponsePane tryItResult={tryItResult} isSending={false} />
  </ExampleEditorContext.Provider>
);

const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
  }
};

describe('ExampleResponsePane', () => {
  beforeEach(() => {
    testState.viewerMounts = 0;
    testState.showError.mockClear();
  });

  it('remounts the response viewer for a new result so the body does not carry over', async () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const viewer = () => container.querySelector('[data-testid="viewer"]')?.textContent;

    await act(async () => {
      root.render(renderPane(result('res_a', 'AAAA')));
    });
    await settle();
    expect(viewer()).toBe('res_a');
    expect(testState.viewerMounts).toBe(1);

    // Same pane instance, new result: without a key the viewer would latch
    // "res_a" and show the wrong body.
    await act(async () => {
      root.render(renderPane(result('res_b', 'BBBB')));
    });
    await settle();
    expect(viewer()).toBe('res_b');
    expect(testState.viewerMounts).toBe(2);

    act(() => root.unmount());
  });
});
