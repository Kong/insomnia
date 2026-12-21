import { Button, Tooltip, TooltipTrigger } from 'react-aria-components';

import { Icon } from '../../icon';
import { ACTIVE_BORDER_CLASS, ROW_CLASS, TOGGLE_BTN_CLASS } from './styles';
import type { DiscoverableGitProjectFlatItem } from './types';

// A Git project another member shared with the organization that has not been cloned on this machine yet.
export const DiscoverableGitProjectNode = ({
  item,
  onClone,
}: {
  item: DiscoverableGitProjectFlatItem;
  onClone: (item: DiscoverableGitProjectFlatItem) => void;
}) => {
  const { name, repo } = item.doc;

  return (
    <div className={ROW_CLASS} style={{ paddingLeft: '1em' }} data-testid={`discoverable-git-project-node-${name}`}>
      <span className={ACTIVE_BORDER_CLASS} />
      <Button slot="drag" className="hidden" />
      <Button className={TOGGLE_BTN_CLASS} aria-label="" isDisabled />
      <TooltipTrigger>
        <Button
          onPress={() => onClone(item)}
          className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-xs px-2 py-1 text-left opacity-60 transition-colors"
          aria-label={`${name}, not cloned yet. Repository ${repo}`}
        >
          <Icon icon="cloud-download" />
          <span className="min-w-0 flex-1 truncate text-base text-[rgb(var(--color-font-rgb),0.8)]">{name}</span>
        </Button>
        <Tooltip
          placement="bottom start"
          className="flex min-w-max items-center gap-2 rounded-md border border-solid border-(--hl-sm) bg-(--color-bg) px-4 py-2 text-sm text-(--color-font) shadow-lg select-none focus:outline-hidden"
        >
          <Icon icon={['fab', 'git-alt']} />
          {repo}
        </Tooltip>
      </TooltipTrigger>
    </div>
  );
};
