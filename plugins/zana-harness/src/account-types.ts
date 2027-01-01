export const PROVIDERS = ['openai', 'anthropic', 'google'] as const;
export type AccountProvider = (typeof PROVIDERS)[number];

export const providerNames: Record<AccountProvider, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google',
};

export interface AccountSummary {
  id: string;
  provider: AccountProvider;
  label: string;
  selected: boolean;
  fallback?: string;
  subscription?: boolean;
  needsLogin?: boolean;
}

export interface AccountsView {
 remote?:{source:string;revision:number|null;checkedAt:number|null;failed:boolean};
  revision: string;
  accounts: AccountSummary[];
  defaultModel: string | null;
  models: string[];
  catalogAvailable: boolean;
  canSave: boolean;
}
