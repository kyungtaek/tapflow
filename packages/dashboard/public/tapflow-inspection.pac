// Optional routing for a dedicated Simulator host with a direct upstream connection.
function FindProxyForURL(url, host) {
  if (host === 'localhost' || host === '::1' || host.indexOf('127.') === 0 || isPlainHostName(host)) {
    return 'DIRECT';
  }
  return 'PROXY 127.0.0.1:49181; DIRECT';
}
