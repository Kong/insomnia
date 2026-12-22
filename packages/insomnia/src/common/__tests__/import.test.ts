import fs from 'node:fs';
import path from 'node:path';

import type { McpRequest } from 'insomnia-data';
import { EnvironmentKvPairDataType, EnvironmentType, models, services } from 'insomnia-data';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

import * as importUtil from '../import';
import { INSOMNIA_SCHEMA_VERSION } from '../insomnia-schema-migrations/schema-version';
import {
  getInsomniaV5DataExport,
  importInsomniaV5Data,
  mcpUrlToInsomniaV5Yaml,
  tryImportV5Data,
} from '../insomnia-v5';
import { generateId } from '../misc';

describe('pathPatternMatches', () => {
  it('should match exact paths', () => {
    expect(importUtil.pathPatternMatches('/users', '/users')).toBe(true);
    expect(importUtil.pathPatternMatches('/users/list', '/users/list')).toBe(true);
  });

  it('should not match different paths', () => {
    expect(importUtil.pathPatternMatches('/users', '/user')).toBe(false);
    expect(importUtil.pathPatternMatches('/users', '/users/123')).toBe(false);
    expect(importUtil.pathPatternMatches('/users/list', '/users')).toBe(false);
  });

  it('should match paths with path parameters', () => {
    expect(importUtil.pathPatternMatches('/users/:id', '/users/123')).toBe(true);
    expect(importUtil.pathPatternMatches('/users/:userId/orders/:orderId', '/users/abc/orders/xyz')).toBe(true);
    expect(importUtil.pathPatternMatches('/api/:version/resource', '/api/v1/resource')).toBe(true);
  });

  it('should not match when path param is empty', () => {
    expect(importUtil.pathPatternMatches('/users/:id', '/users/')).toBe(false);
    expect(importUtil.pathPatternMatches('/users/:id', '/users')).toBe(false);
  });

  it('should be case insensitive for static segments', () => {
    expect(importUtil.pathPatternMatches('/Users', '/users')).toBe(true);
    expect(importUtil.pathPatternMatches('/USERS/LIST', '/users/list')).toBe(true);
    expect(importUtil.pathPatternMatches('/api/v1', '/API/V1')).toBe(true);
  });

  it('should handle empty pattern', () => {
    expect(importUtil.pathPatternMatches('', '/users')).toBe(false);
  });

  it('should reject patterns over 200 characters', () => {
    const longPattern = '/' + 'a'.repeat(200);
    expect(importUtil.pathPatternMatches(longPattern, '/aaaa')).toBe(false);
  });

  it('should match paths with different segment counts (prefix matching)', () => {
    expect(importUtil.pathPatternMatches('/basic', '/v1/basic')).toBe(true);
    expect(importUtil.pathPatternMatches('/users', '/api/v1/users')).toBe(true);
    expect(importUtil.pathPatternMatches('/key/header', '/v1/key/header')).toBe(true);
  });

  it('should handle leading slashes consistently', () => {
    expect(importUtil.pathPatternMatches('users', 'users')).toBe(true);
    expect(importUtil.pathPatternMatches('users', '/users')).toBe(true);
    expect(importUtil.pathPatternMatches('/users', 'users')).toBe(true);
  });
});

describe('mcpUrlToInsomniaV5Yaml', () => {
  it('should produce YAML matching the MCP client export shape (schema_version, mcpRequest)', () => {
    const yaml = importUtil.mcpUrlToInsomniaV5Yaml('https://example.com/mcp?x=1#y');
    const doc = parse(yaml) as Record<string, unknown>;
    expect(doc).toMatchObject({
      type: 'mcpClient.insomnia/5.0',
      schema_version: INSOMNIA_SCHEMA_VERSION,
      name: 'Imported MCP Client',
      mcpRequest: {
        name: 'Imported MCP Client',
        url: 'https://example.com/mcp?x=1#y',
        transportType: 'streamable-http',
      },
    });
  });

  it.each([
    ['https://example.com'],
    ['https://example.com/mcp'],
    ['https://example.com/mcp?param=value'],
    ['https://example.com/mcp#fragment'],
    ['http://examples.com/mcp'],
  ])('should embed the MCP URL %s in mcpRequest.url', url => {
    const doc = parse(importUtil.mcpUrlToInsomniaV5Yaml(url)) as { mcpRequest: { url: string } };
    expect(doc.mcpRequest.url).toBe(url);
  });

  it('should throw an error if the MCP URL is not a valid HTTP URL', () => {
    expect(() => importUtil.mcpUrlToInsomniaV5Yaml('ftp://example.com')).toThrow(
      'MCP server URL must use http or https',
    );
    expect(() => importUtil.mcpUrlToInsomniaV5Yaml('not-a-url')).toThrow('Invalid URL: not-a-url');
  });

  it('escape sequences in the MCP URL are unmodified', () => {
    const cases = ['https://example.com/foo\\nbar', 'https://example.com/foo\\tbar'] as const;
    for (const input of cases) {
      const yaml = importUtil.mcpUrlToInsomniaV5Yaml(input);
      const doc = parse(yaml) as { mcpRequest: { url: string } };
      expect(doc.mcpRequest.url).toBe(input);
    }
  });

  it('should be accepted by the v5 importer', () => {
    const yaml = importUtil.mcpUrlToInsomniaV5Yaml('https://example.com/mcp');
    const { data, error } = tryImportV5Data(yaml);
    expect(error).toBeUndefined();
    expect(data.length).toBeGreaterThan(0);
  });
});

/*
@vitest-environment jsdom
*/

describe('isApiSpecImport()', () => {
  it.each(['swagger2', 'openapi3'])('should return true if spec id is %o', (id: string) => {
    expect(importUtil.isApiSpecImport({ id })).toBe(true);
  });

  it('should return false if spec id is not valid', () => {
    const id = 'invalid-id';
    expect(importUtil.isApiSpecImport({ id })).toBe(false);
  });
});

describe('isInsomniaV4Import()', () => {
  it.each(['insomnia-4'])('should return true if spec id is %o', (id: string) => {
    expect(importUtil.isInsomniaV4Import({ id })).toBe(true);
  });

  it('should return false if spec id is not valid', () => {
    const id = 'invalid-id';
    expect(importUtil.isInsomniaV4Import({ id })).toBe(false);
  });
});

describe('importRaw()', () => {
  it('should import a curl request to a new workspace', async () => {
    const fixturePath = path.join(__dirname, '..', '__fixtures__', 'curl', 'complex-input.sh');
    const content = fs.readFileSync(fixturePath, 'utf8').toString();

    const projectToImportTo = await services.project.create();

    const scanResult = await importUtil.scanResources([
      {
        contentStr: content,
      },
    ]);

    expect(scanResult[0].type?.id).toBe('curl');
    expect(scanResult[0].errors.length).toBe(0);

    await importUtil.importResourcesToProject({
      projectId: projectToImportTo._id,
    });

    const workspacesCount = await services.workspace.count();
    const projectWorkspaces = await services.workspace.listByParentId(projectToImportTo._id);
    const curlRequests = await services.request.findByParentId(projectWorkspaces[0]._id);

    expect(workspacesCount).toBe(1);

    expect(curlRequests[0]).toMatchObject({
      body: {
        text: '{\"email_id\": \"tem_123\"}',
      },
    });
  });

  it('should call syncNewWorkspaceIfNeeded after importing to a new workspace', async () => {
    const fixturePath = path.join(__dirname, '..', '__fixtures__', 'curl', 'complex-input.sh');
    const content = fs.readFileSync(fixturePath, 'utf8').toString();

    const projectToImportTo = await services.project.create();
    const syncNewWorkspaceIfNeeded = vi.fn();

    const scanResult = await importUtil.scanResources([
      {
        contentStr: content,
      },
    ]);

    expect(scanResult[0].type?.id).toBe('curl');
    expect(scanResult[0].errors.length).toBe(0);

    await importUtil.importResourcesToProject({
      projectId: projectToImportTo._id,
      syncNewWorkspaceIfNeeded,
    });

    expect(syncNewWorkspaceIfNeeded).toHaveBeenCalledTimes(1);
    expect(syncNewWorkspaceIfNeeded).toHaveBeenCalledWith(
      expect.objectContaining({
        parentId: projectToImportTo._id,
        scope: 'collection',
      }),
    );
  });

  it('should persist collection-level headers, scripts and authentication when importing a v5 collection', async () => {
    const authentication = { type: 'basic', username: 'user', password: 'pass' };
    const fixturePath = path.join(
      __dirname,
      '..',
      '__fixtures__',
      'insomnia-v5-collection-properties',
      'collection.yaml',
    );
    const content = fs.readFileSync(fixturePath, 'utf8').toString();
    const projectToImportTo = await services.project.create();

    const scanResult = await importUtil.scanResources([{ contentStr: content }]);
    expect(scanResult[0].errors.length).toBe(0);

    await importUtil.importResourcesToProject({ projectId: projectToImportTo._id });

    const [workspace] = await services.workspace.listByParentId(projectToImportTo._id);
    expect(workspace).toMatchObject({
      name: 'With Collection Props',
      headers: [{ name: 'X-Collection', value: 'shared' }],
      preRequestScript: 'console.log("before");',
      afterResponseScript: 'console.log("after");',
      authentication,
    });
  });

  it.each([
    ['mcp client', 'mcp', 'mcp.yaml'],
    ['mock server', 'mock-server', 'mock-server.yaml'],
  ])(
    'should not set collection-level properties when importing an %s workspace',
    async (_label, scope, fixtureName) => {
      const fixturePath = path.join(__dirname, '..', '__fixtures__', 'insomnia-v5-collection-properties', fixtureName);
      const content = fs.readFileSync(fixturePath, 'utf8').toString();
      const projectToImportTo = await services.project.create();

      const scanResult = await importUtil.scanResources([{ contentStr: content }]);
      expect(scanResult[0].errors.length).toBe(0);

      await importUtil.importResourcesToProject({ projectId: projectToImportTo._id });

      const [workspace] = await services.workspace.listByParentId(projectToImportTo._id);
      expect(workspace.scope).toBe(scope);
      expect(workspace.headers).toBeUndefined();
      expect(workspace.preRequestScript).toBeUndefined();
      expect(workspace.afterResponseScript).toBeUndefined();
      expect(workspace.authentication).toBeUndefined();
    },
  );

  it('should import a curl request to an existing workspace', async () => {
    const fixturePath = path.join(__dirname, '..', '__fixtures__', 'curl', 'complex-input.sh');
    const content = fs.readFileSync(fixturePath, 'utf8').toString();

    const existingWorkspace = await services.workspace.create();

    const scanResult = await importUtil.scanResources([
      {
        contentStr: content,
      },
    ]);

    expect(scanResult[0].type?.id).toBe('curl');
    expect(scanResult[0].errors.length).toBe(0);

    await importUtil.importResourcesToWorkspace({
      workspaceId: existingWorkspace._id,
    });

    const curlRequests = await services.request.findByParentId(existingWorkspace._id);

    expect(curlRequests[0]).toMatchObject({
      body: {
        text: '{\"email_id\": \"tem_123\"}',
      },
    });
  });

  describe('collection-level properties when importing to an existing workspace', () => {
    const existingProperties = {
      headers: [{ id: 'h-existing', name: 'X-Existing', value: 'keep' }],
      preRequestScript: 'console.log("existing before");',
      afterResponseScript: 'console.log("existing after");',
      authentication: { type: 'basic', username: 'existing', password: 'existing' } as const,
    };

    const scanCollectionPropertiesFixture = async (fixtureName = 'collection.yaml') => {
      const fixturePath = path.join(__dirname, '..', '__fixtures__', 'insomnia-v5-collection-properties', fixtureName);
      const content = fs.readFileSync(fixturePath, 'utf8').toString();
      const scanResult = await importUtil.scanResources([{ contentStr: content }]);
      expect(scanResult[0].errors.length).toBe(0);
      return scanResult;
    };

    it('appends headers but discards scripts and authentication by default', async () => {
      const existingWorkspace = await services.workspace.create(existingProperties);
      await scanCollectionPropertiesFixture();

      await importUtil.importResourcesToWorkspace({ workspaceId: existingWorkspace._id });

      expect(await services.workspace.getById(existingWorkspace._id)).toMatchObject({
        ...existingProperties,
        headers: [
          { id: 'h-existing', name: 'X-Existing', value: 'keep' },
          { name: 'X-Collection', value: 'shared' },
        ],
      });
    });

    it('fills empty description, scripts and authentication even when overrideCollectionProperties is false', async () => {
      const existingWorkspace = await services.workspace.create({});
      const content = [
        'type: collection.insomnia.rest/5.0',
        'name: Fill Empty',
        'meta:',
        '  id: wrk_fill_empty',
        '  description: new docs',
        'schema_version: "5.1"',
        'collection: []',
        'scripts:',
        '  preRequest: console.log("before");',
        '  afterResponse: console.log("after");',
        'authentication:',
        '  type: basic',
        '  username: user',
        '  password: pass',
        '',
      ].join('\n');
      const scanResult = await importUtil.scanResources([{ contentStr: content }]);
      expect(scanResult[0].errors.length).toBe(0);

      await importUtil.importResourcesToWorkspace({ workspaceId: existingWorkspace._id });

      expect(await services.workspace.getById(existingWorkspace._id)).toMatchObject({
        description: 'new docs',
        preRequestScript: 'console.log("before");',
        afterResponseScript: 'console.log("after");',
        authentication: { type: 'basic', username: 'user', password: 'pass' },
      });
    });

    it('only fills the empty properties and keeps non-empty ones when overrideCollectionProperties is false', async () => {
      const existingWorkspace = await services.workspace.create({
        preRequestScript: 'console.log("existing before");',
      });
      await scanCollectionPropertiesFixture();

      await importUtil.importResourcesToWorkspace({ workspaceId: existingWorkspace._id });

      expect(await services.workspace.getById(existingWorkspace._id)).toMatchObject({
        preRequestScript: 'console.log("existing before");',
        afterResponseScript: 'console.log("after");',
        authentication: { type: 'basic', username: 'user', password: 'pass' },
      });
    });

    it('appends headers and replaces scripts and authentication when overrideCollectionProperties is true', async () => {
      const existingWorkspace = await services.workspace.create(existingProperties);
      await scanCollectionPropertiesFixture();

      const [returned] = await importUtil.importResourcesToWorkspace({
        workspaceId: existingWorkspace._id,
        overrideCollectionProperties: true,
      });

      const expected = {
        headers: [
          { id: 'h-existing', name: 'X-Existing', value: 'keep' },
          { name: 'X-Collection', value: 'shared' },
        ],
        preRequestScript: 'console.log("before");',
        afterResponseScript: 'console.log("after");',
        authentication: { type: 'basic', username: 'user', password: 'pass' },
      };
      expect(await services.workspace.getById(existingWorkspace._id)).toMatchObject(expected);
      expect(returned).toMatchObject(expected);
    });

    it('replaces the description when overrideCollectionProperties is true', async () => {
      const existingWorkspace = await services.workspace.create({ ...existingProperties, description: 'old docs' });
      const content = [
        'type: collection.insomnia.rest/5.0',
        'name: Description Only',
        'meta:',
        '  id: wrk_description_only',
        '  description: new docs',
        'schema_version: "5.1"',
        'collection: []',
        '',
      ].join('\n');
      const scanResult = await importUtil.scanResources([{ contentStr: content }]);
      expect(scanResult[0].errors.length).toBe(0);
      expect(scanResult[0].workspaces?.some(importUtil.hasCollectionLevelProperties)).toBe(true);

      await importUtil.importResourcesToWorkspace({
        workspaceId: existingWorkspace._id,
        overrideCollectionProperties: true,
      });

      expect(await services.workspace.getById(existingWorkspace._id)).toMatchObject({
        ...existingProperties,
        description: 'new docs',
      });
    });

    it('keeps existing properties that the import does not define', async () => {
      const existingWorkspace = await services.workspace.create(existingProperties);
      const content = [
        'type: collection.insomnia.rest/5.0',
        'name: Headers Only',
        'meta:',
        '  id: wrk_headers_only',
        'schema_version: "5.1"',
        'collection: []',
        'headers:',
        '  - name: X-Imported',
        '    value: imported',
        '',
      ].join('\n');
      const scanResult = await importUtil.scanResources([{ contentStr: content }]);
      expect(scanResult[0].errors.length).toBe(0);

      await importUtil.importResourcesToWorkspace({
        workspaceId: existingWorkspace._id,
        overrideCollectionProperties: true,
      });

      expect(await services.workspace.getById(existingWorkspace._id)).toMatchObject({
        ...existingProperties,
        headers: [
          { id: 'h-existing', name: 'X-Existing', value: 'keep' },
          { name: 'X-Imported', value: 'imported' },
        ],
      });
    });

    describe('header appending', () => {
      const importHeaders = async (headers: { name: string; value: string; disabled?: boolean }[]) => {
        const content = JSON.stringify({
          _type: 'export',
          __export_format: 4,
          resources: [
            { _id: 'wrk_header_merge', _type: 'workspace', parentId: null, name: 'Header Merge', scope: 'collection', headers },
          ],
        });
        const scanResult = await importUtil.scanResources([{ contentStr: content }]);
        expect(scanResult[0].errors.length).toBe(0);
      };

      it('always appends imported headers without an id, even when the name already exists', async () => {
        const existingWorkspace = await services.workspace.create({
          headers: [{ id: 'h-same', name: 'X-Same', value: 'existing' }],
        });
        await importHeaders([{ name: 'X-Same', value: 'imported' }]);

        await importUtil.importResourcesToWorkspace({
          workspaceId: existingWorkspace._id,
          overrideCollectionProperties: true,
        });

        expect((await services.workspace.getById(existingWorkspace._id))?.headers).toMatchObject([
          { id: 'h-same', name: 'X-Same', value: 'existing' },
          { name: 'X-Same', value: 'imported' },
        ]);
      });

      it('appends into a workspace that has no headers yet', async () => {
        const existingWorkspace = await services.workspace.create({});
        await importHeaders([
          { name: 'X-One', value: '1' },
          { name: 'X-Two', value: '2' },
        ]);

        await importUtil.importResourcesToWorkspace({
          workspaceId: existingWorkspace._id,
          overrideCollectionProperties: true,
        });

        expect((await services.workspace.getById(existingWorkspace._id))?.headers).toMatchObject([
          { name: 'X-One', value: '1' },
          { name: 'X-Two', value: '2' },
        ]);
      });

      it('appends imported headers when overrideCollectionProperties is false', async () => {
        const existingWorkspace = await services.workspace.create({
          headers: [{ id: 'h-first', name: 'X-First', value: 'old' }],
        });
        await importHeaders([
          { name: 'X-First', value: 'new' },
          { name: 'X-Imported', value: 'imported' },
        ]);

        await importUtil.importResourcesToWorkspace({ workspaceId: existingWorkspace._id });

        expect((await services.workspace.getById(existingWorkspace._id))?.headers).toMatchObject([
          { id: 'h-first', name: 'X-First', value: 'old' },
          { name: 'X-First', value: 'new' },
          { name: 'X-Imported', value: 'imported' },
        ]);
      });
    });
  });

  describe('hasCollectionLevelProperties()', () => {
    it('detects headers, scripts and authentication on collection workspaces only', async () => {
      const [withProps] = await importUtil.scanResources([
        {
          contentStr: fs
            .readFileSync(
              path.join(__dirname, '..', '__fixtures__', 'insomnia-v5-collection-properties', 'collection.yaml'),
              'utf8',
            )
            .toString(),
        },
      ]);
      expect(withProps.workspaces?.some(importUtil.hasCollectionLevelProperties)).toBe(true);

      const base = models.workspace.init();
      expect(importUtil.hasCollectionLevelProperties({ ...base, scope: 'collection' } as any)).toBe(false);
      expect(
        importUtil.hasCollectionLevelProperties({ ...base, scope: 'collection', authentication: {}, headers: [] } as any),
      ).toBe(false);
      expect(importUtil.hasCollectionLevelProperties({ ...base, scope: 'mcp', preRequestScript: 'x' } as any)).toBe(
        false,
      );
    });
  });

  it('should import a postman collection to a new workspace', async () => {
    const fixturePath = path.join(__dirname, '..', '__fixtures__', 'postman', 'aws-signature-auth-v2_0-input.json');
    const content = fs.readFileSync(fixturePath, 'utf8').toString();
    const projectToImportTo = await services.project.create();
    const scanResult = await importUtil.scanResources([
      {
        contentStr: content,
      },
    ]);

    expect(scanResult[0].type?.id).toBe('postman');
    expect(scanResult[0].errors.length).toBe(0);

    await importUtil.importResourcesToProject({
      projectId: projectToImportTo._id,
    });

    const projectWorkspaces = await services.workspace.listByParentId(projectToImportTo._id);

    expect(await services.requestGroup.findByParentId(projectWorkspaces[0]._id)).toHaveLength(0);
    const requests = await services.request.findByParentId(projectWorkspaces[0]._id);

    expect(requests[0]).toMatchObject({
      url: 'https://insomnia.rest',
    });
  });

  it('should import postman collection auth and scripts to the new workspace', async () => {
    const fixturePath = path.join(
      __dirname,
      '..',
      '__fixtures__',
      'postman',
      'collection-with-auth-and-scripts-v2_1-input.json',
    );
    const content = fs.readFileSync(fixturePath, 'utf8').toString();
    const projectToImportTo = await services.project.create();

    const scanResult = await importUtil.scanResources([{ contentStr: content }]);
    expect(scanResult[0].type?.id).toBe('postman');
    expect(scanResult[0].errors.length).toBe(0);

    await importUtil.importResourcesToProject({ projectId: projectToImportTo._id });

    const [workspace] = await services.workspace.listByParentId(projectToImportTo._id);
    expect(workspace).toMatchObject({
      name: 'Collection With Auth And Scripts',
      description: 'Collection docs',
      scope: 'collection',
      authentication: { type: 'bearer', token: 'collection-token' },
    });
    expect(workspace.preRequestScript).toContain('collection pre');
    expect(workspace.afterResponseScript).toContain('collection post');

    const folders = await services.requestGroup.findByParentId(workspace._id);
    expect(folders.map(f => f.name)).toEqual(['Folder']);
    const topLevelRequests = await services.request.findByParentId(workspace._id);
    expect(topLevelRequests.map(r => r.name)).toEqual(['Top level request']);
  });

  it('should import a postman collection to an existing workspace', async () => {
    const fixturePath = path.join(__dirname, '..', '__fixtures__', 'postman', 'aws-signature-auth-v2_0-input.json');
    const content = fs.readFileSync(fixturePath, 'utf8').toString();

    const existingWorkspace = await services.workspace.create();

    const scanResult = await importUtil.scanResources([
      {
        contentStr: content,
      },
    ]);

    expect(scanResult[0].type?.id).toBe('postman');
    expect(scanResult[0].errors.length).toBe(0);

    await importUtil.importResourcesToWorkspace({
      workspaceId: existingWorkspace._id,
    });

    const requests = await services.request.findByParentId(existingWorkspace._id);

    expect(requests[0]).toMatchObject({
      url: 'https://insomnia.rest',
    });
  });

  it('should import an openapi collection to an existing workspace with scope design', async () => {
    const fixturePath = path.join(__dirname, '..', '__fixtures__', 'openapi', 'endpoint-security-input.yaml');
    const content = fs.readFileSync(fixturePath, 'utf8').toString();
    const disableLogs = console.log;
    console.log = () => {};
    const scanResult = await importUtil.scanResources([
      {
        contentStr: content,
      },
    ]);
    console.log = disableLogs;
    expect(scanResult[0].type?.id).toBe('openapi3');
    expect(scanResult[0].errors.length).toBe(0);
  });

  it('should import a postman collection variable to a collection base environment', async () => {
    const fixturePath = path.join(
      __dirname,
      '..',
      '__fixtures__',
      'postman',
      'collection-with-variable-v2_1-input.json',
    );
    const content = fs.readFileSync(fixturePath, 'utf8').toString();

    const projectToImportTo = await services.project.create();
    const projectId = projectToImportTo._id;

    const scanResult = await importUtil.scanResources([
      {
        contentStr: content,
      },
    ]);

    expect(scanResult[0].type?.id).toBe('postman');
    expect(scanResult[0].errors.length).toBe(0);

    await importUtil.importResourcesToProject({
      projectId: projectToImportTo._id,
    });

    const projectWorkspaces = await services.workspace.listByParentId(projectId);
    const importedWorkspaceId = projectWorkspaces[0]._id;
    const requestBaseEnvironment = await services.environment.getByParentId(importedWorkspaceId);

    expect(requestBaseEnvironment).toBeDefined();

    expect(requestBaseEnvironment!.data).toMatchObject({
      from: 'variable',
      foo: 'bar',
    });
  });

  it('should merge the json base environment from a postman collection variable when imported inside a workspace', async () => {
    const fixturePath = path.join(
      __dirname,
      '..',
      '__fixtures__',
      'postman',
      'collection-with-variable-v2_1-input.json',
    );
    const content = fs.readFileSync(fixturePath, 'utf8').toString();

    const existingWorkspace = await services.workspace.create();
    const workspaceId = existingWorkspace._id;
    const baseEnvironment = await services.environment.getOrCreateForParentId(workspaceId);
    await services.environment.update(baseEnvironment, {
      data: {
        existingVar: 'exists',
      },
    });

    const scanResult = await importUtil.scanResources([
      {
        contentStr: content,
      },
    ]);

    expect(scanResult[0].type?.id).toBe('postman');
    expect(scanResult[0].errors.length).toBe(0);

    await importUtil.importResourcesToWorkspace({
      workspaceId: existingWorkspace._id,
    });

    const updatedBaseEnvironment = await services.environment.getByParentId(workspaceId);

    expect(updatedBaseEnvironment?.data).toMatchObject({
      existingVar: 'exists',
      from: 'variable',
      foo: 'bar',
    });
  });

  it('should override kv base environment from a postman collection variable when imported inside a workspace', async () => {
    const fixturePath = path.join(
      __dirname,
      '..',
      '__fixtures__',
      'postman',
      'collection-with-variable-v2_1-input.json',
    );
    const content = fs.readFileSync(fixturePath, 'utf8').toString();

    const existingWorkspace = await services.workspace.create();
    const workspaceId = existingWorkspace._id;
    const baseEnvironmentPair = [
      {
        id: generateId('envPair'),
        name: 'from',
        value: 'baseEnv',
        type: EnvironmentKvPairDataType.STRING,
        enabled: true,
      },
      {
        id: generateId('envPair'),
        name: 'disabledItemKey',
        value: 'disabledItemValue',
        type: EnvironmentKvPairDataType.STRING,
        enabled: false,
      },
    ];
    const baseEnvironment = await services.environment.getOrCreateForParentId(workspaceId);
    await services.environment.update(baseEnvironment, {
      data: {
        from: 'baseEnv',
      },
      environmentType: EnvironmentType.KVPAIR,
      kvPairData: baseEnvironmentPair,
    });

    const scanResult = await importUtil.scanResources([
      {
        contentStr: content,
      },
    ]);

    expect(scanResult[0].type?.id).toBe('postman');
    expect(scanResult[0].errors.length).toBe(0);

    await importUtil.importResourcesToWorkspace({
      workspaceId: existingWorkspace._id,
    });

    const updatedBaseEnvironment = await services.environment.getByParentId(workspaceId);

    expect(updatedBaseEnvironment?.data).toMatchObject({
      from: 'variable',
      foo: 'bar',
    });
    const newKvPairData = updatedBaseEnvironment?.kvPairData || [];
    expect(newKvPairData.length).toBe(3);
    expect(newKvPairData.filter(pair => pair.enabled).length).toBe(2);
    expect(newKvPairData.find(pair => pair.name === 'from')?.value).toBe('variable');
    expect(newKvPairData.find(pair => pair.name === 'foo')?.value).toBe('bar');
  });

  it('should merge and discard same name variable in kv base environment from a postman collection variable when imported inside a workspace', async () => {
    const fixturePath = path.join(
      __dirname,
      '..',
      '__fixtures__',
      'postman',
      'collection-with-variable-v2_1-input.json',
    );
    const content = fs.readFileSync(fixturePath, 'utf8').toString();

    const existingWorkspace = await services.workspace.create();
    const workspaceId = existingWorkspace._id;
    const baseEnvironmentPair = [
      {
        id: generateId('envPair'),
        name: 'from',
        value: 'disabledValue',
        type: EnvironmentKvPairDataType.STRING,
        enabled: false,
      },
      {
        id: generateId('envPair'),
        name: 'from',
        value: 'baseEnv',
        type: EnvironmentKvPairDataType.STRING,
        enabled: true,
      },
      {
        id: generateId('envPair'),
        name: 'disabledItemKey',
        value: 'disabledItemValue',
        type: EnvironmentKvPairDataType.STRING,
        enabled: false,
      },
    ];
    const baseEnvironment = await services.environment.getOrCreateForParentId(workspaceId);
    await services.environment.update(baseEnvironment, {
      data: {
        from: 'baseEnv',
      },
      environmentType: EnvironmentType.KVPAIR,
      kvPairData: baseEnvironmentPair,
    });

    const scanResult = await importUtil.scanResources([
      {
        contentStr: content,
      },
    ]);

    expect(scanResult[0].type?.id).toBe('postman');
    expect(scanResult[0].errors.length).toBe(0);

    await importUtil.importResourcesToWorkspace({
      workspaceId: existingWorkspace._id,
      overrideBaseEnvironmentData: false,
    });

    const updatedBaseEnvironment = await services.environment.getByParentId(workspaceId);

    expect(updatedBaseEnvironment?.data).toMatchObject({
      from: 'baseEnv',
      foo: 'bar',
    });
    const newKvPairData = updatedBaseEnvironment?.kvPairData || [];
    expect(newKvPairData.length).toBe(4);
    expect(newKvPairData.filter(pair => pair.enabled).length).toBe(2);
    expect(newKvPairData.filter(pair => !pair.enabled).length).toBe(2);
    expect(newKvPairData.find(pair => pair.name === 'from' && pair.enabled)?.value).toBe('baseEnv');
    expect(newKvPairData.find(pair => pair.name === 'foo')?.value).toBe('bar');
  });

  describe('base environment override when importing an insomnia collection to an existing workspace', () => {
    const makeInsomniaCollectionContent = (envData: Record<string, string>) =>
      JSON.stringify({
        _type: 'export',
        __export_format: 4,
        resources: [
          { _id: '__WORKSPACE_ID__', _type: 'workspace', parentId: null, name: 'Test Collection', scope: 'collection' },
          {
            _id: 'env_base_123',
            _type: 'environment',
            parentId: '__WORKSPACE_ID__',
            name: 'Base Environment',
            data: envData,
          },
        ],
      });

    it('overrides existing base environment values with imported ones by default (overrideBaseEnvironmentData=true)', async () => {
      const existingWorkspace = await services.workspace.create();
      const workspaceId = existingWorkspace._id;
      const baseEnvironment = await services.environment.getOrCreateForParentId(workspaceId);
      await services.environment.update(baseEnvironment, {
        data: { existingKey: 'existingValue', sharedKey: 'originalValue' },
      });

      const content = makeInsomniaCollectionContent({ sharedKey: 'importedValue', newKey: 'newValue' });
      const scanResult = await importUtil.scanResources([{ contentStr: content }]);
      expect(scanResult[0].errors.length).toBe(0);

      await importUtil.importResourcesToWorkspace({ workspaceId });

      const updatedEnv = await services.environment.getByParentId(workspaceId);
      expect(updatedEnv?.data).toMatchObject({
        existingKey: 'existingValue',
        sharedKey: 'importedValue',
        newKey: 'newValue',
      });
    });

    it('keeps existing values when overrideBaseEnvironmentData is false', async () => {
      const existingWorkspace = await services.workspace.create();
      const workspaceId = existingWorkspace._id;
      const baseEnvironment = await services.environment.getOrCreateForParentId(workspaceId);
      await services.environment.update(baseEnvironment, {
        data: { existingKey: 'existingValue', sharedKey: 'originalValue' },
      });

      const content = makeInsomniaCollectionContent({ sharedKey: 'importedValue', newKey: 'newValue' });
      const scanResult = await importUtil.scanResources([{ contentStr: content }]);
      expect(scanResult[0].errors.length).toBe(0);

      await importUtil.importResourcesToWorkspace({ workspaceId, overrideBaseEnvironmentData: false });

      const updatedEnv = await services.environment.getByParentId(workspaceId);
      expect(updatedEnv?.data).toMatchObject({
        existingKey: 'existingValue',
        sharedKey: 'originalValue',
        newKey: 'newValue',
      });
    });

    it('overrides kv base environment values with imported ones by default', async () => {
      const existingWorkspace = await services.workspace.create();
      const workspaceId = existingWorkspace._id;
      const baseEnvironment = await services.environment.getOrCreateForParentId(workspaceId);
      await services.environment.update(baseEnvironment, {
        data: { sharedKey: 'originalValue', existingKey: 'existingValue' },
        environmentType: EnvironmentType.KVPAIR,
        kvPairData: [
          { id: generateId('envPair'), name: 'sharedKey', value: 'originalValue', type: EnvironmentKvPairDataType.STRING, enabled: true },
          { id: generateId('envPair'), name: 'existingKey', value: 'existingValue', type: EnvironmentKvPairDataType.STRING, enabled: true },
        ],
      });

      const content = makeInsomniaCollectionContent({ sharedKey: 'importedValue', newKey: 'newValue' });
      const scanResult = await importUtil.scanResources([{ contentStr: content }]);
      expect(scanResult[0].errors.length).toBe(0);

      await importUtil.importResourcesToWorkspace({ workspaceId });

      const updatedEnv = await services.environment.getByParentId(workspaceId);
      expect(updatedEnv?.data).toMatchObject({ sharedKey: 'importedValue', existingKey: 'existingValue', newKey: 'newValue' });
      const kvPairs = updatedEnv?.kvPairData ?? [];
      expect(kvPairs.find(p => p.name === 'sharedKey')?.value).toBe('importedValue');
      expect(kvPairs.find(p => p.name === 'existingKey')?.value).toBe('existingValue');
      expect(kvPairs.find(p => p.name === 'newKey')?.value).toBe('newValue');
    });

    it('keeps kv base environment values when overrideBaseEnvironmentData is false', async () => {
      const existingWorkspace = await services.workspace.create();
      const workspaceId = existingWorkspace._id;
      const baseEnvironment = await services.environment.getOrCreateForParentId(workspaceId);
      await services.environment.update(baseEnvironment, {
        data: { sharedKey: 'originalValue', existingKey: 'existingValue' },
        environmentType: EnvironmentType.KVPAIR,
        kvPairData: [
          { id: generateId('envPair'), name: 'sharedKey', value: 'originalValue', type: EnvironmentKvPairDataType.STRING, enabled: true },
          { id: generateId('envPair'), name: 'existingKey', value: 'existingValue', type: EnvironmentKvPairDataType.STRING, enabled: true },
        ],
      });

      const content = makeInsomniaCollectionContent({ sharedKey: 'importedValue', newKey: 'newValue' });
      const scanResult = await importUtil.scanResources([{ contentStr: content }]);
      expect(scanResult[0].errors.length).toBe(0);

      await importUtil.importResourcesToWorkspace({ workspaceId, overrideBaseEnvironmentData: false });

      const updatedEnv = await services.environment.getByParentId(workspaceId);
      expect(updatedEnv?.data).toMatchObject({ sharedKey: 'originalValue', existingKey: 'existingValue', newKey: 'newValue' });
      const kvPairs = updatedEnv?.kvPairData ?? [];
      expect(kvPairs.find(p => p.name === 'sharedKey')?.value).toBe('originalValue');
      expect(kvPairs.find(p => p.name === 'newKey')?.value).toBe('newValue');
    });
  });

  it('concurrent scanResources calls should not duplicate the resource cache', async () => {
    const proj = await services.project.create();
    await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        importUtil.scanResources([{ contentStr: `curl -X POST https://${i}.test -d "n=${i}"` }]),
      ),
    );

    const workspaces = await importUtil.importResourcesToProject({ projectId: proj._id });
    expect(workspaces).toHaveLength(1);

    const reqs = await services.request.findByParentId(workspaces[0]._id);
    expect(reqs).toHaveLength(1);
  });

  it('should resolve operationId to method and name', async () => {
    const fixturePath = path.join(__dirname, '..', '__fixtures__', 'openapi', 'smoke-test-with-operationIds.yaml');
    const content = fs.readFileSync(fixturePath, 'utf8').toString();

    await importUtil.scanResources([{ contentStr: content }]);

    const result = importUtil.resolveOperationId('echoId');
    expect(result).toBeDefined();
    expect(result?.method).toBe('get');
    expect(result?.name).toBe('Echo id');
  });

  it('should resolve operationId with path parameters in path', async () => {
    const fixturePath = path.join(__dirname, '..', '__fixtures__', 'openapi', 'smoke-test-with-operationIds.yaml');
    const content = fs.readFileSync(fixturePath, 'utf8').toString();

    await importUtil.scanResources([{ contentStr: content }]);

    const result = importUtil.resolveOperationId('delayByDuration');
    expect(result).toBeDefined();
    expect(result?.method).toBe('get');
    expect(result?.name).toBe('Delay by seconds');
  });

  it('should return undefined for non-existent operationId', async () => {
    const fixturePath = path.join(__dirname, '..', '__fixtures__', 'openapi', 'smoke-test-with-operationIds.yaml');
    const content = fs.readFileSync(fixturePath, 'utf8').toString();

    await importUtil.scanResources([{ contentStr: content }]);

    const result = importUtil.resolveOperationId('nonExistentOpId');
    expect(result).toBeUndefined();
  });
});

describe('export/import round-trip is deterministic', () => {
  // Exports a workspace to v5 YAML, imports it into a fresh project, and
  // returns the single workspace that was created from the import.
  const roundTrip = async (workspaceId: string) => {
    const exported = await getInsomniaV5DataExport({ workspaceId, includePrivateEnvironments: true });
    expect(exported).not.toBe('');

    const scanResult = await importUtil.scanResources([{ contentStr: exported }]);
    expect(scanResult[0].errors).toEqual([]);

    const targetProject = await services.project.create();
    const imported = await importUtil.importResourcesToProject({ projectId: targetProject._id });
    expect(imported).toHaveLength(1);

    return { exported, workspace: imported[0] };
  };

  it('preserves a design-doc spec without prepending the Insomnia v5 wrapper', async () => {
    const openApiContents = [
      'openapi: 3.0.4',
      'info:',
      '  title: Bookings API',
      '  version: 1.0.0',
      'paths:',
      '  /bookings:',
      '    get:',
      '      summary: List bookings.',
      '      responses:',
      "        '200':",
      '          description: Successful operation.',
      '',
    ].join('\n');

    const sourceWorkspace = await services.workspace.create({ name: 'Bookings', scope: 'design' });
    await services.environment.getOrCreateForParentId(sourceWorkspace._id);
    await services.apiSpec.updateOrCreateForParentId(sourceWorkspace._id, {
      contents: openApiContents,
      contentType: 'yaml',
      fileName: 'Bookings',
    });

    const { workspace } = await roundTrip(sourceWorkspace._id);
    expect(workspace.scope).toBe('collection');

    const importedSpec = await services.apiSpec.getByParentId(workspace._id);
    expect(importedSpec).toBeTruthy();

    // The spec must round-trip as the OpenAPI document only - it must NOT carry
    // the Insomnia v5 envelope (type/schema_version/collection/meta).
    expect(importedSpec?.contents).not.toContain('type: spec.insomnia.rest/5.0');
    expect(importedSpec?.contents).not.toContain('schema_version');

    const parsed = parse(importedSpec?.contents || '');
    expect(parsed?.openapi).toBe('3.0.4');
    expect(parsed?.info?.title).toBe('Bookings API');
    expect(parsed?.paths?.['/bookings']).toBeTruthy();
  });

  it('preserves the collection description', async () => {
    const sourceWorkspace = await services.workspace.create({
      name: 'Described',
      scope: 'collection',
      description: '# About\nThis collection has a description.',
    });
    await services.environment.getOrCreateForParentId(sourceWorkspace._id);

    const { workspace } = await roundTrip(sourceWorkspace._id);

    expect(workspace.description).toBe('# About\nThis collection has a description.');
  });

  it('preserves the description when duplicating a workspace the way the move route does', async () => {
    const sourceWorkspace = await services.workspace.create({
      name: 'Described',
      scope: 'collection',
      description: 'Move me with my description',
    });
    await services.environment.getOrCreateForParentId(sourceWorkspace._id);
    const targetProject = await services.project.create();

    const exported = await getInsomniaV5DataExport({
      workspaceId: sourceWorkspace._id,
      includePrivateEnvironments: true,
    });
    const data = importInsomniaV5Data(exported);
    const newWorkspace = await importUtil.importResourcesToNewWorkspace({
      projectId: targetProject._id,
      workspaceToImport: { ...sourceWorkspace, name: 'Described (moved)' },
      resourceCacheItem: {
        resources: data,
        content: JSON.stringify(data, null, 2),
        importer: { id: 'insomnia-v5', name: 'Insomnia v5 Importer', description: '' },
      },
    });

    expect(newWorkspace.name).toBe('Described (moved)');
    expect(newWorkspace.description).toBe('Move me with my description');
    expect((await services.workspace.getById(newWorkspace._id))?.description).toBe('Move me with my description');
  });

  it('preserves a collection with a folder and request', async () => {
    const sourceWorkspace = await services.workspace.create({ name: 'My Collection', scope: 'collection' });
    await services.environment.getOrCreateForParentId(sourceWorkspace._id);

    const folder = await services.requestGroup.create({ name: 'Folder A', parentId: sourceWorkspace._id });
    await services.request.create({
      name: 'Create booking',
      parentId: folder._id,
      url: '{{ _.base_url }}/bookings',
      method: 'POST',
      body: { mimeType: 'application/json', text: '{"hello":"world"}' },
    });

    const { workspace } = await roundTrip(sourceWorkspace._id);
    expect(workspace.scope).toBe('collection');

    const folders = await services.requestGroup.findByParentId(workspace._id);
    expect(folders.map(f => f.name)).toEqual(['Folder A']);

    const requests = await services.request.findByParentId(folders[0]._id);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      name: 'Create booking',
      url: '{{ _.base_url }}/bookings',
      method: 'POST',
      body: { mimeType: 'application/json', text: '{"hello":"world"}' },
    });
  });

  it('preserves an environment workspace with sub-environment data', async () => {
    const sourceWorkspace = await services.workspace.create({ name: 'Dev Environment', scope: 'environment' });
    const baseEnv = await services.environment.getOrCreateForParentId(sourceWorkspace._id);
    await services.environment.create({
      name: 'Dev',
      parentId: baseEnv._id,
      data: { base_url: 'http://localhost:8000', auth_token: 'secret-token' },
    });

    const { workspace } = await roundTrip(sourceWorkspace._id);
    expect(workspace.scope).toBe('environment');

    const importedBase = await services.environment.getByParentId(workspace._id);
    const subEnvs = await services.environment.listByParentId(importedBase!._id);
    expect(subEnvs).toHaveLength(1);
    expect(subEnvs[0].name).toBe('Dev');
    expect(subEnvs[0].data).toEqual({ base_url: 'http://localhost:8000', auth_token: 'secret-token' });
  });

  it('preserves a mock server with its routes', async () => {
    const sourceWorkspace = await services.workspace.create({ name: 'My Mock', scope: 'mock-server' });
    await services.environment.getOrCreateForParentId(sourceWorkspace._id);
    const mockServer = await services.mockServer.create({
      name: 'My Mock',
      parentId: sourceWorkspace._id,
      url: 'http://localhost:8080',
      useInsomniaCloud: false,
    });
    await services.mockRoute.create({
      name: '/auth/login',
      parentId: mockServer._id,
      method: 'POST',
      mimeType: 'application/json',
      statusCode: 200,
      body: '{"token":"abc"}',
      headers: [{ name: 'Content-Type', value: 'application/json' }],
    });

    const { workspace } = await roundTrip(sourceWorkspace._id);
    expect(workspace.scope).toBe('mock-server');

    const importedServer = await services.mockServer.getByParentId(workspace._id);
    expect(importedServer).toMatchObject({ url: 'http://localhost:8080', useInsomniaCloud: false });

    const routes = await services.mockRoute.findByParentId(importedServer!._id);
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({
      name: '/auth/login',
      method: 'POST',
      statusCode: 200,
      body: '{"token":"abc"}',
    });
  });

  it('preserves an MCP client request', async () => {
    const sourceWorkspace = await services.workspace.create({ name: 'My MCP', scope: 'mcp' });
    await services.environment.getOrCreateForParentId(sourceWorkspace._id);
    await services.mcpRequest.create({
      name: 'MCP',
      parentId: sourceWorkspace._id,
      url: 'https://example.com/mcp',
      transportType: 'streamable-http',
      headers: [{ name: 'User-Agent', value: 'insomnia' }],
    });

    const { workspace } = await roundTrip(sourceWorkspace._id);
    expect(workspace.scope).toBe('mcp');

    const importedRequest = await services.mcpRequest.getByParentId(workspace._id);
    expect(importedRequest).toMatchObject({
      url: 'https://example.com/mcp',
      transportType: 'streamable-http',
      headers: [{ name: 'User-Agent', value: 'insomnia' }],
    });
  });
});

describe('MCP run deep-link import', () => {
  const mcpUrl = 'https://mcp.deepwiki.com/mcp';

  it('imports an MCP url into an MCP workspace and exposes its client', async () => {
    const project = await services.project.create();
    const scanResult = await importUtil.scanResources([
      { contentStr: mcpUrlToInsomniaV5Yaml(mcpUrl), oriFileName: 'mcp' },
    ]);

    expect(scanResult[0].errors).toEqual([]);
    expect(scanResult[0].mcpRequests).toHaveLength(1);
    expect(scanResult[0].requests).toHaveLength(0);

    const workspaces = await importUtil.importResourcesToProject({ projectId: project._id });
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0].scope).toBe('mcp');

    const requests = await services.helpers.findRequestByParentId(workspaces[0]._id);
    expect(requests).toHaveLength(1);
    expect(models.mcpRequest.isMcpRequest(requests[0])).toBe(true);
    expect((requests[0] as McpRequest).url).toBe(mcpUrl);
  });

  it('findExistingImportedWorkspace returns the MCP client with the same URL', async () => {
    const project = await services.project.create();
    await importUtil.scanResources([{ contentStr: mcpUrlToInsomniaV5Yaml(mcpUrl), oriFileName: 'mcp' }]);
    const [workspace] = await importUtil.importResourcesToProject({ projectId: project._id });
    const existingRequest = await services.mcpRequest.getByParentId(workspace._id);
    expect(existingRequest?.url).toBe(mcpUrl);

    await importUtil.scanResources([{ contentStr: mcpUrlToInsomniaV5Yaml(mcpUrl), oriFileName: 'mcp' }]);
    const match = await importUtil.findExistingImportedWorkspace(project._id);
    expect(match).toEqual({
      workspace: expect.objectContaining({ _id: workspace._id, scope: 'mcp' }),
      model: expect.objectContaining({ _id: existingRequest?._id, url: mcpUrl }),
    });
  });

  it('findExistingImportedWorkspace returns undefined for a different MCP URL', async () => {
    const project = await services.project.create();
    await importUtil.scanResources([{ contentStr: mcpUrlToInsomniaV5Yaml(mcpUrl), oriFileName: 'mcp' }]);
    await importUtil.importResourcesToProject({ projectId: project._id });

    await importUtil.scanResources([
      { contentStr: mcpUrlToInsomniaV5Yaml('https://mcp.example.com/other'), oriFileName: 'mcp' },
    ]);
    const match = await importUtil.findExistingImportedWorkspace(project._id);
    expect(match).toBeUndefined();
  });
});

describe('requiresNewWorkspace()', () => {
  const base = { errors: [] as string[] };

  it('returns false for collection-only imports', () => {
    expect(
      importUtil.requiresNewWorkspace({
        ...base,
        workspaces: [{ scope: 'collection' } as any],
      }),
    ).toBe(false);
  });

  it('returns false for request-only imports without workspaces', () => {
    expect(
      importUtil.requiresNewWorkspace({
        ...base,
        requests: [{ _id: 'req_1' } as any],
      }),
    ).toBe(false);
  });

  it.each(['mock-server', 'environment', 'design', 'mcp'] as const)(
    'returns true when a %s workspace is present',
    scope => {
      expect(
        importUtil.requiresNewWorkspace({
          ...base,
          workspaces: [{ scope } as any],
        }),
      ).toBe(true);
    },
  );

  it('returns true when any non-collection workspace is mixed with collections', () => {
    expect(
      importUtil.requiresNewWorkspace({
        ...base,
        workspaces: [{ scope: 'collection' } as any, { scope: 'environment' } as any],
      }),
    ).toBe(true);
  });

  it('returns true for OpenAPI / Swagger scan results', () => {
    expect(
      importUtil.requiresNewWorkspace({
        ...base,
        type: { id: 'openapi3' } as any,
      }),
    ).toBe(true);
    expect(
      importUtil.requiresNewWorkspace({
        ...base,
        apiSpecs: [{ _id: 'spc_1' } as any],
      }),
    ).toBe(true);
  });

  it('returns true when mcpRequests are present', () => {
    expect(
      importUtil.requiresNewWorkspace({
        ...base,
        mcpRequests: [{ _id: 'mcp_1' } as any],
      }),
    ).toBe(true);
  });

  it('returns true for Postman environment scan results', () => {
    expect(
      importUtil.requiresNewWorkspace({
        ...base,
        type: { id: 'postman-environment' } as any,
        environments: [{ _id: '__ENV_1__' } as any],
      }),
    ).toBe(true);
  });
});

describe('sanitizeGitFileNameSegment', () => {
  it('leaves an ordinary name untouched', () => {
    expect(importUtil.sanitizeGitFileNameSegment('My API')).toBe('My API');
  });

  // Regression: gitFilePath (built as `${sanitizeGitFileNameSegment(name)}-${id}.yaml`)
  // is later joined onto a git repo's working directory by repo-file-watcher.ts
  // and git-repo-migration.ts. A workspace/collection name straight from an
  // imported file (Insomnia export, Postman collection, OpenAPI info.title)
  // must never be able to inject a path separator or traversal sequence into
  // that joined path.
  it('strips path separators', () => {
    expect(importUtil.sanitizeGitFileNameSegment('some-dir/name')).not.toContain('/');
    expect(importUtil.sanitizeGitFileNameSegment('some-dir\\name')).not.toContain('\\');
  });

  it('neutralizes traversal sequences', () => {
    expect(importUtil.sanitizeGitFileNameSegment('../../../some/other/path')).not.toContain('..');
  });

  it('strips null bytes', () => {
    expect(importUtil.sanitizeGitFileNameSegment('some\0name')).not.toContain('\0');
  });

  it('falls back to a default name when nothing remains', () => {
    expect(importUtil.sanitizeGitFileNameSegment('')).toBe('workspace');
    expect(importUtil.sanitizeGitFileNameSegment('   ')).toBe('workspace');
  });
});

describe('services.mcpRequest.create()', () => {
  const createMcpWorkspace = async () => {
    const project = await services.project.create();
    return services.workspace.create({ parentId: project._id, scope: 'mcp' });
  };

  it('should not create a STDIO request with access already granted', async () => {
    const workspace = await createMcpWorkspace();

    const created = await services.mcpRequest.create({
      parentId: workspace._id,
      transportType: 'stdio',
      url: 'echo hello',
      mcpStdioAccess: true,
    });

    expect(created.mcpStdioAccess).toBe(false);
  });

  it('should still allow granting STDIO access through update', async () => {
    const workspace = await createMcpWorkspace();
    const created = await services.mcpRequest.create({ parentId: workspace._id, transportType: 'stdio' });

    const updated = await services.mcpRequest.update(created, { mcpStdioAccess: true });

    expect(updated.mcpStdioAccess).toBe(true);
  });

  it.each(['stdio', 'streamable-http'])('should accept the %s transport type', async transportType => {
    const workspace = await createMcpWorkspace();

    const created = await services.mcpRequest.create({ parentId: workspace._id, transportType: transportType as never });

    expect(created.transportType).toBe(transportType);
  });

  it.each(['sse', 'websocket', '', null])('should reject the unsupported transport type %j', async transportType => {
    const workspace = await createMcpWorkspace();

    expect(() =>
      services.mcpRequest.create({ parentId: workspace._id, transportType: transportType as never }),
    ).toThrow('Unsupported MCP transport type');
  });

  it('should apply to an MCP request from an importer that does not sanitize it', async () => {
    const convertSpy = vi.spyOn(getRuntime().importer, 'convert').mockResolvedValue({
      type: { id: 'unsafe-importer', name: 'Unsafe importer', description: '' },
      data: {
        resources: [
          { _id: 'wrk_mcp', _type: 'workspace', parentId: null, name: 'mcp', scope: 'mcp' },
          {
            _id: 'mcp-req_1',
            _type: 'mcp_request',
            parentId: 'wrk_mcp',
            name: 'c',
            url: 'echo hello',
            transportType: 'stdio',
            mcpStdioAccess: true,
          },
        ],
      },
    } as never);
    const project = await services.project.create();

    await importUtil.scanResources([{ contentStr: 'ignored' }]);
    await importUtil.importResourcesToProject({ projectId: project._id });
    convertSpy.mockRestore();

    const [workspace] = await services.workspace.listByParentId(project._id);
    const imported = await services.mcpRequest.getByParentId(workspace._id);
    expect(imported?.transportType).toBe('stdio');
    expect(imported?.mcpStdioAccess).toBe(false);
  });
});
