// Replace the example hostname with the approved QA endpoints for this agent.
function FindProxyForURL(url, host) {
  if (host.toLowerCase() === "qa-api.example.test") {
    return "PROXY 127.0.0.1:49181; DIRECT";
  }
  return "DIRECT";
}
