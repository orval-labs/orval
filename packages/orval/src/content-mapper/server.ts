import {
  createMessageConnection,
  RequestType,
  StreamMessageReader,
  StreamMessageWriter,
} from 'vscode-jsonrpc/node';

import {
  type CloseProjectParams,
  createContentMapper,
  type InitializeParams,
  type InitializeResult,
  type OpenProjectParams,
  type OpenProjectResult,
  type TransformParams,
  type TransformResult,
} from './mapper';

// TypeScript starts this process and talks JSON-RPC over stdin and stdout, so
// anything else that writes to stdout would corrupt the messages. Send what a
// dependency logs to stderr instead.
for (const method of ['log', 'info', 'debug', 'dir', 'table'] as const) {
  console[method] = console.error;
}

const mapper = createContentMapper();
const connection = createMessageConnection(
  new StreamMessageReader(process.stdin),
  new StreamMessageWriter(process.stdout),
);

connection.onRequest(
  new RequestType<InitializeParams, InitializeResult, void>('initialize'),
  (params) => mapper.initialize(params),
);
connection.onRequest(
  new RequestType<OpenProjectParams, OpenProjectResult, void>('openProject'),
  (params) => mapper.openProject(params),
);
connection.onRequest(
  new RequestType<TransformParams, TransformResult, void>('transform'),
  (params) => mapper.transform(params),
);
connection.onRequest(
  new RequestType<CloseProjectParams, null, void>('closeProject'),
  (params) => mapper.closeProject(params),
);

// TypeScript closes stdin when it no longer needs the mapper.
connection.onClose(() => process.exit(0));
connection.listen();
