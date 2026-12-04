// Socket.IO contracts shared by server and client.
// Event names and ack shapes follow the PeerDrop server (createRoom / joinRoom / signal /
// peerJoined / peerLeft) and extend it with relay, kick, metadata and history events.

export const ROOM_STATUS = ['waiting', 'active', 'closed', 'expired'] as const;
export type RoomStatus = (typeof ROOM_STATUS)[number];

export type AckResult<T extends object = object> =
  | ({ success: true } & T)
  | { success: false; message: string };
export type Ack<T extends object = object> = (result: AckResult<T>) => void;

export type SignalData =
  | { kind: 'offer' | 'answer'; sdp: { type: RTCSdpType; sdp: string } }
  | { kind: 'ice'; candidate: RTCIceCandidateInit }
  | { kind: 'relay' } // seeder -> guest: switch to the encrypted WebSocket relay
  | { kind: 'want-relay' }; // guest -> seeder: guest has direct P2P disabled

export interface RoomMetaInput {
  fileCount: number;
  totalBytes: number;
  /** Manifest encrypted client-side with the share key; the server cannot read it. */
  manifestCipher: string | null;
}

export interface TransferReportInput {
  bytes: number;
  files: number;
  mode: 'direct' | 'relay';
  durationMs: number;
}

/** What anyone holding the room code may learn before connecting. */
export interface PublicRoomInfo {
  roomCode: string;
  status: RoomStatus;
  peerCount: number;
  fileCount: number;
  totalBytes: number;
  manifestCipher: string | null;
  createdAt: number;
}

export interface HistoryEntry {
  roomCode: string;
  status: RoomStatus;
  createdAt: number;
  closedAt: number | null;
  fileCount: number;
  totalBytes: number;
  peersServed: number;
  bytesTransferred: number;
  completedTransfers: number;
  relayTransfers: number;
}

export interface ClientConfig {
  iceServers: RTCIceServer[];
  maxGuests: number;
  storage: 'firestore' | 'memory';
  /** Server relay budget per socket; clients throttle relayed uploads below it. */
  relayMBps: number;
}

export interface ClientToServerEvents {
  getConfig: (ack: Ack<{ config: ClientConfig }>) => void;
  createRoom: (input: { ownerToken: string }, ack: Ack<{ roomCode: string; peerId: string }>) => void;
  joinRoom: (
    input: { roomCode: string },
    ack: Ack<{ roomCode: string; peerId: string; seederId: string }>,
  ) => void;
  peekRoom: (input: { roomCode: string }, ack: Ack<{ room: PublicRoomInfo }>) => void;
  signal: (input: { targetId: string; data: SignalData }, ack?: Ack) => void;
  relay: (targetId: string, payload: ArrayBuffer) => void;
  kickPeer: (input: { peerId: string }, ack?: Ack) => void;
  leaveRoom: (ack?: Ack) => void;
  updateRoomMeta: (input: RoomMetaInput, ack?: Ack) => void;
  reportTransfer: (input: TransferReportInput, ack?: Ack) => void;
  getHistory: (input: { ownerToken: string }, ack: Ack<{ rooms: HistoryEntry[] }>) => void;
}

export interface ServerToClientEvents {
  peerJoined: (data: { peerId: string; seederId: string }) => void;
  peerLeft: (data: { peerId: string }) => void;
  signal: (data: { senderId: string; data: SignalData }) => void;
  relay: (senderId: string, payload: ArrayBuffer) => void;
  roomClosed: (data: { reason: 'seeder-left' | 'kicked' | 'server-restart' }) => void;
}

export interface SocketData {
  roomCode: string | null;
  role: 'seeder' | 'guest' | null;
}

export const ROOM_CODE_RE = /^[a-hj-km-np-z2-9]{7}$/;
export const RELAY_MAX_BYTES = 256 * 1024;
