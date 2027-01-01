import { it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { picture, ToolPictures } from './pictures.js';
import { createSessionTools } from './tools.js';
it('passes only image metadata through foreground JavaScript and retains verified bytes for the model', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'image-tool-'));
  const meta = {
    path: '/api/v1/projects/p/attachments/content?path=view-' + 'a'.repeat(64) + '.png',
    width: 5,
    height: 4,
    resized: false,
  };
  const response = {
    success: true,
    contentItems: [
      { type: 'inputText', text: JSON.stringify(meta) },
      { type: 'inputImage', imageUrl: 'data:image/png;base64,aGVsbG8=' },
    ],
  };
  const onImage = vi.fn();
  const tools = createSessionTools({
    mode: 'code-only',
    dynamicTools: [
      {
        name: 'project_image',
        programNamespace: 'media',
        alwaysListed: true,
        inputSchema: { type: 'object' },
        description: 'view',
      },
    ],
    directory: dir,
    dispatch: async () => response,
    onImage,
  });
  await tools.start();
  const run = (name: string, input: Record<string, unknown>) =>
    tools.tools.find((t) => t.name === name)!.execute(input, new AbortController().signal, 'fixture');
  try {
    expect(await run('project_image', {})).toBeInstanceOf(ToolPictures);
    const result = (await run('zana_program', {
      yield_after_ms: null,
      code: 'const x=await tools.project_image({});return [x.width,x.data??null]',
    })) as ToolPictures;
    expect(result.value).toEqual([5, null]);
    expect(result.items[0]?.data).toBe('aGVsbG8=');
    expect(onImage).toHaveBeenCalledTimes(2);
    expect(picture({})).toBeUndefined();
    expect(() =>
      picture({
        ...response,
        contentItems: [response.contentItems[0], { type: 'inputImage', imageUrl: 'https://invalid.test' }],
      }),
    ).toThrow();
  } finally {
    await tools.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
