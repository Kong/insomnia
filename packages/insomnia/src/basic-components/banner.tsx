import type { IconProp } from '@fortawesome/fontawesome-svg-core';
import { Button } from 'react-aria-components';
import { twMerge } from 'tailwind-merge';

import { Icon } from './icon';

interface BannerProps {
  'type': 'info' | 'warning';
  'message': React.ReactNode;
  'footer'?: React.ReactNode;
  'title'?: string;
  'className'?: string;
  'aria-label'?: string;
  'onDismiss'?: () => void;
}
const bannerTypeToIconName: Record<BannerProps['type'], IconProp> = {
  info: 'circle-info',
  warning: 'triangle-exclamation',
};
const bannerTypeToBgColor: Record<BannerProps['type'], string> = {
  info: 'bg-(--color-surprise)',
  warning: 'bg-(--color-warning)/50',
};
export const Banner = ({
  type,
  title,
  message,
  footer,
  className,
  onDismiss,
  'aria-label': ariaLabel,
}: BannerProps) => {
  return (
    <div
      className={twMerge(`flex gap-4 rounded-sm p-4 leading-5 ${bannerTypeToBgColor[type]}`, className)}
      aria-label={ariaLabel}
    >
      <Icon icon={bannerTypeToIconName[type]} className="mt-1" />
      <div className="flex flex-1 flex-col gap-3">
        {title && (
          <div data-testid="banner-title" className="text-base font-semibold">
            {title}
          </div>
        )}
        <div className="text-sm">{message}</div>
        {footer && <div>{footer}</div>}
      </div>
      {onDismiss && (
        <Button
          aria-label="Dismiss"
          className="flex aspect-square h-6 shrink-0 items-center justify-center rounded-xs text-sm text-(--color-font) ring-1 ring-transparent transition-all hover:bg-(--hl-xs) focus:ring-(--hl-md) focus:ring-inset aria-pressed:bg-(--hl-sm)"
          onPress={onDismiss}
        >
          <Icon icon="x" />
        </Button>
      )}
    </div>
  );
};
