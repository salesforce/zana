import type { Metadata } from 'next';
import { googleAuthConfig } from '../../lib/google-auth';
import { Publisher } from './publisher';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Share artifacts', robots: { index: false, follow: false }, referrer: 'no-referrer' };

export default function ArtifactsPage() {
  return <Publisher googleEnabled={Boolean(googleAuthConfig())} />;
}
