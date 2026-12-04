#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

async function read(relativePath) {
  return readFile(resolve(ROOT, relativePath), 'utf8')
}

function matchVersion(pattern, text, label, flags = 'm') {
  const match = text.match(new RegExp(pattern, flags))
  if (match === null) throw new Error(`Unable to read ${label} version`)
  return match[1]
}

export async function checkVersionConsistency(root = ROOT) {
  const readFrom = relativePath => readFile(resolve(root, relativePath), 'utf8')
  const [packageText, serverText, demoText, mcpText, citationText, pythonText] = await Promise.all([
    readFrom('package.json'),
    readFrom('server.json'),
    readFrom('src/demo-server.ts'),
    readFrom('src/mcp/server.ts'),
    readFrom('CITATION.cff'),
    readFrom('sdk/python/pyproject.toml'),
  ])
  const versions = {
    npm: JSON.parse(packageText).version,
    mcpRegistry: JSON.parse(serverText).version,
    demo: matchVersion("const DEMO_VERSION = '([^']+)'", demoText, 'demo'),
    mcpServer: matchVersion("const MCP_SERVER_VERSION = '([^']+)'", mcpText, 'MCP server'),
    citation: matchVersion('^version:\\s*([^\\s]+)', citationText, 'citation'),
    python: matchVersion('^version\\s*=\\s*"([^"]+)"', pythonText, 'Python'),
  }
  const unique = [...new Set(Object.values(versions))]
  if (unique.length !== 1) {
    throw new Error(`Version mismatch: ${JSON.stringify(versions)}`)
  }
  return { version: unique[0], versions }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await checkVersionConsistency()
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}
