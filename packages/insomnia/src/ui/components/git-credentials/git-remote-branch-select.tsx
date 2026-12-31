import { fuzzyMatch } from 'insomnia-data/common';
import React, { useDeferredValue, useEffect } from 'react';
import { Button, ComboBox, FieldError, Input, Label, ListBox, ListBoxItem, Popover } from 'react-aria-components';
import * as reactUse from 'react-use';
import { z } from 'zod/v4';

import { useGitRemoteBranchesActionFetcher } from '~/routes/git.remote-branches';

import { Icon } from '../icon';

const GitRemoteURISchema = z.url();

export type GitRemoteBranchesStatus = 'idle' | 'loading' | 'success' | 'error';

export const GitRemoteBranchSelect = ({
  url,
  isDisabled,
  credentialsId,
  onStatusChange,
}: {
  url: string;
  isDisabled: boolean;
  credentialsId?: string;
  // Reports whether the credentials could list the remote's branches, i.e. can reach the repository.
  onStatusChange?: (status: GitRemoteBranchesStatus) => void;
}) => {
  const uri = useDeferredValue(url);
  // Keyed by credentials too, so switching credentials re-checks the repository instead of keeping the old result.
  const remoteBranchesFetcher = useGitRemoteBranchesActionFetcher({ key: `branch-select:${uri}:${credentialsId}` });
  const remoteBranches = remoteBranchesFetcher.data?.branches || [];
  const isLoadingRemoteBranches = remoteBranchesFetcher.state !== 'idle';
  const isComboboxDisabled = remoteBranches.length === 0 || isLoadingRemoteBranches || !uri || isDisabled;
  const areEssentialInputsAvailable = Boolean(uri && GitRemoteURISchema.safeParse(uri).success && credentialsId);

  const shouldFetchRemoteBranchesAutomatically =
    areEssentialInputsAvailable && !isLoadingRemoteBranches && !remoteBranchesFetcher.data;

  // Debounce calling submit
  reactUse.useDebounce(
    () => {
      if (shouldFetchRemoteBranchesAutomatically) {
        remoteBranchesFetcher.submit({
          uri,
          credentialsId,
        });
      }
    },
    300,
    [uri, credentialsId],
  );

  // The re-fetch button is enabled in case of errors so user can manually recover when possible
  const isRefetchButtonDisabled =
    !remoteBranchesFetcher.data?.errors?.length && (!areEssentialInputsAvailable || isLoadingRemoteBranches);

  const remoteBranchesFetchErrors = remoteBranchesFetcher.data?.errors?.length
    ? remoteBranchesFetcher.data?.errors.join(', ')
    : null;

  const status: GitRemoteBranchesStatus = isLoadingRemoteBranches
    ? 'loading'
    : remoteBranchesFetchErrors
      ? 'error'
      : remoteBranchesFetcher.data
        ? 'success'
        : 'idle';
  useEffect(() => {
    onStatusChange?.(status);
  }, [status, onStatusChange]);

  return (
    <ComboBox
      isRequired
      isInvalid={!!remoteBranchesFetchErrors}
      key={`${url}:${remoteBranches[0]}:branch-select`}
      aria-label="Branch to clone"
      allowsCustomValue={false}
      className="w-full"
      defaultSelectedKey={remoteBranches[0]}
      onSelectionChange={() => {
        console.log('Stuff selected');
      }}
      isDisabled={isComboboxDisabled}
      defaultItems={remoteBranches.map(branch => ({
        id: branch,
        name: branch,
      }))}
      name="branch"
      menuTrigger="focus"
      defaultFilter={(branch: string, inputValue: string) =>
        Boolean(fuzzyMatch(inputValue, branch, { splitSpace: true, loose: false })?.indexes)
      }
    >
      <Label className="mb-1 pt-0 text-sm">Branch</Label>
      <div className="flex w-full items-start gap-2">
        <div className="group flex h-(--line-height-xs) flex-1 items-center gap-2 rounded-xs border border-solid border-(--hl-sm) bg-(--color-bg) text-(--color-font) transition-colors focus:ring-1 focus:ring-(--hl-md) focus:outline-hidden">
          <Input
            aria-label="Search branches"
            placeholder={isLoadingRemoteBranches ? 'Fetching remote branches...' : 'Default branch'}
            className="w-full py-1 pr-7 pl-2 placeholder:italic"
          />
          <Button
            type="button"
            className="m-2 flex aspect-square items-center justify-center gap-2 truncate rounded-xs border-none! text-sm text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm)"
          >
            <Icon icon="caret-down" className="w-5 shrink-0" />
          </Button>
        </div>
        <button
          type="button"
          disabled={isRefetchButtonDisabled}
          className="flex aspect-square size-(--line-height-xs) items-center justify-center gap-2 truncate rounded-xs border border-solid border-(--hl-sm) p-2 text-sm text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset active:bg-(--hl-sm) disabled:opacity-30"
          aria-label="Refresh repositories"
          onClick={() => {
            if (uri && !isLoadingRemoteBranches) {
              remoteBranchesFetcher.submit({
                uri,
                credentialsId,
              });
            }
          }}
        >
          <Icon icon="refresh" className={isLoadingRemoteBranches ? 'animate-spin' : ''} />
        </button>
      </div>
      <FieldError className="text-xs text-(--color-danger)">
        {({ validationErrors }) => remoteBranchesFetchErrors || validationErrors?.join(', ')}
      </FieldError>
      <Popover
        className="grid w-(--trigger-width) min-w-max grid-flow-col divide-x divide-solid divide-(--hl-md) overflow-y-auto rounded-md border border-solid border-(--hl-sm) bg-(--color-bg) text-sm shadow-lg select-none focus:outline-hidden"
        placement="bottom start"
        offset={8}
        shouldFlip={false}
      >
        <ListBox<{
          id: string;
          name: string;
        }> className="flex min-w-max flex-col p-2 text-sm select-none focus:outline-hidden">
          {item => (
            <ListBoxItem
              textValue={item.name}
              className="flex h-(--line-height-xs) w-full items-center gap-2 rounded-sm bg-transparent px-(--padding-md) whitespace-nowrap text-(--color-font) transition-colors hover:bg-(--hl-sm) focus:bg-(--hl-xs) focus:outline-hidden disabled:cursor-not-allowed aria-disabled:cursor-not-allowed aria-disabled:opacity-30 aria-selected:bg-(--hl-sm) aria-selected:font-bold data-focused:bg-(--hl-xs)"
            >
              <span className="truncate">{item.name}</span>
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </ComboBox>
  );
};
