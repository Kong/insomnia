import React, { type FunctionComponent } from 'react';
import { Button, Tab, TabList, TabPanel, Tabs } from 'react-aria-components';

import { CodeEditor } from '~/ui/components/.client/codemirror/code-editor';
import { KongLogo } from '~/ui/components/kong-logo';
import { useKonnectPluginsPane } from '~/ui/hooks/use-konnect-plugins-pane';

import { readGrpcResponsePluginEntries } from '../../../konnect/response-diagnostics/grpc';
import type { GrpcRequestState } from '../../utils/grpc';
import { GrpcStatusTag } from '../tags/grpc-status-tag';
import { KonnectPluginsPane } from './konnect-plugins-pane';
import { Pane, PaneBody, PaneHeader } from './pane';
interface Props {
  grpcState: GrpcRequestState;
  isKonnectRequest?: boolean;
}

export const GrpcResponsePane: FunctionComponent<Props> = ({
  grpcState: { running, responseMessages, status, error, responseHeaders, trailerHeaders },
  isKonnectRequest,
}) => {
  const messageTabs = responseMessages.map((m, index) => ({ id: m.id, text: m.text, name: `Response ${index + 1}` }));
  const pluginEntries =
    status && isKonnectRequest
      ? readGrpcResponsePluginEntries(status.code, status.details, [
          ...(responseHeaders ?? []),
          ...(trailerHeaders ?? []),
        ])
      : [];
  const pluginsPane = useKonnectPluginsPane(pluginEntries);
  return (
    <Pane type="response">
      <PaneHeader className="row-spaced">
        <div className="no-wrap scrollable scrollable--no-bars pad-left">
          {running && <i className="fa fa-refresh fa-spin margin-right-sm" />}
          {status && <GrpcStatusTag statusCode={status.code} statusMessage={status.details} />}
          {!status && error && <GrpcStatusTag statusMessage={error.message} />}
          {pluginsPane.available && (
            <Button
              className="inline-flex items-center justify-center gap-2 rounded-xs border border-transparent px-(--padding-sm) py-(--padding-xs) align-middle leading-[1em] text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm)"
              onPress={() => pluginsPane.setVisibility(!pluginsPane.hidden)}
            >
              <KongLogo width="1em" height="1em" />
              {pluginsPane.show ? 'Hide Plugins' : 'Show Plugins'}
            </Button>
          )}
        </div>
      </PaneHeader>
      <PaneBody>
        {responseMessages.length ? (
          <Tabs aria-label="Grpc tabbed messages tabs" className="flex h-full w-full flex-1 flex-col">
            <TabList
              items={messageTabs}
              className="flex h-(--line-height-sm) w-full shrink-0 items-center overflow-x-auto border-b border-solid border-b-(--hl-md) bg-(--color-bg)"
            >
              {item => (
                <Tab
                  className="flex h-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-1 text-(--hl) outline-hidden transition-colors duration-300 select-none hover:bg-(--hl-sm) hover:text-(--color-font) focus:bg-(--hl-sm) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font) aria-selected:hover:bg-(--hl-sm) aria-selected:focus:bg-(--hl-sm)"
                  id={item.id}
                >
                  {item.name}
                </Tab>
              )}
            </TabList>
            {messageTabs
              .filter(msg => msg.id !== 'body')
              .map(m => (
                <TabPanel key={m.id} id={m.id} className="h-full w-full overflow-y-auto">
                  <CodeEditor
                    id={'grpc-request-editor-tab' + m.id}
                    defaultValue={m.text}
                    mode="application/json"
                    enableNunjucks
                    readOnly
                    autoPrettify
                  />
                </TabPanel>
              ))}
          </Tabs>
        ) : null}
      </PaneBody>
      {pluginsPane.show && (
        <KonnectPluginsPane entries={pluginEntries} onHide={() => pluginsPane.setVisibility(true)} />
      )}
    </Pane>
  );
};
