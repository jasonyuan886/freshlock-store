import Head from 'next/head';
import type { GetServerSideProps } from 'next';
import AirwallexCardSandbox from '@/components/AirwallexCardSandbox';
import { isExplicitCardSandboxPreview, resolveCardSandboxConfig } from '@/lib/airwallex-card-test-mode';

export const getServerSideProps: GetServerSideProps<{ ready: boolean }> = async () => {
  const config = resolveCardSandboxConfig(process.env);
  if (!config.requested || !isExplicitCardSandboxPreview(process.env)) return { notFound: true };
  return { props: { ready: config.ready } };
};

export default function CardSandboxPage({ ready }: { ready: boolean }) {
  return (
    <>
      <Head>
        <title>Internal Airwallex Card 3DS Sandbox</title>
        <meta name="robots" content="noindex,nofollow,noarchive" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </Head>
      <main style={{ minHeight: '100vh', padding: '32px 18px', margin: 0, background: '#f7faf8' }}>
        <AirwallexCardSandbox ready={ready} />
      </main>
    </>
  );
}
