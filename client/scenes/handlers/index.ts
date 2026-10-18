// client/scenes/handlers/index.ts
// Barrel file for handler exports

export { SinglePlayerHandler } from "./SinglePlayerHandler";
export type {
  GameSceneInterface,
  SinglePlayerConfig,
} from "./SinglePlayerHandler";

export { MultiplayerHandler } from "./MultiplayerHandler";
export type {
  MultiplayerSceneInterface,
  MultiplayerConfig,
} from "./MultiplayerHandler";
