import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface CapturedRequest {
  method: string;
  /** The request target as sent, without the prefix of the case. */
  target: string;
  /** Alternating names and values, as in `IncomingMessage.rawHeaders`. */
  headers: string[];
  body: Buffer;
}

/**
 * A loopback server that files each request under the case whose id is the
 * first path segment, and answers it with a 204.
 */
export const startWireServer = async () => {
  const openCases = new Map<string, CapturedRequest[]>();
  const unexpected: CapturedRequest[] = [];
  let lastCase = 0;

  const server = createServer((request, response) => {
    const { method = '', url = '', rawHeaders } = request;
    const [, id = '', target = ''] = /^\/([^/?]*)(.*)$/.exec(url) ?? [];
    const requests = openCases.get(id);
    const captured: CapturedRequest = {
      method,
      target: requests ? target : url,
      headers: rawHeaders,
      body: Buffer.alloc(0),
    };
    // Filed on arrival, so that a request that never completes counts too.
    (requests ?? unexpected).push(captured);

    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      captured.body = Buffer.concat(chunks);
      response.writeHead(204, { connection: 'close' }).end();
    });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  return {
    openCase: () => {
      const id = `case-${++lastCase}`;
      const requests: CapturedRequest[] = [];
      openCases.set(id, requests);
      return {
        baseUrl: `http://127.0.0.1:${port}/${id}`,
        /** Returns the requests of the case. Later ones are unexpected. */
        close: () => {
          openCases.delete(id);
          return requests;
        },
      };
    },
    /** Removes and returns the requests that belong to no open case. */
    takeUnexpected: () => unexpected.splice(0),
    closeConnections: () => {
      server.closeAllConnections();
    },
    close: async () => {
      server.close();
      server.closeAllConnections();
      await once(server, 'close');
    },
  };
};
