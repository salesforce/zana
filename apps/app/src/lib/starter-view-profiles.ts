import { profileBotSuggestionsSchema, viewProfileCatalogSchema } from '@zana-ai/zcc-domain';
import retiredViewIds from '../../../../marketplace/retired-starter-views.json';
import starters from '../../../../marketplace/starter-profiles.json';
import listings from '../../../../marketplace/view-profiles.json';

import suggestions from '../../../../marketplace/profile-bot-suggestions.json';

export const BUNDLED_PROFILE_BOT_SUGGESTIONS = profileBotSuggestionsSchema.parse(suggestions);
export const RETIRED_STARTER_VIEW_IDS = new Set<string>(retiredViewIds);
export const STARTER_VIEW_PROFILES = viewProfileCatalogSchema.parse(starters).profiles;
export const BUNDLED_PROFILE_LISTINGS = viewProfileCatalogSchema.parse(listings).profiles;
