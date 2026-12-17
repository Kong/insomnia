export const getDeepLinkArgs = (argv: readonly string[], isPackaged: boolean) => {
  const args = argv.slice(1).filter(arg => !arg.startsWith('--'));

  // In dev (`electron .`, `electron src/entry.main.min.js`) the first positional is the app entry.
  return (isPackaged ? args : args.slice(1)).filter(arg => arg !== '.');
};
