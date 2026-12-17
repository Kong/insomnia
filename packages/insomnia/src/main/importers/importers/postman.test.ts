import { describe, expect, it } from 'vitest';

import { ImportPostman, normaliseJsonPath, transformPostmanToNunjucksString } from './postman';
import type { HttpsSchemaGetpostmanComJsonCollectionV210, Request1 } from './postman-2.1.types';

describe('postman', () => {
  const postmanSchema = ({
    requests = [],
    version = 'v2.0.0',
    variables = {},
  }: {
    requests?: Request1[];
    version?: string;
    variables?: Record<string, any>;
  } = {}) =>
    structuredClone({
      info: {
        name: 'Postman Schema',
        schema: `https://schema.getpostman.com/json/collection/${version}/collection.json`,
      },
      item: [
        {
          request: {},
          name: 'Projects',
          item: [
            ...requests,
            {
              name: 'Request 1',
              request: {},
            },
          ],
        },
      ],
      variable: Object.entries(variables).map(([key, value]) => ({
        key,
        value,
      })),
    }) as HttpsSchemaGetpostmanComJsonCollectionV210;

  describe('transformPostmanToNunjucksString', () => {
    it('should transform to nunjucks syntax', () => {
      const input = '{{$guid}}abc{{$randomStreetAddress}}def{{$guid}}';
      const output = "{% faker 'guid' %}abc{% faker 'randomStreetAddress' %}def{% faker 'guid' %}";
      expect(transformPostmanToNunjucksString(input)).toEqual(output);
      expect(transformPostmanToNunjucksString()).toEqual('');
    });
    it('should transform hyphens to underscores', () => {
      const input = 'abc{{my-env-var}}def{{here-and-here}}ghi';
      const output = "abc{{_['my-env-var']}}def{{_['here-and-here']}}ghi";
      expect(transformPostmanToNunjucksString(input)).toEqual(output);
      expect(transformPostmanToNunjucksString()).toEqual('');
    });
  });

  describe('normaliseJsonPath', () => {
    it('keeps valid identifiers untouched', () => {
      expect(normaliseJsonPath('{{foo}} {{ _bar1 }} {{$randomInt}} {{中文字符}}')).toBe(
        '{{foo}} {{ _bar1 }} {{$randomInt}} {{中文字符}}',
      );
    });

    it('uses bracket notation for names that are not valid identifiers', () => {
      expect(normaliseJsonPath('{{ arr-name }}')).toBe("{{_['arr-name']}}");
      expect(normaliseJsonPath('{{my var}}')).toBe("{{_['my var']}}");
      expect(normaliseJsonPath('{{ 1st }}')).toBe("{{_['1st']}}");
      expect(normaliseJsonPath('{{user.name}}')).toBe("{{_['user.name']}}");
      expect(normaliseJsonPath("{{it's}}")).toBe("{{_['it\\'s']}}");
    });

    it('only rewrites the invalid references in a string', () => {
      expect(normaliseJsonPath('{{host}}/{{api version}}/{{id}}')).toBe("{{host}}/{{_['api version']}}/{{id}}");
    });

    it('leaves text without references alone', () => {
      expect(normaliseJsonPath('no refs - here')).toBe('no refs - here');
      expect(normaliseJsonPath('{{}}')).toBe('{{}}');
    });
  });

  describe('headers', () => {
    describe('properties', () => {
      it('should import headers with all properties', () => {
        const request: Request1 = {
          header: [
            {
              key: 'X-Header1',
              value: 'value1',
              description: 'description1',
            },
            {
              key: 'X-Header2',
              value: 'value2',
              disabled: true,
            },
          ],
        };
        const schema = postmanSchema({ requests: [request] });
        const postman = new ImportPostman(schema);
        const { headers } = postman.importRequestItem({ request }, 'n/a');

        expect(headers).toEqual([
          {
            name: 'X-Header1',
            value: 'value1',
            description: 'description1',
          },
          {
            name: 'X-Header2',
            value: 'value2',
            disabled: true,
          },
        ]);
      });
    });

    describe('awsv4', () => {
      it('get auth info from header', () => {
        const request: Request1 = {
          header: [
            {
              key: 'Authorization',
              value:
                'AWS4-HMAC-SHA256 Credential=<accessKeyId>/20220110/<region>/<service>/aws4_request, SignedHeaders=accept;content-type;host;x-amz-date;x-amz-security-token, Signature=ed270ed6ad1cad3513f6edad9692e4496e321e44954c70a86504eea5e0ef1ff5',
            },
            {
              key: 'X-Amz-Security-Token',
              value: 'someTokenSomethingSomething',
            },
          ],
        };
        const schema = postmanSchema({ requests: [request] });
        const postman = new ImportPostman(schema);
        const { authentication } = postman.importRequestItem({ request }, 'n/a');

        expect(authentication).toEqual({
          accessKeyId: '<accessKeyId>',
          disabled: false,
          region: '<region>',
          secretAccessKey: '',
          service: '<service>',
          sessionToken: 'someTokenSomethingSomething',
          type: 'iam',
        });
      });
    });

    describe('basic', () => {
      it('returns a simple basic auth', () => {
        const username = 'ziltoid';
        const password = 'theOmniscient';
        const token = Buffer.from(`${username}:${password}`).toString('base64');
        const nonAuthHeader = {
          key: 'Another-key',
          value: 'Another-value',
        };
        const request: Request1 = {
          header: [
            {
              key: 'Authorization',
              value: `Basic ${token}`,
            },
            nonAuthHeader,
          ],
        };
        const schema = postmanSchema({ requests: [request] });
        const postman = new ImportPostman(schema);
        const { authentication } = postman.importRequestItem({ request }, 'n/a');

        expect(authentication).toEqual({
          type: 'basic',
          disabled: false,
          username: 'ziltoid',
          password: 'theOmniscient',
        });
      });
    });

    describe('bearer', () => {
      it('returns simple token', () => {
        const nonAuthHeader = {
          key: 'Another-key',
          value: 'Another-value',
        };
        const request: Request1 = {
          header: [
            {
              key: 'Authorization',
              value: 'Bearer {{token}}',
            },
            nonAuthHeader,
          ],
        };
        const schema = postmanSchema({ requests: [request] });
        const postman = new ImportPostman(schema);
        const { authentication } = postman.importRequestItem({ request }, 'n/a');

        expect(authentication).toEqual({
          type: 'bearer',
          disabled: false,
          token: '{{token}}',
          prefix: '',
        });
      });

      it('handles multiple spaces', () => {
        const request: Request1 = {
          header: [
            {
              key: 'Authorization',
              value: 'Bearer        {{token}}',
            },
          ],
        };
        const schema = postmanSchema({ requests: [request] });
        const postman = new ImportPostman(schema);
        const { authentication } = postman.importRequestItem({ request }, 'n/a');

        expect(authentication).toEqual({
          type: 'bearer',
          disabled: false,
          token: '{{token}}',
          prefix: '',
        });
      });

      it('handles no token', () => {
        const request: Request1 = {
          header: [
            {
              key: 'Authorization',
              value: 'Bearer ',
            },
          ],
        };
        const schema = postmanSchema({ requests: [request] });
        const postman = new ImportPostman(schema);
        const { authentication } = postman.importRequestItem({ request }, 'n/a');

        expect(authentication).toEqual({
          type: 'bearer',
          disabled: false,
          token: '',
          prefix: '',
        });
      });
    });

    describe('digest', () => {
      it('returns simple digest authentication', () => {
        const username = 'Gandalf';
        const digest = `Digest username="${username}", realm="Realm", nonce="Nonce", uri="//api/v1/report?start_date_min=2019-01-01T00%3A00%3A00%2B00%3A00&start_date_max=2019-01-01T23%3A59%3A59%2B00%3A00&projects[]=%2Fprojects%2F1&include_child_projects=1&search_query=meeting&columns[]=project&include_project_data=1&sort[]=-duration", algorithm="MD5", response="f3f762321e158aefe103529eda4ddb7c", opaque="Opaque"`;
        const request: Request1 = {
          header: [
            {
              key: 'Authorization',
              value: digest,
            },
          ],
        };
        const schema = postmanSchema({ requests: [request] });
        const postman = new ImportPostman(schema);
        const { authentication } = postman.importRequestItem({ request }, 'n/a');

        expect(authentication).toEqual({
          type: 'digest',
          disabled: false,
          username: username,
          password: '',
        });
      });
    });

    describe('oauth1', () => {
      it('returns simple oauth1 authentication', () => {
        const oauth1 =
          'OAuth realm="Realm",oauth_consumer_key="Consumer%20Key",oauth_token="Access%20Token",oauth_signature_method="HMAC-SHA1",oauth_timestamp="Timestamp",oauth_nonce="Nonce",oauth_version="Version",oauth_callback="Callback%20URL",oauth_verifier="Verifier",oauth_signature="TwJvZVasVWTL6X%2Bz3lmuiyvaX2Q%3D"';
        const request: Request1 = {
          header: [
            {
              key: 'Authorization',
              value: oauth1,
            },
          ],
        };
        const schema = postmanSchema({ requests: [request] });
        const postman = new ImportPostman(schema);
        const { authentication } = postman.importRequestItem({ request }, 'n/a');

        expect(authentication).toEqual({
          callback: 'Callback%20URL',
          consumerKey: 'Consumer%20Key',
          consumerSecret: '',
          disabled: false,
          nonce: 'Nonce',
          privateKey: '',
          realm: 'Realm',
          signatureMethod: 'HMAC-SHA1',
          timestamp: 'Timestamp',
          tokenKey: 'Access%20Token',
          tokenSecret: '',
          type: 'oauth1',
          verifier: 'Verifier',
          version: 'Version',
        });
      });
    });
  });

  describe('noauth', () => {
    it('returns none so the request does not inherit the parent auth', () => {
      const request: Request1 = {
        method: 'POST',
        url: 'https://example.com/login',
        auth: { type: 'noauth' },
      };
      const schema = postmanSchema({ requests: [request], version: 'v2.1.0' });
      const postman = new ImportPostman(schema);
      const { authentication } = postman.importRequestItem({ request }, 'n/a');

      expect(authentication).toEqual({ type: 'none' });
    });
  });

  describe('oauth2', () => {
    const request: Request1 = {
      auth: {
        type: 'oauth2',
        oauth2: [
          {
            key: 'clientSecret',
            value: 'exampleClientSecret',
            type: 'string',
          },
          {
            key: 'clientId',
            value: 'exampleClientId',
            type: 'string',
          },
          {
            key: 'accessTokenUrl',
            value: 'exampleAccessTokenUrl',
            type: 'string',
          },
          {
            key: 'authUrl',
            value: 'exampleAuthorizeUrl',
            type: 'string',
          },
          {
            key: 'redirect_uri',
            value: 'exampleCallbackUrl',
            type: 'string',
          },
          {
            key: 'grant_type',
            value: 'authorization_code',
            type: 'string',
          },
          {
            key: 'tokenName',
            value: 'Access token',
            type: 'string',
          },
          {
            key: 'challengeAlgorithm',
            value: 'S256',
            type: 'string',
          },
          {
            key: 'addTokenTo',
            value: 'header',
            type: 'string',
          },
          {
            key: 'client_authentication',
            value: 'header',
            type: 'string',
          },
        ],
      },
    };

    it('returns empty oauth2 if Postman v2.0.0', () => {
      const schema = postmanSchema({ requests: [request], version: 'v2.0.0' });
      const postman = new ImportPostman(schema);
      const { authentication } = postman.importRequestItem({ request }, 'n/a');

      expect(authentication).toEqual({
        accessTokenUrl: '',
        authorizationUrl: '',
        disabled: true,
        grantType: 'authorization_code',
        password: '',
        type: 'oauth2',
        username: '',
      });
    });

    it('returns oauth2 if Postman v2.1.0', () => {
      const schema = postmanSchema({ requests: [request], version: 'v2.1.0' });
      const postman = new ImportPostman(schema);
      const { authentication } = postman.importRequestItem({ request }, 'n/a');

      expect(authentication).toEqual({
        accessTokenUrl: 'exampleAccessTokenUrl',
        authorizationUrl: 'exampleAuthorizeUrl',
        clientId: 'exampleClientId',
        clientSecret: 'exampleClientSecret',
        credentialsInBody: false,
        disabled: false,
        grantType: 'authorization_code',
        password: '',
        pkceMethod: 'S256',
        redirectUrl: 'exampleCallbackUrl',
        scope: '',
        state: '',
        tokenPrefix: '',
        type: 'oauth2',
        usePkce: undefined,
        username: '',
      });
    });

    it('returns oauth2 for Postman v2.1.0 with PKCE', () => {
      const requestWithPCKE: Request1 = {
        auth: {
          type: 'oauth2',
          oauth2: [
            {
              key: 'state',
              value: '1234567890',
              type: 'string',
            },
            {
              key: 'scope',
              value: 'read:org',
              type: 'string',
            },
            {
              key: 'clientSecret',
              value: '1234567890',
              type: 'string',
            },
            {
              key: 'clientId',
              value: '1234567890',
              type: 'string',
            },
            {
              key: 'accessTokenUrl',
              value: 'https://accounts.google.com/o/oauth2/token',
              type: 'string',
            },
            {
              key: 'authUrl',
              value: 'https://accounts.google.com/o/oauth2/auth',
              type: 'string',
            },
            {
              key: 'grant_type',
              value: 'authorization_code_with_pkce',
              type: 'string',
            },
            {
              key: 'tokenName',
              value: 'Test',
              type: 'string',
            },
            {
              key: 'challengeAlgorithm',
              value: 'S256',
              type: 'string',
            },
            {
              key: 'addTokenTo',
              value: 'queryParams',
              type: 'string',
            },
            {
              key: 'client_authentication',
              value: 'header',
              type: 'string',
            },
            {
              key: 'redirect_uri',
              value: 'exampleCallbackUrl',
              type: 'string',
            },
          ],
        },
        method: 'GET',
        header: [],
        url: {
          raw: 'https://mockbin.org/echo',
          protocol: 'https',
          host: ['mockbin', 'org'],
          path: ['echo'],
        },
      };
      const schema = postmanSchema({ requests: [requestWithPCKE], version: 'v2.1.0' });
      const postman = new ImportPostman(schema);
      const { authentication } = postman.importRequestItem({ request: requestWithPCKE }, 'n/a');

      expect(authentication).toEqual({
        accessTokenUrl: 'https://accounts.google.com/o/oauth2/token',
        authorizationUrl: 'https://accounts.google.com/o/oauth2/auth',
        clientId: '1234567890',
        clientSecret: '1234567890',
        credentialsInBody: false,
        disabled: false,
        grantType: 'authorization_code',
        password: '',
        pkceMethod: 'S256',
        redirectUrl: 'exampleCallbackUrl',
        scope: 'read:org',
        state: '1234567890',
        tokenPrefix: '',
        type: 'oauth2',
        usePkce: true,
        username: '',
      });
    });

    it.each([
      { clientAuthentication: 'body', addTokenTo: 'header', credentialsInBody: true },
      { clientAuthentication: 'header', addTokenTo: 'queryParams', credentialsInBody: false },
      { clientAuthentication: undefined, addTokenTo: undefined, credentialsInBody: false },
    ])(
      'maps Postman client_authentication $clientAuthentication to credentialsInBody $credentialsInBody',
      ({ clientAuthentication, addTokenTo, credentialsInBody }) => {
        const oauth2Request: Request1 = {
          method: 'POST',
          url: 'https://example.com/token',
          auth: {
            type: 'oauth2',
            oauth2: [
              { key: 'grant_type', value: 'client_credentials', type: 'string' },
              ...(addTokenTo ? [{ key: 'addTokenTo', value: addTokenTo, type: 'string' }] : []),
              ...(clientAuthentication
                ? [{ key: 'client_authentication', value: clientAuthentication, type: 'string' }]
                : []),
            ],
          },
        };
        const schema = postmanSchema({ requests: [oauth2Request], version: 'v2.1.0' });
        const postman = new ImportPostman(schema);
        const { authentication } = postman.importRequestItem({ request: oauth2Request }, 'n/a');

        expect(authentication).toMatchObject({ type: 'oauth2', credentialsInBody });
      },
    );
  });

  describe('url', () => {
    it('should return path parameters from request URL', () => {
      const request: Request1 = {
        method: 'GET',
        header: [],
        url: {
          raw: 'https://httpbin.org/anything/:path',
          protocol: 'https',
          host: ['httpbin', 'org'],
          path: ['anything', ':path'],
          variable: [
            {
              key: 'path',
              value: 'value',
            },
          ],
        },
      };
      const schema = postmanSchema({ requests: [request], version: 'v2.1.0' });
      const postman = new ImportPostman(schema);
      const { pathParameters } = postman.importRequestItem({ request: request }, 'n/a');

      expect(pathParameters).toEqual([
        {
          name: 'path',
          value: 'value',
        },
      ]);
    });

    it('should return path parameters with nunjucks from request URL', () => {
      const request: Request1 = {
        method: 'GET',
        header: [],
        url: {
          raw: 'https://httpbin.org/anything/:path',
          protocol: 'https',
          host: ['httpbin', 'org'],
          path: ['anything', ':path'],
          variable: [
            {
              key: 'path',
              value: '{{$guid}}',
            },
          ],
        },
      };
      const schema = postmanSchema({ requests: [request], version: 'v2.1.0' });
      const postman = new ImportPostman(schema);
      const { pathParameters } = postman.importRequestItem({ request: request }, 'n/a');

      expect(pathParameters).toEqual([
        {
          name: 'path',
          value: "{% faker 'guid' %}",
        },
      ]);
    });

    it('should import collection variable as Insomnia base environment', () => {
      const request: Request1 = {
        method: 'GET',
        header: [],
        url: {
          raw: 'https://httpbin.org/anything/:path',
          protocol: 'https',
          host: ['httpbin', 'org'],
          path: ['anything', ':path'],
        },
      };
      const variables = {
        key: 'path',
        foo: 'bar',
      };
      const schema = postmanSchema({ requests: [request], version: 'v2.1.0', variables });
      const postman = new ImportPostman(schema);
      const result = postman.importCollection();

      const baseEnvironment = result.find(i => i._type === 'environment' && i.parentId !== null);
      expect(baseEnvironment).toBeDefined();
      expect(baseEnvironment?.data).toEqual(variables);
    });
  });

  describe('collection', () => {
    it('maps the collection to a workspace carrying its auth and scripts', () => {
      const schema = {
        ...postmanSchema({ version: 'v2.1.0' }),
        auth: { type: 'bearer', bearer: [{ key: 'token', value: 'abc', type: 'string' }] },
        event: [
          { listen: 'prerequest', script: { exec: ['console.log("pre");'] } },
          { listen: 'test', script: { exec: ['console.log("post");'] } },
        ],
      } as HttpsSchemaGetpostmanComJsonCollectionV210;
      schema.info.description = 'Collection docs';

      const result = new ImportPostman(schema).importCollection();
      const workspaces = result.filter(i => i._type === 'workspace');

      expect(workspaces).toHaveLength(1);
      expect(workspaces[0]).toMatchObject({
        _id: '__WORKSPACE_ID__',
        parentId: null,
        name: 'Postman Schema',
        description: 'Collection docs',
        scope: 'collection',
        authentication: { type: 'bearer', token: 'abc' },
      });
      expect(workspaces[0].preRequestScript).toContain('console.log("pre");');
      expect(workspaces[0].afterResponseScript).toContain('console.log("post");');
    });

    it('does not wrap the items in a folder named after the collection', () => {
      const schema = {
        ...postmanSchema(),
        item: [{ name: 'Projects', item: [{ name: 'Request 1', request: {} }] }],
      } as HttpsSchemaGetpostmanComJsonCollectionV210;

      const result = new ImportPostman(schema).importCollection();

      const topLevel = result.filter(i => i.parentId === '__WORKSPACE_ID__');
      expect(topLevel.map(i => [i._type, i.name])).toEqual([['request_group', 'Projects']]);
      expect(topLevel[0]._id).toBe('__GRP_1__');
    });
  });

  describe('descriptions', () => {
    it('unwraps the object form and keeps raw text as-is', () => {
      const schema = postmanSchema();
      schema.info.description = { content: 'Collection docs', type: 'text/markdown' };
      const postman = new ImportPostman(schema);

      const folder = { name: 'Users', description: { content: 'Folder docs', type: 'text/markdown' }, item: [] };

      const workspace = postman.importCollection().find(i => i._type === 'workspace');
      expect(workspace?.description).toBe('Collection docs');
      expect(postman.importFolderItem(folder, 'n/a').description).toBe('Folder docs');
      expect(postman.importRequestItem({ request: { description: folder.description } }, 'n/a').description).toBe(
        'Folder docs',
      );

      expect(postman.importFolderItem({ ...folder, description: 'User folder' }, 'n/a').description).toBe(
        'User folder',
      );
      expect(postman.importRequestItem({ request: { description: 'Lists users' } }, 'n/a').description).toBe(
        'Lists users',
      );
    });

    it('unwraps the object form for header descriptions', () => {
      const postman = new ImportPostman(postmanSchema());
      const header = {
        key: 'Accept',
        value: 'application/json',
        description: { content: 'Accept docs', type: 'text/markdown' },
      };

      expect(postman.importRequestItem({ request: { header: [header] } }, 'n/a').headers).toEqual([
        { name: 'Accept', value: 'application/json', description: 'Accept docs' },
      ]);
    });

    it('falls back to empty text for a description without text', () => {
      const postman = new ImportPostman(postmanSchema());
      const folder = { name: 'Users', description: { type: 'text/markdown' }, item: [] };

      expect(postman.importFolderItem(folder, 'n/a').description).toBe('');
      expect(postman.importRequestItem({ request: { description: null } }, 'n/a').description).toBe('');
    });
  });

  describe('examples', () => {
    const collectionWithExamples = (responses: unknown[], version = 'v2.1.0') =>
      ({
        info: {
          name: 'Postman Schema',
          schema: `https://schema.getpostman.com/json/collection/${version}/collection.json`,
        },
        item: [
          {
            name: 'Request 1',
            request: { method: 'POST', url: 'https://example.com/api' },
            response: responses,
          },
        ],
      }) as unknown as HttpsSchemaGetpostmanComJsonCollectionV210;

    it('converts saved responses with originalRequest into example resources', () => {
      const schema = collectionWithExamples([
        {
          name: 'Sample response',
          code: 200,
          status: 'OK',
          header: [
            { key: 'Content-Type', value: 'application/json' },
            { key: 'X-Rate-Limit', value: '10' },
          ],
          body: '{"ok":true}',
          originalRequest: {
            method: 'POST',
            url: {
              raw: 'https://example.com/api?x=1',
              query: [{ key: 'x', value: '1' }],
            },
            header: [{ key: 'Accept', value: 'application/json' }],
            body: { mode: 'raw', raw: '{"a":1}', options: { raw: { language: 'json' } } },
          },
        },
      ]);
      const result = new ImportPostman(schema).importCollection();

      const request = result.find(item => item._type === 'request');
      const example = result.find(item => item._type === 'example');

      expect(request).toBeDefined();
      expect(example).toMatchObject({
        parentId: request?._id,
        _type: 'example',
        name: 'Sample response',
        request: {
          method: 'POST',
          url: 'https://example.com/api',
          parameters: [{ name: 'x', value: '1', disabled: false }],
          headers: [
            { name: 'Accept', value: 'application/json' },
            // Content-Type is added for raw bodies, same as for imported requests
            { name: 'Content-Type', value: 'application/json' },
          ],
          body: { mimeType: 'application/json', text: '{"a":1}' },
        },
        response: {
          statusCode: 200,
          statusMessage: 'OK',
          headers: [
            { name: 'Content-Type', value: 'application/json' },
            { name: 'X-Rate-Limit', value: '10' },
          ],
          body: '{"ok":true}',
        },
      });
      expect(typeof example?.metaSortKey).toBe('number');
    });

    it('does not record authentication on imported examples', () => {
      const schema = {
        info: {
          name: 'Postman Schema',
          schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
        },
        item: [
          {
            name: 'Request with auth',
            request: {
              method: 'GET',
              url: 'https://example.com/api',
              auth: { type: 'bearer', bearer: [{ key: 'token', value: 'parent-token', type: 'string' }] },
            },
            response: [
              {
                name: 'Inherits auth',
                code: 200,
                status: 'OK',
                originalRequest: { method: 'GET', url: 'https://example.com/api' },
              },
              {
                name: 'Own auth',
                code: 401,
                status: 'Unauthorized',
                originalRequest: {
                  method: 'GET',
                  url: 'https://example.com/api',
                  auth: { type: 'bearer', bearer: [{ key: 'token', value: 'own-token', type: 'string' }] },
                },
              },
            ],
          },
        ],
      } as unknown as HttpsSchemaGetpostmanComJsonCollectionV210;

      const result = new ImportPostman(schema).importCollection();
      const examples = result.filter(item => item._type === 'example');

      expect(examples).toHaveLength(2);
      // Examples record the request/response pair, not authentication.
      expect(examples[0].request).not.toHaveProperty('authentication');
      expect(examples[1].request).not.toHaveProperty('authentication');
    });

    it('skips responses without originalRequest', () => {
      const schema = collectionWithExamples([
        { name: 'Saved without original request', code: 200, status: 'OK', body: 'ok' },
      ]);
      const result = new ImportPostman(schema).importCollection();

      expect(result.find(item => item._type === 'example')).toBeUndefined();
      expect(result.filter(item => item._type === 'request')).toHaveLength(1);
    });

    it('falls back to "<code> <status>" and "Example" for missing response names', () => {
      const schema = collectionWithExamples([
        { code: 404, status: 'Not Found', originalRequest: { method: 'GET', url: 'https://example.com' } },
        { originalRequest: { method: 'GET', url: 'https://example.com' } },
      ]);
      const examples = new ImportPostman(schema).importCollection().filter(item => item._type === 'example');

      expect(examples.map(({ name }) => name)).toEqual(['404 Not Found', 'Example']);
    });

    it('defaults a null body to an empty string and defends against malformed headers', () => {
      const schema = collectionWithExamples([
        {
          code: 200,
          status: 'OK',
          header: 'unexpected-string',
          body: null,
          originalRequest: { method: 'GET', url: 'https://example.com', header: 'unexpected-string' },
        },
        {
          originalRequest: { method: 'GET', url: 'https://example.com' },
          header: [null, 'plain-string-header', { key: 'Content-Type', value: 'text/html' }],
        },
      ]);
      const examples = new ImportPostman(schema).importCollection().filter(item => item._type === 'example');

      expect(examples).toHaveLength(2);
      expect(examples[0].response).toEqual({
        statusCode: 200,
        statusMessage: 'OK',
        headers: [],
        body: '',
      });
      expect(examples[0].metaSortKey).not.toEqual(examples[1].metaSortKey);
      expect(examples[1].response).toMatchObject({
        statusCode: 200,
        headers: [{ name: 'Content-Type', value: 'text/html' }],
        body: '',
      });
    });

    it('defaults the status code to 200 when the response has no code', () => {
      const schema = collectionWithExamples([
        { status: 'OK', originalRequest: { method: 'GET', url: 'https://example.com' } },
      ]);
      const example = new ImportPostman(schema).importCollection().find(item => item._type === 'example');

      expect(example?.response).toMatchObject({ statusCode: 200, statusMessage: 'OK' });
    });
  });
});
