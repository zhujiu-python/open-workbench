// Internal main-process helper for WebContents created and owned by this app.
// It never enables a debugger port, sends network commands, or exposes CDP to a page.
const leases = new WeakMap();
const failure = (code, message) => Object.assign(new Error(message), { code });

/** Temporarily simulate an active page while an owned driver performs native input. */
export async function withOwnedInputFocus(parameters, operation) {
  const wc = parameters?.webContents;
  const client = wc?.debugger;
  const requestedDeadline = typeof parameters?.deadline === 'string' ? Date.parse(parameters.deadline) : parameters?.deadline;
  const deadline = Math.min(requestedDeadline ?? Infinity, Date.now() + 30000);
  if (!wc || wc.isDestroyed() || !client || typeof operation !== 'function') throw failure('VIDEO_INPUT_UNAVAILABLE', '账号网页输入不可用。');
  if (parameters.signal?.aborted || !Number.isFinite(deadline) || Date.now() >= deadline) throw failure('VIDEO_INPUT_ABORTED', '网页输入已取消或超过期限。');
  if (leases.has(wc) || client.isAttached()) throw failure('VIDEO_INPUT_BUSY', '账号网页已有调试或输入操作，请结束后再试。');

  const controller = new AbortController(), record = {};
  let owned = false, pending, abortListener;
  leases.set(wc, record);
  const abort = cause => { if (!controller.signal.aborted) controller.abort(cause); };
  const detached = () => { owned = false; abort(failure('VIDEO_INPUT_DETACHED', '网页输入连接已断开；不会重复发送。')); };
  const upstreamAbort = () => abort(failure('VIDEO_INPUT_ABORTED', '网页输入已取消。'));
  const timer = setTimeout(() => abort(failure('VIDEO_INPUT_TIMEOUT', '网页输入已超过期限。')), Math.max(1, deadline - Date.now()));
  parameters.signal?.addEventListener('abort', upstreamAbort, { once: true });
  const aborted = new Promise((_, reject) => {
    abortListener = () => reject(controller.signal.reason);
    controller.signal.addEventListener('abort', abortListener, { once: true });
  });
  // An abort before the first Promise.race must still have a rejection handler.
  aborted.catch(() => {});
  const wait = promise => Promise.race([promise, aborted]);
  const check = () => {
    if (controller.signal.aborted) throw controller.signal.reason;
    if (wc.isDestroyed() || !owned || !client.isAttached()) throw failure('VIDEO_INPUT_DETACHED', '网页输入连接已断开；不会重复发送。');
  };
  try {
    if (parameters.signal?.aborted) upstreamAbort();
    if (controller.signal.aborted) throw controller.signal.reason;
    client.on('detach', detached);
    client.attach('1.3'); owned = true;
    await wait(client.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }));
    check();
    pending = Promise.resolve().then(() => {
      check();
      return operation({ ...parameters, signal: controller.signal, deadline });
    });
    // If a timed-out driver has an outstanding operation, keep the WC reserved
    // until it settles. A later request must not race its delayed DOM operation.
    pending.finally(() => { if (leases.get(wc) === record) leases.delete(wc); }).catch(() => {});
    return await wait(pending);
  } finally {
    clearTimeout(timer);
    parameters.signal?.removeEventListener('abort', upstreamAbort);
    controller.signal.removeEventListener('abort', abortListener);
    if (owned && !wc.isDestroyed() && client.isAttached()) {
      let cleanupTimer;
      try {
        await Promise.race([
          client.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false }),
          new Promise(resolve => { cleanupTimer = setTimeout(resolve, 500); }),
        ]);
      } catch { /* Detach also discards this connection's emulation state. */ }
      finally { clearTimeout(cleanupTimer); }
      // An external detach can be followed by another client attaching while
      // reset was pending. The detach listener relinquishes our ownership.
      if (owned && !wc.isDestroyed() && client.isAttached()) { owned = false; try { client.detach(); } catch {} }
    }
    client.removeListener('detach', detached);
    if (!pending && leases.get(wc) === record) leases.delete(wc);
  }
}
