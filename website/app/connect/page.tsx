import type { Metadata } from 'next';
import { googleAuthConfig } from '../../lib/google-auth';
import { ConnectAccount } from './ConnectAccount';
export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Zana Connect', robots: { index: false, follow: false }, referrer: 'no-referrer' };
export default function ConnectPage() {
  return <ConnectAccount googleEnabled={Boolean(googleAuthConfig())} artifactSharingEnabled={process.env.CONNECT_ARTIFACTS === '1'} />;
}
