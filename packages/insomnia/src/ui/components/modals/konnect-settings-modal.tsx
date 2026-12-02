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
import { getProjectFilter, setProjectFilter } from '~/konnect/project-filter';
import { AnalyticsEvent } from '~/ui/analytics';
import uiEventBus, { KONNECT_AUTH_CHANGE, KONNECT_SYNC_TRIGGER } from '~/ui/event-bus';
import { useRootLoaderData } from '~/ui/hooks/use-root-loader-data';

import { useSettingsPatcher } from '../../hooks/use-request';
import { Icon } from '../icon';

type OAuthTokenState = Awaited<ReturnType<typeof window.main.konnectOAuth.getTokenStatus>>['state'];

export const KonnectSettingsModal = ({
  onClose,
  onDisconnect,
  konnectSyncEnabled = true,
  onlyUpdateKonnectPat = false,
}: {
  onClose: () => void;
  onDisconnect?: () => void;
  /** Whether the account holds the Konnect control-planes entitlement. Disables "Connect & Sync"
   * when false, mirroring the sidebar's Sync button — connecting a PAT here would validate and
   * store it but syncing still could not run. */
  konnectSyncEnabled?: boolean;
  // Whether the modal is only for updating the Konnect PAT, without affecting sync settings.
  onlyUpdateKonnectPat?: boolean;
}) => {
  const { settings, userSession } = useRootLoaderData()!;
  const patchSettings = useSettingsPatcher();
  const konnectOrganizationId = getKonnectOrganizationIdForAccount(userSession.accountId);

  const [method, setMethod] = useState<'oauth' | 'pat'>(settings.hasKonnectPat ? 'pat' : 'oauth');
  const [oauthState, setOauthState] = useState<OAuthTokenState>('none');
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);

  const [pat, setPat] = useState('');
  const [connectedPat, setConnectedPat] = useState(''); // The last PAT known to be connected, so we can tell if pat state above was actually edited.
  const [isPatVisible, setIsPatVisible] = useState(false);
  // 'idle' | 'validating' | 'valid' | 'invalid'
  const [status, setStatus] = useState<'idle' | 'validating' | 'valid' | 'invalid'>('idle');
  const [validationError, setValidationError] = useState<string | null>(null);
  // Controls whether the disconnect confirmation screen is shown
  const [showDisconnectConfirm, setShowDisconnectConfirm] = useState(false);
  const [isDisconnecting, setIsDisconnecting] = useState(false);

  const hasStoredPat = settings.hasKonnectPat && status !== 'invalid';
  const isPatUnchanged = hasStoredPat && pat.trim() === connectedPat.trim();
  const otherMethodRemains = method === 'oauth' ? settings.hasKonnectPat : oauthState === 'valid';
  const credentialName = method === 'oauth' ? 'Konnect sign in' : 'Personal Access Token';

  const validateAndSetStatus = async (
    trimmed: string,
    authMethod: 'oauth' | 'pat' = 'pat',
  ): Promise<{ valid: boolean; orgId?: string; error?: string }> => {
    const result = await validatePat(trimmed);
    const orgId = result.valid ? await fetchKonnectOrganizationId(trimmed) : undefined;
    window.main.trackAnalyticsEvent({
      event: AnalyticsEvent.kongKonnectPatValidated,
      properties: {
        auth_method: authMethod,
        validation_status: result.valid ? 'valid' : 'invalid',
        ...(orgId ? { konnect_organization_id: orgId } : {}),
      },
    });
    if (authMethod === 'pat') {
      setStatus(result.valid ? 'valid' : 'invalid');
      if (!result.valid) {
        setValidationError(result.error ?? 'Invalid PAT. Check your input and try again.');
      }
    }
    return { valid: result.valid, orgId, error: result.error };
  };

  // On mount: if a PAT is already stored, load it into the input field.
  useEffect(() => {
    if (settings.hasKonnectPat) {
      window.main.secretStorage.getSecret('konnectPat').then(secret => {
        if (secret) {
          setPat(secret);
          setConnectedPat(secret);
        }
      });
    }
    // OAuth is preferred over PAT when both are set up, so open on its tab when it is usable.
    window.main.konnectOAuth
      .getTokenStatus(konnectOrganizationId)
      .then(({ state }) => {
        setOauthState(state);
        if (state === 'valid') {
          setMethod('oauth');
        }
      })
      .catch(() => {});
  }, [konnectOrganizationId, settings.hasKonnectPat]);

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
      const credential = await window.main.konnectOAuth.getAccessToken(konnectOrganizationId);
      if (!credential) {
        setOauthError('Konnect did not return an access token. Try signing in again.');
        return;
      }
      const { valid, orgId, error } = await validateAndSetStatus(credential.accessToken, 'oauth');
      if (!valid) {
        await window.main.konnectOAuth.logout(konnectOrganizationId);
        setOauthError(error ?? 'The Konnect access token was rejected.');
        return;
      }
      setOauthState('valid');
      patchSettings({ konnectOrganizationId: orgId ?? null });
      uiEventBus.emit(KONNECT_AUTH_CHANGE, credential.accessToken);
      if (!onlyUpdateKonnectPat) {
        uiEventBus.emit(KONNECT_SYNC_TRIGGER, orgId ?? null);
      }
      onClose();
    } catch (err) {
      setOauthError(err instanceof Error ? err.message : 'Sign in failed.');
    } finally {
      setIsSigningIn(false);
    }
  };

  // Dev only, and irrelevant when the modal just refreshes the PAT (no sync runs).
  const showProjectFilter = isDevelopment() && !onlyUpdateKonnectPat;

  // Validate the PAT, persist it to secure storage, and trigger an initial sync.
  const handleConnect = async (projectFilter: string) => {
    const trimmed = pat.trim();
    if (!trimmed) {
      return;
    }
    setStatus('validating');
    setValidationError(null);
    const { valid, orgId } = await validateAndSetStatus(trimmed);
    if (!valid) {
      return;
    }
    await window.main.secretStorage.setSecret('konnectPat', trimmed);
    if (showProjectFilter) {
      setProjectFilter(projectFilter);
    }
    uiEventBus.emit(KONNECT_AUTH_CHANGE, trimmed);
    setConnectedPat(trimmed);
    patchSettings({ hasKonnectPat: true, konnectOrganizationId: orgId ?? null });
    if (!onlyUpdateKonnectPat) {
      uiEventBus.emit(KONNECT_SYNC_TRIGGER, orgId ?? null);
    }
    onClose();
  };

  // Remove the credential for the active tab. Synced projects are deleted only when it was the last one.
  const handleDisconnect = async () => {
    setIsDisconnecting(true);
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
      // Delete the Konnect OAuth credential and PAT from secure storage if exists
      await window.main.konnectOAuth.logout(konnectOrganizationId);
      setOauthState('none');
      await window.main.secretStorage.deleteSecret('konnectPat');
      patchSettings({ hasKonnectPat: false, konnectOrganizationId: null });
      // Emit an event to notify that the Konnect authentication state has changed
      uiEventBus.emit(KONNECT_AUTH_CHANGE, '');
      onDisconnect?.();
      onClose();
    } finally {
      setIsDisconnecting(false);
    }
  };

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
                  {showDisconnectConfirm ? 'Disconnect Kong Konnect?' : 'Kong Konnect settings'}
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
                    {otherMethodRemains
                      ? `Disconnecting will remove your ${credentialName}. Your synced projects are kept and Insomnia will keep using your ${method === 'oauth' ? 'Personal Access Token' : 'Konnect sign in'}.`
                      : `Disconnecting will remove your ${credentialName} and delete related project data. This action cannot be undone. Are you sure?`}
                  </p>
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
                      {isDisconnecting ? (
                        <Icon icon="spinner" className="animate-spin" />
                      ) : otherMethodRemains ? (
                        'Disconnect'
                      ) : (
                        'Disconnect & delete data'
                      )}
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
                    aria-label="Konnect authentication method"
                    className="flex shrink-0 items-center gap-2 border-b border-solid border-b-(--hl-md)"
                  >
                    {(
                      [
                        ['oauth', 'Sign in with Konnect'],
                        ['pat', 'Personal Access Token'],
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
                    <div className="flex flex-col gap-1">
                      <span className="text-sm font-semibold">Sign in with Konnect</span>
                      <p className="text-sm text-(--hl)">
                        Logging in to Konnect to sync your Konnect control planes into Insomnia projects. This is used
                        instead of a Personal Access Token when both are set up.
                      </p>
                    </div>
                    {oauthState === 'valid' && !oauthError && (
                      <p className="text-sm text-(--color-success)">You are signed in to Konnect.</p>
                    )}
                    {oauthState === 'expired' && !oauthError && (
                      <p className="text-sm text-(--color-warning)">
                        Your Konnect session has expired. Sign in again to continue syncing.
                      </p>
                    )}
                    {oauthError && <p className="text-sm text-(--color-danger)">{oauthError}</p>}
                    {!konnectSyncEnabled && (
                      <p className="text-sm text-(--color-warning)">
                        Your account does not have access to Konnect control planes.
                      </p>
                    )}
                    <div className="flex items-center gap-2">
                      <Button
                        className="rounded-xs border border-solid border-(--hl-sm) px-3 py-1.5 text-sm text-(--color-font) hover:bg-(--hl-xs) disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50"
                        isDisabled={isSigningIn || !konnectSyncEnabled}
                        onPress={handleOAuthSignIn}
                      >
                        {isSigningIn ? (
                          <Icon icon="spinner" className="animate-spin" />
                        ) : oauthState !== 'none' ? (
                          'Sign in again'
                        ) : onlyUpdateKonnectPat ? (
                          'Sign in'
                        ) : (
                          'Sign in & Sync'
                        )}
                      </Button>
                      {oauthState !== 'none' && (
                        <Button
                          className="rounded-xs px-3 py-1.5 text-sm text-(--color-font) hover:bg-(--hl-xs)"
                          onPress={() => setShowDisconnectConfirm(true)}
                          isDisabled={isSigningIn}
                        >
                          Disconnect
                        </Button>
                      )}
                    </div>
                  </TabPanel>
                  <TabPanel id="pat" className="contents outline-hidden">
                    <Form
                      className="contents"
                      onSubmit={e => {
                        e.preventDefault();
                        handleConnect(String(new FormData(e.currentTarget).get('projectFilter') ?? ''));
                      }}
                    >
                      <div className="flex flex-col gap-3">
                        <div className="flex flex-col gap-1">
                          <label className="text-sm font-semibold" htmlFor="konnect-modal-pat">
                            Personal Access Token
                          </label>
                          <p className="text-sm text-(--hl)">
                            Enter a Personal Access Token (PAT) to sync your Konnect control planes into Insomnia
                            projects.
                          </p>
                          <button
                            type="button"
                            className="w-fit text-sm text-(--hl) underline hover:opacity-80"
                            onClick={() => window.main.openInBrowser('https://cloud.konghq.com/global/account/tokens')}
                          >
                            Generate new PAT ↗
                          </button>
                        </div>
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
                              if (status !== 'idle') {
                                setStatus('idle');
                                setValidationError(null);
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

                        {showProjectFilter && (
                          <div className="flex flex-col gap-1">
                            <label className="text-sm font-semibold" htmlFor="konnect-modal-project-filter">
                              Project filter (dev only)
                            </label>
                            <p className="text-sm text-(--hl)">
                              Only sync control planes whose name contains one of these comma-separated terms. Leave
                              empty to sync all.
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
                        )}

                        {status === 'invalid' && (
                          <p className="text-sm text-(--color-danger)">
                            {validationError ?? 'Invalid PAT. Check your input and try again.'}
                          </p>
                        )}
                        {!konnectSyncEnabled && (
                          <p className="text-sm text-(--color-warning)">
                            Your account does not have access to Konnect control planes.
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <Button
                          type="submit"
                          className="rounded-xs border border-solid border-(--hl-sm) px-3 py-1.5 text-sm text-(--color-font) hover:bg-(--hl-xs) disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50"
                          isDisabled={
                            !pat.trim() ||
                            status === 'validating' ||
                            (isPatUnchanged && !showProjectFilter) ||
                            !konnectSyncEnabled
                          }
                        >
                          {status === 'validating' ? (
                            <Icon icon="spinner" className="animate-spin" />
                          ) : onlyUpdateKonnectPat ? (
                            'Update PAT'
                          ) : (
                            'Connect & Sync'
                          )}
                        </Button>
                        {hasStoredPat && (
                          <Button
                            className="rounded-xs px-3 py-1.5 text-sm text-(--color-font) hover:bg-(--hl-xs)"
                            onPress={() => setShowDisconnectConfirm(true)}
                            isDisabled={status === 'validating'}
                          >
                            Disconnect
                          </Button>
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
