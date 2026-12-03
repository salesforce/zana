export type AssetOrganization = { id: string; name: string; role: 'owner' | 'admin' | 'operator' | 'viewer' };
export type AssetProject = {
  id: string;
  organizationId: string;
  name: string;
  localId: string | null;
  canManage: boolean;
  canWrite: boolean;
};
export type AssetCatalog = { accountId: string; organizations: AssetOrganization[]; projects: AssetProject[] };
export type AssetDirectory = {
  folders: Array<{ path: string; name: string }>;
  files: Array<{ id: string; path: string; version: number; byteCount: number }>;
  uploadLimits: { inlineBytes: number; maxFileBytes: number; directUpload: boolean };
};
export type AssetThreadFile = {
  projectId: string;
  sharedProjectId: string;
  threadId: string;
  path: string;
  storage: boolean;
};
export interface ProjectAssetsApi {
  onChanged(callback: (accountChanged: boolean) => void): () => void;
  catalog(): Promise<AssetCatalog | null>;
  members(orgId: string): Promise<Array<{ id: string; name: string; role: string }>>;
  create(input: {
    organizationId: string;
    creationId: string;
    localId?: string;
    name: string;
    memberId?: string;
  }): Promise<{ id: string }>;
  directory(projectId: string, path: string): Promise<AssetDirectory>;
  open(projectId?: string, view?: 'access' | 'files', fileId?: string): Promise<void>;
  upload(projectId: string, directory: string): Promise<boolean>;
  publishThread(file: AssetThreadFile): Promise<boolean>;
}
