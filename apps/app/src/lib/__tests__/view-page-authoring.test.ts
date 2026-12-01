import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiJson } from '../fetch-with-app-surface.js';
import {
  createAuthoredViewPage,
  getAuthoredViewPage,
  launchViewPageBuild,
  listAuthoredViewPages
} from '../view-page-authoring.js';

const { executionOptions, get } = vi.hoisted(() => ({
  executionOptions: vi.fn(),
  get: vi.fn()
}));
vi.mock('../product-client.js', () => ({
  product: { config: { get }, threads: { executionOptions } }
}));
vi.mock('../fetch-with-app-surface.js', () => ({ apiJson: vi.fn() }));
const page = {
  pluginId: 'desk-1234',
  name: 'Desk',
  projectId: 'project',
  revision: 'one',
  starterRevision: 'one',
  builderTarget: { port: 18996, instanceId: 'fixture' }
};
beforeEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.mocked(apiJson).mockResolvedValue(page);
  executionOptions.mockResolvedValue({
    providers: [
      { id: 'other', available: true },
      { id: 'codex', available: true }
    ]
  });
  get.mockResolvedValue({ defaultHarness: 'codex' });
});
describe('view page authoring', () => {
  it('uses the product API for creation, list and lookup', async () => {
    await createAuthoredViewPage('Desk', 'stable');
    expect(apiJson).toHaveBeenCalledWith('/view-pages', {
      method: 'POST',
      body: '{"name":"Desk","requestId":"stable"}'
    });
    vi.mocked(apiJson).mockResolvedValueOnce({ pages: [page] });
    expect(await listAuthoredViewPages()).toEqual([page]);
    await getAuthoredViewPage('a/b');
    expect(apiJson).toHaveBeenLastCalledWith('/view-pages/a%2Fb');
  });
  it('sends the original request and stable nonce to the host-owned build action', async () => {
    const receipt = { threadId: 't2', baseline: 'one' };
    vi.mocked(apiJson).mockResolvedValueOnce(page).mockResolvedValueOnce(receipt);
    await expect(launchViewPageBuild(page, 'Group by owner', 'create', 'Sales', 'nonce')).resolves.toEqual(
      receipt
    );
    expect(apiJson).toHaveBeenLastCalledWith('/view-pages/desk-1234/build', {
      method: 'POST',
      body: JSON.stringify({
        launchId: 'nonce',
        mode: 'create',
        request: 'Group by owner',
        view: 'Sales',
        providerId: 'codex'
      })
    });
  });
  it('honors the configured provider on edits and surfaces host failures', async () => {
    get.mockResolvedValue({ defaultThreadProviderId: 'other', defaultHarness: 'codex' });
    vi.mocked(apiJson).mockResolvedValueOnce(page).mockRejectedValueOnce(Error('another build'));
    await expect(launchViewPageBuild(page, 'Change heading', 'edit', undefined, 'nonce')).rejects.toThrow(
      'another build'
    );
    expect(apiJson).toHaveBeenLastCalledWith(
      '/view-pages/desk-1234/build',
      expect.objectContaining({ body: expect.stringContaining('"providerId":"other"') })
    );
  });
  it('stops before launch if the project changed, no provider is connected or the request is empty', async () => {
    await expect(launchViewPageBuild(page, '  ', 'create')).rejects.toThrow('Describe');
    vi.mocked(apiJson).mockResolvedValueOnce({ ...page, projectId: 'another' });
    await expect(launchViewPageBuild(page, 'build it', 'create')).rejects.toThrow('project changed');
    executionOptions.mockResolvedValue({ providers: [{ id: 'old', available: false }] });
    await expect(launchViewPageBuild(page, 'build it', 'create')).rejects.toThrow('Connect an agent provider');
    expect(apiJson).not.toHaveBeenCalledWith('/view-pages/desk-1234/build', expect.anything());
  });
});
