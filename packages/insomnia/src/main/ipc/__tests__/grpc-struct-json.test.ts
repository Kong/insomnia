import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import * as protoLoader from '@grpc/proto-loader';
import { beforeAll, describe, expect, it } from 'vitest';

import { getMethodsFromPackageDefinition } from '../grpc';

const protoText = `
syntax = "proto3";

import "google/protobuf/struct.proto";

message CreateJobRequest {
  string job_type = 1;
  google.protobuf.Struct payload = 2;
  google.protobuf.Value value = 3;
  google.protobuf.ListValue list = 4;
}

message PlainRequest {
  string name = 1;
  int32 count = 2;
  repeated string tags = 3;
}

service JobService {
  rpc CreateJob (CreateJobRequest) returns (CreateJobRequest);
  rpc Plain (PlainRequest) returns (PlainRequest);
}
`;

// Uses the same loader options as the app so the result matches what a real request sends and shows.
const loaderOptions = { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true };

let createJob: ReturnType<typeof getMethodsFromPackageDefinition>[number];
let plain: ReturnType<typeof getMethodsFromPackageDefinition>[number];

const roundTrip = (method: typeof createJob, body: Record<string, any>) =>
  method.responseDeserialize(method.requestSerialize(body));

beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'insomnia-grpc-struct-'));
  const filePath = path.join(dir, 'job.proto');
  writeFileSync(filePath, protoText);
  const definition = await protoLoader.load(filePath, { ...loaderOptions, includeDirs: [dir] });
  const methods = getMethodsFromPackageDefinition(definition);
  createJob = methods.find(m => m.path === '/JobService/CreateJob')!;
  plain = methods.find(m => m.path === '/JobService/Plain')!;
});

describe('google.protobuf.Struct as plain JSON', () => {
  it('serializes a plain JSON object into a Struct and reads it back as plain JSON', () => {
    const payload = {
      to: 'test@example.com',
      subject: 'Hello',
      attempts: 3,
      ratio: 0.5,
      urgent: true,
      archived: false,
      replyTo: null,
      tags: ['a', 1, false, null, { nested: 'yes' }, []],
      meta: { headers: { 'x-id': 'abc' }, empty: {} },
    };

    const result = roundTrip(createJob, { job_type: 'email.send', payload });

    expect(result.job_type).toBe('email.send');
    expect(result.payload).toEqual(payload);
  });

  it('writes the same bytes as the expanded protobuf form', () => {
    const plainBytes = createJob.requestSerialize({ payload: { to: 'a', n: 1, ok: true, none: null, list: ['x'] } });
    const expandedBytes = createJob.requestSerialize({
      payload: {
        fields: {
          to: { stringValue: 'a' },
          n: { numberValue: 1 },
          ok: { boolValue: true },
          none: { nullValue: 'NULL_VALUE' },
          list: { listValue: { values: [{ stringValue: 'x' }] } },
        },
      },
    });

    expect(Buffer.compare(plainBytes, expandedBytes)).toBe(0);
  });

  it('still accepts the expanded form used before', () => {
    const result = roundTrip(createJob, {
      payload: { fields: { to: { stringValue: 'test@example.com' }, count: { numberValue: 2 } } },
    });

    expect(result.payload).toEqual({ to: 'test@example.com', count: 2 });
  });

  it('handles an empty object', () => {
    expect(roundTrip(createJob, { payload: {} }).payload).toEqual({});
  });

  it('treats a plain object with a "fields" key as data', () => {
    const payload = { fields: ['name', 'email'] };

    expect(roundTrip(createJob, { payload }).payload).toEqual(payload);
  });
});

describe('google.protobuf.Value and ListValue as plain JSON', () => {
  // protobufjs only lets objects and arrays reach a Value field set directly on a message.
  it.each([
    ['an object', { a: 1, b: [true], c: 'text', d: null }],
    ['an array', [1, 'two', false, null]],
  ])('round-trips %s in a Value field', (_, value) => {
    expect(roundTrip(createJob, { value }).value).toEqual(value);
  });

  it('round-trips null in a Value field', () => {
    expect(roundTrip(createJob, { value: null }).value).toBeNull();
  });

  it('round-trips an array in a ListValue field', () => {
    const list = [1, 'two', true, null, { three: 3 }, [4]];

    expect(roundTrip(createJob, { list }).list).toEqual(list);
  });

  it('still accepts the expanded Value and ListValue forms', () => {
    const result = roundTrip(createJob, {
      value: { stringValue: 'hi' },
      list: { values: [{ numberValue: 1 }, { boolValue: true }] },
    });

    expect(result.value).toBe('hi');
    expect(result.list).toEqual([1, true]);
  });
});

describe('messages without Struct fields', () => {
  it('are not changed', () => {
    const body = { name: 'insomnia', count: 7, tags: ['grpc', 'json'] };

    expect(roundTrip(plain, body)).toEqual(body);
  });
});
