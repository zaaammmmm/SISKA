import { NextRequest, NextResponse } from 'next/server';
import { buildOpenApiSpec } from '@/server/openapi';

function resolvePublicOrigin(request: NextRequest): string | undefined {
  const forwardedHost = request.headers
    .get('x-forwarded-host')
    ?.split(',')[0]
    ?.trim();
  const forwardedProto = request.headers
    .get('x-forwarded-proto')
    ?.split(',')[0]
    ?.trim();

  if (forwardedHost) {
    const proto =
      forwardedProto === 'http' || forwardedProto === 'https'
        ? forwardedProto
        : 'https';
    return `${proto}://${forwardedHost}`;
  }

  try {
    return new URL(request.url).origin;
  } catch {
    return undefined;
  }
}

// GET /openapi.json (tersedia di /siska/openapi.json sesuai basePath)
export async function GET(request: NextRequest) {
  const origin = resolvePublicOrigin(request);
  const spec = buildOpenApiSpec({ origin });

  return NextResponse.json(spec, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
    },
  });
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Cache-Control': 'public, max-age=300',
    },
  });
}
