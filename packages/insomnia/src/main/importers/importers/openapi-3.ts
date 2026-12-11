import crypto from 'node:crypto';
import { parse as urlParse } from 'node:url';

import type { OpenAPIV2, OpenAPIV3 } from 'openapi-types';
import YAML from 'yaml';

import { pathWithParamsAsPathParameters, REQUEST_BASE_URL } from '../../../common/path-with-params';
import type { Converter, ImportRequest, Parameter } from '../entities';
import { resolveOpenApiDocument } from '../resolve-openapi-document';
import { unthrowableParseJson } from '../utils';

export const id = 'openapi3';
export const name = 'OpenAPI 3.x';
export const description = 'Importer for OpenAPI 3.x specification (json/yaml)';
const toCamelCase = (a: string) =>
  a
    .replace(/`|'/g, '')
    .replace(/[a-z](?=[A-Z][a-z])/g, '$& ')
    .replace(/[\W_]*([a-z0-9]+)[\W_]*/gi, (_, b, i) => (i ? b[0].toUpperCase() : '') + b.slice(i > 0).toLowerCase());
function isPlainObject(value: any) {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === null || prototype === Object.prototype || Object.getPrototypeOf(prototype) === null) &&
    !(Symbol.toStringTag in value) &&
    !(Symbol.iterator in value)
  );
}

const SUPPORTED_OPENAPI_VERSION = /^3\.\d+\.\d+$/;

// Minimal additions for OpenAPI 3.2, which `openapi-types` does not cover yet
// `query` is handled like any other method key; `additionalOperations` maps custom HTTP methods to operations
type PathItemObjectV3_2 = OpenAPIV3.PathItemObject & {
  query?: OpenAPIV3.OperationObject;
  additionalOperations?: Record<string, OpenAPIV3.OperationObject>;
};

// `in: querystring` parameter: has `content` instead of `schema`
interface QueryStringParameterObject {
  name: string;
  in: 'querystring';
  required?: boolean;
  content?: Record<string, OpenAPIV3.MediaTypeObject>;
}

const getWebhooks = (document: OpenAPIV3.Document) => {
  const { webhooks } = document as OpenAPIV3.Document & { webhooks?: Record<string, PathItemObjectV3_2> };
  return isPlainObject(webhooks)
    ? Object.fromEntries(Object.entries(webhooks!).filter(([, item]) => isPlainObject(item)))
    : {};
};

const WEBHOOKS_FOLDER_NAME = 'Webhooks';
const WEBHOOKS_FOLDER_ID = 'fld___WORKSPACE_ID__webhooks';
const WEBHOOK_URL = '{{ _.webhook_url }}';

// 3.x.x
const MIMETYPE_JSON = 'application/json';
const MIMETYPE_LITERALLY_ANYTHING = '*/*';
const SUPPORTED_MIME_TYPES = [MIMETYPE_JSON, MIMETYPE_LITERALLY_ANYTHING];
const MIMETYPE_URLENCODED = 'application/x-www-form-urlencoded';
const MIMETYPE_MULTIPART = 'multipart/form-data';
const WORKSPACE_ID = '__WORKSPACE_ID__';
const SECURITY_TYPE = {
  HTTP: 'http',
  API_KEY: 'apiKey',
  OAUTH: 'oauth2',
  OPEN_ID: 'openIdConnect',
};
const HTTP_AUTH_SCHEME = {
  BASIC: 'basic',
  BEARER: 'bearer',
};
const OAUTH_FLOWS = {
  AUTHORIZATION_CODE: 'authorizationCode',
  CLIENT_CREDENTIALS: 'clientCredentials',
  IMPLICIT: 'implicit',
  PASSWORD: 'password',
} as const;
const SUPPORTED_SECURITY_TYPES = [SECURITY_TYPE.HTTP, SECURITY_TYPE.API_KEY, SECURITY_TYPE.OAUTH];
const SUPPORTED_HTTP_AUTH_SCHEMES = [HTTP_AUTH_SCHEME.BASIC, HTTP_AUTH_SCHEME.BEARER];
const VARIABLE_SEARCH_VALUE = /{([^}]+)}/g;
let requestCounts: Record<string, number> = {};

/**
 * Gets a server to use as the default
 * Either the first server defined in the specification, or an example if none are specified
 *
 * @returns the resolved server URL
 */
const getServerUrl = (server: OpenAPIV3.ServerObject) => {
  const exampleServer = 'http://example.com/';

  if (!(server && server.url)) {
    return urlParse(exampleServer);
  }

  const url = resolveVariables(server);
  return urlParse(url);
};

/**
 * Resolve default variables for a server url
 *
 * @returns the resolved url
 */
const resolveVariables = (server: OpenAPIV3.ServerObject) => {
  let resolvedUrl = server.url;
  const variables = server.variables || {};
  let shouldContinue = true;

  do {
    // Regexp contain the global flag (g), meaning we must execute our regex on the original string.
    // https://stackoverflow.com/a/27753327
    const [replace, name] = VARIABLE_SEARCH_VALUE.exec(server.url) || [];
    const variable = variables && variables[name];
    const value = variable && variable.default;

    if (name && !value) {
      // We found a variable in the url (name) but we have no default to replace it with (value)
      throw new Error(`Server variable "${name}" missing default value`);
    }

    shouldContinue = !!name;
    resolvedUrl = replace ? resolvedUrl.replace(replace, value) : resolvedUrl;
  } while (shouldContinue);

  return resolvedUrl;
};

/**
 * Parse string data into openapi 3 object (https://github.com/OAI/OpenAPI-Specification/blob/master/versions/3.0.0.md#oasObject)
 */
const parseDocument = (rawData: string): OpenAPIV3.Document | null => {
  try {
    return (unthrowableParseJson(rawData) || YAML.parse(rawData)) as OpenAPIV3.Document;
  } catch {
    return null;
  }
};

export type SpecExtension = `x-${string}`;
/**
 * Checks if the given property name is an open-api extension
 * @param property The property name
 */
const isSpecExtension = (property: string): property is SpecExtension => {
  return property.indexOf('x-') === 0;
};

/**
 * Create env definitions based on openapi document.
 */
const parseEnvs = (baseEnv: ImportRequest, document?: OpenAPIV3.Document | null) => {
  if (!document) {
    return [];
  }

  const servers = !document.servers ? [{ url: 'http://example.com/' }] : document.servers;

  const securityVariables = getSecurityEnvVariables(
    document.components?.securitySchemes as unknown as OpenAPIV3.SecuritySchemeObject,
  );

  return (
    servers.map(server => {
      const currentServerUrl = getServerUrl(server);
      const protocol = currentServerUrl.protocol || '';

      // Base path is pulled out of the URL, and the trailing slash is removed
      const basePath = (currentServerUrl.pathname || '').replace(/\/$/, '');

      const hash = crypto.createHash('sha1').update(server.url).digest('hex').slice(0, 8);
      const openapiEnv: ImportRequest = {
        _type: 'environment',
        _id: `env___BASE_ENVIRONMENT_ID___sub__${hash}`,
        parentId: baseEnv._id,
        name: `OpenAPI env ${currentServerUrl.host}`,
        data: {
          // note: `URL.protocol` returns with trailing `:` (i.e. "https:")
          scheme: protocol.replace(/:$/, '') || ['http'],
          base_path: basePath,
          host: currentServerUrl.host || '',
          ...securityVariables,
        },
      };

      return openapiEnv;
    }) || []
  );
};

// Header names are case-insensitive, so `X-Trace` and `x-trace` identify the same header parameter
const getParameterKey = (parameter: { in?: unknown; name?: unknown } | undefined) => {
  const name =
    parameter?.in === 'header' && typeof parameter.name === 'string' ? parameter.name.toLowerCase() : parameter?.name;
  return `${parameter?.in}:${name}`;
};

/**
 * Merge Path Item level parameters into an operation. Operation level parameters override path level ones with the same `name` + `in`.
 */
const mergeParameters = (pathParameters: unknown, operationParameters: unknown) => {
  if (!Array.isArray(pathParameters) || pathParameters.length === 0) {
    return operationParameters;
  }
  const operationList = Array.isArray(operationParameters) ? operationParameters : [];
  const overridden = new Set(operationList.map(getParameterKey));
  return [...pathParameters.filter(p => !overridden.has(getParameterKey(p))), ...operationList];
};

/**
 * Return `[method, operation]` pairs of a Path Item, including OpenAPI 3.2 `additionalOperations` (custom HTTP methods such as PURGE).
 * Path Item level `parameters` are merged into each operation.
 */
const getPathItemOperations = (pathItem: PathItemObjectV3_2): [string, OpenAPIV3.SchemaObject][] => {
  const { additionalOperations, ...standardOperations } = pathItem;

  const methods = Object.entries(standardOperations)
    // Only keep entries that are plain objects and not spec extensions
    .filter(([key, value]) => isPlainObject(value) && !isSpecExtension(key));

  const customMethods =
    additionalOperations && isPlainObject(additionalOperations)
      ? Object.entries(additionalOperations).filter(([, value]) => isPlainObject(value))
      : [];

  return [...methods, ...customMethods].map(([method, operation]) => {
    const parameters = mergeParameters(pathItem.parameters, (operation as OpenAPIV3.OperationObject).parameters);
    return [method, { ...(operation as OpenAPIV3.SchemaObject), ...(parameters ? { parameters } : {}) }];
  });
};

/**
 * Create request definitions based on openapi document.
 */
const parseEndpoints = (document?: OpenAPIV3.Document | null) => {
  if (!document) {
    return [];
  }

  const rootSecurity = document.security;
  const securitySchemes = document.components?.securitySchemes as OpenAPIV3.SecuritySchemeObject | undefined;
  const defaultParent = WORKSPACE_ID;
  // `paths` is optional since OpenAPI 3.1, e.g. in a webhooks-only document
  const paths = document.paths || {};

  const endpointsSchemas: ({
    path: string;
    method: string;
    tags?: string[];
  } & OpenAPIV3.SchemaObject)[] = Object.keys(paths).flatMap(path => {
    const schemasPerMethod = paths[path];

    if (!schemasPerMethod) {
      return [];
    }

    return getPathItemOperations(schemasPerMethod as PathItemObjectV3_2).map(([method, operation]) => ({
      ...operation,
      path,
      method,
    }));
  });

  const folders = document.tags?.map(importFolderItem(defaultParent)) || [];
  const folderLookup = folders.reduce(
    (accumulator, folder) => ({
      ...accumulator,
      ...(folder.name ? { [folder.name]: folder._id } : {}),
    }),
    {} as Record<OpenAPIV3.TagObject['name'], string | undefined>,
  );

  const requests: ImportRequest[] = [];
  endpointsSchemas.forEach(endpointSchema => {
    let { tags } = endpointSchema;

    if (!tags || tags.length === 0) {
      tags = [''];
    }

    tags.forEach(tag => {
      const parentId = folderLookup[tag] || defaultParent;
      const resolvedSecurity = (endpointSchema as unknown as OpenAPIV3.Document).security || rootSecurity;
      requests.push(importRequest(endpointSchema, parentId, resolvedSecurity, securitySchemes));
    });
  });

  // `webhooks` (3.1+): imported into a dedicated folder, the receiver URL is left to the user via `webhook_url`
  const webhookRequests: ImportRequest[] = [];
  Object.entries(getWebhooks(document)).forEach(([webhookName, webhookItem]) => {
    getPathItemOperations(webhookItem).forEach(([method, operation]) => {
      // Root `security` describes how clients call the API; webhooks are sent by the API provider, so only the
      // operation's own `security` applies
      const { security } = operation as unknown as OpenAPIV3.OperationObject;
      webhookRequests.push(
        importRequest(
          { ...operation, path: webhookName, method },
          WEBHOOKS_FOLDER_ID,
          security,
          securitySchemes,
          WEBHOOK_URL,
        ),
      );
    });
  });
  const webhookFolders = webhookRequests.length
    ? [
        {
          ...importFolderItem(defaultParent)({ name: WEBHOOKS_FOLDER_NAME } as OpenAPIV3.SchemaObject),
          _id: WEBHOOKS_FOLDER_ID,
        },
      ]
    : [];

  return [...folders, ...webhookFolders, ...requests, ...webhookRequests];
};

/**
 * Return Insomnia folder / request group
 */
const importFolderItem =
  (parentId: string) =>
  (item: OpenAPIV3.SchemaObject): ImportRequest => {
    const hash = crypto
      .createHash('sha1')
      // @ts-expect-error -- this is not present on the official types, yet was here in the source code
      .update(item.name)
      .digest('hex')
      .slice(0, 8);
    return {
      parentId,
      _id: `fld___WORKSPACE_ID__${hash}`,
      _type: 'request_group',
      // @ts-expect-error -- this is not present on the official types, yet was here in the source code
      name: item.name || 'Folder {requestGroupCount}',
      description: item.description || '',
    };
  };

/**
 * Return path with parameters replaced by insomnia path parameters
 *
 * I.e. "/foo/{bar}" => "/foo/:bar"
 */
export { pathWithParamsAsPathParameters };

/**
 * Return Insomnia request
 */
const importRequest = (
  endpointSchema: OpenAPIV3.SchemaObject & { summary?: string; path?: string; method?: string },
  parentId: string,
  security?: OpenAPIV3.SecurityRequirementObject[],
  securitySchemes?: OpenAPIV3.SecuritySchemeObject,
  urlOverride?: string,
): ImportRequest => {
  const name = endpointSchema.summary || endpointSchema.path;
  const id = generateUniqueRequestId(endpointSchema as OpenAPIV3.OperationObject);
  const body = prepareBody(endpointSchema as OpenAPIV3.OperationObject);
  const paramHeaders = prepareHeaders(endpointSchema, body);
  const {
    authentication,
    headers: securityHeaders,
    parameters: securityParams,
  } = parseSecurity(security, securitySchemes);
  return {
    _type: 'request',
    _id: id,
    parentId: parentId,
    name,
    method: endpointSchema.method?.toUpperCase(),
    url: urlOverride ?? `${REQUEST_BASE_URL}${pathWithParamsAsPathParameters(endpointSchema.path)}`,
    body: body,
    description: endpointSchema.description || '',
    headers: [...paramHeaders, ...securityHeaders],
    authentication: authentication,
    parameters: [...prepareQueryParams(endpointSchema), ...securityParams],
  };
};

/**
 * Imports insomnia definitions of query parameters.
 */
const prepareQueryParams = (endpointSchema: OpenAPIV3.PathItemObject) => {
  return [
    ...convertParameters(
      endpointSchema.parameters?.filter(
        parameter => (parameter as OpenAPIV3.ParameterObject).in === 'query',
      ) as OpenAPIV3.ParameterObject[],
    ),
    ...convertQueryStringParameters(
      endpointSchema.parameters?.filter(
        parameter => (parameter as { in?: string }).in === 'querystring',
      ) as QueryStringParameterObject[],
    ),
  ];
};

/**
 * OpenAPI 3.2 `in: querystring` describes the whole query string as one `content` entry.
 * Only `application/x-www-form-urlencoded` object schemas are expanded into one query parameter per property;
 * a property is enabled only when both the parameter and the property are required.
 */
const convertQueryStringParameters = (parameters: QueryStringParameterObject[] = []) => {
  return parameters.flatMap(({ required, content }) => {
    // media type keys may carry parameters (`; charset=utf-8`) and any casing
    const mediaTypeKey = Object.keys(content ?? {}).find(
      key => normalizeMediaType(key) === 'application/x-www-form-urlencoded',
    );
    const mediaType = mediaTypeKey ? content?.[mediaTypeKey] : undefined;
    return formPropertyExamples(mediaType).flatMap(property => {
      const disabled = required !== true || !property.required;
      return flattenQueryStringProperty(property.name, property.value, disabled, mediaType?.encoding?.[property.name]);
    });
  });
};

/**
 * One entry per property of a form media type's object schema, with its example value.
 * Values come from the media type example, otherwise from an example generated for the whole schema
 * (so `example` / `default` on the enclosing object schema are honored before falling back to each property)
 */
const formPropertyExamples = (mediaType?: OpenAPIV3.MediaTypeObject) => {
  const schema = mediaType?.schema as OpenAPIV3.SchemaObject | undefined;
  if (!schema) {
    return [];
  }
  const { properties, required } = collectObjectSchema(schema);
  const mediaTypeExample = getExampleValue(mediaType);
  const exampleSource = mediaTypeExample !== undefined ? mediaTypeExample : generateParameterExample(schema);
  const exampleValues = isPlainObject(exampleSource) ? (exampleSource as Record<string, unknown>) : {};
  return Object.entries(properties).map(([name, propertySchema]) => ({
    name,
    schema: propertySchema as OpenAPIV3.SchemaObject,
    required: required.includes(name),
    // own-property check so names such as `toString` don't resolve to `Object.prototype` members
    value: Object.hasOwn(exampleValues, name)
      ? exampleValues[name]
      : generateParameterExample(propertySchema as OpenAPIV3.SchemaObject),
  }));
};

/**
 * `format: binary` (3.0) or `contentMediaType` / `contentEncoding` (3.1) mark a file, also as array items
 */
const isFileSchema = (schema?: OpenAPIV3.SchemaObject): boolean => {
  if (schema?.type === 'array') {
    return isFileSchema((schema as OpenAPIV3.ArraySchemaObject).items as OpenAPIV3.SchemaObject);
  }
  const { contentMediaType, contentEncoding } = (schema ?? {}) as {
    contentMediaType?: string;
    contentEncoding?: string;
  };
  return schema?.format === 'binary' || contentMediaType !== undefined || contentEncoding !== undefined;
};

/**
 * Collect the effective `properties` and `required` of an object schema, including those composed through `allOf`.
 */
const collectObjectSchema = (schema?: OpenAPIV3.SchemaObject): { properties: Record<string, unknown>; required: string[] } => {
  const properties: Record<string, unknown> = isPlainObject(schema?.properties) ? { ...schema?.properties } : {};
  const required: string[] = Array.isArray(schema?.required) ? [...schema.required] : [];
  for (const subSchema of schema?.allOf ?? []) {
    if (isPlainObject(subSchema)) {
      const collected = collectObjectSchema(subSchema as OpenAPIV3.SchemaObject);
      Object.assign(properties, collected.properties);
      required.push(...collected.required);
    }
  }
  return { properties, required };
};

const ARRAY_DELIMITERS: Record<string, string> = { form: ',', spaceDelimited: ' ', pipeDelimited: '|' };

/**
 * `application/x-www-form-urlencoded` arrays default to `style: form` + `explode: true`, i.e. one repeated
 * `name=value` pair per item. With `explode: false` (or a delimited style) the items are joined into a single value.
 */
const flattenQueryStringProperty = (
  name: string,
  value: unknown,
  disabled: boolean,
  encoding?: { style?: string; explode?: boolean },
) => {
  const style = encoding?.style ?? 'form';
  const explode = encoding?.explode ?? style === 'form';
  if (isPlainObject(value)) {
    // `deepObject` is the only style that uses bracket notation: `filter[role]=admin`
    if (style === 'deepObject') {
      return flattenParameter(name, value, disabled);
    }
    // form objects: `role=admin` when exploded, otherwise `filter=role,admin`
    if (explode) {
      return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
        flattenParameter(key, child, disabled),
      );
    }
    return flattenParameter(name, Object.entries(value as Record<string, unknown>).flat().join(ARRAY_DELIMITERS[style] ?? ','), disabled);
  }
  if (!Array.isArray(value)) {
    return flattenParameter(name, value, disabled);
  }
  if (explode) {
    return value.length === 0 ? flattenParameter(name, '', disabled) : value.flatMap(item => flattenParameter(name, item, disabled));
  }
  return flattenParameter(name, value.join(ARRAY_DELIMITERS[style] ?? ','), disabled);
};

const normalizeMediaType = (mediaType: string) => mediaType.split(';')[0]!.trim().toLowerCase();

const hasEventStreamResponse = (endpointSchema: OpenAPIV3.PathItemObject) => {
  const { responses } = endpointSchema as OpenAPIV3.OperationObject;
  if (!isPlainObject(responses)) {
    return false;
  }
  return Object.entries(responses).some(
    ([statusCode, response]) =>
      /^2(\d\d|XX)$/i.test(statusCode) &&
      isPlainObject((response as OpenAPIV3.ResponseObject)?.content) &&
      Object.keys((response as OpenAPIV3.ResponseObject).content!).some(
        mimeType => normalizeMediaType(mimeType) === 'text/event-stream',
      ),
  );
};

/**
 * Imports insomnia definitions of header parameters.
 */
const prepareHeaders = (endpointSchema: OpenAPIV3.PathItemObject, body: any) => {
  let paramHeaders = convertParameters(
    endpointSchema.parameters?.filter(
      parameter => (parameter as OpenAPIV3.ParameterObject).in === 'header',
    ) as OpenAPIV3.ParameterObject[],
  );

  // A 2xx `text/event-stream` response makes the request an Insomnia Event Stream request, which is detected by this Accept header.
  // The spec says an `Accept` header parameter SHALL be ignored (`responses` content describes it), so a declared one is dropped
  // instead of overriding `text/event-stream`. Elsewhere a declared `Accept` is kept, as specs commonly use it for vendor media types.
  if (hasEventStreamResponse(endpointSchema)) {
    paramHeaders = [
      { name: 'Accept', disabled: false, value: 'text/event-stream' },
      ...paramHeaders.filter(header => header.name.toLowerCase() !== 'accept'),
    ];
  }

  const noContentTypeHeader = !paramHeaders?.find(header => header.name === 'Content-Type');

  if (body && body.mimeType && noContentTypeHeader) {
    paramHeaders = [
      {
        name: 'Content-Type',
        disabled: false,
        value: body.mimeType,
      },
      ...paramHeaders,
    ];
  }
  return paramHeaders;
};

/**
 * Parse OpenAPI 3 securitySchemes into insomnia definitions of authentication, headers and parameters
 * @returns headers or basic|bearer http authentication details
 */
const parseSecurity = (
  security?: OpenAPIV3.SecurityRequirementObject[],
  securitySchemes?: OpenAPIV3.SecuritySchemeObject,
) => {
  if (!security || !securitySchemes) {
    return {
      authentication: {},
      headers: [],
      parameters: [],
    };
  }

  const supportedSchemes = security
    .flatMap(securityPolicy => {
      return Object.keys(securityPolicy).map((securityRequirement: string | number) => {
        return {
          // @ts-expect-error the base types do not include an index but from what I can tell, they should
          schemeDetails: securitySchemes[securityRequirement],
          securityScopes: securityPolicy[securityRequirement],
        };
      });
    })
    .filter(({ schemeDetails }) => schemeDetails && SUPPORTED_SECURITY_TYPES.includes(schemeDetails.type));
  const apiKeySchemes = supportedSchemes.filter(scheme => scheme.schemeDetails.type === SECURITY_TYPE.API_KEY);
  const apiKeyHeaders = apiKeySchemes
    .filter(scheme => scheme.schemeDetails.in === 'header')
    .map(scheme => {
      const variableName = toCamelCase(scheme.schemeDetails.name);
      return {
        name: scheme.schemeDetails.name,
        disabled: false,
        value: `{{ _.${variableName} }}`,
      };
    });
  const apiKeyCookies = apiKeySchemes
    .filter(scheme => scheme.schemeDetails.in === 'cookie')
    .map(scheme => {
      const variableName = toCamelCase(scheme.schemeDetails.name);
      return `${scheme.schemeDetails.name}={{ _.${variableName} }}`;
    });
  const apiKeyCookieHeader = {
    name: 'Cookie',
    disabled: false,
    value: apiKeyCookies.join('; '),
  };
  const apiKeyParams = apiKeySchemes
    .filter(scheme => scheme.schemeDetails.in === 'query')
    .map(scheme => {
      const variableName = toCamelCase(scheme.schemeDetails.name);
      return {
        name: scheme.schemeDetails.name,
        disabled: false,
        value: `{{ _.${variableName} }}`,
      };
    });

  const apiKeySecuritySchemas = apiKeyHeaders.length + apiKeyCookies.length + apiKeyParams.length;

  if (apiKeyCookies.length > 0) {
    apiKeyHeaders.push(apiKeyCookieHeader);
  }

  const authentication = (() => {
    const authScheme = supportedSchemes.find(
      scheme =>
        SUPPORTED_SECURITY_TYPES.includes(scheme.schemeDetails.type) &&
        (scheme.schemeDetails.type === SECURITY_TYPE.OAUTH ||
          (apiKeySecuritySchemas === 1 && scheme.schemeDetails.type === SECURITY_TYPE.API_KEY) ||
          SUPPORTED_HTTP_AUTH_SCHEMES.includes(scheme.schemeDetails.scheme)),
    );

    if (!authScheme) {
      return {};
    }

    switch (authScheme.schemeDetails.type) {
      case SECURITY_TYPE.HTTP: {
        return parseHttpAuth((authScheme.schemeDetails as OpenAPIV3.HttpSecurityScheme).scheme);
      }

      case SECURITY_TYPE.OAUTH: {
        return parseOAuth2(authScheme.schemeDetails as OpenAPIV3.OAuth2SecurityScheme, authScheme.securityScopes);
      }

      case SECURITY_TYPE.API_KEY: {
        return parseApiKeyAuth(authScheme.schemeDetails as OpenAPIV3.ApiKeySecurityScheme);
      }

      default: {
        return {};
      }
    }
  })();

  const isApiKeyAuth = authentication?.type?.toLowerCase() === SECURITY_TYPE.API_KEY.toLowerCase();
  return {
    authentication: authentication,
    headers: isApiKeyAuth ? [] : apiKeyHeaders,
    parameters: isApiKeyAuth ? [] : apiKeyParams,
  };
};

/**
 * Get Insomnia environment variables for OpenAPI securitySchemes
 *
 * @returns Insomnia environment variables containing security information
 */
const getSecurityEnvVariables = (securitySchemeObject?: OpenAPIV3.SecuritySchemeObject) => {
  if (!securitySchemeObject) {
    return {};
  }

  const securitySchemes = Object.values(securitySchemeObject);

  const apiKeyVariableNames = securitySchemes
    .filter(scheme => scheme.type === SECURITY_TYPE.API_KEY)
    .map(scheme => toCamelCase(scheme.name));
  const variables: Record<string, string> = {};
  Array.from(new Set(apiKeyVariableNames)).forEach(name => {
    variables[name] = name;
  });

  const hasHttpBasicScheme = securitySchemes.some(
    scheme => scheme.type === SECURITY_TYPE.HTTP && scheme.scheme === 'basic',
  );
  if (hasHttpBasicScheme) {
    variables.httpUsername = 'username';
    variables.httpPassword = 'password';
  }
  const hasHttpBearerScheme = securitySchemes.some(
    scheme => scheme.type === SECURITY_TYPE.HTTP && scheme.scheme === 'bearer',
  );
  if (hasHttpBearerScheme) {
    variables.bearerToken = 'bearerToken';
  }

  const oauth2Variables = securitySchemes.reduce((accumulator, scheme) => {
    if (scheme.type === SECURITY_TYPE.OAUTH) {
      accumulator.oauth2ClientId = 'clientId';
      const flows = scheme.flows || {};

      if (flows.authorizationCode || flows.implicit) {
        accumulator.oauth2RedirectUrl = 'http://localhost/';
      }

      if (flows.authorizationCode || flows.clientCredentials || flows.password) {
        accumulator.oauth2ClientSecret = 'clientSecret';
      }

      if (flows.password) {
        accumulator.oauth2Username = 'username';
        accumulator.oauth2Password = 'password';
      }
    }

    return accumulator;
  }, {});

  return {
    ...variables,
    ...oauth2Variables,
  };
};

/**
 * Imports insomnia request body definitions, including data mock (if available)
 *
 * If multiple types are available, the one for which an example can be generated will be selected first (i.e. application/json)
 */
const prepareBody = (endpointSchema: OpenAPIV3.OperationObject): ImportRequest['body'] => {
  // `content` is missing when the request body is an unresolved (e.g. blocked remote) `$ref`
  const { content = {} } = (endpointSchema.requestBody || {}) as OpenAPIV3.RequestBodyObject;

  const mimeTypes = Object.keys(content);
  const supportedMimeType = mimeTypes.find(reqMimeType => {
    return SUPPORTED_MIME_TYPES.some(supportedMimeType => {
      return reqMimeType.includes(supportedMimeType);
    });
  });

  if (supportedMimeType && supportedMimeType.includes(MIMETYPE_JSON)) {
    const bodyParameter = content[supportedMimeType];

    if (bodyParameter == null) {
      return {
        mimeType: MIMETYPE_JSON,
      };
    }

    const mediaTypeExample = getExampleValue(bodyParameter);
    const example =
      mediaTypeExample !== undefined
        ? mediaTypeExample
        : generateParameterExample(bodyParameter.schema as OpenAPIV3.SchemaObject);
    const text = JSON.stringify(example, null, 2);
    return {
      mimeType: MIMETYPE_JSON,
      text,
    };
  }

  const formMimeTypeKey = mimeTypes.find(key =>
    [MIMETYPE_URLENCODED, MIMETYPE_MULTIPART].includes(normalizeMediaType(key)),
  );
  if (formMimeTypeKey) {
    const mimeType = normalizeMediaType(formMimeTypeKey);
    const mediaType = content[formMimeTypeKey];
    const params = formPropertyExamples(mediaType).flatMap((property): Parameter[] => {
      if (mimeType === MIMETYPE_MULTIPART && isFileSchema(property.schema)) {
        return [{ name: property.name, disabled: !property.required, type: 'file' }];
      }
      return flattenQueryStringProperty(
        property.name,
        property.value,
        !property.required,
        mediaType?.encoding?.[property.name],
      );
    });
    return { mimeType, params };
  }

  if (mimeTypes && mimeTypes.length && mimeTypes[0] !== MIMETYPE_LITERALLY_ANYTHING) {
    return {
      mimeType: mimeTypes[0] || undefined,
    };
  }
  return {};
};

const flattenParameter = (
  name: string,
  value: unknown,
  disabled: boolean,
): { name: string; value: string; disabled: boolean }[] => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.entries(value).flatMap(([key, child]) => flattenParameter(`${name}[${key}]`, child, disabled));
  }
  return [{ name, disabled, value: String(value ?? '') }];
};

/**
 * Returns the example declared on a Media Type or Parameter Object: `example`, otherwise the first `examples` entry
 * with a usable value (OpenAPI 3.2 `dataValue` before `value`; `externalValue` / `serializedValue` are skipped).
 * Returns `undefined` when there is none, so the caller can fall back to generating one from the schema.
 */
const getExampleValue = (holder?: { example?: unknown; examples?: unknown }): unknown => {
  if (!holder) {
    return undefined;
  }
  if (holder.example !== undefined) {
    return holder.example;
  }
  if (!isPlainObject(holder.examples)) {
    return undefined;
  }
  for (const exampleObject of Object.values(holder.examples as Record<string, unknown>)) {
    if (!isPlainObject(exampleObject)) {
      continue;
    }
    const { dataValue, value } = exampleObject as { dataValue?: unknown; value?: unknown };
    if (dataValue !== undefined) {
      return dataValue;
    }
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
};

/**
 * Converts openapi schema of parameters into insomnia one.
 */
const convertParameters = (parameters: OpenAPIV3.ParameterObject[] = []) => {
  return parameters.flatMap(parameter => {
    const { required, name, schema } = parameter;
    const parameterExample = getExampleValue(parameter);
    const value =
      parameterExample !== undefined ? parameterExample : generateParameterExample(schema as OpenAPIV3.SchemaObject);
    return flattenParameter(name, value, required !== true);
  });
};

/**
 * Generate example value of parameter based on it's schema.
 * Returns example / default value of the parameter, if any of those are defined. If not, returns value based on parameter type.
 */
// @ts-expect-error -- ran out of time during TypeScript conversion to handle this particular recursion
const generateParameterExample = (schema: OpenAPIV3.SchemaObject | string, ancestors: unknown[] = []) => {
  const typeExamples = {
    'string': () => 'string',
    'string_email': () => 'user@example.com',
    'string_date-time': () => new Date().toISOString(),
    'string_byte': () => 'ZXhhbXBsZQ==',
    'number': () => 0,
    'number_float': () => 0.0,
    'number_double': () => 0.0,
    'integer': () => 0,
    'boolean': () => true,
    'object': (schema: OpenAPIV3.SchemaObject) => {
      const example: OpenAPIV3.SchemaObject['properties'] = {};
      const { properties } = schema;

      if (properties) {
        for (const propertyName of Object.keys(properties)) {
          example[propertyName] = generateParameterExample(properties[propertyName] as OpenAPIV3.SchemaObject, [
            ...ancestors,
            schema,
          ]);
        }
      }

      return example;
    },
    // @ts-expect-error -- ran out of time during TypeScript conversion to handle this particular recursion
    'array': (schema: OpenAPIV2.ItemsObject) => {
      // @ts-expect-error -- ran out of time during TypeScript conversion to handle this particular recursion
      const value = generateParameterExample(schema.items, [...ancestors, schema]);

      if (schema.collectionFormat === 'csv') {
        return value;
      }
      return [value];
    },
  };

  if (typeof schema === 'string') {
    // @ts-expect-error -- ran out of time during TypeScript conversion to handle this particular recursion
    return typeExamples[schema];
  }

  if (schema instanceof Object) {
    // dereferenced circular $refs resolve to the same object, so stop when a schema contains itself
    if (ancestors.includes(schema)) {
      return null;
    }

    const {
      type: schemaType,
      format,
      example,
      examples,
      const: constValue,
      readOnly,
      default: defaultValue,
      enum: enumValues,
      allOf,
      oneOf,
      anyOf,
    } = schema as OpenAPIV3.SchemaObject & {
      // OpenAPI 3.1: `type` can be an array, `examples` is an array and `const` is supported
      type?: string | string[];
      examples?: unknown[];
      const?: unknown;
      allOf?: OpenAPIV3.SchemaObject[];
      oneOf?: OpenAPIV3.SchemaObject[];
      anyOf?: OpenAPIV3.SchemaObject[];
    };

    if (readOnly) {
      return;
    }

    // `!== undefined` so that falsy values such as `0`, `false` and `''` are kept
    if (example !== undefined) {
      return example;
    }

    if (Array.isArray(examples) && examples.length > 0) {
      return examples[0];
    }

    if (constValue !== undefined) {
      return constValue;
    }

    if (defaultValue !== undefined) {
      return defaultValue;
    }

    if (Array.isArray(enumValues) && enumValues.length > 0) {
      return enumValues[0];
    }

    // Handle allOf by merging examples from all schemas
    if (allOf && Array.isArray(allOf)) {
      const mergedExample: Record<string, unknown> = {};
      for (const subSchema of allOf) {
        const subExample = generateParameterExample(subSchema as OpenAPIV3.SchemaObject, [...ancestors, schema]);
        if (subExample && typeof subExample === 'object' && !Array.isArray(subExample)) {
          Object.assign(mergedExample, subExample);
        }
      }
      return mergedExample;
    }

    // Handle oneOf by using the first schema (validates against exactly one)
    if (oneOf && Array.isArray(oneOf) && oneOf.length > 0) {
      return generateParameterExample(oneOf[0] as OpenAPIV3.SchemaObject, [...ancestors, schema]);
    }

    // Handle anyOf by using the first schema (validates against any/one or more)
    if (anyOf && Array.isArray(anyOf) && anyOf.length > 0) {
      return generateParameterExample(anyOf[0] as OpenAPIV3.SchemaObject, [...ancestors, schema]);
    }

    // OpenAPI 3.1 `type: ['string', 'null']`: use the first non-null type
    const type = Array.isArray(schemaType) ? schemaType.find(t => t !== 'null') : schemaType;

    // @ts-expect-error -- ran out of time during TypeScript conversion to handle this particular recursion
    const factory = typeExamples[`${type}_${format}`] || typeExamples[type];

    if (!factory) {
      return null;
    }

    return factory(schema);
  }
};

/**
 * Generates a unique and deterministic request ID based on the endpoint schema
 */
const generateUniqueRequestId = (endpointSchema: OpenAPIV3.OperationObject<{ method?: string; path?: string }>) => {
  // `operationId` is already unique to the workspace, so we can just use that, combined with the workspace id to get something globally unique
  const uniqueKey = endpointSchema.operationId || `[${endpointSchema.method}]${endpointSchema.path}`;

  const hash = crypto.createHash('sha1').update(uniqueKey).digest('hex').slice(0, 8);

  // Suffix the ID with a counter in case we try creating two with the same hash
  if (hash in requestCounts) {
    requestCounts[hash] += 1;
  } else {
    requestCounts[hash] = 0;
  }

  return `req_${WORKSPACE_ID}${hash}${requestCounts[hash] || ''}`;
};

const parseHttpAuth = (scheme: string) => {
  switch (scheme) {
    case HTTP_AUTH_SCHEME.BASIC: {
      return {
        type: 'basic',
        username: '{{ _.httpUsername }}',
        password: '{{ _.httpPassword }}',
      };
    }

    case HTTP_AUTH_SCHEME.BEARER: {
      return {
        type: 'bearer',
        token: '{{ _.bearerToken }}',
        prefix: '',
      };
    }

    default: {
      return {};
    }
  }
};

const parseApiKeyAuth = (schemeDetails: OpenAPIV3.ApiKeySecurityScheme) => {
  const variableName = toCamelCase(schemeDetails.name);
  return {
    type: SECURITY_TYPE.API_KEY.toLowerCase(),
    key: schemeDetails.name,
    value: `{{ _.${variableName} }}`,
    addTo: schemeDetails.in,
  };
};

const parseOAuth2Scopes = (
  flow: OpenAPIV3.OAuth2SecurityScheme['flows'][keyof OpenAPIV3.OAuth2SecurityScheme['flows']],
  selectedScopes: string[],
) => {
  if (!flow?.scopes) {
    return '';
  }

  const scopes = Object.keys(flow.scopes || {});
  return scopes.filter(scope => selectedScopes.includes(scope)).join(' ');
};

const mapOAuth2GrantType = (grantType: keyof OpenAPIV3.OAuth2SecurityScheme['flows']) => {
  const types = {
    [OAUTH_FLOWS.AUTHORIZATION_CODE]: 'authorization_code',
    [OAUTH_FLOWS.CLIENT_CREDENTIALS]: 'client_credentials',
    [OAUTH_FLOWS.IMPLICIT]: 'implicit',
    [OAUTH_FLOWS.PASSWORD]: 'password',
  };
  return types[grantType];
};

const parseOAuth2 = (scheme: OpenAPIV3.OAuth2SecurityScheme, selectedScopes: string[]) => {
  const flows = Object.keys(scheme.flows) as (keyof OpenAPIV3.OAuth2SecurityScheme['flows'])[];

  if (!flows.length) {
    return {};
  }

  const grantType = flows[0];
  const flow = scheme.flows[grantType];

  if (!flow) {
    return {};
  }

  const base = {
    clientId: '{{ _.oauth2ClientId }}',
    grantType: mapOAuth2GrantType(grantType),
    scope: parseOAuth2Scopes(flow, selectedScopes),
    type: 'oauth2',
  };

  switch (grantType) {
    case OAUTH_FLOWS.AUTHORIZATION_CODE: {
      return {
        ...base,
        clientSecret: '{{ _.oauth2ClientSecret }}',
        redirectUrl: '{{ _.oauth2RedirectUrl }}',
        accessTokenUrl: (flow as OpenAPIV3.OAuth2SecurityScheme['flows'][typeof OAUTH_FLOWS.AUTHORIZATION_CODE])
          ?.tokenUrl,
        authorizationUrl: (flow as OpenAPIV3.OAuth2SecurityScheme['flows'][typeof OAUTH_FLOWS.AUTHORIZATION_CODE])
          ?.authorizationUrl,
      };
    }

    case OAUTH_FLOWS.CLIENT_CREDENTIALS: {
      return {
        ...base,
        clientSecret: '{{ _.oauth2ClientSecret }}',
        accessTokenUrl: (flow as OpenAPIV3.OAuth2SecurityScheme['flows'][typeof OAUTH_FLOWS.CLIENT_CREDENTIALS])
          ?.tokenUrl,
      };
    }

    case OAUTH_FLOWS.IMPLICIT: {
      return {
        ...base,
        redirectUrl: '{{ _.oauth2RedirectUrl }}',
        authorizationUrl: (flow as OpenAPIV3.OAuth2SecurityScheme['flows'][typeof OAUTH_FLOWS.IMPLICIT])
          ?.authorizationUrl,
      };
    }

    case OAUTH_FLOWS.PASSWORD: {
      return {
        ...base,
        clientSecret: '{{ _.oauth2ClientSecret }}',
        username: '{{ _.oauth2Username }}',
        password: '{{ _.oauth2Password }}',
        accessTokenUrl: (flow as OpenAPIV3.OAuth2SecurityScheme['flows'][typeof OAUTH_FLOWS.PASSWORD])?.tokenUrl,
      };
    }

    default: {
      return {};
    }
  }
};

export const convert: Converter = async rawData => {
  // Reset
  requestCounts = {};

  // Validate
  let apiDocument = parseDocument(rawData);

  if (!apiDocument || !SUPPORTED_OPENAPI_VERSION.test(apiDocument.openapi)) {
    return null;
  }

  apiDocument = await resolveOpenApiDocument(apiDocument, '[openapi-3]');

  // Import
  const workspace: ImportRequest = {
    _type: 'workspace',
    _id: WORKSPACE_ID,
    parentId: null,
    name: `${apiDocument.info.title} ${apiDocument.info.version}`,
    description: apiDocument.info.description || '', // scope is not set because it could be imported for design OR to generate requests
  };

  const endpoints = parseEndpoints(apiDocument);
  const hasWebhookRequests = endpoints.some(item => item._type === 'request' && item.parentId === WEBHOOKS_FOLDER_ID);

  const baseEnv: ImportRequest = {
    _type: 'environment',
    _id: '__BASE_ENVIRONMENT_ID__',
    parentId: WORKSPACE_ID,
    name: 'Base environment',
    data: {
      base_url: '{{ _.scheme }}://{{ _.host }}{{ _.base_path }}',
      ...(hasWebhookRequests ? { webhook_url: 'https://example.com/webhook' } : {}),
    },
  };

  const openapiEnvs = parseEnvs(baseEnv, apiDocument);

  return [workspace, baseEnv, ...openapiEnvs, ...endpoints];
};
