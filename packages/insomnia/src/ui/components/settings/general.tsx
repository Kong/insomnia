import { type HttpVersion, HttpVersions, isMac, strings, UpdateChannel } from 'insomnia-data/common';
import React, { type FC, Fragment } from 'react';

import { useSettings } from '~/ui/hooks/data/use-setting-data';
import { useHideSecretValues } from '~/ui/hooks/use-organization-features';
import { useRootLoaderData } from '~/ui/hooks/use-root-loader-data';
import { clearOAuthWindowSessionId } from '~/ui/spawn-oauth-window';

import {
  EditorKeyMap,
  MAX_EDITOR_FONT_SIZE,
  MAX_INTERFACE_FONT_SIZE,
  MIN_EDITOR_FONT_SIZE,
  MIN_INTERFACE_FONT_SIZE,
  updatesSupported,
} from '../../../common/constants';
import { docsKeyMaps } from '../../../common/documentation';
import { Link } from '../base/link';
import { CheckForUpdatesButton } from '../check-for-updates-button';
import { showModal } from '../modals';
import { AlertModal } from '../modals/alert-modal';
import { BooleanSetting } from './boolean-setting';
import { EnumSetting } from './enum-setting';
import { LocalEncryptionKeyPanel } from './local-encryption-key-panel';
import { NumberSetting } from './number-setting';
import { TextArraySetting } from './text-array-setting';
import { TextSetting } from './text-setting';
import { VaultKeyPanel } from './vault-key-panel';

// Hiding Confidential values again does not undo what was already written to the local
// timeline/response history while they were visible, so both directions get a heads-up.
const onHideConfidentialValuesToggled = (isHiding: boolean) => {
  if (isHiding) {
    showModal(AlertModal, {
      title: 'Hiding Confidential Variables',
      message:
        'You are now hiding Confidential variables in the Insomnia UI. Consider clearing your Response History to remove any potentially confidential information from your local logs/history. You can do this in a Collection’s Settings, or globally from the Tools menu.',
    });
    return;
  }

  showModal(AlertModal, {
    title: 'Confidential Variables Are Now Visible',
    message:
      'Confidential variables are now visible. FYI, they will persist locally in your local logs/Response History.',
  });
};

export const General: FC = () => {
  const { settings } = useSettings();
  const { userSession } = useRootLoaderData()!;
  const isLoggedIn = Boolean(userSession.id);
  const { isEnforcedByOrganization: isHideSecretValuesEnforced } = useHideSecretValues();

  return (
    <div className="relative p-4">
      <h2 className="sticky top-0 left-0 z-10 bg-(--color-bg) pt-2 pb-2 text-lg font-bold">Application</h2>

      <div className="">
        <div>
          <BooleanSetting label="Use bulk header editor" setting="useBulkHeaderEditor" />
          <BooleanSetting
            label="Use vertical layout"
            setting="forceVerticalLayout"
            help="If checked, stack request and response panels vertically. Otherwise they will be side-by-side above 880px."
          />
          <BooleanSetting
            label="Template tags show variable source and value"
            help="If checked, reveals the environment variable source and value in the template tag. Otherwise, hover over the template tag to see the source and value."
            setting="showVariableSourceAndValue"
          />
        </div>
        <div>
          <BooleanSetting label="Reveal passwords" setting="showPasswords" />
          {!isMac && <BooleanSetting label="Hide menu bar" setting="autoHideMenuBar" />}
          <BooleanSetting label="Raw template syntax" setting="nunjucksPowerUserMode" />
          <BooleanSetting
            label="Sidebar focus for collections"
            setting="sidebarFocusForCollections"
            help="If checked, clicking a collection or anything inside it narrows the sidebar to that collection's contents. Otherwise the full project tree stays visible."
          />
          <BooleanSetting
            label="Show legacy unit tests"
            setting="enableLegacyUnitTests"
            help="If checked, the Tests tab will always be shown in the collection view. Otherwise, it will only be shown if the collection already has legacy tests."
          />
          <BooleanSetting
            label="Hide Confidential values in Preview/Console"
            setting="hideSecretValuesInPreviewAndConsole"
            onAfterToggle={onHideConfidentialValuesToggled}
            {...(isHideSecretValuesEnforced
              ? { checked: true, disabled: true, help: 'Enforced by your organization' }
              : {})}
          />
        </div>
      </div>

      <div className="row-fill row-fill--top pad-top-sm">
        <NumberSetting
          label="Autocomplete popup delay (ms)"
          setting="autocompleteDelay"
          help="Delay the autocomplete popup by milliseconds. Enter 0 to disable the autocomplete delay."
          min={0}
          max={3000}
          step={100}
        />
      </div>

      <h2 className="sticky top-0 left-0 z-10 bg-(--color-bg) pt-5 pb-2 text-lg font-bold">Font</h2>

      <div className="row-fill row-fill--top">
        <div>
          <BooleanSetting label="Indent with tabs" setting="editorIndentWithTabs" />
          <BooleanSetting label="Wrap text editor lines" setting="editorLineWrapping" />
        </div>
        <div>
          <BooleanSetting label="Font ligatures" setting="fontVariantLigatures" />
        </div>
      </div>

      <div className="form-row pad-top-sm">
        <div className="form-row">
          <TextSetting
            label="Interface font"
            setting="fontInterface"
            help="Enter a comma-separated list of fonts. If left empty, uses system defaults."
            placeholder="-- System Default --"
          />
          <NumberSetting
            label="Interface font size (px)"
            setting="fontSize"
            min={MIN_INTERFACE_FONT_SIZE}
            max={MAX_INTERFACE_FONT_SIZE}
          />
        </div>
      </div>

      <div className="form-row">
        <TextSetting
          label="Text editor font"
          setting="fontMonospace"
          help="Enter a comma-separated list of monospace fonts. If left empty, uses system defaults."
          placeholder="-- System Default --"
        />
        <NumberSetting
          label="Editor Font Size (px)"
          setting="editorFontSize"
          min={MIN_EDITOR_FONT_SIZE}
          max={MAX_EDITOR_FONT_SIZE}
        />
      </div>

      <div className="form-row">
        <NumberSetting label="Editor Indent Size" setting="editorIndentSize" help="" min={1} max={16} />

        <EnumSetting<EditorKeyMap>
          label="Text Editor Key Map"
          setting="editorKeyMap"
          help={
            isMac &&
            settings.editorKeyMap === EditorKeyMap.vim && (
              <Fragment>
                To enable key-repeating with Vim on macOS, see{' '}
                <Link href={docsKeyMaps}>
                  documentation <i className="fa fa-external-link-square" />
                </Link>
              </Fragment>
            )
          }
          values={[
            { value: EditorKeyMap.default, name: 'Default' },
            { value: EditorKeyMap.vim, name: 'Vim' },
            { value: EditorKeyMap.emacs, name: 'Emacs' },
            { value: EditorKeyMap.sublime, name: 'Sublime' },
          ]}
        />
      </div>
      <div className="form-row">
        <BooleanSetting
          label="Enable Key Map settings for one-line editors (e.g. headers, query parameters, urls, etc.)"
          setting="enableKeyMapForInlineTextEditors"
        />
      </div>

      <h2 className="sticky top-0 left-0 z-10 bg-(--color-bg) pt-5 pb-2 text-lg font-bold">Request / Response</h2>

      <div className="row-fill row-fill--top">
        <div>
          <BooleanSetting
            label="Validate certificates"
            setting="validateSSL"
            help="If checked, validate SSL certificates for API requests. This does not affect SSL certificate validation during authentication."
          />
          <BooleanSetting label="Follow redirects" setting="followRedirects" />
          <BooleanSetting
            label="Filter responses by environment"
            setting="filterResponsesByEnv"
            help="If checked, only show responses sent under the active environment. "
          />
        </div>
        <div>
          <BooleanSetting label="Disable JS in HTML preview" setting="disableHtmlPreviewJs" />
          <BooleanSetting label="Disable links in response viewer" setting="disableResponsePreviewLinks" />
        </div>
      </div>

      <div className="form-row pad-top-sm">
        <EnumSetting<HttpVersion>
          label="Preferred HTTP version"
          setting="preferredHttpVersion"
          values={[
            { value: HttpVersions.default, name: 'Default' },
            { value: HttpVersions.V1_0, name: 'HTTP 1.0' },
            { value: HttpVersions.V1_1, name: 'HTTP 1.1' },
            { value: HttpVersions.V2PriorKnowledge, name: 'HTTP/2 PriorKnowledge' },
            { value: HttpVersions.V2_0, name: 'HTTP/2' },
            // Enable when our version of libcurl supports HTTP/3
            // see: https://github.com/JCMais/node-libcurl/issues/233
            // { value: HttpVersions.v3, name: 'HTTP/3' },
          ]}
          help="Select the preferred HTTP version for requests. The version will fall back if it can’t be negotiated."
        />
      </div>

      <div className="form-row pad-top-sm">
        <NumberSetting
          label="Maximum Redirects"
          setting="maxRedirects"
          help="Enter the maximum amount of redirects to follow. Enter -1 for unlimited redirects."
          min={-1}
        />
        <NumberSetting
          label="Request timeout (ms)"
          setting="timeout"
          help="Enter the maximum milliseconds allotted before a request will timeout. Enter 0 to disable timeouts. "
          min={0}
          step={100}
        />
      </div>

      <div className="form-row pad-top-sm">
        <NumberSetting
          label="Response history limit"
          setting="maxHistoryResponses"
          help="Enter the number of responses to keep for each request. Enter -1 to keep all response history."
          min={-1}
        />
        <NumberSetting
          label="Max timeline chunk size (KiB)"
          setting="maxTimelineDataSizeKB"
          help="Enter the maximum size in kibibytes to show on the response timeline. Decrease the number for less detailed responses."
          min={0}
        />
      </div>

      <h2 className="sticky top-0 left-0 z-10 bg-(--color-bg) pt-5 pb-2 text-lg font-bold">Security</h2>
      <div className="form-row pad-top-sm">
        <BooleanSetting
          label="Clear OAuth 2 session on start"
          setting="clearOAuth2SessionOnRestart"
          help="If checked, clears the OAuth session every time Insomnia is relaunched."
        />
        <button
          className="pointer flex h-(--line-height-xs) items-center justify-center rounded-md border border-solid border-(--hl-lg) px-(--padding-sm) hover:bg-(--hl-xs)"
          onClick={clearOAuthWindowSessionId}
        >
          Clear OAuth 2 session
        </button>
      </div>
      <div className="form-row pad-top-sm">
        <BooleanSetting
          label="Validate certificates during authentication"
          setting="validateAuthSSL"
          help="If checked, validates SSL certificates during authentication flows."
        />
      </div>
      {isLoggedIn && <VaultKeyPanel />}
      <LocalEncryptionKeyPanel />

      <div className="form-row pad-top-sm">
        <TextArraySetting
          label="What folders can Insomnia access?"
          setting="dataFolders"
          help="This allows you to control what folders Insomnia (and scripts within Insomnia) can read/write to."
          placeholder="e.g., /Users/folder1"
        />
      </div>

      {updatesSupported() && (
        <Fragment>
          <h2 className="sticky top-0 left-0 z-10 bg-(--color-bg) pt-5 pb-2 text-lg font-bold">Software Updates</h2>
          <div className="flex w-full items-center justify-between gap-2">
            <BooleanSetting
              label="Automatically download and install updates"
              setting="updateAutomatically"
              help="If disabled, receive a notification in-app when a new update is available."
            />
            <CheckForUpdatesButton />
          </div>

          <div className="for-row pad-top-sm">
            <EnumSetting<UpdateChannel>
              label="Update channel"
              setting="updateChannel"
              values={[
                { value: UpdateChannel.stable, name: 'Release (recommended)' },
                { value: UpdateChannel.beta, name: 'Early access (beta)' },
              ]}
            />
          </div>
        </Fragment>
      )}

      {!updatesSupported() && (
        <>
          <hr className="pad-top" />
          <h2>Notifications</h2>
          <BooleanSetting label="Do not notify of new releases" setting="disableUpdateNotification" />
        </>
      )}

      <h2 className="sticky top-0 left-0 z-10 bg-(--color-bg) pt-5 pb-2 text-lg font-bold">Plugins</h2>
      <TextSetting
        label="Additional Plugin Path"
        setting="pluginPath"
        help="Add a custom path to direct Insomnia to a different plugin directory."
        placeholder="~/.insomnia:/other/path"
      />

      {!isLoggedIn && (
        <>
          <h2 className="sticky top-0 left-0 z-10 bg-(--color-bg) pt-5 pb-2 text-lg font-bold">Network Activity</h2>
          <BooleanSetting label="Send Anonymous Usage Statistics" setting="enableAnalytics" disabled={isLoggedIn} />
          <div className="py-2 pl-5 text-sm opacity-50">
            Help Kong improve its products by sending anonymous data about features and plugins used, hardware and
            software configuration, statistics on number of requests, {strings.collection.plural.toLowerCase()},{' '}
            {strings.document.plural.toLowerCase()}, etc.
          </div>
          <div className="py-2 pl-5 text-sm opacity-50">
            Please note that this will not include personal data or any sensitive information, such as request data,
            names, etc.
          </div>
        </>
      )}
    </div>
  );
};
