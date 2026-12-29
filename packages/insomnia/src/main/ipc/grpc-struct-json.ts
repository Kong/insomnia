import { type IConversionOptions, type Message, type Type, wrappers } from 'protobufjs';

// protobufjs (used by @grpc/proto-loader) maps google.protobuf.Struct, Value and ListValue to their
// raw message shape, e.g. { fields: { to: { stringValue: 'a' } } }. The canonical ProtoJSON form is
// plain JSON: a Struct is an object, a ListValue is an array and a Value is any JSON value.
// These wrappers let request bodies use plain JSON and turn responses back into plain JSON.
// The old expanded form is still accepted in request bodies so existing requests keep working.

const VALUE_KINDS = ['nullValue', 'numberValue', 'stringValue', 'boolValue', 'structValue', 'listValue'];

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isExpandedValue = (value: unknown) => {
  if (!isPlainObject(value)) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length === 1 && VALUE_KINDS.includes(keys[0]);
};

const isExpandedStruct = (value: Record<string, unknown>) => {
  const keys = Object.keys(value);
  return (
    keys.length === 1 &&
    keys[0] === 'fields' &&
    isPlainObject(value.fields) &&
    Object.values(value.fields).every(isExpandedValue)
  );
};

// Turns a plain JSON value into the expanded google.protobuf.Value shape. Values already in the
// expanded shape are kept as they are.
const toExpandedValue = (value: unknown): unknown => {
  if (isExpandedValue(value)) {
    return value;
  }
  if (value === null || value === undefined) {
    return { nullValue: 'NULL_VALUE' };
  }
  if (typeof value === 'number') {
    return { numberValue: value };
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (typeof value === 'boolean') {
    return { boolValue: value };
  }
  if (Array.isArray(value)) {
    return { listValue: { values: value.map(toExpandedValue) } };
  }
  return { structValue: { fields: mapValues(value as Record<string, unknown>) } };
};

const mapValues = (object: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(object).map(([key, value]) => [key, toExpandedValue(value)]));

// Inside a wrapper, `this` is the message Type with its original (unwrapped) fromObject and toObject.
// protobufjs checks that a message field holds an object before it calls the nested type, so the
// Struct and ListValue wrappers expand their whole content instead of relying on the Value wrapper.
wrappers['.google.protobuf.Struct'] = {
  fromObject(this: Type, object: Record<string, any>) {
    if (object instanceof this.ctor || !isPlainObject(object) || isExpandedStruct(object)) {
      return this.fromObject(object);
    }
    return this.fromObject({ fields: mapValues(object) });
  },
  toObject(this: Type, message: Message, options?: IConversionOptions) {
    return this.toObject(message, options).fields ?? {};
  },
};

// A Value field set directly on a message can take a plain object or array here. Plain strings,
// numbers and booleans are rejected by protobufjs before this wrapper runs.
wrappers['.google.protobuf.Value'] = {
  fromObject(this: Type, object: Record<string, any>) {
    if (object instanceof this.ctor) {
      return this.fromObject(object);
    }
    return this.fromObject(toExpandedValue(object) as Record<string, any>);
  },
  toObject(this: Type, message: Message, options?: IConversionOptions) {
    const object = this.toObject(message, options);
    const kind = VALUE_KINDS.find(key => object[key] !== undefined);
    if (!kind || kind === 'nullValue') {
      return null;
    }
    return object[kind];
  },
};

wrappers['.google.protobuf.ListValue'] = {
  fromObject(this: Type, object: Record<string, any>) {
    if (Array.isArray(object)) {
      return this.fromObject({ values: object.map(toExpandedValue) });
    }
    return this.fromObject(object);
  },
  toObject(this: Type, message: Message, options?: IConversionOptions) {
    return this.toObject(message, options).values ?? [];
  },
};
