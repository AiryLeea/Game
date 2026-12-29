export type Action =
  "create" | "join" | "poll" | "leave" | "start" | "play" | "call";
export interface Command {
  op: Action;
  key: string;
  id?: string;
  name?: string;
  v?: number;
  ids?: number[];
}
export type Card = "A" | "K" | "Q" | "★";
export interface Reads {
  seen: number;
  fake: number;
  chances: number;
  calls: number;
}
export interface PublicPlayer {
  name: string;
  hits: number;
  dead: boolean;
  reads?: Reads;
  initialGood?: number;
  count: number;
  hand: Card[] | null;
}
export interface Snapshot {
  id: string;
  v: number;
  phase: "lobby" | "play" | "show" | "end";
  turn: number;
  round: number;
  target: Card;
  log: string[];
  history: { seat: number; count: number }[];
  penalty: { i: number; dead: boolean; caller: number } | null;
  remain: number;
  result?: string;
  me: number;
  forced: boolean;
  ps: PublicPlayer[];
  last: { i: number; n: number; cards: Card[] | null } | null;
}
export type Reply = Snapshot | { left: true } | { error: string };
