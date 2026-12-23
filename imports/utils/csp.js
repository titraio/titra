// Only HTTPS host sources are accepted; a bare host is shorthand for a script source.
// Wildcards are restricted to image/connect sources, never executable scripts.
function parseCspAllowedOrigins(value) {
  if (typeof value !== 'string' || value.length > 10000) {
    throw new Error('Invalid CSP allowlist')
  }
  const sources = new Map()
  const pattern = /^(?:(script|image|connect)\s+)?(?:https:\/\/)?(\*\.)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)(?::([0-9]{1,5}))?\/?$/i
  for (const line of value.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean)) {
    const match = pattern.exec(line)
    if (!match) {
      throw new Error('Invalid CSP source')
    }
    const [, directive = 'script', wildcard = '', hostname, port] = match
    const type = directive.toLowerCase()
    if ((wildcard && type === 'script') || hostname.length > 253 || (port && (Number(port) < 1 || Number(port) > 65535))) {
      throw new Error('Invalid CSP source')
    }
    const origin = `https://${wildcard}${hostname.toLowerCase()}${port ? `:${Number(port)}` : ''}`
    sources.set(`${type} ${origin}`, { type, origin })
  }
  return [...sources.values()]
}

function applyCspAllowedOrigins(value, contentPolicy) {
  // Parse the entire value first so an invalid line cannot leave a partial policy.
  for (const { type, origin } of parseCspAllowedOrigins(value)) {
    if (type === 'script') contentPolicy.allowScriptOrigin(origin)
    else if (type === 'image') contentPolicy.allowImageOrigin(origin)
    else contentPolicy.allowConnectOrigin(origin)
  }
}

export { parseCspAllowedOrigins, applyCspAllowedOrigins }
