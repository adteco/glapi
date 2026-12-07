import spec from '../api/openapi.json';

export const prerender = true;

export function GET() {
  return Response.json(spec);
}
