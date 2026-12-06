// A module under test that asks for the builtin `process` each way and reads one variable through it.
import importedProcess, { env as importedEnv } from 'node:process'

// biome-ignore lint/style/useNodejsImportProtocol: the bare name is one of the ways asked about.
const requiredBare = require('process') as NodeJS.Process
const requiredNode = require('node:process') as NodeJS.Process

const NAME = 'PROVINO_FIXTURE_VALUE'

export function readings(): Record<string, string> {
  return {
    "require('process')": String(requiredBare.env[NAME]),
    "require('node:process')": String(requiredNode.env[NAME]),
    "import process from 'node:process'": String(importedProcess.env[NAME]),
    "import { env } from 'node:process'": String(importedEnv[NAME]),
  }
}

export function identities(): Record<string, boolean> {
  return {
    "require('process')": requiredBare === process,
    "require('node:process')": requiredNode === process,
    "import process from 'node:process'": importedProcess === process,
  }
}
