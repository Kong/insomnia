import type { Settings } from 'insomnia-data';
import { describe, expect, it } from 'vitest';

import type { Header } from '../headers';
import { HeaderList } from '../headers';
import { transformToSdkProxyOptions } from '../proxy-configs';
import type { RequestBodyOptions } from '../request';
import {
  calculatePayloadSize,
  mergeRequestBody,
  mergeSettings,
  Request,
  RequestBody,
  toScriptRequestBody,
} from '../request';

describe('test request and response objects', () => {
  it('test RequestBody methods', () => {
    const reqBody = new RequestBody({
      mode: 'urlencoded',
      formdata: [{ key: 'formDataKey', value: 'formDataValue' }],
      urlencoded: [{ key: 'urlencodedKey', value: 'urlencodedValue' }],
      options: {},
    });

    expect(reqBody.toString()).toEqual('urlencodedKey=urlencodedValue');

    reqBody.update({ mode: 'file', file: 'file content here' });
    expect(reqBody.toString()).toEqual('file content here');
  });

  it('test Request methods', () => {
    const req = new Request({
      name: 'myReq',
      url: 'https://hostname.com/path',
      method: 'GET',
      header: [
        { key: 'header1', value: 'val1' },
        { key: 'header2', value: 'val2' },
      ],
      body: {
        mode: 'raw',
        raw: 'body content',
      },
      auth: {
        type: 'basic',
        basic: [
          { key: 'username', value: 'myname' },
          { key: 'password', value: 'mypwd' },
        ],
      },
      proxy: undefined,
      certificate: undefined,
    });

    expect(req.name).toEqual('myReq');

    req.addHeader({ key: 'newHeader', value: 'newValue' });
    expect(req.headers.count()).toEqual(3);
    req.removeHeader('notExist', { ignoreCase: false });
    expect(req.headers.count()).toEqual(3);
    req.removeHeader('NEWHEADER', { ignoreCase: false });
    expect(req.headers.count()).toEqual(3);
    req.removeHeader('NEWHEADER', { ignoreCase: true });
    expect(req.headers.count()).toEqual(2);

    req.upsertHeader({ key: 'header1', value: 'new_val1' });
    expect(
      req.getHeaders({
        ignoreCase: true,
        enabled: true,
        multiValue: true,
        sanitizeKeys: true,
      }),
    ).toEqual({
      header1: ['new_val1'],
      header2: ['val2'],
    });

    const req2 = req.clone();
    expect(req2.toJSON()).toEqual(req.toJSON());
  });

  it('mergeSettings keeps schemeless httpsProxy as http:// for https requests', () => {
    const proxy = transformToSdkProxyOptions('https:', '', '127.0.0.1:8080', true, '');
    const req = new Request({ url: 'https://example.com', proxy });
    const merged = mergeSettings({ proxyEnabled: true, httpProxy: '', httpsProxy: '127.0.0.1:8080' } as Settings, req);
    expect(merged.httpsProxy).toEqual('http://127.0.0.1:8080');
  });

  it('test Request body transforming', () => {
    const bodies = [
      {
        mimeType: 'text/plain',
        text: 'rawContent',
      },
      {
        mimeType: 'application/octet-stream',
        fileName: 'path/to/file',
      },
      {
        mimeType: 'application/x-www-form-urlencoded',
        params: [
          { name: 'k1', value: 'v1' },
          { name: 'k2', value: 'v2' },
        ],
      },
      {
        mimeType: 'application/json',
        text: `{
                    query: 'query',
                    operationName: 'operation',
                    variables: 'var',
                }`,
      },
      {
        mimeType: 'image/gif',
        fileName: '/path/to/image',
      },
      {
        mimeType: 'multipart/form-data',
        params: [
          { name: 'k1', type: 'text', value: 'v1' },
          { name: 'k2', type: 'file', value: '', fileName: '/path/to/image' },
        ],
      },
    ];

    bodies.forEach(body => {
      const originalReqBody = body;
      const scriptReqBody = new RequestBody(toScriptRequestBody(body));
      expect(mergeRequestBody(scriptReqBody, originalReqBody)).toEqual(originalReqBody);
    });
  });

  it('test script-updated formdata body is mapped to multipart params', () => {
    const scriptReqBody = new RequestBody({
      mode: 'formdata',
      formdata: [
        { key: 'purpose', type: 'text', value: 'batch' },
        { key: 'file', type: 'file', value: '/path/to/files-openai.jsonl' },
      ],
    });

    expect(mergeRequestBody(scriptReqBody, { mimeType: 'application/json', text: '{}' })).toEqual({
      mimeType: 'multipart/form-data',
      params: [
        { name: 'purpose', type: 'text', value: 'batch' },
        { name: 'file', type: 'file', value: '', fileName: '/path/to/files-openai.jsonl' },
      ],
    });
  });

  it('test script-updated formdata body on a multipart request keeps the original multipart mimeType', () => {
    const scriptReqBody = new RequestBody({
      mode: 'formdata',
      formdata: [
        { key: 'k1', type: 'text', value: 'v1' },
        { key: 'k2', type: 'text', value: 'v2', disabled: true },
      ],
    });

    // The boundary parameter differs from the mimeType inferred for the formdata mode, proving
    // the original value is preserved rather than fallen back to.
    expect(
      mergeRequestBody(scriptReqBody, {
        mimeType: 'multipart/form-data; boundary=X-INSOMNIA-BOUNDARY',
        params: [{ name: 'old', value: 'old' }],
      }),
    ).toEqual({
      mimeType: 'multipart/form-data; boundary=X-INSOMNIA-BOUNDARY',
      params: [
        { name: 'k1', type: 'text', value: 'v1' },
        { name: 'k2', type: 'text', value: 'v2', disabled: true },
      ],
    });
  });

  it('test script-updated urlencoded body on a raw request uses the urlencoded mimeType', () => {
    const scriptReqBody = new RequestBody({
      mode: 'urlencoded',
      urlencoded: [{ key: 'k1', value: 'v1' }],
    });

    expect(mergeRequestBody(scriptReqBody, { mimeType: 'application/json', text: '{}' })).toEqual({
      mimeType: 'application/x-www-form-urlencoded',
      params: [{ name: 'k1', value: 'v1' }],
    });
  });

  it('test script-updated raw body on a urlencoded request uses the raw mimeType', () => {
    const scriptReqBody = new RequestBody({
      mode: 'raw',
      raw: 'rawContent',
    });

    expect(
      mergeRequestBody(scriptReqBody, {
        mimeType: 'application/x-www-form-urlencoded',
        params: [{ name: 'k1', value: 'v1' }],
      }),
    ).toEqual({
      mimeType: 'text/plain',
      text: 'rawContent',
    });
  });

  const reqBodyTestCases: { body: RequestBodyOptions; headers: HeaderList<Header>; expectedTotal: number }[] = [
    {
      body: {
        mode: 'raw',
        raw: '1',
      },
      headers: new HeaderList<Header>(undefined, []),
      expectedTotal: 1,
    },
    {
      body: {
        mode: 'raw',
        raw: '😎',
      },
      headers: new HeaderList<Header>(undefined, []),
      expectedTotal: 4,
    },
    {
      body: {
        mode: 'raw',
        raw: '睡',
      },
      headers: new HeaderList<Header>(undefined, []),
      expectedTotal: 3,
    },
  ];

  reqBodyTestCases.forEach(({ body, headers, expectedTotal }) => {
    it(`test calculatePayloadSize: ${body.raw}`, () => {
      const reqSize = calculatePayloadSize(new RequestBody(body).toString(), headers);

      expect(reqSize.total).toEqual(expectedTotal);
    });
  });
});
