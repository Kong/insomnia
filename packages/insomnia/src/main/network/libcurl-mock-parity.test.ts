import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { nodeLibcurlMock } from '../../__mocks__/@getinsomnia/node-libcurl';

// Why this test exists: every unit test in this package runs against a hand-written mock of
// `@getinsomnia/node-libcurl`. "Used but missing from the mock" does not fail loudly — it
// silently records `undefined` (or throws a confusing TypeError deep in the send path), so the
// suite stays green while no longer describing the product's request shape. This test makes the
// mock/usage gap a build failure instead.
//
// Why the TypeScript AST instead of a regex: literal option names appear in comments, string
// assertions and test fixtures; a regex would (a) flag those as usage and (b) tempt the next
// person to loosen the pattern the moment they add a comment mentioning `PATH_AS_IS`.
const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LIBRARY = '@getinsomnia/node-libcurl';

// Enum exports of the package (`Curl.option` / `Curl.info` handled separately).
const ENUM_EXPORTS = [
  'CurlAuth',
  'CurlCode',
  'CurlFeature',
  'CurlHttpVersion',
  'CurlInfoDebug',
  'CurlNetrc',
  'CurlProxy',
  'CurlSslOpt',
];

interface Usage {
  options: Set<string>;
  infos: Set<string>;
  enums: Map<string, Set<string>>;
}

// Excluded because scanning tests would read assertions about the mock instead of the product's
// usage. (`__mocks__` never gets here: the walker does not descend into it.)
const isExcluded = (filePath: string): boolean => /\.test\.tsx?$/u.test(filePath) || !/\.tsx?$/u.test(filePath);

const walkSourceFiles = (dir: string): string[] => {
  const found: string[] = [];

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (entry.name !== '__mocks__') {
        found.push(...walkSourceFiles(entryPath));
      }

      continue;
    }

    if (!isExcluded(entryPath)) {
      found.push(entryPath);
    }
  }

  return found;
};

const addMember = (usageMap: Map<string, Set<string>>, owner: string, member: string): void => {
  const members = usageMap.get(owner) ?? new Set<string>();
  members.add(member);
  usageMap.set(owner, members);
};

// Reads the module's own bindings instead of assuming the names `Curl` and the enum names: an
// aliased import (`import { Curl as LibCurl }`) or a string-literal element access
// (`Curl.option['PATH_AS_IS']`) reaches the same members and must be seen too.
const scanSource = (filePath: string, text: string): Usage => {
  const usage: Usage = { options: new Set(), infos: new Set(), enums: new Map() };
  const source = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true);

  // local name -> exported name, for `import { Curl as LibCurl } from ...`
  const bindings = new Map<string, string>();
  // local names of `import * as ns from ...`
  const namespaces = new Set<string>();

  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== LIBRARY
    ) {
      continue;
    }

    const { namedBindings } = statement.importClause ?? {};

    if (namedBindings && ts.isNamespaceImport(namedBindings)) {
      namespaces.add(namedBindings.name.text);
      continue;
    }

    if (namedBindings && ts.isNamedImports(namedBindings)) {
      for (const element of namedBindings.elements) {
        bindings.set(element.name.text, (element.propertyName ?? element.name).text);
      }
    }
  }

  // `vi.mock('@getinsomnia/node-libcurl')` mentions the module id without binding anything.
  if (bindings.size === 0 && namespaces.size === 0) {
    return usage;
  }

  // What an expression refers to in the library: an imported name directly, or `ns.Curl`.
  const exportedNameOf = (node: ts.Expression): string | undefined => {
    if (ts.isIdentifier(node)) {
      return bindings.get(node.text);
    }

    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      namespaces.has(node.expression.text)
    ) {
      return node.name.text;
    }

    return undefined;
  };

  // `X.member` and `X['member']` name the same member.
  const memberOf = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined => {
    if (ts.isPropertyAccessExpression(node)) {
      return node.name.text;
    }

    return ts.isStringLiteral(node.argumentExpression) ? node.argumentExpression.text : undefined;
  };

  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      // `Curl.option.X` / `Curl.option['X']` / `Curl.info.X` / `ns.Curl.option.X`
      if (ts.isPropertyAccessExpression(node.expression)) {
        const table = node.expression.name.text;
        const owner = exportedNameOf(node.expression.expression);
        const member = memberOf(node);

        if (owner === 'Curl' && member && (table === 'option' || table === 'info')) {
          (table === 'option' ? usage.options : usage.infos).add(member);
        }
      }

      // `CurlCode.A` / `CurlCode['A']` / `ns.CurlCode.A`
      const enumName = exportedNameOf(node.expression);
      const member = memberOf(node);

      if (enumName && member && ENUM_EXPORTS.includes(enumName)) {
        addMember(usage.enums, enumName, member);
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(source);

  return usage;
};

const collectUsage = (): Usage => {
  const usage: Usage = { options: new Set(), infos: new Set(), enums: new Map() };

  for (const filePath of walkSourceFiles(SRC_ROOT)) {
    const text = fs.readFileSync(filePath, 'utf8');

    // Cheap prefilter: parsing every source file in the package would dominate the suite's
    // runtime for no benefit.
    if (!text.includes(LIBRARY)) {
      continue;
    }

    const perFile = scanSource(filePath, text);
    perFile.options.forEach(name => usage.options.add(name));
    perFile.infos.forEach(name => usage.infos.add(name));
    perFile.enums.forEach((members, enumName) => {
      members.forEach(member => addMember(usage.enums, enumName, member));
    });
  }

  return usage;
};

// The mock is a plain object literal, so the tables are read through a lookup rather than
// `nodeLibcurlMock.CurlProxy` (which does not typecheck until the export exists — the very
// state this test is here to catch).
const mockExports = nodeLibcurlMock as unknown as Record<string, Record<string, unknown> | undefined>;
const mockTable = (name: string): Record<string, unknown> => mockExports[name] ?? {};

const usage = collectUsage();
const sorted = (values: Iterable<string>): string[] => [...values].sort();

describe('usage scanning', () => {
  const scan = (source: string) => scanSource('fixture.ts', source);

  it('follows an aliased import', () => {
    const usage = scan(
      `import { Curl as LibCurl } from '${LIBRARY}';\nLibCurl.option.COOKIE;\nLibCurl.info.TOTAL_TIME;`,
    );

    expect([...usage.options]).toEqual(['COOKIE']);
    expect([...usage.infos]).toEqual(['TOTAL_TIME']);
  });

  it('follows a string-literal element access', () => {
    const usage = scan(`import { Curl, CurlCode } from '${LIBRARY}';\nCurl.option['PATH_AS_IS'];\nCurlCode['OK'];`);

    expect([...usage.options]).toEqual(['PATH_AS_IS']);
    expect([...(usage.enums.get('CurlCode') ?? [])]).toEqual(['OK']);
  });

  it('follows a namespace import', () => {
    const usage = scan(`import * as libcurl from '${LIBRARY}';\nlibcurl.Curl.option.VERBOSE;`);

    expect([...usage.options]).toEqual(['VERBOSE']);
  });

  it('ignores members reached through something other than the library', () => {
    const usage = scan(
      `import { Curl } from '${LIBRARY}';\nconst other = { Curl: { option: { VERBOSE: 1 } } };\nother.Curl.option.VERBOSE;`,
    );

    expect([...usage.options]).toEqual([]);
  });

  it('records nothing for a file that only mocks the module', () => {
    // The global setup file looks like this: it mentions the module id without binding anything.
    const usage = scan(`vi.mock('${LIBRARY}', () => ({ Curl: {} }));`);

    expect(usage.options.size).toBe(0);
    expect(usage.enums.size).toBe(0);
  });
});

describe('node-libcurl mock parity', () => {
  it('scans real usage (guard against a silently empty walk)', () => {
    // Without this, a broken walker would make every assertion below pass trivially.
    expect(usage.options.size).toBeGreaterThan(0);
    expect(usage.options.has('URL')).toBe(true);
    expect(usage.infos.size).toBeGreaterThan(0);
    expect(usage.enums.size).toBeGreaterThan(0);
  });

  it('exposes every Curl.option used by src', () => {
    const mockOptions = mockTable('Curl').option as Record<string, unknown>;
    const missing = sorted(usage.options).filter(name => !(name in mockOptions));

    expect(missing, `mock Curl.option is missing: ${missing.join(', ')}`).toEqual([]);
  });

  it('exposes every Curl.info used by src', () => {
    const mockInfos = mockTable('Curl').info as Record<string, unknown>;
    const missing = sorted(usage.infos).filter(name => !(name in mockInfos));

    expect(missing, `mock Curl.info is missing: ${missing.join(', ')}`).toEqual([]);
  });

  it('mock Curl.getInfo handles every Curl.info used by src', () => {
    const MockCurl = mockExports.Curl as unknown as new () => { getInfo: (name: string) => unknown };
    const mockInfos = mockTable('Curl').info as Record<string, string>;
    const curl = new MockCurl();
    const unsupported: string[] = [];

    for (const name of sorted(usage.infos)) {
      try {
        curl.getInfo(mockInfos[name]);
      } catch {
        unsupported.push(name);
      }
    }

    expect(unsupported, `mock Curl.getInfo does not handle: ${unsupported.join(', ')}`).toEqual([]);
  });

  it('exposes every enum member used by src', () => {
    const missing: string[] = [];

    for (const [enumName, members] of usage.enums) {
      const mockEnum = mockExports[enumName];

      if (!mockEnum) {
        missing.push(`${enumName} (export missing entirely)`);
        continue;
      }

      for (const member of sorted(members)) {
        if (!(member in mockEnum)) {
          missing.push(`${enumName}.${member}`);
        }
      }
    }

    const ordered = missing.sort();

    expect(ordered, `mock is missing: ${ordered.join(', ')}`).toEqual([]);
  });
});
