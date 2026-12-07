import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SwaggerDocs } from '@/components/swagger-docs';

export const metadata: Metadata = {
  title: 'SISKA API Documentation (Swagger UI)',
  description:
    'Dokumentasi interaktif OpenAPI 3.1.0 untuk REST API Backend SISKA.',
  robots: {
    index: false,
    follow: false,
  },
};

export const dynamic = 'force-dynamic';

function isApiDocsEnabled(): boolean {
  const raw = process.env.ENABLE_API_DOCS?.trim().toLowerCase();
  if (raw === 'false' || raw === '0') {
    return false;
  }
  return true;
}

export default function ApiDocsPage() {
  if (!isApiDocsEnabled()) {
    notFound();
  }

  return <SwaggerDocs />;
}
