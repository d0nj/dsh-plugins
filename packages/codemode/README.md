# @d0nj/dsh-codemode

Programmatic tool calling for DeepSeek Harness agents.

Instead of one model turn per tool call, the agent writes one TypeScript program that composes its tools.
The plugin is a `ToolExecutor`, so it plugs into the shipped tool registry and delegates every nested call back through the shared execution pipeline:

- each nested call still runs `tools/pre-execute`, approvals, guards, timeouts, `tools/post-execute`, and the durable `tool/ptc-dispatch` log, so the Web transcript keeps its nested call tree;
- programs run on the shipped `ctx.ptcRuntime` (`@deepseek-ai/dsh-ptc-runtime-node`, `per-call` by default) under the session's sandbox policy.

## Why it exists

The shipped `dsh-tool-executor-ptc` inlines a full TypeScript SDK for every visible tool and makes `run_code` the only callable tool.
This plugin keeps the runtime and the pipeline but changes the parts that cost tokens and flexibility:

| | shipped PTC | this plugin |
|---|---|---|
| Prompt cost | every signature inlined, all-or-nothing | `preset: all` (shipped) inlines every bound tool the byte budget allows; `preset: balanced` trades detail for a capability index |
| Tool policy | all-or-nothing | `direct` names stay model-visible tools; `exclude` names leave programs |
| Program globals | `tools` | `tools` and `catalog` |
| Nested-call log | `tool/ptc-dispatch*` | same events, same payloads |

## Install

```bash
dsh plugin --profile <profile> add @d0nj/dsh-codemode
```

Then add the bundle to the profile's `package.json` so its patch applies:

```json
{
  "dsh": { "profile": { "bundles": ["@d0nj/dsh-codemode"] } }
}
```

The bundle patch inserts one `preset-codemode` row configured with `preset: all`. Select the **Codemode** preset for a new session; existing sessions keep the revision they started with.

## Presets

| id | routing | rendering |
|---|---|---|
| `all` | every capability tool runs inside `run_code`; the interaction tools stay directly callable | `full`: detail blocks while the byte budget can still index the tools that follow each one — signature, capability text, argument docs — then index lines for the rest |
| `balanced` | `direct` and `pinned` as you configure them | `hybrid`: detail blocks for direct and pinned tools while the budget allows, index lines for everything else |

All-in means the bound catalog is inlined while the byte budget allows, so the model starts with every signature the budget can host; `catalog.search` remains the route to anything left out. Revert with `preset: balanced`.

`ask_user_question`, `skill`, `subagent` and `subagent_fork` stay directly callable, and they are also reachable from inside a program: the executor rejects only a top-level call that names neither `run_code` nor a tool in `direct`, so a program can `await tools.subagent(...)`. `ask_user_question` adds the ask-user package's own caller rule, which rejects a caller that is not the live root agent or whose agent has subagent origin — not a program.

The cost is the catalog itself: a bound tool inlined with its argument docs costs prompt bytes, so the prompt grows with the profile. `src/prompt.test.ts` pins the all-in case: a 40-tool catalog at the default `maxInlineBytes` renders a detail block per tool, no catalog section, and a completeness claim. Past that, the budget is a cliff, not a gradient: entries are taken in priority order and a detail block is granted only while the tools after it can still be indexed, so the detail sections shrink tool by tool, and a tool can be omitted outright while a later one keeps its detail block; the prompt counts every omission, and `catalog.search` can still find the tool.

## Configuration

| key | default | meaning |
|---|---|---|
| `preset` | `balanced` | `balanced` keeps your `mode`, `direct` and `pinned`; `all` overrides them with the routing above and warns once per key you set whose value differs from the preset's |
| `mode` | `hybrid` | `hybrid` renders detail blocks for direct and pinned tools while the budget can still index the tools that follow, plus a capability index for everything else; `full` renders a detail block per tool while the reserve allows and indexes the rest; `search` inlines none and is search-only |
| `pinned` | `[]` | tool names whose full signature is inlined first; under budget pressure a pinned entry is demoted to an index line |
| `direct` | `["ask_user_question", "skill", "subagent", "subagent_fork"]` | tools that stay directly callable; programs can also call them |
| `exclude` | `[]` | tools programs may not call |
| `maxInlineBytes` | `24000` | UTF-8 byte budget shared by detail blocks and index lines; a tool that cannot fit even as an index line is omitted and counted in the prompt |
| `maxResultChars` | `50000` | per-block character budget for the rendered result and the joined logs; truncated text names a temp file holding the complete text |
| `maxProgramChars` | `65536` | program size limit, checked before the runtime starts |
| `timeoutMs` | `120000` | program timeout forwarded to the runtime |
| `subCallTimeoutMs` | `60000` | positive integer per-call deadline for one nested tool call, never longer than `timeoutMs`; `0` disables the per-call deadline; `ask_user_question` and `exit_plan_mode` are exempt because they block on a human, so the program budget is their only bound |
| `maxSubCallsPerMinute` | `1024` | nested call attempts per minute of resolved timeout |
| `maxParallelSubCalls` | `10` | overlapping nested calls per program |
| `allowAmbientAccess` | `false` | skips the static gate that refuses module imports, the `process` global and direct network calls; a direct filesystem write then bypasses approval, the dispatch record and the diff, so this is unsafe |

### Prompt surface

Every mode opens with a census line: the total, then one bucket per MCP server (`mcp__<server>__<tool>`, where the server name may contain underscores), then every other tool in a final `other tools` count — `43 tools bound; MCP servers: github (3), context7 (2); other tools: 38.` With no MCP server bound it states the total alone: `43 tools bound.` Names inferred from underscores or dashes are not namespaces, so a verb prefix can never split the tools into buckets.

- `hybrid`: `### Directly callable` for direct tools that keep a detail block, `### Pinned signatures` for pinned tools that keep one, then `### Catalog` index lines shaped `- signature — capability text` for everything else; a direct or pinned tool that loses its detail block joins the catalog.
- `full`: the same direct blocks, then `### Full signatures` with detail blocks for the tools that keep one — signature line, the same capability text the index line uses, then one line per documented argument — and `### Catalog` for whatever the budget left as index lines. Past the reserve threshold the detail sections can disappear, leaving only index lines.
- `search`: the census only; signatures come from `catalog.search`.

`full` is the verbose mode, not the cheap one: it prefers a detail block for every tool while the reserve allows, so a catalog that fits the budget costs more prompt bytes than `hybrid` for the same tools.

Index lines carry the description a request is matched against: the first paragraph, capped at 260 characters on a sentence boundary, plus any later sentence starting with `Use this`, `Use when`, `Use for`, `Prefer`, or `Do not use`. A single first sentence is hard-capped at 400 characters and the cue tail at 200 characters beyond the paragraph cap, and a cue sentence that cannot get at least 24 characters of that tail is dropped rather than truncated, so one pathological description cannot consume the section. Each documented argument also gets a `/* first clause */` comment capped at 48 characters. The clean signature stays copy-pasteable, and detail blocks keep the multi-line argument form.

`maxInlineBytes` counts UTF-8 bytes for index lines and detail blocks together, allocated in priority order: direct tools, pinned tools, then everything else. Entries are walked in that order and budget is reserved for the tools after each candidate, so a detail block is granted only when those can still be indexed and a pinned tool under pressure falls back to its index line; a tool can still be dropped entirely when the budget runs out before it, and every dropped tool is counted in the omission line and remains reachable through `catalog.search`. The rules state completeness only when it is true: every tool listed, the listed/total count when the budget omitted some, or that search mode inlines no signatures. An exclusion sentence names only the tools that are actually unreachable.

## Program surface

```ts
const files = await tools.glob({ pattern: 'src/**/*.ts' })
const hits = await catalog.search({ query: 'replace text in file' })
return await tools.edit({ path: 'a.ts', oldText: 'x', newText: 'y' })
```

`catalog.search` matches tool names, capability text, argument names, and argument docs; `catalog.describe` expands one tool's arguments.
A failed nested call rejects with `ToolCallError`: `toolName` names the tool, and `message` opens with a bracketed code.

| code | meaning |
|---|---|
| `UNKNOWN_TOOL` | no bound tool has that name |
| `TOOL_ARGS` | the arguments were rejected, so the tool did not run |
| `APPROVAL_REJECTED` | the user or a policy denied the call |
| `TOOL_TIMEOUT` | the call passed its deadline |
| `TOOL_FAILURE` | the call failed for any other reason, including an aborted run |

A timeout or a denial says nothing about whether the tool exists.
Arguments and results must be lossless JSON.

A successful run still names every nested failure it caught: one line lists the tool names and codes, caps at five, and summarises the rest, so a skipped step cannot disappear because the program handled it.

One refusal happens before the runtime starts: a program that references `import(`, `require(`, the `process` global, `eval(`, `new Function`, `child_process` or a bare `fetch(` fails with `[AMBIENT_ACCESS]`, naming the construct and its line so the fix takes one retry. Use the bound `tools` instead; `allowAmbientAccess` skips the check.

## Limits

A program cannot import modules, reach the filesystem, the network or the process: `run_code` refuses those constructs before the runtime starts, and the refusal names what tripped and where. That gate is a static check, not a security boundary. It skips the contents of strings, comments and template literals and leaves member access such as `obj.process` or `client.fetch(...)` alone, so it reliably stops the accidental, the copy-pasted and the injection-shaped case; a determined program can still evade it with computed member access such as `globalThis['pro' + 'cess']`, and `globalThis.fetch(...)` passes it. The runtime and the session sandbox remain what actually hold the line; a real boundary needs the runtime's import handler or a different execution substrate. `allowAmbientAccess: true` skips the gate entirely, and disabling it is unsafe.

- `per-call` runtime mode gives the program a real Node process inside the OS sandbox: codemode is not itself a confinement boundary, so the session sandbox mode is what limits file and process access.
- Delegation (`subagent`, `subagent_fork`) stays directly callable and is also reachable from inside a program: a program can await one, or fan several out under `Promise.all` within `maxParallelSubCalls`.
- Image results from successful nested tools are attached as real image content parts, up to eight, deduplicated by attachment id in first-appearance order, with a one-line count past the cap. Surfacing is content-only: a program that returns or logs an object shaped like an attachment reference adds no image, so the model never receives a reference the attachment store cannot resolve. Bytes are never inlined into the text.
- When the rendered result or the joined logs are truncated, the complete text is written to a private temp file outside the workspace and named by a `Full output: <path>` line.
- Failure text has runtime stack frames and installer paths removed, including bare frames and paths whose directory names contain spaces; the tool's own message and the user's own paths survive unchanged.
- Presentation is the generic execute card; the nested tree comes from the dispatch events.
