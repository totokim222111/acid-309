export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 3090;
const BASE_ALLOWED_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

export function studioHost(host = process.env.ACID309_HOST ?? process.env.HOST ?? DEFAULT_HOST) {
  const value = typeof host === 'string' ? host.trim() : '';
  if (!value) throw new RangeError('Host must be a non-empty string.');
  return value;
}

export function studioPort(port = process.env.ACID309_PORT ?? process.env.PORT ?? DEFAULT_PORT) {
  const value = typeof port === 'string' && /^\d+$/.test(port) ? Number(port) : port;
  if (!Number.isInteger(value) || value < 0 || value > 65535) throw new RangeError('Port must be an integer from 0 to 65535.');
  return value;
}

export function allowedHosts(extra = process.env.ACID309_ALLOWED_HOSTS) {
  const list = Array.isArray(extra)
    ? extra
    : typeof extra === 'string'
      ? extra.split(',')
      : [];
  const hosts = new Set(BASE_ALLOWED_HOSTS);
  for (const item of list) {
    const clean = String(item).trim().toLowerCase();
    if (clean) hosts.add(clean);
  }
  return hosts;
}

export function configuredRenderDir() {
  const value = process.env.ACID309_RENDER_DIR?.trim();
  return value || undefined;
}
