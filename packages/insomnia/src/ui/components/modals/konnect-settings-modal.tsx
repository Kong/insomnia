import { services } from 'insomnia-data';
import { useEffect, useState } from 'react';
import {
  Button,
  Dialog,
  Form,
  Heading,
  Modal,
  ModalOverlay,
  Tab,
  TabList,
  TabPanel,
  Tabs,
} from 'react-aria-components';

import { isDevelopment } from '~/common/constants';
import { database } from '~/common/database';
import { fetchKonnectOrganizationId, validatePat } from '~/konnect/api';
import { getKonnectOrganizationIdForAccount } from '~/konnect/auth';
import { markKonnectOAuthNoticeSeen } from '~/konnect/konnect-oauth-utils';
import { getProjectFilter, setProjectFilter } from '~/konnect/project-filter';
import { AnalyticsEvent } from '~/ui/analytics';
import uiEventBus, { KONNECT_AUTH_CHANGE, KONNECT_SYNC_TRIGGER } from '~/ui/event-bus';
import { useSettings } from '~/ui/hooks/data/use-settings';
import { useRootLoaderData } from '~/ui/hooks/use-root-loader-data';

import { useSettingsPatcher } from '../../hooks/use-request';
import { PromptButton } from '../base/prompt-button';
import { Icon } from '../icon';

type OAuthTokenState = Awaited<ReturnType<typeof window.main.konnectOAuth.getTokenStatus>>['state'];

export const KonnectSettingsModal = ({
  onClose,
  onDisconnect,
  konnectSyncEnabled = true,
  onlyUpdateKonnectAuth = false,
}: {
  onClose: () => void;
  onDisconnect?: () => void;
  /** Whether the account holds the Konnect control-planes entitlement. Disables "Connect & Sync"
   * when false, mirroring the sidebar's Sync button — connecting a PAT here would validate and
   * store it but syncing still could not run. */
  konnectSyncEnabled?: boolean;
  // Whether the modal is only for updating the Konnect Auth, without affecting sync settings.
  onlyUpdateKonnectAuth?: boolean;
}) => {
  const { userSession } = useRootLoaderData()!;
  const { settings } = useSettings();
  const patchSettings = useSettingsPatcher();
  const konnectOrganizationId = getKonnectOrganizationIdForAccount(userSession.accountId);

  const [method, setMethod] = useState<'oauth' | 'pat'>(settings.hasKonnectPat ? 'pat' : 'oauth');
  // Konnect OAuth token status: 'none' | 'valid' | 'expired'
  const [oauthState, setOauthState] = useState<OAuthTokenState>('none');
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);
  // Konnect Pat status: 'idle' | 'validating' | 'valid' | 'invalid'
  const [patStatus, setPatStatus] = useState<'idle' | 'validating' | 'valid' | 'invalid'>('idle');
  const [patValidationError, setPatValidationError] = useState<string | null>(null);

  const [pat, setPat] = useState('');
  const [connectedPat, setConnectedPat] = useState(''); // The last PAT known to be connected, so we can tell if pat state above was actually edited.
  const [isPatVisible, setIsPatVisible] = useState(false);

  // Controls whether the disconnect confirmation screen is shown
  const [showDisconnectConfirm, setShowDisconnectConfirm] = useState(false);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);

  const hasStoredPat = settings.hasKonnectPat && patStatus !== 'invalid';
  const isPatShadowedByOAuth = hasStoredPat && oauthState === 'valid';
  const isPatUnchanged = hasStoredPat && pat.trim() === connectedPat.trim();
  // Dev only, and irrelevant when the modal just refreshes the PAT (no sync runs).
  const showProjectFilter = isDevelopment() && !onlyUpdateKonnectAuth;

  // Shared part of both sign-in methods
  const authenticateWithKonnect = async ({
    accessToken,
    method: authMethod,
    persist,
    extraSettings,
  }: {
    accessToken: string;
    method: 'oauth' | 'pat';
    persist?: () => Promise<any>;
    extraSettings?: { hasKonnectPat?: boolean };
  }): Promise<{ valid: boolean; error?: string }> => {
    const result = await validatePat(accessToken);
    const orgId = result.valid ? await fetchKonnectOrganizationId(accessToken) : undefined;
    window.main.trackAnalyticsEvent({
      event: authMethod === 'oauth' ? AnalyticsEvent.kongKonnectOAuthSignIn : AnalyticsEvent.kongKonnectPatValidated,
      properties: {
        validation_status: result.valid ? 'valid' : 'invalid',
        ...(orgId ? { konnect_organization_id: orgId } : {}),
      },
    });
    if (!result.valid) {
      return { valid: false, error: result.error };
    }
    try {
      await persist?.();
    } catch (err) {
      return { valid: false, error: err instanceof Error ? err.message : String(err) };
    }
    patchSettings({ ...extraSettings, konnectOrganizationId: orgId ?? null });
    uiEventBus.emit(KONNECT_AUTH_CHANGE, accessToken);
    if (!onlyUpdateKonnectAuth) {
      uiEventBus.emit(KONNECT_SYNC_TRIGGER, orgId ?? null);
    }
    onClose();
    return { valid: true };
  };

  // If a PAT is already stored, load it into the input field.
  useEffect(() => {
    if (settings.hasKonnectPat) {
      window.main.secretStorage.getSecret('konnectPat').then(secret => {
        if (secret) {
          setPat(secret);
          setConnectedPat(secret);
        }
      });
    }
  }, [settings.hasKonnectPat]);

  // OAuth is preferred over PAT when both are set up, so open on its tab when it is usable.
  useEffect(() => {
    window.main.konnectOAuth
      .getTokenStatus(konnectOrganizationId)
      .then(({ state }) => {
        setOauthState(state);
        if (state === 'valid') {
          setMethod('oauth');
        }
      })
      .catch(() => {});
  }, [konnectOrganizationId]);

  // Sign in through the default browser, verify the token works, and trigger an initial sync.
  const handleOAuthSignIn = async () => {
    setIsSigningIn(true);
    setOauthError(null);
    try {
      const result = await window.main.konnectOAuth.login(konnectOrganizationId);
      if (!result.ok) {
        // cancelled by the user during the OAuth sign-in flow
        if (result.code !== 'cancelled') {
          setOauthError(result.message);
        }
        return;
      }
      const credential = await services.oAuth2Token.getByParentId(konnectOrganizationId);
      if (!credential) {
        setOauthError('Kong API Gateway did not return an access token. Try signing in again.');
        return;
      }
      const { valid, error } = await authenticateWithKonnect({
        accessToken: credential.accessToken,
        method: 'oauth',
      });
      if (valid) {
        setOauthState('valid');
      } else {
        await window.main.konnectOAuth.logout(konnectOrganizationId);
        setOauthState('none');
        uiEventBus.emit(KONNECT_AUTH_CHANGE, '');
        setOauthError(error ?? 'The Kong API Gateway access token was rejected.');
      }
    } catch (err) {
      setOauthError(err instanceof Error ? err.message : 'Sign in failed.');
    } finally {
      setIsSigningIn(false);
    }
  };

  // Validate the PAT, persist it to secure storage, and trigger an initial sync.
  const handleConnect = async () => {
    const trimmed = pat.trim();
    if (!trimmed) {
      return;
    }
    setPatStatus('validating');
    setPatValidationError(null);
    const { valid, error } = await authenticateWithKonnect({
      accessToken: trimmed,
      method: 'pat',
      extraSettings: { hasKonnectPat: true },
      persist: async () => {
        await window.main.secretStorage.setSecret('konnectPat', trimmed);
        setConnectedPat(trimmed);
      },
    });
    setPatStatus(valid ? 'valid' : 'invalid');
    if (!valid) {
      setPatValidationError(error ?? 'Invalid PAT. Check your input and try again.');
    }
  };

  const handleDisconnect = async () => {
    setIsDisconnecting(true);
    setDisconnectError(null);
    try {
      const allProjects = await services.project.list();
      const konnectProjects = allProjects.filter(p => p.konnectControlPlaneId != null);
      const bufferId = await database.bufferChangesIndefinitely();
      try {
        for (const project of konnectProjects) {
          await services.project.remove(project);
        }
      } finally {
        await database.flushChanges(bufferId);
      }
      // Clear the OAuth credential and the PAT independently so one failing doesn't skip the other.
      const [oauthResult, patResult] = await Promise.allSettled([
        window.main.konnectOAuth.logout(konnectOrganizationId),
        window.main.secretStorage.deleteSecret('konnectPat'),
      ]);
      if (oauthResult.status === 'fulfilled') {
        setOauthState('none');
      }
      patchSettings({
        konnectOrganizationId: null,
        ...(patResult.status === 'fulfilled' ? { hasKonnectPat: false } : {}),
      });
      // Emit an event to notify that the Konnect authentication state has changed
      uiEventBus.emit(KONNECT_AUTH_CHANGE, '');
      const failures = [
        oauthResult.status === 'rejected' && 'OAuth sign-out',
        patResult.status === 'rejected' && 'PAT removal',
      ].filter(Boolean);
      if (failures.length > 0) {
        setDisconnectError(
          `Synced projects were deleted, but ${failures.join(' and ')} failed. Click again to retry, otherwise the next sync may re-import them.`,
        );
        return;
      }
      onDisconnect?.();
      onClose();
    } catch (err) {
      setDisconnectError(err instanceof Error ? err.message : 'Failed to disconnect.');
    } finally {
      setIsDisconnecting(false);
    }
  };

  // Remove PAT only, keeping the OAuth sign in and synced projects untouched.
  const handleDeletePat = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    await window.main.secretStorage.deleteSecret('konnectPat');
    patchSettings({ hasKonnectPat: false });
    uiEventBus.emit(KONNECT_AUTH_CHANGE, '');
    setPat('');
    setConnectedPat('');
    setPatStatus('idle');
    setPatValidationError(null);
  };

  const handleLoginSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const projectFilter = String(new FormData(e.currentTarget).get('projectFilter') ?? '');
    if (showProjectFilter) {
      setProjectFilter(projectFilter);
    }
    await (method === 'oauth' ? handleOAuthSignIn() : handleConnect());
  };

  useEffect(() => {
    // Mark the Konnect OAuth notice as seen
    markKonnectOAuthNoticeSeen();
  }, []);

  return (
    <ModalOverlay
      isOpen
      isDismissable
      onOpenChange={isOpen => {
        if (!isOpen) {
          onClose();
        }
      }}
      className="fixed top-0 left-0 z-10 flex h-(--visual-viewport-height) w-full items-center justify-center bg-black/30"
    >
      <Modal className="flex w-full max-w-3xl flex-col rounded-md border border-solid border-(--hl-sm) bg-(--color-bg) p-(--padding-lg) text-(--color-font)">
        <Dialog className="flex h-full flex-1 flex-col overflow-hidden outline-hidden">
          {({ close }) => (
            <div className="flex h-full flex-1 flex-col gap-4">
              <div className="flex items-center justify-between gap-2">
                <Heading slot="title" className="text-2xl">
                  {showDisconnectConfirm ? 'Disconnect Kong API Gateway?' : 'Kong API Gateway settings'}
                </Heading>
                <Button
                  aria-label="Close"
                  className="flex aspect-square h-6 shrink-0 items-center justify-center rounded-sm text-sm text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset"
                  onPress={close}
                >
                  <Icon icon="x" />
                </Button>
              </div>

              {showDisconnectConfirm ? (
                <>
                  <p className="text-sm">
                    Disconnecting will remove your Kong API Gateway credentials and delete related project data. This
                    action cannot be undone. Are you sure?
                  </p>
                  {disconnectError && <p className="text-sm text-(--color-danger)">{disconnectError}</p>}
                  <div className="flex items-center justify-end gap-3 pt-2">
                    <Button
                      className="rounded-xs border border-solid border-(--hl-sm) px-4 py-2 text-sm text-(--color-font) hover:bg-(--hl-xs)"
                      onPress={() => setShowDisconnectConfirm(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      className="rounded-xs bg-(--color-danger) px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                      isDisabled={isDisconnecting}
                      onPress={handleDisconnect}
                    >
                      {isDisconnecting ? <Icon icon="spinner" className="animate-spin" /> : 'Disconnect & delete data'}
                    </Button>
                  </div>
                </>
              ) : (
                <Tabs
                  selectedKey={method}
                  onSelectionChange={key => setMethod(key as 'oauth' | 'pat')}
                  className="flex flex-col gap-4"
                >
                  <TabList
                    aria-label="Kong API Gateway authentication method"
                    className="flex shrink-0 items-center gap-2 border-b border-solid border-b-(--hl-md)"
                  >
                    {(
                      [
                        ['oauth', 'Connect with OAuth'],
                        ['pat', 'Connect with Kong API Gateway Personal Access Token'],
                      ] as const
                    ).map(([id, label]) => (
                      <Tab
                        key={id}
                        id={id}
                        className="cursor-pointer rounded-t-md px-3 py-1.5 text-sm text-(--hl) outline-hidden transition-colors select-none hover:text-(--color-font) aria-selected:bg-(--hl-xs) aria-selected:text-(--color-font)"
                      >
                        {label}
                      </Tab>
                    ))}
                  </TabList>
                  <TabPanel id="oauth" className="flex flex-col gap-3 outline-hidden">
                    <Form className="contents" onSubmit={handleLoginSubmit}>
                      <div className="flex flex-col gap-1">
                        <span className="text-sm font-semibold">Connect with OAuth</span>
                        <p className="text-sm text-(--hl)">
                          Sign in with Kong API Gateway to sync your Kong API Gateway control planes into Insomnia
                          projects.
                        </p>
                      </div>
                      {oauthState === 'valid' && !oauthError && !isSigningIn && (
                        <p className="text-sm text-(--color-success)">You are signed in to Kong API Gateway.</p>
                      )}
                      {oauthState === 'expired' && !oauthError && (
                        <p className="text-sm text-(--color-warning)">
                          Your Kong API Gateway session has expired. Sign in again to continue syncing.
                        </p>
                      )}
                      {oauthError && <p className="text-sm text-(--color-danger)">{oauthError}</p>}
                      {!konnectSyncEnabled && (
                        <p className="text-sm text-(--color-warning)">
                          Your account does not have access to Kong API Gateway control planes.
                        </p>
                      )}
                      <ProjectFilterInput showProjectFilter={showProjectFilter} />
                      <div className="flex items-center gap-2">
                        <Button
                          className="rounded-xs border border-solid border-(--hl-sm) px-3 py-1.5 text-sm text-(--color-font) hover:bg-(--hl-xs) disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50"
                          isDisabled={isSigningIn || !konnectSyncEnabled}
                          type="submit"
                        >
                          {isSigningIn ? (
                            <Icon icon="spinner" className="animate-spin" />
                          ) : onlyUpdateKonnectAuth ? (
                            'Sign in'
                          ) : (
                            'Sign in & Sync'
                          )}
                        </Button>
                        {oauthState !== 'none' && !onlyUpdateKonnectAuth && (
                          <Button
                            className="rounded-xs px-3 py-1.5 text-sm text-(--color-font) hover:bg-(--hl-xs)"
                            onPress={() => setShowDisconnectConfirm(true)}
                            isDisabled={isSigningIn}
                          >
                            Disconnect
                          </Button>
                        )}
                      </div>
                    </Form>
                  </TabPanel>
                  <TabPanel id="pat" className="contents outline-hidden">
                    <Form className="contents" onSubmit={handleLoginSubmit}>
                      <div className="flex flex-col gap-3">
                        <div className="flex flex-col gap-1">
                          <label className="text-sm font-semibold" htmlFor="konnect-modal-pat">
                            Personal Access Token
                          </label>
                          <p className="text-sm text-(--hl)">
                            Enter a Personal Access Token (PAT) to sync your Kong API Gateway control planes into
                            Insomnia projects.
                          </p>
                          <button
                            type="button"
                            className="w-fit text-sm text-(--hl) underline hover:opacity-80"
                            onClick={() => window.main.openInBrowser('https://cloud.konghq.com/global/account/tokens')}
                          >
                            Generate new PAT ↗
                          </button>
                        </div>
                        {isPatShadowedByOAuth && (
                          <p className="text-sm text-(--color-warning)">
                            Both a Personal Access Token and Kong API Gateway OAuth sign in are connected. Only the
                            OAuth credential is used.
                          </p>
                        )}
                        <div className="relative">
                          <input
                            autoFocus
                            id="konnect-modal-pat"
                            type={isPatVisible ? 'text' : 'password'}
                            className="w-full rounded-xs border border-solid border-(--hl-sm) bg-(--color-bg) px-2 py-1.5 pr-8 text-(--color-font) focus:border-(--hl-lg) focus:outline-hidden"
                            placeholder={
                              hasStoredPat
                                ? 'Enter new PAT to replace existing'
                                : 'e.g. kpat_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
                            }
                            value={pat}
                            onChange={e => {
                              setPat(e.target.value);
                              if (patStatus !== 'idle') {
                                setPatStatus('idle');
                                setPatValidationError(null);
                              }
                            }}
                            autoComplete="off"
                          />
                          <Button
                            aria-label={isPatVisible ? 'Hide PAT' : 'Show PAT'}
                            className="absolute top-1/2 right-2 -translate-y-1/2 text-sm text-(--hl) hover:text-(--color-font)"
                            onPress={() => setIsPatVisible(v => !v)}
                          >
                            <Icon icon={isPatVisible ? 'eye-slash' : 'eye'} />
                          </Button>
                        </div>
                        <ProjectFilterInput showProjectFilter={showProjectFilter} />

                        {patStatus === 'invalid' && (
                          <p className="text-sm text-(--color-danger)">
                            {patValidationError ?? 'Invalid PAT. Check your input and try again.'}
                          </p>
                        )}
                        {!konnectSyncEnabled && (
                          <p className="text-sm text-(--color-warning)">
                            Your account does not have access to Kong API Gateway control planes.
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <Button
                          type="submit"
                          className="rounded-xs border border-solid border-(--hl-sm) px-3 py-1.5 text-sm text-(--color-font) hover:bg-(--hl-xs) disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50"
                          isDisabled={
                            !pat.trim() ||
                            patStatus === 'validating' ||
                            (isPatUnchanged && !showProjectFilter) ||
                            !konnectSyncEnabled
                          }
                        >
                          {patStatus === 'validating' ? (
                            <Icon icon="spinner" className="animate-spin" />
                          ) : onlyUpdateKonnectAuth ? (
                            'Update PAT'
                          ) : (
                            'Connect & Sync'
                          )}
                        </Button>
                        {hasStoredPat && !onlyUpdateKonnectAuth && (
                          <Button
                            className="rounded-xs px-3 py-1.5 text-sm text-(--color-font) hover:bg-(--hl-xs)"
                            onPress={() => setShowDisconnectConfirm(true)}
                            isDisabled={patStatus === 'validating'}
                          >
                            Disconnect
                          </Button>
                        )}
                        {isPatShadowedByOAuth && (
                          <PromptButton
                            type="button"
                            className="rounded-xs px-3 py-1.5 text-sm text-(--color-font) hover:bg-(--hl-xs) disabled:pointer-events-none disabled:opacity-50"
                            disabled={patStatus === 'validating'}
                            confirmMessage="Click to confirm"
                            loadingMessage="Deleting"
                            doneMessage="Deleted"
                            referToOnClickReturnValue
                            onClick={handleDeletePat}
                          >
                            Delete PAT
                          </PromptButton>
                        )}
                      </div>
                    </Form>
                  </TabPanel>
                </Tabs>
              )}
            </div>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
};

// Dev only project filter input
const ProjectFilterInput = ({ showProjectFilter }: { showProjectFilter: boolean }) =>
  showProjectFilter ? (
    <div className="flex flex-col gap-1">
      <label className="text-sm font-semibold" htmlFor="konnect-modal-project-filter">
        Project filter (dev only)
      </label>
      <p className="text-sm text-(--hl)">
        Only sync control planes whose name contains one of these comma-separated terms. Leave empty to sync all.
      </p>
      <input
        id="konnect-modal-project-filter"
        type="text"
        className="w-full rounded-xs border border-solid border-(--hl-sm) bg-(--color-bg) px-2 py-1.5 text-(--color-font) focus:border-(--hl-lg) focus:outline-hidden"
        placeholder="e.g. my-cp, staging"
        name="projectFilter"
        defaultValue={getProjectFilter()}
        autoComplete="off"
      />
    </div>
  ) : null;
