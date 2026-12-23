// The console's publish function as Supabase runs it (Deno). Everything it does is in handler.ts, which the tests
// import in Node with stand-ins for GitHub and Supabase. Deploy it with JWT verification off: the handler checks the
// session itself, and the gateway's check would refuse the browser's preflight request, which carries no token.
import { createHandler } from './handler.ts';

declare const Deno: {
  serve(handler: (request: Request) => Response | Promise<Response>): unknown;
  env: { get(name: string): string | undefined };
};

Deno.serve(createHandler({ env: (name) => Deno.env.get(name) }));
