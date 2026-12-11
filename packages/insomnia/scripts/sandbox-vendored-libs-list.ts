import { type VendoredLib } from './sandbox-vendored-lib';

/**
 * The authoritative "which npm libs are vetted for the sandbox" list (M3). Side-effect-free (unlike
 * `generate-sandbox-vendored.ts`, which runs bundling as a side effect of being executed directly) so
 * `check-sandbox-vendor-guardrail.ts` and `upgrade-sandbox-vendored.ts` can import just this list
 * without triggering a full regeneration.
 */
export const VENDORED_LIBS: VendoredLib[] = [
  { name: 'uuid', entry: "module.exports = require('uuid');" },
  { name: 'ajv', entry: "module.exports = require('ajv').default || require('ajv');" },
  // Consumed only by the QuickJS script engine, not by the template-tag sandbox: quickjs-script-engine.ts
  // binds this bundle's `.expect` as `insomnia.expect`, so insomnia.test() assertions match the
  // hidden-window path byte-for-byte (same library, same error messages) instead of a hand-rolled
  // reimplementation. So of the "Add a vetted lib" checklist in generate-sandbox-vendored.ts, step 4
  // (module-registry.ts) and the PERMISSIONS.md entry do not apply; chai.regression.test.ts does.
  { name: 'chai', entry: "module.exports = require('chai');" },
];
