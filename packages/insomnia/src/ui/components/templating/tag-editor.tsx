import classnames from 'classnames';
import clone from 'clone';
import type { BaseModel, CloudProviderCredential, PluginData, Request, RequestGroup, Workspace } from 'insomnia-data';
import { models, services } from 'insomnia-data';
import React, { type FC, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Link } from 'react-aria-components';
import * as reactUse from 'react-use';

import { getAppBundlePlugins } from '~/common/constants';
import { shouldShowRevealToggle } from '~/common/templating/confidential-value-policy';
import { localTemplateTags } from '~/common/templating/local-template-tags';
import type { NunjucksParsedTag, NunjucksParsedTagArg } from '~/common/templating/types';
import * as templateUtils from '~/common/templating/utils';
import { init as initPluginStore } from '~/plugins/context/store';
import { showSettingsModal } from '~/ui/components/modals/settings-modal';
import { useCloudCredentials } from '~/ui/hooks/data/use-cloud-credential-data';
import { plugins } from '~/ui/plugins/renderer-bridge';
import * as templating from '~/ui/templating/renderer-safe';

import { database as db } from '../../../common/database';
import { docsAfterResponseScript } from '../../../common/documentation';
import { delay, fnOrString, SECURITY_SETTINGS_PATH_LABEL } from '../../../common/misc';
import { metaSortKeySort } from '../../../common/sorting';
import { useNunjucks } from '../../context/nunjucks/use-nunjucks';
import { Dropdown, DropdownItem, DropdownSection, ItemContent } from '../base/dropdown';
import { FileInputButton } from '../base/file-input-button';
import { HelpTooltip } from '../help-tooltip';
import { Icon } from '../icon';
import { ArgConfigSubForm, couldRenderForm } from './tag-editor-arg-sub-form';

const { isRequest } = models.request;
const { isRequestGroup } = models.requestGroup;

const cloudCredentialModelType = models.cloudCredential.type;
const vaultPluginName =
  getAppBundlePlugins()
    .map(p => p.name)
    .find(name => name.includes('insomnia-plugin-external-vault')) || '@kong/insomnia-plugin-external-vault';

interface Props {
  defaultValue: string;
  onChange: (...args: any[]) => any;
  workspace: Workspace;
  editorId?: string;
  close: () => void;
  onRenderingChange: (rendering: boolean) => void;
}

interface State {
  activeTagData: NunjucksParsedTag | null;
  activeTagDefinition: NunjucksParsedTag | null;
  tagDefinitions: NunjucksParsedTag[];
  loadingDocs: boolean;
  allDocs: Record<string, BaseModel[]>;
  vaultPluginData: PluginData[];
  rendering: boolean;
  preview: string;
  error: string;
  variables: {
    name: string;
    value: string;
  }[];
}
const sortRequests = (_models: (Request | RequestGroup)[], parentId: string) => {
  let sortedModels: (Request | RequestGroup)[] = [];
  _models
    .filter(model => model.parentId === parentId)
    .sort(metaSortKeySort)
    .forEach(model => {
      if (isRequest(model)) {
        sortedModels.push(model);
      }
      if (isRequestGroup(model)) {
        sortedModels = sortedModels.concat(sortRequests(_models, model._id));
      }
    });
  return sortedModels;
};
export const TagEditor: FC<Props> = props => {
  const [state, setState] = useState<State>({
    activeTagData: null,
    activeTagDefinition: null,
    tagDefinitions: [],
    loadingDocs: false,
    allDocs: {},
    rendering: true,
    preview: '',
    error: '',
    variables: [],
    vaultPluginData: [],
  });
  const [isRevealed, setIsRevealed] = useState(false);
  const nunjucksOptions = useMemo(
    () => ({ renderContext: { purpose: 'preview' as const, forceReveal: isRevealed } }),
    [isRevealed],
  );
  const { handleRender, handleGetRenderContext } = useNunjucks(nunjucksOptions);
  const [hasMaskedValue, setHasMaskedValue] = useState(false);
  // Global cloud credentials come from the query cache so create/edit/delete mutations refresh them automatically.
  const { cloudCredentials } = useCloudCredentials();
  const allDocs = useMemo<Record<string, BaseModel[]>>(
    () => ({ ...state.allDocs, [cloudCredentialModelType]: cloudCredentials }),
    [state.allDocs, cloudCredentials],
  );

  const isEditorMountedRef = useRef(true);
  useEffect(() => {
    isEditorMountedRef.current = true;
    return () => {
      // Mark the editor as unmounted to prevent state updates on an unmounted component.
      isEditorMountedRef.current = false;
    };
  }, []);

  const refreshModels = useCallback(async () => {
    setState(state => ({ ...state, loadingDocs: true }));
    const allDocs: Record<string, BaseModel[]> = {};
    for (const type of models.types()) {
      allDocs[type] = [];
    }
    const descendants = await db.getWithDescendants(props.workspace, [models.request.type]);
    for (const doc of descendants) {
      allDocs[doc.type].push(doc);
    }
    const requestDocs = allDocs[models.request.type] as (Request | RequestGroup)[] | undefined;
    const requestGroupDocs = allDocs[models.requestGroup.type] as (Request | RequestGroup)[] | undefined;
    allDocs[models.request.type] = sortRequests(
      (requestDocs || []).concat(requestGroupDocs || []),
      props.workspace._id,
    );
    const vaultPluginData = await services.pluginData.all(vaultPluginName);
    setState(state => ({ ...state, allDocs, vaultPluginData, loadingDocs: false }));
  }, [props.workspace]);

  const refreshVaultPluginData = useCallback(async () => {
    const vaultPluginData = await services.pluginData.all(vaultPluginName);
    setState(state => ({ ...state, vaultPluginData }));
  }, []);

  reactUse.useMount(async () => {
    const activeTagData = templateUtils.tokenizeTag(props.defaultValue);
    const tagDefinitions = await templating.getTagDefinitions();
    const activeTagDefinition: NunjucksParsedTag | null =
      tagDefinitions.find(d => d.name === activeTagData.name) || null;
    // Edit tags raw that we don't know about
    if (!activeTagDefinition) {
      activeTagData.rawValue = props.defaultValue;
    }
    // Fix strings: arg.value expects an escaped value (based on updateArg logic)
    for (const arg of activeTagData.args) {
      if (typeof arg.value === 'string') {
        arg.value = arg.value.replace(/\\/g, '\\\\');
      }
    }
    await Promise.all([refreshModels(), update(tagDefinitions, activeTagDefinition, activeTagData, true)]);
    const context = await handleGetRenderContext();
    const variables = context.keys;
    setState(state => ({ ...state, variables }));
  });

  useEffect(() => {
    refreshModels();
  }, [refreshModels]);

  useEffect(() => {
    const { tagDefinitions, activeTagDefinition, activeTagData } = state;
    if (activeTagData) {
      update(tagDefinitions, activeTagDefinition, activeTagData, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRevealed]);

  async function updateArg(
    argValue: string | number | boolean,
    argIndex: number,
    forceNewType: string | null = null,
    patch: Record<string, any> = {},
  ) {
    const { tagDefinitions, activeTagData, activeTagDefinition } = state;
    if (!activeTagData) {
      console.warn('No active tag data to update', { state });
      return;
    }
    if (!activeTagDefinition) {
      console.warn('No active tag definition to update', { state });
      return;
    }
    // Fix strings
    if (typeof argValue === 'string') {
      argValue = argValue.replace(/\\/g, '\\\\');
    }
    // Ensure all arguments exist
    const defaultArgs = templateUtils.tokenizeTag(
      templateUtils.getDefaultFill(activeTagDefinition.name, activeTagDefinition.args),
    ).args;
    for (const [i, defaultArg] of defaultArgs.entries()) {
      if (activeTagData.args[i]) {
        continue;
      }
      activeTagData.args[i] = defaultArg;
    }
    const tagData = clone(activeTagData);
    const argData: NunjucksParsedTagArg = tagData.args[argIndex];
    if (!argData) {
      // Should never happen
      console.warn('Could not find arg data to update', {
        tagData,
        argIndex,
      });
      return;
    }
    // Update it
    argData.value = argValue;
    // Update type if we need to
    if (forceNewType) {
      // Ugh, what a hack (because it's enum)
      Object.assign(argData as any, { type: forceNewType }, patch);
    }
    update(tagDefinitions, activeTagDefinition, tagData, false);
  }

  // Generate a unique tag id for the vault and link it to the credential in pluginData.
  // Update the tag arg to store the unique id instead of the raw (per-user) credential id.
  function convertLegacyCredentialTag(legacyCredentialId: string, argIndex: number) {
    const tagUniqueId = templateUtils.generateExternalVaultTagId();
    updateArg(tagUniqueId, argIndex);
    return services.pluginData
      .upsertByKey(vaultPluginName, tagUniqueId, legacyCredentialId)
      .then(refreshVaultPluginData);
  }

  function handleChange(event: React.SyntheticEvent<HTMLInputElement | HTMLSelectElement>) {
    let argIndex = -1;
    if (event.currentTarget.parentNode instanceof HTMLElement) {
      const index = event.currentTarget.parentNode?.dataset.argIndex;
      argIndex = typeof index === 'string' ? Number.parseInt(index, 10) : -1;
    }
    // Handle special types
    if (event.currentTarget.dataset.encoding === 'base64') {
      return updateArg(templateUtils.encodeEncoding(event.currentTarget.value, 'base64'), argIndex);
    }
    // Handle normal types
    if (event.currentTarget.type === 'number') {
      return updateArg(Number.parseFloat(event.currentTarget.value), argIndex);
    } else if (event.currentTarget.type === 'checkbox') {
      return updateArg((event.currentTarget as HTMLInputElement).checked, argIndex);
    }
    return updateArg(event.currentTarget.value, argIndex);
  }
  async function update(
    tagDefinitions: NunjucksParsedTag[],
    tagDefinition: NunjucksParsedTag | null,
    tagData: NunjucksParsedTag | null,
    noCallback = false,
  ) {
    const start = Date.now();
    setState(state => ({ ...state, rendering: true }));
    props.onRenderingChange(true);
    let preview = '';
    let error = '';
    let activeTagData: NunjucksParsedTag | null = tagData;

    if (!activeTagData && tagDefinition) {
      activeTagData = templateUtils.tokenizeTag(templateUtils.getDefaultFill(tagDefinition.name, tagDefinition.args));
    } else if (!activeTagData && !tagDefinition && state.activeTagData) {
      activeTagData = {
        name: 'custom',
        displayName: 'Custom',
        args: [],
        rawValue: templateUtils.unTokenizeTag(state.activeTagData),
      };
    }
    let template;
    if (activeTagData) {
      try {
        template =
          typeof activeTagData.rawValue === 'string'
            ? activeTagData.rawValue
            : templateUtils.unTokenizeTag(activeTagData);
        preview = await handleRender(template);
      } catch (err) {
        error = err.message;
      }
    }

    if (!isEditorMountedRef.current) {
      // Editor is not mounted, abort the onChange
      return;
    }

    setState(state => ({
      ...state,
      tagDefinitions,
      activeTagData,
      error,
      activeTagDefinition: tagDefinition,
    }));
    // Call the callback if we need to
    if (!noCallback) {
      props.onChange(template);
    }
    // Make rendering take at least this long so we can see a spinner
    await delay(300 - (Date.now() - start));
    setState(state => ({ ...state, rendering: false, preview }));
    setHasMaskedValue(prev => shouldShowRevealToggle(prev, { isRevealed, preview }));
    props.onRenderingChange(false);
  }

  const { error, preview, activeTagDefinition, activeTagData, rendering } = state;
  if (!activeTagData) {
    return null;
  }
  let finalPreview = preview;
  if (activeTagDefinition?.disablePreview && activeTagDefinition.disablePreview(activeTagData.args)) {
    finalPreview = preview.replace(/./g, '*');
  }
  let previewElement;
  if (error) {
    // detects a string to replace with a link to settings
    const linkText = SECURITY_SETTINGS_PATH_LABEL;
    previewElement = error.endsWith(linkText) ? (
      <div className="danger min-h-[115px] rounded-md border border-solid border-(--hl-md) bg-(--hl-xxs) p-(--padding-sm)">
        {error.slice(0, error.length - linkText.length)}
        <Link
          className="cursor-pointer text-(--color-surprise)"
          onPress={() => {
            props.close();
            showSettingsModal({ tab: 'general' });
          }}
        >
          {linkText}
        </Link>
      </div>
    ) : (
      <textarea aria-label="Live Preview" className="danger" value={error || 'Error'} readOnly rows={5} />
    );
  } else if (rendering) {
    previewElement = <textarea aria-label="Live Preview" value="rendering..." readOnly rows={5} />;
  } else {
    previewElement = <textarea aria-label="Live Preview" value={finalPreview} readOnly rows={5} />;
  }

  return (
    <div>
      <div className="form-control form-control--outlined">
        <label>
          Function to Perform
          <select
            onChange={async event => {
              const name = event.currentTarget.value;
              const tagDefinitions = await templating.getTagDefinitions();
              const tagDefinition = tagDefinitions.find(d => d.name === name) || null;
              update(state.tagDefinitions, tagDefinition, null, false);
            }}
            value={activeTagDefinition ? activeTagDefinition.name : ''}
          >
            {state.tagDefinitions.map(tagDefinition => (
              <option key={tagDefinition.name} value={tagDefinition.name}>
                {tagDefinition.displayName} – {tagDefinition.description}
              </option>
            ))}
            <option value="custom">-- Custom --</option>
          </select>
        </label>
        {/* Warning message when user uses response tag in environment variable and suggest to user after-response script INS-4243 */}
        {activeTagDefinition?.name === 'response' && props.editorId?.includes('environment') && (
          <p className="warning mt-2 text-sm">
            <Icon icon="exclamation-circle" />
            <a href={docsAfterResponseScript}>
              {' '}
              We suggest to save your response into an environment variable using after-response script.
            </a>
          </p>
        )}
      </div>
      {activeTagDefinition?.args.map((argDefinition: NunjucksParsedTagArg, index) => {
        // Decide whether or not to show it
        if (typeof argDefinition.hide === 'function' && argDefinition.hide(activeTagData.args)) {
          return null;
        }
        let argData: NunjucksParsedTagArg;
        if (index < activeTagData.args.length) {
          argData = activeTagData.args[index];
        } else if (state.activeTagDefinition) {
          const defaultTagData = templateUtils.tokenizeTag(
            templateUtils.getDefaultFill(state.activeTagDefinition.name, state.activeTagDefinition.args),
          );
          argData = defaultTagData.args[index];
        } else {
          return null;
        }
        if (!argData) {
          console.error('Failed to find argument to set default', {
            argDefinition,
            argDatas: activeTagData.args,
            argIndex: index,
          });
          return null;
        }
        const strValue = templateUtils.decodeEncoding(argData.value?.toString() || '');
        const isVariable = argData.type === 'variable';

        let argInput;
        let isVariableAllowed = argDefinition.type !== 'model';
        if (!isVariable) {
          if (argDefinition.type === 'string') {
            const tagDefinitionName = activeTagDefinition.name;
            const placeholder = typeof argDefinition.placeholder === 'string' ? argDefinition.placeholder : '';
            const encoding = argDefinition.encoding || 'utf8';
            const needToRenderSubForm = argDefinition.requireSubForm && couldRenderForm(tagDefinitionName);
            if (needToRenderSubForm) {
              argInput = (
                <ArgConfigSubForm
                  configValue={strValue.replace(/\\\\/g, '\\') || ''}
                  onChange={(newConfigValue: string) => updateArg(newConfigValue, index)}
                  activeTagData={activeTagData}
                  activeTagDefinition={activeTagDefinition}
                  docs={allDocs}
                  vaultPluginData={state.vaultPluginData}
                  onConvertLegacyTag={(legacyCredentialId: string) => {
                    const credentialArgIndex = activeTagDefinition.args.findIndex(
                      a => a.type === 'model' && a.model === cloudCredentialModelType,
                    );
                    if (credentialArgIndex === -1) {
                      return;
                    }
                    return convertLegacyCredentialTag(legacyCredentialId, credentialArgIndex);
                  }}
                />
              );
              isVariableAllowed = false;
            } else {
              argInput = (
                <input
                  type="text"
                  defaultValue={strValue.replace(/\\\\/g, '\\') || ''}
                  placeholder={placeholder}
                  onChange={handleChange}
                  data-encoding={encoding}
                />
              );
            }
          } else if (argDefinition.type === 'enum') {
            argInput = (
              <select value={strValue} onChange={handleChange}>
                {!argDefinition.options?.find(o => o.value === strValue) ? (
                  <option value="">-- Select Option --</option>
                ) : null}
                {argDefinition.options?.map(option => (
                  <option key={option.value.toString()} value={option.value + ''}>
                    {option.description
                      ? `${fnOrString(option.displayName, state.activeTagData?.args || [])} – ${option.description}`
                      : fnOrString(option.displayName, state.activeTagData?.args || [])}
                  </option>
                ))}
              </select>
            );
          } else if (argDefinition.type === 'file') {
            argInput = (
              <FileInputButton
                showFileIcon
                showFileName
                className="btn btn--clicky btn--super-compact"
                onChange={path => updateArg(path, index)}
                path={strValue.replace(/\\\\/g, '\\')}
                itemtypes={argDefinition.itemTypes}
                extensions={argDefinition.extensions}
              />
            );
          } else if (argDefinition.type === 'model') {
            const modelName = typeof argDefinition.model === 'string' ? argDefinition.model : 'unknown';
            let targetDoc = allDocs[modelName];
            const getModelValue = () => {
              if (typeof strValue === 'string') {
                if (modelName === cloudCredentialModelType) {
                  return models.cloudCredential.isCloudCredentialId(strValue)
                    ? // legacy version to save cloud credential id in tag
                      strValue
                    : // new version to save cloud credential id in pluginData, and each tag will have a unique id as key to get the cloud credential id as value from pluginData
                      state.vaultPluginData.find(data => data.key === strValue)?.value || '';
                }
                return strValue;
              }
              return 'unknown';
            };

            // hard coded here to filter cloud credential data by the provider
            if (modelName === cloudCredentialModelType) {
              const providerNameFromArgs = activeTagData.args[0].value;
              targetDoc = targetDoc.filter(doc => (doc as CloudProviderCredential).provider === providerNameFromArgs);
            }
            argInput = state.loadingDocs ? (
              <select disabled={state.loadingDocs}>
                <option>Loading...</option>
              </select>
            ) : (
              <select
                value={getModelValue()}
                onChange={event => {
                  if (modelName === cloudCredentialModelType) {
                    const selectedCredentialId = event.currentTarget.value;
                    let argIndex = -1;
                    if (event.currentTarget.parentNode instanceof HTMLElement) {
                      const index = event.currentTarget.parentNode?.dataset.argIndex;
                      argIndex = typeof index === 'string' ? Number.parseInt(index, 10) : -1;
                    }
                    if (models.cloudCredential.isCloudCredentialId(strValue) || !strValue) {
                      // legacy version to save cloud credential id in tag or default empty value, generate a unique id as key to save in pluginData
                      return convertLegacyCredentialTag(selectedCredentialId, argIndex);
                    }
                    // Update the link between the unique id and the selected cloud credential id in pluginData
                    return services.pluginData
                      .upsertByKey(vaultPluginName, strValue, selectedCredentialId)
                      .then(refreshVaultPluginData)
                      .then(() => updateArg(strValue, argIndex));
                  }
                  return handleChange(event);
                }}
              >
                <option value="n/a">-- Select Item --</option>
                {targetDoc.map((doc: any) => {
                  let namePrefix: string | null = null;
                  // Show parent folder with name if it's a request
                  if (isRequest(doc)) {
                    const requests = allDocs[models.request.type] || [];
                    const request = requests.find(r => r._id === doc._id) as Request;
                    const method = request && typeof request.method === 'string' ? request.method : 'GET';
                    const parentId = request ? request.parentId : 'n/a';
                    const allRequestGroups = allDocs[models.requestGroup.type] || [];
                    const reqGroup = allRequestGroups.find(rg => rg._id === parentId) as RequestGroup | undefined;
                    const folderName = reqGroup ? `[${typeof reqGroup.name === 'string' ? reqGroup.name : ''}] ` : '';
                    namePrefix = `${folderName + method} `;
                  }
                  return (
                    <option key={doc._id} value={doc._id}>
                      {namePrefix}
                      {typeof doc.name === 'string' ? doc.name : 'Unknown Request'}
                    </option>
                  );
                })}
              </select>
            );
          } else if (argDefinition.type === 'boolean') {
            argInput = <input type="checkbox" checked={strValue.toLowerCase() === 'true'} onChange={handleChange} />;
          } else if (argDefinition.type === 'number') {
            argInput = (
              <input
                type="number"
                defaultValue={strValue || '0'}
                placeholder={typeof argDefinition.placeholder === 'string' ? argDefinition.placeholder : ''}
                onChange={handleChange}
              />
            );
          } else {
            return null;
          }
        }
        const help =
          typeof argDefinition.help === 'string' || typeof argDefinition.help === 'function'
            ? fnOrString(argDefinition.help, activeTagData.args)
            : '';
        const displayName =
          typeof argDefinition.displayName === 'string' || typeof argDefinition.displayName === 'function'
            ? fnOrString(argDefinition.displayName, activeTagData.args)
            : '';
        let validationError = '';
        const canValidate = argDefinition.type === 'string' || argDefinition.type === 'number';
        if (canValidate && typeof argDefinition.validate === 'function') {
          validationError = argDefinition.validate(strValue) || '';
        }
        const formControlClasses = classnames({
          'form-control': true,
          'form-control--thin': argDefinition.type === 'boolean',
          'form-control--outlined': argDefinition.type !== 'boolean',
        });
        const uniqueKey = `${activeTagData.name || activeTagData.displayName}-${argDefinition.displayName}`;
        return (
          <div key={uniqueKey} className="form-row">
            <div className={formControlClasses}>
              <label data-arg-index={index} data-testid={`tag-arg-${displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}>
                {fnOrString(displayName, activeTagData.args)}
                {isVariable && <span className="faded space-left">(Variable)</span>}
                {help && <HelpTooltip className="space-left">{help}</HelpTooltip>}
                {validationError && <span className="font-error space-left">{validationError}</span>}
                {isVariable ? (
                  state.variables.length === 0 ? (
                    <select disabled>
                      <option>-- No Environment Variables Found --</option>
                    </select>
                  ) : (
                    <select value={strValue || ''} onChange={handleChange}>
                      <option key="n/a" value="NO_VARIABLE">
                        -- Select Variable --
                      </option>
                      {state.variables.map(v => (
                        <option key={v.name} value={v.name}>
                          {v.name}
                        </option>
                      ))}
                    </select>
                  )
                ) : (
                  argInput
                )}
              </label>
            </div>
            {isVariableAllowed ? (
              <div
                className={classnames('form-control form-control--outlined width-auto', {
                  'form-control--no-label': argDefinition.type !== 'boolean',
                })}
              >
                <Dropdown
                  aria-label="Variable Dropdown"
                  triggerButton={
                    <Button className="btn btn--clicky">
                      <i className="fa fa-gear" />
                    </Button>
                  }
                >
                  <DropdownSection aria-label="Input Type Section" title="Input Type">
                    <DropdownItem aria-label="Static Value">
                      <ItemContent
                        icon={isVariable ? '' : 'check'}
                        label="Static Value"
                        onClick={() => {
                          const { activeTagData, activeTagDefinition, variables } = state;
                          if (!activeTagData || !activeTagDefinition) {
                            console.warn('Failed to change arg variable', { state: state });
                            return;
                          }
                          const argData = activeTagData.args[index];
                          const argDef = activeTagDefinition.args[index];
                          const existingValue = argData ? argData.value : '';
                          const initialType = argDef ? argDef.type : 'string';
                          const variable = variables.find(v => v.name === existingValue);
                          const value = variable ? variable.value : '';
                          return updateArg(value, index, initialType, { quotedBy: "'" });
                        }}
                      />
                    </DropdownItem>
                    <DropdownItem aria-label="Environment Variable">
                      <ItemContent
                        icon={isVariable ? 'check' : ''}
                        label="Environment Variable"
                        onClick={() => {
                          const { activeTagData, activeTagDefinition, variables } = state;
                          if (!activeTagData || !activeTagDefinition) {
                            console.warn('Failed to change arg variable', { state: state });
                            return;
                          }
                          const argData = activeTagData.args[index];
                          const existingValue = argData ? argData.value : '';
                          const variable = variables.find(v => v.value === existingValue);
                          const firstVariable = variables.length ? variables[0].name : '';
                          const value = variable ? variable.name : firstVariable;
                          return updateArg(value || 'my_variable', index, 'variable');
                        }}
                      />
                    </DropdownItem>
                  </DropdownSection>
                </Dropdown>
              </div>
            ) : null}
          </div>
        );
      })}
      {activeTagDefinition?.actions && activeTagDefinition?.actions?.length > 0 ? (
        <div className="form-row">
          <div className="form-control">
            <label>Actions</label>
            <div className="form-row">
              {activeTagDefinition.actions.map(action => (
                <button
                  key={action.name}
                  className="btn btn--clicky btn--largest"
                  type="button"
                  onClick={async () => {
                    const bridgeTags = await plugins.getTemplateTags();
                    const bridgeTag = bridgeTags.find(t => t.templateTag.name === state.activeTagData?.name);
                    if (bridgeTag) {
                      await plugins.runTemplateTagAction({
                        pluginName: bridgeTag.pluginName,
                        tagName: bridgeTag.templateTag.name as string,
                        actionName: action.name,
                      });
                    } else {
                      const localTag = localTemplateTags.find(t => t.templateTag.name === state.activeTagData?.name);
                      const localAction = localTag?.templateTag.actions?.find(a => a.name === action.name);
                      if (localTag && localAction) {
                        await localAction.run(initPluginStore({ name: localTag.plugin.name }));
                      }
                    }
                    update(state.tagDefinitions, state.activeTagDefinition, state.activeTagData, true);
                  }}
                >
                  {action.icon ? <i className={action.icon} /> : undefined}
                  {action.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {!activeTagDefinition && (
        <div className="form-control form-control--outlined">
          <label>
            Custom
            <input
              type="text"
              defaultValue={activeTagData.rawValue}
              onChange={event => {
                const { tagDefinitions, activeTagData, activeTagDefinition } = state;
                const tagData: NunjucksParsedTag | null = clone(activeTagData);
                if (tagData) {
                  tagData.rawValue = event.currentTarget.value;
                }
                update(tagDefinitions, activeTagDefinition, tagData, false);
              }}
            />
          </label>
        </div>
      )}
      <hr className="hr" />
      <div className="form-row">
        <div className="form-control form-control--outlined">
          <button
            type="button"
            style={{
              zIndex: 10,
              position: 'relative',
            }}
            className="txt-sm pull-right icon inline-block"
            onClick={() => update(state.tagDefinitions, state.activeTagDefinition, state.activeTagData, true)}
          >
            refresh{' '}
            <i
              className={classnames('fa fa-refresh', {
                'fa-spin': rendering,
              })}
            />
          </button>
          {hasMaskedValue && (
            <Button
              aria-label={isRevealed ? 'Hide value' : 'Reveal value'}
              style={{ zIndex: 10, position: 'relative' }}
              className="txt-sm pull-right icon mr-2 inline-block"
              onPress={() => setIsRevealed(prev => !prev)}
            >
              <Icon icon={isRevealed ? 'eye-slash' : 'eye'} />
            </Button>
          )}
          <label>
            Live Preview
            {previewElement}
          </label>
        </div>
      </div>
    </div>
  );
};
