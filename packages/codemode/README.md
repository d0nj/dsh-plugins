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
| Prompt cost | every signature inlined | `hybrid` (default) keeps a capability index with per-argument docs, plus full blocks for direct and pinned tools |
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

The bundle patch inserts one `preset-codemode` row configured with `mode: hybrid`. Select the **Codemode** preset for a new session; existing sessions keep the revision they started with.

## Configuration

| key | default | meaning |
|---|---|---|
| `mode` | `hybrid` | `hybrid` inlines blocks for direct and pinned tools plus a capability index for everything else, `full` inlines a block per tool while the budget allows and indexes the rest, `search` inlines none and is search-only |
| `pinned` | `[]` | tool names whose full signature is inlined first; under budget pressure a pinned entry is demoted to an index line |
| `direct` | `["ask_user_question", "skill", "subagent", "subagent_fork"]` | tools that stay directly callable |
| `exclude` | `[]` | tools programs may not call |
| `maxInlineBytes` | `24000` | UTF-8 byte budget shared by detail blocks and index lines; tools that do not fit are omitted and counted in the prompt |
| `maxResultChars` | `50000` | rendered result budget |
| `maxProgramChars` | `65536` | program size limit, checked before the runtime starts |
| `timeoutMs` | `120000` | program timeout forwarded to the runtime |
| `subCallTimeoutMs` | `60000` | positive integer per-call deadline for one nested tool call, never longer than `timeoutMs`; `0` disables the per-call deadline |
| `maxSubCallsPerMinute` | `1024` | nested call attempts per minute of resolved timeout |
| `maxParallelSubCalls` | `10` | overlapping nested calls per program |

### Prompt surface

Every mode opens with a census line: the total, then one bucket per MCP server (`mcp__<server>__<tool>`, where the server name may contain underscores), then every other tool in a final `other tools` count — `43 tools bound; MCP servers: github (3), context7 (2); other tools: 38.` With no MCP server bound it states the total alone: `43 tools bound.` Names inferred from underscores or dashes are not namespaces, so a verb prefix can never split the tools into buckets.

- `hybrid`: `### Directly callable` when direct tools are bound, `### Pinned signatures` when pinned tools are bound, then `### Catalog` index lines shaped `- signature — capability text`.
- `full`: the same direct blocks, then `### Full signatures` with one block per tool — signature line, the same capability text the index line uses, then one line per documented argument — and `### Catalog` for whatever the budget left as index lines.
- `search`: the census only; signatures come from `catalog.search`.

`full` is the verbose mode, not the cheap one: it renders one block per tool wherever the budget allows, so it costs more prompt bytes than `hybrid` for the same catalog.

Index lines carry the description a request is matched against: the first paragraph, capped at 260 characters on a sentence boundary, plus any later sentence starting with `Use this`, `Use when`, `Use for`, `Prefer`, or `Do not use`. A single first sentence is hard-capped at 400 characters and the cue tail at 200 characters beyond the paragraph cap, and a cue sentence that cannot get at least 24 characters of that tail is dropped rather than truncated, so one pathological description cannot consume the section. Each documented argument also gets a `/* first clause */` comment capped at 48 characters. The clean signature stays copy-pasteable, and detail blocks keep the multi-line argument form.

`maxInlineBytes` counts UTF-8 bytes for index lines and detail blocks together, allocated in priority order: direct tools, pinned tools, then everything else. A detail block is inlined only when every remaining tool can still be indexed inside the budget, so a pinned tool under pressure falls back to its index line and capability text is never traded for argument docs. A tool that does not fit even as an index line is omitted, and the prompt states how many were omitted and that `catalog.search` will find them. The rules state completeness only when it is true: every tool listed, the listed/total count when the budget omitted some, or that search mode inlines no signatures. An exclusion sentence names only the tools that are actually unreachable.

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

## Limits

- `per-call` runtime mode gives the program a real Node process inside the OS sandbox: codemode is not itself a confinement boundary, so the session sandbox mode is what limits file and process access.
- Delegation (`subagent`, `subagent_fork`) stays directly callable: a program can await one, but nested calls are exclusive, so there is no fan-out from a single program.
- Image results from nested tools are not attached in this version.
- Presentation is the generic execute card; the nested tree comes from the dispatch events.
