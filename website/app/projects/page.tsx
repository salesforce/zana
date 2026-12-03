import type { Metadata } from 'next';
import { googleAuthConfig } from '../../lib/google-auth';
import { SharedProjects } from './SharedProjects';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Shared Projects',
  robots: { index: false, follow: false },
  referrer: 'no-referrer'
};

export default function ProjectsPage() {
  return <SharedProjects googleEnabled={Boolean(googleAuthConfig())} />;
}
