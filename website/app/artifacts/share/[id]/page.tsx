import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { googleAuthConfig } from '../../../../lib/google-auth';
import { Viewer } from './viewer';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Shared Zana artifact', robots: { index: false, follow: false }, referrer: 'no-referrer' };

export default async function SharedArtifactPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) notFound();
  return <Viewer id={id} googleEnabled={Boolean(googleAuthConfig())} />;
}
