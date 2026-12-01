import { profileBotSuggestionsSchema, viewProfileCatalogSchema } from '@zana-ai/zcc-domain';
import starters from '../../../../marketplace/starter-profiles.json';
import listings from '../../../../marketplace/view-profiles.json';

import suggestions from '../../../../marketplace/profile-bot-suggestions.json';

export const BUNDLED_PROFILE_BOT_SUGGESTIONS = profileBotSuggestionsSchema.parse(suggestions);
export const STARTER_VIEW_PROFILES = viewProfileCatalogSchema.parse(starters).profiles;
export const BUNDLED_PROFILE_LISTINGS = viewProfileCatalogSchema.parse(listings).profiles;
