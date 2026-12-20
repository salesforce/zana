import { beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '@zana-ai/zcc-desktop-contract';
import { bindIpcCtx } from '../ctx.js';
import { registerPersonasIpc } from '../personas.js';

const { handlers, confirm } = vi.hoisted(() => ({ handlers: new Map<string, Function>(), confirm: vi.fn() }));
vi.mock('electron', () => ({ BrowserWindow: {}, dialog: { showMessageBox: confirm } }));
vi.mock('../shared-product-registration.js', () => ({
  safeProductHandle: vi.fn(),
  productHandle: (channel: string, handler: Function) => handlers.set(channel, handler)
}));
const saveUser = vi.fn();
const squad = { id: 'dev', name: 'Dev', slots: [], autonomy: 'autonomous', source: 'user' };
beforeEach(() => {
  vi.clearAllMocks();
  const emitter = { on: vi.fn() };
  bindIpcCtx({ teams: { ...emitter, saveUser, list: () => [squad] },
    personas: emitter, quickPrompts: emitter, promptRegistry: emitter } as never);
  registerPersonasIpc();
});

it('confirms elevated policy changes in main and never saves on dismissal', async () => {
  const save = handlers.get(IPC.teams.save)!;
  confirm.mockResolvedValueOnce({ response: 1 });
  expect(await save({ ...squad, autonomy: 'full-yolo' })).toMatchObject({ code: 'CANCELED' });
  expect(saveUser).not.toHaveBeenCalled();
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ defaultId: 1, cancelId: 1 }));
  confirm.mockResolvedValueOnce({ response: 0 });
  expect(await save({ ...squad, id: 'copy' })).toMatchObject({ ok: true });
  expect(saveUser).toHaveBeenCalledTimes(1);
});

it('keeps existing consent and permits a downgrade without a new prompt', async () => {
  const save = handlers.get(IPC.teams.save)!;
  await save(squad);
  await save({ ...squad, autonomy: 'supervised' });
  expect(saveUser).toHaveBeenCalledTimes(2);
  expect(confirm).not.toHaveBeenCalled();
});
