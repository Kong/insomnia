import { afterEach, describe, expect, it, vi } from 'vitest';

import { waitForStreamEnd } from '../wait-for-stream-end';

const createStream = () => {
  const target = new EventTarget();
  const readable = {
    once: (event: string, listener: () => void) => target.addEventListener(event, listener, { once: true }),
    on: (event: string, listener: () => void) => target.addEventListener(event, listener),
  } as unknown as NodeJS.ReadableStream;
  const emit = (event: string) => target.dispatchEvent(new Event(event));
  return { readable, emit };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('waitForStreamEnd', () => {
  it('resolves when the body ends', async () => {
    const { readable, emit } = createStream();
    const settled = waitForStreamEnd(readable);
    emit('end');
    await expect(settled).resolves.toBeUndefined();
  });

  it('resolves when the stream closes without ending', async () => {
    const { readable, emit } = createStream();
    const settled = waitForStreamEnd(readable);
    emit('close');
    await expect(settled).resolves.toBeUndefined();
  });

  it('resolves when the stream errors', async () => {
    const { readable, emit } = createStream();
    const settled = waitForStreamEnd(readable);
    emit('error');
    await expect(settled).resolves.toBeUndefined();
  });

  it('stops waiting after the timeout so a stalled body cannot hold the response back', async () => {
    vi.useFakeTimers();
    const settled = waitForStreamEnd(createStream().readable, 50);

    await vi.advanceTimersByTimeAsync(50);

    await expect(settled).resolves.toBeUndefined();
  });

  it('ignores events that arrive after the first settle', async () => {
    const { readable, emit } = createStream();
    const settled = waitForStreamEnd(readable);
    emit('end');
    emit('error');
    await expect(settled).resolves.toBeUndefined();
  });
});
