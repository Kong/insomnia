import { describe, expect, it } from 'vitest';

import { getDeepLinkArgs } from '../cli-args';

describe('getDeepLinkArgs', () => {
  it('drops the executable, the app directory and flags in development', () => {
    expect(getDeepLinkArgs(['/Applications/Electron', '--inspect=5858', '.'], false)).toEqual([]);
  });

  it('keeps a deep link passed to the dev app entrypoint', () => {
    expect(
      getDeepLinkArgs(
        ['/usr/local/bin/electron', '--no-sandbox', 'src/entry.main.min.js', 'insomnia://app/import?uri=x'],
        false,
      ),
    ).toEqual(['insomnia://app/import?uri=x']);
  });

  it('keeps a deep link in a packaged build', () => {
    expect(
      getDeepLinkArgs(
        ['/Applications/Insomnia.app/Contents/MacOS/Insomnia', '--no-sandbox', 'insomnia://app/import?uri=x'],
        true,
      ),
    ).toEqual(['insomnia://app/import?uri=x']);
  });

  it('returns an empty list when only the executable is given', () => {
    expect(getDeepLinkArgs(['/usr/local/bin/insomnia'], true)).toEqual([]);
  });

  it('keeps a folder path that follows flags in a packaged build', () => {
    expect(
      getDeepLinkArgs(['/usr/local/bin/insomnia', '--remote-debugging-port=9222', '/tmp/collection'], true),
    ).toEqual(['/tmp/collection']);
  });

  it('keeps a folder path passed to the dev app entrypoint', () => {
    expect(getDeepLinkArgs(['/usr/local/bin/electron', '.', '--inspect=5858', '/tmp/collection'], false)).toEqual([
      '/tmp/collection',
    ]);
  });
});
