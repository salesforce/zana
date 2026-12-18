import { z } from 'zod';

export const leasedDiagnostic = z.string().max(2048).regex(/^(?:pwd|ls(?: -(?:l|a|la|al))?|git (?:status(?: --short)?|diff --stat|branch --show-current|rev-parse HEAD)|echo [a-zA-Z0-9_][a-zA-Z0-9_ .-]*)$/);
