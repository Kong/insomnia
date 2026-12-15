/**
 * Resolves once a rejected upgrade's response body is fully received, the stream closes or
 * errors, or the bounded timeout elapses. The WebSocket response pane reads the timeline once,
 * so the response row must not exist before the body's last chunks reach the timeline file.
 */
export const waitForStreamEnd = (stream: NodeJS.ReadableStream, timeoutMs = 1000): Promise<void> =>
  // `Promise.withResolvers` needs the es2024 lib, which this project's tsconfig does not enable.
  new Promise(resolve => {
    let settled = false;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    stream.once('end', finish);
    stream.once('close', finish);
    // Persistent: a late `error` with no listener would throw out of the main process, and the
    // listener dies with the stream once the response is built.
    stream.on('error', finish);
  });
