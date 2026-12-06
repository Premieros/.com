export async function retryTransientRead<T>(read: () => PromiseLike<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    const failure = error && typeof error === 'object' ? error as { code?: string; message?: string } : {};
    const code = failure.code ?? /^FINANCIAL_REPORT_INCOMPLETE:[a-z_]+:[^:]+:([^:]+)$/.exec(failure.message ?? '')?.[1];
    // One retry for connection/gateway failures only. Do not repeat expensive
    // statement timeouts, authorization failures, or invalid recorded input.
    if (!code || !['502', '503', '504', 'PGRST000', 'PGRST001', 'PGRST002'].includes(code)) throw error;
    await new Promise(resolve => setTimeout(resolve, 250));
    return read();
  }
}
