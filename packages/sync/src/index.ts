// The peer sync protocol (ADR-0013, ADR-0014): its contract, and P2-01b's replication and
// transport, and P2-02's worker routes and client.

export {
  type BlobCache,
  BlobUnavailable,
  type LocalReplicaBlobs,
  type ReplicaBlobsOptions,
  referencedBlobs,
  replicaBlobs,
} from "./blobs.ts";
export {
  type CallError,
  commitPath,
  errorResponse,
  isAuthority,
  isCommitRef,
  isHash,
  isHello,
  isLogPage,
  isNodeId,
  isStub,
  isSyncError,
  isWelcome,
  type LogQuery,
  okResponse,
  parseJson,
  parseLogQuery,
  readError,
  readValue,
  refOf,
  refQuery,
  SYNC_STATUS,
  sameRef,
  showRef,
  splitPath,
  syncError,
} from "./codec.ts";
export * from "./contract.ts";
export * from "./device.ts";
export * from "./filtered-contract.ts";
export * from "./filtered-projection.ts";
export * from "./filtered-replicator.ts";
export * from "./filtered-routes.ts";
export * from "./filtered-store.ts";
export { type SyncFs, syncPath } from "./fs-sync.ts";
export { requestOverUnix, serveHttp } from "./http.ts";
export * from "./https.ts";
export { fileNodeKeys, memoryNodeKeys, type NodeKeys } from "./keys.ts";
export * from "./migration.ts";
export {
  discloseEvent,
  type ReplicaAdmission,
  type ReplicaReads,
  type ReplicaReadsOptions,
  type ReplicaRequest,
  replicaReads,
  type ViewerRights,
} from "./reads.ts";
export {
  type LocalReplicaLog,
  type OpenReplica,
  type ReplicaCore,
  type ReplicaLogOptions,
  type ReplicaStore,
  replicaLog,
  sqliteReplicaStore,
} from "./replica.ts";
export { type LocalReplicator, type ReplicatorSettings, replicator } from "./replicator.ts";
export {
  type PeerSeen,
  type SyncRoutesOptions,
  syncPeerHandler,
  syncRoutes,
  syncServer,
} from "./routes.ts";
export {
  type CoreLog,
  type LogSource,
  type SourceLogOptions,
  sourceLog,
} from "./source.ts";
export {
  nodeGrants,
  type TailnetAuthenticatorOptions,
  type TailnetListenerOptions,
  type TailnetTransportOptions,
  tailnetAuthenticator,
  tailnetListener,
  tailnetNames,
  tailnetTransport,
} from "./tailnet.ts";
export { peerTransport } from "./transport.ts";
export {
  type UnixAuthenticatorOptions,
  type UnixTransportOptions,
  unixAuthenticator,
  unixListener,
  unixTransport,
} from "./unix.ts";
export {
  leaseBlobs,
  type WorkerClientOptions,
  workerClient,
} from "./worker-client.ts";
export {
  callOf,
  grantOf,
  type PeerCall,
  REFUSAL_STATUS,
  type Reauthenticate,
  reauthenticateWith,
  type WorkerProof,
  type WorkerRoutesOptions,
  type WorkerRoutesService,
  workerRoutes,
} from "./worker-routes.ts";
