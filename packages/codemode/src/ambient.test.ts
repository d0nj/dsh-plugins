import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { AMBIENT_ACCESS_CODE, findAmbientAccess, refuseAmbientAccess } from './ambient.js'

const BOUND = ['read', 'write', 'edit', 'grep', 'glob', 'pwsh', 'other']

function refusal(program: string, bound: readonly string[] = BOUND): string {
  try {
    refuseAmbientAccess(program, { bound, allow: false })
  } catch (error) {
    assert.ok(error instanceof Error, 'the refusal is an Error')
    return error.message
  }
  assert.fail(`expected a refusal for: ${program}`)
}

function accepted(program: string): void {
  assert.equal(findAmbientAccess(program), undefined, `the scan accepts: ${program}`)
  assert.doesNotThrow(() => refuseAmbientAccess(program, { bound: BOUND, allow: false }), `the gate accepts: ${program}`)
}

function tripped(program: string): { construct: string; line: number; column: number; snippet: string } {
  const violation = findAmbientAccess(program)
  assert.ok(violation, `expected a refusal for: ${program}`)
  return violation
}

describe('refuseAmbientAccess', () => {
  it('accepts programs that only use the bound tools', () => {
    accepted('const files = await tools.glob({ pattern: "src/**/*.ts" })\nreturn await tools.read({ file_path: files[0] })')
    accepted('return await tools.write({ path: "a.ts", content: "x" })')
    accepted('return await tools.edit({ path: "a.ts", oldText: "x", newText: "y" })')
  })

  it('accepts member access whose property is named process or fetch', () => {
    accepted('const code = response.process')
    accepted('const code = client?.process')
    accepted('const response = await client.fetch({ url })')
    accepted('const response = await client?.fetch({ url })')
  })

  it('accepts identifiers that merely contain a forbidden word', () => {
    accepted('const processResult = preprocess(input)')
    accepted('const fetchCount = prefetchCount + 1')
    accepted('const childProcesses = list.length')
  })

  it('ignores string and comment contents', () => {
    accepted('const message = "await import(\'node:fs\') is gone"')
    accepted('// process.exit(1) used to work\nreturn 1')
    accepted('/* const fs = require("node:fs") */\nreturn 1')
    accepted('const text = "eval( fetch( new Function"')
  })

  it('ignores template literal text while scanning its expressions', () => {
    accepted('const path = `C:/tmp/process/import()`')
    accepted('const path = `${directory}/process/import`')
    assert.equal(tripped('const path = `${await import("node:fs")}`').construct, 'import')
  })

  it('ignores regular expression literals and division', () => {
    accepted('const pattern = /process|fetch\\(/')
    accepted('const ratio = total / count')
    accepted('const stripped = text.replace(/process\\.env/g, "")')
  })

  it('exempts process used as an object key', () => {
    accepted('const values = { process: 1 }')
  })

  it('rejects each forbidden construct with its construct name and position', () => {
    const cases: readonly { code: string; construct: string; line: number; column: number; snippet: string }[] = [
      { code: "await import('node:fs')", construct: 'import', line: 1, column: 7, snippet: "import('node:fs')" },
      { code: "const fs = require('node:fs')", construct: 'require', line: 1, column: 12, snippet: "require('node:fs')" },
      { code: 'process.exit(1)', construct: 'process', line: 1, column: 1, snippet: 'process' },
      { code: "const x = eval('1 + 1')", construct: 'eval', line: 1, column: 11, snippet: "eval('1 + 1')" },
      { code: "const fn = new Function('return 1')", construct: 'function', line: 1, column: 12, snippet: 'new Function' },
      { code: 'const cp = child_process', construct: 'child_process', line: 1, column: 12, snippet: 'child_process' },
      { code: "const response = await fetch('https://example.com')", construct: 'fetch', line: 1, column: 24, snippet: "fetch('https://example.com')" },
      { code: 'const a = 1\nawait import("node:fs")', construct: 'import', line: 2, column: 7, snippet: 'import("node:fs")' },
    ]
    for (const { code, construct, line, column, snippet } of cases) {
      const violation = tripped(code)
      assert.equal(violation.construct, construct, code)
      assert.equal(violation.line, line, `${code} line`)
      assert.equal(violation.column, column, `${code} column`)
      assert.equal(violation.snippet, snippet, `${code} snippet`)
      assert.match(refusal(code), new RegExp(`^\\[${AMBIENT_ACCESS_CODE}\\] `), code)
    }
  })

  it('rejects new Function even when a comment separates the keywords', () => {
    assert.equal(tripped('const fn = new /* gap */ Function("return 1")').construct, 'function')
  })

  it('reports the earliest construct in the program', () => {
    const violation = tripped('process.exit(0)\nawait import("node:fs")')
    assert.equal(violation.construct, 'process')
    assert.equal(violation.line, 1)
  })

  it('teaches the fix and names the bound write tools', () => {
    assert.equal(
      refusal("await import('node:fs')"),
      "[AMBIENT_ACCESS] dynamic import at line 1, column 7: `import('node:fs')` is not available in a program. Use the bound tools — `tools.read`, `tools.write`, `tools.edit`, `tools.grep`, `tools.glob`, `tools.pwsh` — so the call goes through approval and the change is recorded.",
    )
  })

  it('names only the write tools that are actually bound', () => {
    const message = refusal('process.exit(1)', ['read', 'other'])
    assert.match(message, /Use the bound tools — `tools\.read` — so the call goes through approval and the change is recorded\.$/)
    assert.doesNotMatch(message, /tools\.write/)
  })

  it('falls back to the bound tools when none of the write tools is bound', () => {
    const message = refusal("await import('node:fs')", ['other'])
    assert.match(message, /Use the bound tools so the call goes through approval and the change is recorded\.$/)
  })

  it('skips the gate entirely when ambient access is allowed', () => {
    assert.doesNotThrow(() => refuseAmbientAccess("await import('node:fs')", { bound: BOUND, allow: true }))
    assert.doesNotThrow(() => refuseAmbientAccess('process.exit(1)', { bound: [], allow: true }))
  })

  it('leaves computed member access to the runtime, as the README states', () => {
    accepted("const proc = globalThis['pro' + 'cess']")
    accepted("const response = await globalThis.fetch('https://example.com')")
  })
})
