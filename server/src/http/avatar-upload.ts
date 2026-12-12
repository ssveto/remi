// server/src/http/avatar-upload.ts
//
// Avatar upload/delete routes: multer intake, image validation + re-encode,
// file lifecycle and the socket/JWT propagation that follows a change.
import type { Express, Request, Response } from "express";
import type { Server } from "socket.io";
import fs from "node:fs";
import path from "node:path";
import multer from "multer";
import sharp from "sharp";
import rateLimit from "express-rate-limit";
import { AVATAR_UPLOAD_PATH } from "../config/env";
import { createError, ErrorCode } from "../../../shared/index";
import { requireAuth } from "../middleware/auth";
import { sign } from "../auth/jwt";
import {
  clearAvatarUrl,
  getAvatarUrl,
  updateAvatarUrl,
} from "../db/player.repository";
import type { GameServer } from "../game-server";
import logger from "../utils/logger";
import { detectImageType } from "./static-assets";

export function createAvatarUpload() {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      const allowed = ["image/jpeg", "image/png", "image/webp"];
      if (allowed.includes(file.mimetype)) {
        cb(null, true);
      } else {
        cb(new Error("Dozvoljene su samo JPEG, PNG i WebP slike"));
      }
    },
  });
}

export interface AvatarRouteDeps {
  io: Server;
  gameServer: GameServer;
}

export function registerAvatarRoutes(
  app: Express,
  deps: AvatarRouteDeps,
): void {
  const { io, gameServer } = deps;
  const avatarUpload = createAvatarUpload();

  const avatarUploadLimiter = rateLimit({
    windowMs: 10 * 60 * 1000, // 10 minutes
    max: 5, // 5 uploads per IP per window
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Previše postavljanja avatara, pokušaj kasnije." },
  });

  app.post(
    "/api/players/me/avatar",
    avatarUploadLimiter,
    requireAuth,
    (req, res) => {
      avatarUpload.single("avatar")(req, res, async (err) => {
        if (err) {
          res
            .status(400)
            .json(createError(ErrorCode.INVALID_INPUT, err.message));
          return;
        }
        if (!req.file) {
          res
            .status(400)
            .json(
              createError(ErrorCode.INVALID_INPUT, "Nije poslana datoteka"),
            );
          return;
        }

        const buffer = req.file.buffer;
        const detected = detectImageType(buffer);
        if (!detected) {
          res
            .status(400)
            .json(createError(ErrorCode.INVALID_INPUT, "Nevažeća slika"));
          return;
        }

        const playerId = req.user!.playerId;
        const filename = `avatar_${playerId}.webp`; // forced extension + canonical format
        const destPath = path.join(AVATAR_UPLOAD_PATH, filename);

        try {
          // Clean up any previous file with a different extension
          const prevUrl = await getAvatarUrl(playerId);
          if (prevUrl) {
            const prevBasename = path.basename(prevUrl);
            if (prevBasename !== filename) {
              const prevPath = path.join(AVATAR_UPLOAD_PATH, prevBasename);
              try {
                await fs.promises.unlink(prevPath);
              } catch {
                /* already gone */
              }
            }
          }

          // decode + validate dimensions + strip metadata + re-encode to WebP 256²
          const image = sharp(buffer, { animated: false });
          const meta = await image.metadata();
          if (!meta.width || !meta.height) {
            res
              .status(400)
              .json(
                createError(
                  ErrorCode.INVALID_INPUT,
                  "Sliku nije moguće pročitati",
                ),
              );
            return;
          }
          if (meta.width > 4096 || meta.height > 4096) {
            // Decompression-bomb guard. The client already produces 256²;
            // allow generous headroom only.
            res
              .status(400)
              .json(
                createError(
                  ErrorCode.INVALID_INPUT,
                  "Dimenzije slike su prevelike",
                ),
              );
            return;
          }

          const processed = await image
            .resize(256, 256, { fit: "cover", position: "center" })
            .webp({ quality: 82 })
            .toBuffer();

          await fs.promises.writeFile(destPath, processed);
          const avatarUrl = `/uploads/avatars/${filename}?t=${Date.now()}`;
          await updateAvatarUrl(playerId, avatarUrl);

          const token = sign({
            playerId,
            accountId: req.user!.accountId,
            displayName: req.user!.displayName,
            avatarUrl,
          });

          res.json({ avatarUrl, accessToken: token });
          for (const sock of io.sockets.sockets.values()) {
            if (sock.data.playerId === playerId) {
              sock.data.avatarUrl = avatarUrl;
            }
          }
          gameServer.updatePlayerAvatarUrl(playerId, avatarUrl);
        } catch (err) {
          logger.error({ err }, "avatar upload failed");
          res.status(500).json(createError(ErrorCode.INTERNAL_SERVER_ERROR));
        }
      });
    },
  );

  app.delete("/api/players/me/avatar", requireAuth, async (req, res) => {
    try {
      const playerId = req.user!.playerId;

      // Delete file from disk
      const currentUrl = await getAvatarUrl(playerId);
      if (currentUrl) {
        const filename = path.basename(currentUrl);
        const filePath = path.join(AVATAR_UPLOAD_PATH, filename);
        try {
          await fs.promises.unlink(filePath);
        } catch {
          /* file already gone */
        }
      }

      // Clear DB
      await clearAvatarUrl(playerId);

      // Re-sign JWT without avatarUrl
      const token = sign({
        playerId,
        accountId: req.user!.accountId,
        displayName: req.user!.displayName,
      });

      // Update socket data + propagate
      for (const sock of io.sockets.sockets.values()) {
        if (sock.data.playerId === playerId) {
          sock.data.avatarUrl = undefined;
        }
      }
      gameServer.updatePlayerAvatarUrl(playerId, "");

      res.json({ ok: true, accessToken: token });
    } catch (err) {
      logger.error({ err }, "avatar delete failed");
      res.status(500).json(createError(ErrorCode.INTERNAL_SERVER_ERROR));
    }
  });
}
