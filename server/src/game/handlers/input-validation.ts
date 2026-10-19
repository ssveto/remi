import type { Room } from "../../models/Room";

/**
 * Validate room ID format.
 */
export function isValidRoomId(roomId: unknown): roomId is string {
  return typeof roomId === "string" && roomId.length > 0 && roomId.length <= 50;
}

/**
 * Case-insensitive player-name uniqueness check. NFC is already applied by the
 * sanitizer.
 */
export function hasDuplicateName(
  room: Room | undefined,
  name: string,
  excludeId: string,
): boolean {
  if (!room) return false;
  const target = name.toLowerCase();
  return room.players.some(
    (p) => p.id !== excludeId && p.name.toLowerCase() === target,
  );
}
