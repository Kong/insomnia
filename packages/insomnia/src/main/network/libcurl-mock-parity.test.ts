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

const collectUsage = (): Usage => {
  const usage: Usage = { options: new Set(), infos: new Set(), enums: new Map() };

  for (const filePath of walkSourceFiles(SRC_ROOT)) {
    const text = fs.readFileSync(filePath, 'utf8');

    // Cheap prefilter: parsing every source file in the package would dominate the suite's
    // runtime for no benefit.
    if (!text.includes(LIBRARY)) {
      continue;
    }

    const source = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true);

    // `vi.mock('@getinsomnia/node-libcurl')` also mentions the module id; only real imports mean
    // the file actually binds `Curl` / the enums.
    const importsLibrary = source.statements.some(
      statement =>
        ts.isImportDeclaration(statement) &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        statement.moduleSpecifier.text === LIBRARY,
    );

    if (!importsLibrary) {
      continue;
    }

    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const { expression } = node.expression;

        if (ts.isIdentifier(expression) && expression.text === 'Curl') {
          const table = node.expression.name.text;

          if (table === 'option') {
            usage.options.add(node.name.text);
          } else if (table === 'info') {
            usage.infos.add(node.name.text);
          }
        }
      }

      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
        const enumName = node.expression.text;

        if (ENUM_EXPORTS.includes(enumName)) {
          const members = usage.enums.get(enumName) ?? new Set<string>();
          members.add(node.name.text);
          usage.enums.set(enumName, members);
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(source);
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
