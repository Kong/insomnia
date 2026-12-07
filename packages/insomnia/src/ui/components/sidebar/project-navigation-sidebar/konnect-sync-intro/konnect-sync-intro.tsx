import { Button } from 'react-aria-components';

import bgUrl from './bg.png';

interface KonnectSyncIntroProps {
  onConfigure: () => void;
}

export const KonnectSyncIntro = ({ onConfigure }: KonnectSyncIntroProps) => {
  return (
    <div className="m-2 flex flex-col overflow-hidden rounded-md bg-black text-center text-white">
      <img src={bgUrl} alt="" className="w-full object-cover" />
      <div className="flex flex-col items-center gap-5 px-4 pb-10">
        <span className="rounded-sm border border-[#b5f021] px-2 py-0.5 text-xs font-semibold text-[#b5f021]">NEW</span>
        <div className="flex flex-col gap-1">
          <h3 className="text-base leading-snug font-bold">Use the Kong API Gateway as a source of truth</h3>
          <p className="text-sm text-[#aaa]">
            Connect to the Kong API Gateway to automatically retrieve your control planes & routes, so you can easily
            debug, test & configure all your endpoints against the Kong source of truth.
          </p>
        </div>
        <Button
          onPress={onConfigure}
          className="flex h-full items-center justify-center gap-2 rounded-md border border-solid border-white/40 px-4 py-2 text-sm text-white transition-colors hover:bg-white/10 aria-pressed:bg-white/10"
        >
          Connect
        </Button>
      </div>
    </div>
  );
};
