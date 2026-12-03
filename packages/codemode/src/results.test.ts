import assert from 'node:assert/strict'
import { readFile, unlink } from 'node:fs/promises'
import { describe, it } from 'node:test'

import type { ContentBlock } from '@deepseek-ai/dsh-llm'

import {
  MAX_SURFACED_IMAGES,
  capImages,
  formatCaughtFailures,
  formatWithheldImages,
  imageBlocks,
  imagesFromContent,
  redactRuntimeFrames,
  renderJsonValue,
  spillText,
  spillTruncatedText,
} from './results.js'
import type { RunCodeImage } from './results.js'

const IMAGE: RunCodeImage = {
  attachmentId: 'sha256:abc',
  mediaType: 'image/png',
  bytes: 12,
  width: 4,
  height: 3,
}

function imageBlock(attachmentId: string): ContentBlock {
  return {
    type: 'image',
    attachment: {
      attachmentId,
      mediaType: 'image/png',
      bytes: 12,
      width: 4,
      height: 3,
    },
  } as unknown as ContentBlock
}

describe('imagesFromContent', () => {
  it('keeps only image blocks and preserves their order', () => {
    const content: ContentBlock[] = [{ type: 'text', text: 'first' }, imageBlock('a'), { type: 'text', text: 'last' }, imageBlock('b')]
    assert.deepEqual(imagesFromContent(content).map(image => image.attachmentId), ['a', 'b'])
  })

  it('passes over a malformed image block instead of throwing', () => {
    const malformed = { type: 'image', attachment: { attachmentId: 'a' } } as unknown as ContentBlock
    assert.deepEqual(imagesFromContent([malformed]), [])
  })
})

describe('capImages', () => {
  it('surfaces the first eight images and counts the rest', () => {
    const images = Array.from({ length: MAX_SURFACED_IMAGES + 3 }, (_, index) => ({ ...IMAGE, attachmentId: `id-${index}` }))
    const capped = capImages(images)
    assert.equal(capped.images.length, MAX_SURFACED_IMAGES)
    assert.equal(capped.images[0]?.attachmentId, 'id-0')
    assert.equal(capped.withheld, 3)
  })

  it('withholds nothing below the cap', () => {
    assert.equal(capImages([IMAGE]).withheld, 0)
  })
})

describe('imageBlocks', () => {
  it('emits a real image content part carrying the attachment reference', () => {
    const blocks = imageBlocks([IMAGE])
    assert.deepEqual(blocks, [{
      type: 'image',
      attachment: {
        attachmentId: 'sha256:abc',
        mediaType: 'image/png',
        bytes: 12,
        width: 4,
        height: 3,
      },
    }])
  })
})

describe('formatCaughtFailures', () => {
  it('is empty when nothing was caught', () => {
    assert.equal(formatCaughtFailures([]), '')
  })

  it('names one failure with its code and count', () => {
    assert.equal(formatCaughtFailures([{ name: 'read_image', code: 'TOOL_ARGS' }]), 'Caught nested failure (1): read_image [TOOL_ARGS].')
  })

  it('lists failures in settlement order', () => {
    assert.equal(
      formatCaughtFailures([{ name: 'a', code: 'TOOL_ARGS' }, { name: 'b', code: 'TOOL_TIMEOUT' }]),
      'Caught nested failures (2): a [TOOL_ARGS], b [TOOL_TIMEOUT].',
    )
  })

  it('caps the list and summarises the remainder', () => {
    const failures = Array.from({ length: 8 }, (_, index) => ({ name: `tool-${index}`, code: 'TOOL_FAILURE' }))
    const text = formatCaughtFailures(failures)
    assert.match(text, /^Caught nested failures \(8\): tool-0 \[TOOL_FAILURE\], tool-1 \[TOOL_FAILURE\], tool-2 \[TOOL_FAILURE\], tool-3 \[TOOL_FAILURE\], tool-4 \[TOOL_FAILURE\], and 3 more\.$/u)
    assert.doesNotMatch(text, /tool-5/u)
  })
})

describe('formatWithheldImages', () => {
  it('uses the singular for one image', () => {
    assert.equal(formatWithheldImages(1), '1 image was withheld from this result.')
  })

  it('uses the plural for several images', () => {
    assert.equal(formatWithheldImages(3), '3 images were withheld from this result.')
  })
})

describe('redactRuntimeFrames', () => {
  const INSTALLER = String.raw`C:\Users\testuser\AppData\Local\Programs\DeepSeek Harness\resources\app.asar`
  const NODE_FRAME = '    at processTicksAndRejections (node:internal/process/task_queues:95:5)'
  const FRAME = 'at bindingFailure (file:///C:/Users/testuser/AppData/Local/Programs/DeepSeek%20Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-ptc-runtime-node/lib/process.js:1074:22)'
  const TOOL_MESSAGES = ['cannot read "src/x.ts": not found', 'cannot read "D:/proj/src/x.ts"', 'at index 3', 'at "src/a.ts"']

  function assertNoInstallerLeak(text: string): void {
    assert.doesNotMatch(text, /app\.asar/u, 'the archive path is gone')
    assert.doesNotMatch(text, /DeepSeek/u, 'the installer directory name is gone')
    assert.doesNotMatch(text, /testuser/u, 'the home directory segment is gone')
  }

  it('strips an installer stack frame and keeps the exception head', () => {
    assert.equal(redactRuntimeFrames(`TypeError: boom\n    ${FRAME}\n${NODE_FRAME}`), `TypeError: boom\n${NODE_FRAME}`)
  })

  it('leaves every tool message byte-identical when no frame is present', () => {
    for (const message of TOOL_MESSAGES) assert.equal(redactRuntimeFrames(message), message, `${message} survives unchanged`)
  })

  it('strips an inline frame while keeping a tool message on the same line', () => {
    assert.equal(redactRuntimeFrames(`cannot read "src/x.ts": not found ${FRAME}`), 'cannot read "src/x.ts": not found')
  })

  it('strips an asynchronous installer frame', () => {
    assert.equal(redactRuntimeFrames(`boom\n    at async bindingFailure (file:///C:/Users/testuser/AppData/Local/Programs/DeepSeek%20Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-ptc-runtime-node/lib/process.js:1074:22)`), 'boom')
  })

  it('strips a bare anonymous runtime frame', () => {
    assert.equal(redactRuntimeFrames('boom\n    at Object.<anonymous>'), 'boom')
  })

  it('collapses the blank lines left by removed frames', () => {
    assert.equal(redactRuntimeFrames(`boom\n\n    ${FRAME}\n    ${FRAME}\n\nend`), 'boom\n\nend')
  })

  it('does not touch text that has no runtime frame', () => {
    const text = 'code run failed (exception): [TOOL_FAILURE] read: no such file'
    assert.equal(redactRuntimeFrames(text), text)
  })

  it('strips a bare frame whose path contains spaces', () => {
    const redacted = redactRuntimeFrames(`Error: boom\n    at ${INSTALLER}\\dsh\\node_modules\\@deepseek-ai\\dsh-ptc-runtime-node\\lib\\process.js:1:2`)
    assert.equal(redacted, 'Error: boom')
    assertNoInstallerLeak(redacted)
  })

  it('strips a bare frame whose path has no spaces', () => {
    const redacted = redactRuntimeFrames('Error: boom\n    at C:\\machines\\app.asar\\dsh\\x.js:1:2')
    assert.equal(redacted, 'Error: boom')
    assertNoInstallerLeak(redacted)
  })

  it('leaves a public npm scope path in a tool message byte-identical', () => {
    const message = 'cannot read "D:/proj/node_modules/@deepseek-ai/dsh-tools/package.json": not found'
    assert.equal(redactRuntimeFrames(message), message)
  })

  it('leaves a public npm scope stack frame byte-identical', () => {
    const text = 'TypeError: boom\n    at load (D:\\proj\\node_modules\\@deepseek-ai\\mylib\\index.js:1:2)'
    assert.equal(redactRuntimeFrames(text), text)
  })

  it('strips an installer frame that carries the npm scope', () => {
    const frame = String.raw`    at process.js (C:\Users\testuser\AppData\Local\Programs\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-ptc-runtime-node\lib\process.js:1074:22)`
    const redacted = redactRuntimeFrames(`TypeError: boom\n${frame}`)
    assert.equal(redacted, 'TypeError: boom')
    assertNoInstallerLeak(redacted)
  })

  it('strips a bare app.asar path with no installer directory', () => {
    const redacted = redactRuntimeFrames('Error: boom\n    at D:\\x\\app.asar\\y.js:1:2')
    assert.equal(redacted, 'Error: boom')
    assertNoInstallerLeak(redacted)
  })

  it('strips a scope path owned by the Harness plugin tree', () => {
    const frame = '    at load (~/.dsh/plugins/node_modules/@deepseek-ai/mylib/index.js:1:2)'
    const quoted = 'cannot read "~/.dsh/plugins/node_modules/@deepseek-ai/mylib/index.js": not found'
    assert.equal(redactRuntimeFrames(`TypeError: boom\n${frame}`), 'TypeError: boom')
    const redacted = redactRuntimeFrames(quoted)
    assert.equal(redacted, 'cannot read "": not found')
    assert.doesNotMatch(redacted, /@deepseek-ai/u, 'the plugin-tree scope is gone')
  })

  it('strips an asynchronous bare frame', () => {
    const redacted = redactRuntimeFrames(`Error: boom\n    at async ${INSTALLER}\\dsh\\x.js:1:2`)
    assert.equal(redacted, 'Error: boom')
    assertNoInstallerLeak(redacted)
  })

  it('strips a module-not-found message that names the installer path', () => {
    const redacted = redactRuntimeFrames(`Error: boom\nCannot find module '${INSTALLER}\\dsh\\node_modules\\@deepseek-ai\\dsh-ptc-runtime-node\\lib\\process.js'`)
    assert.equal(redacted, "Error: boom\nCannot find module ''")
    assertNoInstallerLeak(redacted)
  })

  it('empties a double-quoted installer path without touching the text around it', () => {
    const redacted = redactRuntimeFrames(`load failed: {"module":"${INSTALLER}\\dsh\\x.js"}`)
    assert.equal(redacted, 'load failed: {"module":""}')
    assertNoInstallerLeak(redacted)
  })

  it('strips every installer frame in a multi-frame stack', () => {
    const text = [
      'Error: boom',
      `    at ${INSTALLER}\\dsh\\a.js:1:2`,
      `    at async bindingFailure (file:///C:/Users/testuser/AppData/Local/Programs/DeepSeek%20Harness/resources/app.asar/dsh/b.js:3:4)`,
      '    at C:\\machines\\app.asar\\dsh\\c.js:5:6',
      NODE_FRAME,
    ].join('\n')
    const redacted = redactRuntimeFrames(text)
    assert.equal(redacted, `Error: boom\n${NODE_FRAME}`)
    assertNoInstallerLeak(redacted)
  })

  it('keeps the tool message when a bare frame shares its line', () => {
    const message = 'cannot read "src/x.ts": not found'
    const redacted = redactRuntimeFrames(`${message}    at ${INSTALLER}\\dsh\\x.js:1:2`)
    assert.equal(redacted, message)
    assertNoInstallerLeak(redacted)
  })

  it('leaves each tool message byte-identical when a bare frame follows on its own line', () => {
    for (const message of TOOL_MESSAGES) {
      const redacted = redactRuntimeFrames(`${message}\n    at ${INSTALLER}\\dsh\\x.js:1:2`)
      assert.equal(redacted, message, `${message} survives a following frame`)
      assertNoInstallerLeak(redacted)
    }
  })
})

describe('renderJsonValue', () => {
  it('renders a string value verbatim and an object as indented JSON', () => {
    assert.equal(renderJsonValue('plain'), 'plain')
    assert.equal(renderJsonValue({ a: 1 }), '{\n  "a": 1\n}')
  })
})

describe('spillTruncatedText', () => {
  it('writes nothing when the text fits', async () => {
    assert.equal(await spillTruncatedText('short', 100, 'result'), undefined)
    assert.equal(await spillTruncatedText('short', 0, 'result'), undefined)
  })

  it('writes the complete untruncated text and returns a unique path', async () => {
    const text = 'x'.repeat(5_000)
    const first = await spillTruncatedText(text, 100, 'result')
    const second = await spillTruncatedText(text, 100, 'result')
    assert.ok(first !== undefined)
    assert.ok(second !== undefined)
    assert.notEqual(first, second)
    try {
      assert.equal(await readFile(first, 'utf8'), text)
      assert.ok(!first.startsWith(process.cwd()), 'the spill file is outside the workspace')
    } finally {
      await unlink(first).catch(() => {})
      await unlink(second).catch(() => {})
    }
  })

  it('fails silently when the filesystem refuses the write', async () => {
    assert.equal(await spillText('x', 'x'.repeat(300)), undefined)
  })
})
